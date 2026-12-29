import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import {
  initialMembers,
  initialBoardMembers,
  initialContributions,
  initialOperations,
  initialRegistrationFields,
  initialAuditLogs,
  initialSubAdmins,
} from '../initialData';
import {
  DATA_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadEmbeddedMediaDeep,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  syncTenantCollectionToFirebaseServer,
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  fetchTenantCollectionFromFirebaseServer,
  awaitPendingOffloadBackups,
  saveSingleTenantDocToFirebaseServer,
  deleteDocFromFirebaseServer,
  authorizeTenantCloudContextForCurrentRequest,
  authorizeSuperAdminCloudContextForCurrentRequest,
  deleteMediaUrlsFromServerAndCloud,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
  getPendingCloudSyncIdsForCollection,
  syncTenantBoardAccessToFirebaseServer,
  syncTenantFinancialBalanceToFirebaseServer,
} from './firebaseServerStorage';
import {
  signAuthSessionToken,
  hashPasswordScrypt,
  verifyPasswordHashServer,
  normalizeLoginUsername,
} from './authCrypto';
import { enrollOrUpdateScopedFirebaseAccount } from './firebaseAuthCredentials';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  hasTenantSectionPermission,
  enforceRateLimit,
  type VerifiedCaller,
} from './securityMiddleware';
import type { AdminSectionKey } from '../types';
import {
  resolveActualPaymentState,
  isPaidCompletedContribution,
  isPaidIncomeOperation,
  isApprovedExpenseOperation,
} from '../utils/paymentStatus';
import { calculateUnifiedAssociationFinancials } from '../utils/transparencyUtils';
import {
  singleflight,
  shouldAllowForceReconcile,
  bumpTenantProjectionVersion,
} from './concurrencyEngine';

const tenantRecordsCloudReconcileCache = new Map<string, number>();
const TENANT_RECORDS_RECONCILE_TTL_MS = 5 * 60_000;
const COLD_SEED_EPOCH = '1970-01-01T00:00:00.000Z';

function parseTimestampMsSafe(value?: string | number | null): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Generates a strictly monotonic server-authoritative ISO timestamp so browser clock skew
 * (e.g. a client device 1 hour behind UTC) can NEVER cause Cloud Firestore reconciliation
 * to treat an older Firestore snapshot as newer than a fresh status update.
 */
function computeMonotonicServerTimestampIso(...priorValues: Array<string | number | null | undefined>): string {
  let maxPrior = 0;
  for (const val of priorValues) {
    const ms = parseTimestampMsSafe(val);
    if (ms > maxPrior) maxPrior = ms;
  }
  const nowMs = Date.now();
  const nextMs = maxPrior >= nowMs ? maxPrior + 1000 : nowMs;
  return new Date(nextMs).toISOString();
}

interface TenantRecordsAccess {
  authenticated: boolean;
  role: 'master_super_admin' | 'platform_sub_admin' | 'admin' | 'sub_admin' | 'member' | 'visitor';
  isAdmin: boolean;
  isSuperAdmin: boolean;
  canPropagateGlobally: boolean;
  canViewFullRecords: boolean;
  isActiveMember: boolean;
  canViewBoardMembers: boolean;
  isBoardMember: boolean;
  canViewFinancialBalance: boolean;
  subjectId: string;
  caller: VerifiedCaller | null;
}

function isVerifiedBoardMemberInDb(
  memberId: string,
  targetTenant: string,
  db: TenantRecordsDatabase
): boolean {
  if (!memberId) return false;
  const boardList = Array.isArray(db.boardMembers) ? db.boardMembers : [];
  return boardList.some((bm: any) => {
    if (!bm || typeof bm !== 'object') return false;
    if (bm.isActive === false || bm.status === 'inactive') return false;
    if (bm.tenantId && normalizeTenantId(bm.tenantId) !== targetTenant) return false;
    if (bm.associationId && normalizeTenantId(bm.associationId) !== targetTenant) return false;
    return bm.memberId === memberId || bm.id === memberId;
  });
}

function computeServerOperationalBalance(operations: any[]): number {
  let totalIncome = 0;
  let totalExpense = 0;
  for (const op of Array.isArray(operations) ? operations : []) {
    if (!op || typeof op !== 'object') continue;
    const amt = Number(op.amount) || 0;
    if (amt <= 0) continue;
    if (isPaidIncomeOperation(op)) {
      totalIncome += amt;
    } else if (isApprovedExpenseOperation(op)) {
      totalExpense += amt;
    }
  }
  return totalIncome - totalExpense;
}

function computeServerUnifiedBalances(
  db: Partial<TenantRecordsDatabase> | null | undefined,
  cleanTenant: string
): { currentBalance: number; operationalBalance: number } {
  const operations = Array.isArray(db?.operations) ? db!.operations : [];
  const contributions = Array.isArray(db?.contributions) ? db!.contributions : [];
  try {
    const campFile =
      cleanTenant === 'tenant_nour'
        ? path.join(DATA_DIR, 'campaigns_database.json')
        : path.join(DATA_DIR, `campaigns_database_${cleanTenant}.json`);
    const campDb = fs.existsSync(campFile) ? readJsonFileSync<any>(campFile, null) : null;
    const campaigns = Array.isArray(campDb?.campaigns) ? campDb.campaigns : [];
    const campaignContributions = Array.isArray(campDb?.contributions) ? campDb.contributions : [];
    const contributionTypes = Array.isArray(campDb?.contributionTypes) ? campDb.contributionTypes : [];
    const unified = calculateUnifiedAssociationFinancials({
      operations,
      contributions,
      campaignContributions,
      contributionTypes,
      campaigns,
      tenantId: cleanTenant,
    });
    return {
      currentBalance: unified.currentBalance,
      operationalBalance: unified.currentBalance,
    };
  } catch {
    const fallback = computeServerOperationalBalance(operations);
    return { currentBalance: fallback, operationalBalance: fallback };
  }
}

function readDiskSubAdminsForAuthCheck(tenantId: string, db: TenantRecordsDatabase): any[] {
  const result: any[] = [];
  if (Array.isArray(db.subAdmins)) {
    result.push(...db.subAdmins);
  }
  try {
    const subFile = path.join(DATA_DIR, 'subadmins_database.json');
    if (fs.existsSync(subFile)) {
      const parsed = readJsonFileSync<any>(subFile, null);
      if (parsed && Array.isArray(parsed.subAdmins)) {
        for (const s of parsed.subAdmins) {
          if (s && s.id && (!s.tenantId || normalizeTenantId(s.tenantId) === tenantId)) {
            result.push(s);
          }
        }
      }
    }
  } catch {}
  return result;
}

function resolveTenantRecordsAccess(
  req: IncomingMessage,
  targetTenant: string,
  db: TenantRecordsDatabase
): TenantRecordsAccess {
  const visitor: TenantRecordsAccess = {
    authenticated: false,
    role: 'visitor',
    isAdmin: false,
    isSuperAdmin: false,
    canPropagateGlobally: false,
    canViewFullRecords: false,
    isActiveMember: false,
    canViewBoardMembers: false,
    isBoardMember: false,
    canViewFinancialBalance: false,
    subjectId: '',
    caller: null,
  };

  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    return visitor;
  }

  const tokenTenant = caller.tenantId === '*' ? '*' : normalizeTenantId(caller.tenantId);

  if (caller.role === 'master_super_admin') {
    return {
      authenticated: true,
      role: 'master_super_admin',
      isAdmin: true,
      isSuperAdmin: true,
      canPropagateGlobally: true,
      canViewFullRecords: true,
      isActiveMember: false,
      canViewBoardMembers: true,
      isBoardMember: false,
      canViewFinancialBalance: true,
      subjectId: caller.subjectId || 'master',
      caller,
    };
  }

  if (caller.role === 'platform_sub_admin') {
    const canManage = Boolean(caller.platformPermissions?.associations_manage);
    const canView = canManage || Boolean(caller.platformPermissions?.associations_view);
    if (!canView && !canManage) {
      return { ...visitor, authenticated: true, caller };
    }
    return {
      authenticated: true,
      role: 'platform_sub_admin',
      isAdmin: canManage,
      isSuperAdmin: canManage,
      canPropagateGlobally: canManage,
      canViewFullRecords: canView,
      isActiveMember: false,
      canViewBoardMembers: true,
      isBoardMember: false,
      canViewFinancialBalance: canView,
      subjectId: caller.subjectId,
      caller,
    };
  }

  if (caller.role === 'admin') {
    if (tokenTenant !== targetTenant) {
      return { ...visitor, authenticated: true, caller };
    }
    return {
      authenticated: true,
      role: 'admin',
      isAdmin: true,
      isSuperAdmin: true,
      canPropagateGlobally: false,
      canViewFullRecords: true,
      isActiveMember: false,
      canViewBoardMembers: true,
      isBoardMember: false,
      canViewFinancialBalance: true,
      subjectId: caller.subjectId || 'admin',
      caller,
    };
  }

  if (caller.role === 'sub_admin') {
    if (tokenTenant !== targetTenant) {
      return { ...visitor, authenticated: true, caller };
    }
    const allSubs = readDiskSubAdminsForAuthCheck(targetTenant, db);
    const matchedSub = allSubs.find((s: any) => s && s.id === caller.subjectId);
    if (!matchedSub || matchedSub.status !== 'active') {
      return { ...visitor, authenticated: true, caller };
    }
    return {
      authenticated: true,
      role: 'sub_admin',
      isAdmin: true,
      isSuperAdmin: false,
      canPropagateGlobally: false,
      canViewFullRecords: true,
      isActiveMember: false,
      canViewBoardMembers: true,
      isBoardMember: false,
      canViewFinancialBalance: true,
      subjectId: matchedSub.id,
      caller,
    };
  }

  if (caller.role === 'member') {
    if (
      !tokenTenant ||
      tokenTenant === 'portal' ||
      tokenTenant === '*' ||
      tokenTenant !== targetTenant ||
      (caller.tokenPayload?.loginOrigin && caller.tokenPayload.loginOrigin !== 'association_member')
    ) {
      return { ...visitor, authenticated: true, caller };
    }
    const membersList = Array.isArray(db.members) ? db.members : [];
    const liveMember = membersList.find(
      (m: any) => m && m.id === caller.subjectId
    );
    if (liveMember) {
      if (
        liveMember.status !== 'active' ||
        (liveMember.tenantId && normalizeTenantId(liveMember.tenantId) !== targetTenant)
      ) {
        return { ...visitor, authenticated: true, caller };
      }
    } else if (membersList.length > 0) {
      // Members list is populated and this subject is absent (deleted/revoked)
      return { ...visitor, authenticated: true, caller };
    }
    const verifiedMemberId = liveMember ? liveMember.id : caller.subjectId;
    const isBoardMember = isVerifiedBoardMemberInDb(verifiedMemberId, targetTenant, db);
    return {
      authenticated: true,
      role: 'member',
      isAdmin: false,
      isSuperAdmin: false,
      canPropagateGlobally: false,
      canViewFullRecords: false,
      isActiveMember: true,
      canViewBoardMembers: true,
      isBoardMember,
      canViewFinancialBalance: isBoardMember,
      subjectId: verifiedMemberId,
      caller,
    };
  }

  return visitor;
}

function stripCredentialFieldsFromObj<T extends Record<string, any>>(obj: T): T {
  if (!obj || typeof obj !== 'object') return obj;
  const clone: Record<string, any> = { ...obj };
  delete clone.passwordHash;
  delete clone.passwordSalt;
  delete clone.plainPassword;
  delete clone.password;
  delete clone.confirmPassword;
  if (clone.customFields && typeof clone.customFields === 'object') {
    const cf = { ...clone.customFields };
    delete cf.password;
    delete cf.confirmPassword;
    delete cf.passwordHash;
    delete cf.passwordSalt;
    clone.customFields = Object.keys(cf).length > 0 ? cf : undefined;
  }
  return clone as T;
}

function sanitizeRecordsForCaller(
  db: TenantRecordsDatabase,
  access: TenantRecordsAccess
): TenantRecordsDatabase {
  const safeMembersForAdmin = (Array.isArray(db.members) ? db.members : []).map((m) =>
    stripCredentialFieldsFromObj(m)
  );
  const safeSubAdmins = (Array.isArray(db.subAdmins) ? db.subAdmins : []).map((s) =>
    stripCredentialFieldsFromObj(s)
  );

  if (access.canViewFullRecords) {
    return {
      ...db,
      members: safeMembersForAdmin,
      subAdmins: safeSubAdmins,
    };
  }

  // Non-admin callers (member or public visitor): strip other members' PII and hide internal subAdmins & auditLogs
  const filteredMembers = safeMembersForAdmin.map((m) => {
    if (access.isActiveMember && m && m.id === access.subjectId) {
      return m;
    }
    return {
      id: m.id,
      memberCode: m.memberCode,
      fullName: m.isAnonymousInPublic ? 'منخرط مساهم' : m.fullName,
      city: m.city,
      profession: m.profession,
      status: m.status,
      joinDate: m.joinDate,
      avatarUrl: m.avatarUrl,
      photoUrl: m.photoUrl,
      isAnonymousInPublic: m.isAnonymousInPublic,
      tenantId: m.tenantId,
      associationId: m.associationId,
    };
  });

  const filteredContributions = (Array.isArray(db.contributions) ? db.contributions : []).map((c) => {
    if (!c || typeof c !== 'object') return c;
    if (access.isActiveMember && c.memberId === access.subjectId) {
      return stripCredentialFieldsFromObj(c);
    }
    const clone = { ...c };
    delete clone.donorPhone;
    delete clone.phone;
    delete clone.email;
    delete clone.cin;
    delete clone.proofImageUrl;
    delete clone.receiptUrl;
    return clone;
  });

  const filteredOperations = (Array.isArray(db.operations) ? db.operations : []).map((op) => {
    if (!op || typeof op !== 'object') return op;
    const clone: Record<string, any> = { ...op };
    if (!access.canViewFinancialBalance) {
      delete clone.balanceAfter;
    }
    if (Array.isArray(op.revisions)) {
      clone.revisions = op.revisions.map((r: any) => {
        if (!r || typeof r !== 'object') return r;
        const rc = { ...r };
        delete rc.adminPhone;
        if (!access.canViewFinancialBalance) {
          delete rc.balanceAfter;
        }
        return rc;
      });
    }
    return clone;
  });

  return {
    ...db,
    members: filteredMembers,
    boardMembers: access.canViewBoardMembers
      ? (Array.isArray(db.boardMembers) ? db.boardMembers : []).map((b) => stripCredentialFieldsFromObj(b))
      : [],
    contributions: filteredContributions,
    operations: filteredOperations,
    subAdmins: [],
    auditLogs: [],
    adCampaigns: [],
  };
}

const MEMBER_SELF_EDITABLE_FIELDS = new Set<string>([
  'fullName',
  'phone',
  'email',
  'cin',
  'city',
  'address',
  'profession',
  'avatarUrl',
  'photoUrl',
  'bio',
  'customFields',
  'lastLoginDate',
  'updatedAt',
]);

function pickMemberSelfEditableFields(incoming: Record<string, any>): Record<string, any> {
  const safe: Record<string, any> = {};
  for (const key of Object.keys(incoming || {})) {
    if (MEMBER_SELF_EDITABLE_FIELDS.has(key)) {
      safe[key] = incoming[key];
    }
  }
  return safe;
}

export interface TenantRecordsDatabase {
  tenantId: string;
  members: any[];
  boardMembers: any[];
  contributions: any[];
  operations: any[];
  registrationFields: any[];
  auditLogs: any[];
  subAdmins: any[];
  adCampaigns: any[];
  deletedOperationIds?: string[];
  deletedContributionIds?: string[];
  deletedMemberIds?: string[];
  deletedBoardMemberIds?: string[];
  deletedSubAdminIds?: string[];
  updatedAt: string;
}

const GLOBAL_REGISTRATION_FIELDS_FILE = path.join(DATA_DIR, 'global_registration_fields.json');

function getTenantRecordsFile(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'tenant_records_database.json');
  }
  return path.join(DATA_DIR, `tenant_records_database_${clean}.json`);
}

function ensureMandatoryRegistrationPasswordFields(fields: any[]): any[] {
  const baseList = Array.isArray(fields) && fields.length > 0 ? [...fields] : [...initialRegistrationFields];
  const usernameTemplate = initialRegistrationFields.find((f) => f.id === 'username')!;
  const passwordTemplate = initialRegistrationFields.find((f) => f.id === 'password')!;
  const confirmPasswordTemplate = initialRegistrationFields.find((f) => f.id === 'confirmPassword')!;

  const hasUsername = baseList.some((f) => f && (f.id === 'username' || f.name === 'username'));
  const hasPassword = baseList.some((f) => f && (f.id === 'password' || f.name === 'password'));
  const hasConfirmPassword = baseList.some((f) => f && (f.id === 'confirmPassword' || f.name === 'confirmPassword'));

  const toStrictBool = (val: any, fallback: boolean): boolean => {
    if (typeof val === 'boolean') return val;
    if (val === 'false' || val === 0 || val === '0') return false;
    if (val === 'true' || val === 1 || val === '1') return true;
    return fallback;
  };

  let result = baseList
    .filter((f) => Boolean(f))
    .map((f) => {
      const strictEnabled = toStrictBool(f.enabled, true);
      const strictRequired = toStrictBool(f.required, false);

      if (f.id === 'username' || f.name === 'username') {
        return {
          ...usernameTemplate,
          ...f,
          id: 'username',
          name: 'username',
          labelAr: f.labelAr && String(f.labelAr).trim() ? f.labelAr : 'اسم المستخدم',
          helpTextAr:
            f.helpTextAr && String(f.helpTextAr).trim()
              ? f.helpTextAr
              : 'يجب أن يتكون اسم المستخدم من 4 حروف على الأقل ورقمين على الأقل، ويجب الجمع بين الحروف والأرقام.',
          type: f.type || 'text',
          required: toStrictBool(f.required, true),
          enabled: strictEnabled,
          isSystem: true,
        };
      }
      if (f.id === 'password' || f.name === 'password') {
        return {
          ...passwordTemplate,
          ...f,
          id: 'password',
          name: 'password',
          type: f.type || 'password',
          required: toStrictBool(f.required, true),
          enabled: strictEnabled,
          isSystem: true,
        };
      }
      if (f.id === 'confirmPassword' || f.name === 'confirmPassword') {
        return {
          ...confirmPasswordTemplate,
          ...f,
          id: 'confirmPassword',
          name: 'confirmPassword',
          type: f.type || 'password',
          required: toStrictBool(f.required, true),
          enabled: strictEnabled,
          isSystem: true,
        };
      }
      return {
        ...f,
        enabled: strictEnabled,
        required: strictRequired,
      };
    });

  if (!hasUsername && usernameTemplate) {
    const fullNameIdx = result.findIndex((f) => f.id === 'fullName');
    const insertIdx = fullNameIdx >= 0 ? fullNameIdx + 1 : 0;
    result.splice(insertIdx, 0, { ...usernameTemplate });
  }

  if (!hasPassword || !hasConfirmPassword) {
    const phoneIdx = result.findIndex((f) => f.id === 'phone');
    const insertIdx = phoneIdx >= 0 ? phoneIdx + 1 : result.length;
    const toInsert: any[] = [];
    if (!hasPassword && passwordTemplate) toInsert.push({ ...passwordTemplate });
    if (!hasConfirmPassword && confirmPasswordTemplate) toInsert.push({ ...confirmPasswordTemplate });
    result.splice(insertIdx, 0, ...toInsert);
  }

  if (!hasUsername || !hasPassword || !hasConfirmPassword) {
    result = result.map((f, idx) => ({ ...f, order: idx + 1 }));
  }

  return result;
}

export function readGlobalRegistrationFieldsFromDisk(): any[] {
  ensureStorageDirectories();
  if (fs.existsSync(GLOBAL_REGISTRATION_FIELDS_FILE)) {
    const parsed = readJsonFileSync<any>(GLOBAL_REGISTRATION_FIELDS_FILE, () => null);
    if (parsed && Array.isArray(parsed.registrationFields) && parsed.registrationFields.length > 0) {
      return ensureMandatoryRegistrationPasswordFields(parsed.registrationFields);
    }
    if (Array.isArray(parsed) && parsed.length > 0) {
      return ensureMandatoryRegistrationPasswordFields(parsed);
    }
  }
  return ensureMandatoryRegistrationPasswordFields([...initialRegistrationFields]);
}

export function writeGlobalRegistrationFieldsToDisk(fields: any[], syncFirestore: boolean = true): any[] {
  ensureStorageDirectories();
  const normalized = ensureMandatoryRegistrationPasswordFields(fields);
  const updatedAt = new Date().toISOString();
  writeJsonFileAtomicSync(
    GLOBAL_REGISTRATION_FIELDS_FILE,
    {
      registrationFields: normalized,
      updatedAt,
    },
    'global_registration_fields'
  );
  if (syncFirestore) {
    saveDocToFirebaseServer('settings', 'global_registration_fields', {
      tenantId: 'global',
      registrationFields: normalized,
      _updatedAt: updatedAt,
    }).catch(() => {});
  }
  return normalized;
}

function sanitizeMembersArray(members: any[]): any[] {
  if (!Array.isArray(members)) return [];
  const defaultMemberUsernames: Record<string, string> = {
    m1: 'chayef24',
    m2: 'fatima24',
    m3: 'omart24',
    m4: 'khadija24',
    m5: 'youssef24',
    m6: 'hassan24',
    m7: 'souad24',
    m8: 'fael2024',
  };
  return members.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const copy = { ...m };
    if (!copy.username) {
      copy.username = defaultMemberUsernames[copy.id] || `member${String(copy.id).replace(/\D/g, '') || '01'}24`;
    }
    delete copy.password;
    delete copy.confirmPassword;
    if (copy.customFields && typeof copy.customFields === 'object') {
      const cf = { ...copy.customFields };
      delete cf.password;
      delete cf.confirmPassword;
      copy.customFields = Object.keys(cf).length > 0 ? cf : undefined;
    }
    return copy;
  });
}

function createInitialTenantRecords(tenantId: string): TenantRecordsDatabase {
  const isMaster = tenantId === 'tenant_nour';
  return {
    tenantId,
    members: isMaster ? sanitizeMembersArray([...initialMembers]) : [],
    boardMembers: isMaster ? [...initialBoardMembers] : [],
    contributions: isMaster ? [...initialContributions] : [],
    operations: isMaster ? [...initialOperations] : [],
    registrationFields: readGlobalRegistrationFieldsFromDisk(),
    auditLogs: isMaster ? [...initialAuditLogs] : [],
    subAdmins: isMaster ? [...initialSubAdmins] : [],
    adCampaigns: [],
    updatedAt: COLD_SEED_EPOCH,
  };
}

function reconcileServerUnpaidContributionsAndOperations(
  contributions: any[],
  operations: any[],
  tenantId: string,
  deletedOperationIds: string[] = [],
  deletedContributionIds: string[] = []
): {
  contributions: any[];
  operations: any[];
  removedOperationIds: string[];
  didChange: boolean;
} {
  const cleanTenant = normalizeTenantId(tenantId);
  let didChange = false;
  const removedOperationIds: string[] = [];
  const deletedOpSet = new Set(
    deletedOperationIds.filter((id) => Boolean(id) && !String(id).startsWith('op-unpaid-deduction-'))
  );
  const deletedContribSet = new Set(deletedContributionIds.filter(Boolean));

  // Remove synthetic unpaid deduction ops from the operations ledger while preserving all real records
  const expectedOpStatusByOpId = new Map<string, 'completed' | 'pending' | 'unpaid' | 'rejected'>();

  // 1. Normalize and filter contributions
  const baseContribs: any[] = [];
  const seenContribIds = new Set<string>();
  for (const rawC of Array.isArray(contributions) ? contributions : []) {
    if (!rawC || typeof rawC !== 'object' || !rawC.id) continue;
    if (deletedContribSet.has(rawC.id)) {
      didChange = true;
      continue;
    }
    if (seenContribIds.has(rawC.id)) continue;
    seenContribIds.add(rawC.id);
    if (rawC.tenantId !== cleanTenant || rawC.associationId !== cleanTenant) {
      didChange = true;
    }
    baseContribs.push({
      ...rawC,
      tenantId: rawC.tenantId || cleanTenant,
      associationId: rawC.associationId || cleanTenant,
    });
  }

  // 2. Normalize and filter operations
  const baseOps: any[] = [];
  const seenOpIds = new Set<string>();
  for (const rawOp of Array.isArray(operations) ? operations : []) {
    if (!rawOp || typeof rawOp !== 'object' || !rawOp.id) continue;
    if (deletedOpSet.has(rawOp.id)) {
      didChange = true;
      removedOperationIds.push(rawOp.id);
      continue;
    }
    if (seenOpIds.has(rawOp.id)) continue;
    seenOpIds.add(rawOp.id);
    if (rawOp.tenantId !== cleanTenant || rawOp.associationId !== cleanTenant) {
      didChange = true;
    }
    baseOps.push({
      ...rawOp,
      tenantId: rawOp.tenantId || cleanTenant,
      associationId: rawOp.associationId || cleanTenant,
    });
  }

  // 3. Ensure every financial contribution (excluding aggregated op-inc-1/op-inc-2) syncs its ACTUAL payment state onto its linked operation
  for (let i = 0; i < baseContribs.length; i++) {
    const c = baseContribs[i];
    const amt = Number(c.amount) || 0;
    if (amt <= 0) continue;
    const cState = resolveActualPaymentState(c);
    if (c.financialOperationId === 'op-inc-1' || c.financialOperationId === 'op-inc-2') continue;

    const expectedOpId =
      c.financialOperationId ||
      (String(c.id).startsWith('contrib-don-')
        ? `op-camp-${String(c.id).replace(/^contrib-don-/, '')}`
        : String(c.id).startsWith('contrib-op-')
        ? String(c.id).replace(/^contrib-op-/, '')
        : `op-contrib-${c.id}`);

    expectedOpStatusByOpId.set(expectedOpId, cState);

    if (deletedOpSet.has(expectedOpId)) continue;

    if (!c.financialOperationId && cState !== 'rejected') {
      baseContribs[i] = { ...c, financialOperationId: expectedOpId };
      didChange = true;
    }

    if (!seenOpIds.has(expectedOpId) && cState !== 'rejected') {
      seenOpIds.add(expectedOpId);
      didChange = true;
      baseOps.unshift({
        id: expectedOpId,
        code: `OP-${new Date().getFullYear()}-${String(expectedOpId).slice(-4).toUpperCase()}`,
        type: 'income',
        category: c.category === 'membership_fee' ? 'membership_fee' : 'donation',
        title:
          c.category === 'membership_fee'
            ? `واجب انخراط: ${c.memberName || 'منخرط'} (${c.memberCode || ''})`
            : `مساهمة مالية: ${c.campaignTitle || c.contributionTypeName || c.notes || c.memberName || 'تبرع'}`,
        description: c.notes || `مساهمة (${c.contributionTypeName || 'مساهمة مالية'}) - ${c.memberName || 'فاعل خير'}`,
        amount: amt,
        date: c.date || new Date().toISOString().slice(0, 10),
        paymentMethod: c.paymentMethod || 'bank_transfer',
        memberId: c.memberId,
        memberName: c.memberName,
        addedBy: c.memberName || 'إدارة الجمعية',
        createdAt: c.createdAt || new Date().toISOString(),
        tenantId: cleanTenant,
        associationId: cleanTenant,
        status: cState,
        isPaid: cState === 'completed',
        paymentStatus: cState === 'completed' ? 'paid' : cState,
      });
    }
  }

  // 4. Ensure every non-synthetic income FinancialOperation has a corresponding MemberContribution in «سجل المساهمات والانخراطات»
  for (const op of baseOps) {
    if (!op || op.type !== 'income') continue;
    const amt = Number(op.amount) || 0;
    if (amt <= 0) continue;
    if (op.id === 'op-inc-1' || op.id === 'op-inc-2') continue;
    if (
      op.isUnpaidContributionDeduction ||
      op.linkedContributionId ||
      String(op.id).startsWith('op-unpaid-deduction-')
    ) {
      continue;
    }

    const hasLinkedContrib = baseContribs.some(
      (c) =>
        c.financialOperationId === op.id ||
        c.id === `contrib-op-${op.id}` ||
        (String(op.id).startsWith('op-camp-') &&
          c.id === `contrib-don-${String(op.id).replace(/^op-camp-/, '')}`) ||
        (String(op.id).startsWith('op-fee-') &&
          c.id === `contrib-fee-${String(op.id).replace(/^op-fee-/, '')}`)
    );

    if (!hasLinkedContrib) {
      const derivedContribId = String(op.id).startsWith('op-camp-')
        ? `contrib-don-${String(op.id).replace(/^op-camp-/, '')}`
        : String(op.id).startsWith('op-fee-')
        ? `contrib-fee-${String(op.id).replace(/^op-fee-/, '')}`
        : `contrib-op-${op.id}`;

      if (!deletedContribSet.has(derivedContribId) && !seenContribIds.has(derivedContribId)) {
        seenContribIds.add(derivedContribId);
        didChange = true;
        const derivedStatus = resolveActualPaymentState(op);
        baseContribs.unshift({
          id: derivedContribId,
          memberId: op.memberId || `donor-${op.id}`,
          memberCode: op.memberId ? op.code || 'منخرط' : 'موارد ومساعدات',
          memberName: op.memberName || op.addedBy || op.title || 'موارد ومساعدات مالية',
          amount: amt,
          date: op.date || new Date().toISOString().slice(0, 10),
          time: op.createdAt ? new Date(op.createdAt).toTimeString().slice(0, 8) : '12:00:00',
          createdAt: op.createdAt || new Date().toISOString(),
          status: derivedStatus,
          isPaid: derivedStatus === 'completed',
          paymentStatus: derivedStatus === 'completed' ? 'paid' : derivedStatus,
          category: op.category === 'membership_fee' ? 'membership_fee' : 'donation',
          paymentMethod: op.paymentMethod || 'bank_transfer',
          notes: op.description ? `${op.title} - ${op.description}` : op.title || 'موارد ومساعدات مالية للجمعية',
          financialOperationId: op.id,
          contributionTypeName:
            op.category === 'aid'
              ? 'مساهمة مالية في موارد ومساعدات مالية للجمعية'
              : op.category === 'membership_fee'
              ? 'واجب الانخراط السنوي'
              : op.title || 'مساهمة مالية للجمعية',
          tenantId: cleanTenant,
          associationId: cleanTenant,
        });
      }
    }
  }

  const reconciledContribs = baseContribs.map((c) => {
    if (!c || typeof c !== 'object') return c;
    const actualState = resolveActualPaymentState(c);
    if (actualState === 'unpaid' && Number(c.amount) > 0) {
      const normalizedUnpaid: any = {
        ...c,
        status: 'unpaid',
        isNegative: true,
        amountSign: '-',
        paymentStatus: 'unpaid',
        isPaid: false,
      };
      delete normalizedUnpaid.unpaidDeductionOperationId;
      if (
        c.status !== 'unpaid' ||
        c.isNegative !== true ||
        c.amountSign !== '-' ||
        c.paymentStatus !== 'unpaid' ||
        c.isPaid !== false ||
        c.unpaidDeductionOperationId
      ) {
        didChange = true;
        return normalizedUnpaid;
      }
      return c;
    } else if (actualState === 'pending') {
      const hasPendingDrift =
        c.status !== 'pending' ||
        c.isNegative === true ||
        c.amountSign === '-' ||
        c.isPaid === true ||
        Boolean(c.unpaidDeductionOperationId);
      if (hasPendingDrift) {
        didChange = true;
        const clone = {
          ...c,
          status: 'pending',
          isNegative: false,
          amountSign: '+',
          paymentStatus: 'pending',
          isPaid: false,
        };
        delete clone.unpaidDeductionOperationId;
        return clone;
      }
      return c;
    } else if (actualState === 'rejected') {
      if (c.unpaidDeductionOperationId) {
        didChange = true;
        const clone = { ...c, isPaid: false, paymentStatus: 'rejected' };
        delete clone.unpaidDeductionOperationId;
        return clone;
      }
      return c;
    } else {
      if (c.unpaidDeductionOperationId) {
        didChange = true;
        const clone = { ...c };
        delete clone.unpaidDeductionOperationId;
        return clone;
      }
      return c;
    }
  });

  const nextOps: any[] = [];
  for (const op of baseOps) {
    if (!op || typeof op !== 'object') continue;
    const isSyntheticDeductionOp =
      Boolean(op.isUnpaidContributionDeduction) ||
      Boolean(op.linkedContributionId) ||
      String(op.id || '').startsWith('op-unpaid-deduction-');

    if (isSyntheticDeductionOp) {
      didChange = true;
      if (op.id) removedOperationIds.push(op.id);
      continue;
    }

    const expectedState = expectedOpStatusByOpId.get(op.id);
    if (expectedState && op.type === 'income' && op.id !== 'op-inc-1' && op.id !== 'op-inc-2') {
      const expectedIsPaid = expectedState === 'completed';
      const expectedPayStatus = expectedState === 'completed' ? 'paid' : expectedState;
      if (
        op.status !== expectedState ||
        op.isPaid !== expectedIsPaid ||
        op.paymentStatus !== expectedPayStatus
      ) {
        didChange = true;
        const opUpdatedIso = computeMonotonicServerTimestampIso(op.updatedAt, op._updatedAt);
        nextOps.push({
          ...op,
          status: expectedState,
          isPaid: expectedIsPaid,
          paymentStatus: expectedPayStatus,
          updatedAt: opUpdatedIso,
          _updatedAt: opUpdatedIso,
        });
        continue;
      }
    }
    nextOps.push(op);
  }

  // Recompute running balanceAfter chronologically ONLY over actually paid incomes & approved expenses
  const sortedOps = [...nextOps].sort(
    (a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime()
  );
  let runningBalance = 0;
  const processedOps = sortedOps.map((op) => {
    const amt = Math.abs(Number(op.amount) || 0);
    if (op.type === 'income') {
      if (isPaidIncomeOperation(op)) {
        runningBalance += amt;
      }
    } else if (isApprovedExpenseOperation(op)) {
      runningBalance -= amt;
    }
    return {
      ...op,
      balanceAfter: runningBalance,
    };
  });

  return {
    contributions: reconciledContribs,
    operations: processedOps,
    removedOperationIds,
    didChange,
  };
}

export function readTenantRecordsFromDisk(tenantId?: string | null): TenantRecordsDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const filePath = getTenantRecordsFile(cleanTenant);

  if (fs.existsSync(filePath)) {
    const parsed = readJsonFileSync<any>(filePath, () => null);
    if (parsed && typeof parsed === 'object') {
      const rawDeletedOperationIds = Array.isArray(parsed.deletedOperationIds) ? parsed.deletedOperationIds : [];
      const deletedOperationIds = rawDeletedOperationIds.filter(
        (id: any) => Boolean(id) && !String(id).startsWith('op-unpaid-deduction-')
      );
      const didStripAutoDeletedOps = deletedOperationIds.length !== rawDeletedOperationIds.length;
      const deletedContributionIds = Array.isArray(parsed.deletedContributionIds) ? parsed.deletedContributionIds : [];
      const reconciled = reconcileServerUnpaidContributionsAndOperations(
        Array.isArray(parsed.contributions) ? parsed.contributions : [],
        Array.isArray(parsed.operations) ? parsed.operations : [],
        cleanTenant,
        deletedOperationIds,
        deletedContributionIds
      );
      let parsedSubAdmins = Array.isArray(parsed.subAdmins) ? parsed.subAdmins : [];
      let didSubAdminsChange = false;
      if (cleanTenant === 'tenant_nour') {
        const subMap = new Map<string, any>();
        for (const seed of initialSubAdmins) {
          if (seed && seed.id) {
            subMap.set(seed.id, { ...seed, tenantId: seed.tenantId || 'tenant_nour' });
          }
        }
        for (const existing of parsedSubAdmins) {
          if (existing && existing.id) {
            const prev = subMap.get(existing.id);
            subMap.set(existing.id, prev ? { ...prev, ...existing } : existing);
          }
        }
        const mergedSubs = Array.from(subMap.values());
        if (mergedSubs.length !== parsedSubAdmins.length) {
          parsedSubAdmins = mergedSubs;
          didSubAdminsChange = true;
        }
      }

      const dbObj: TenantRecordsDatabase = {
        tenantId: cleanTenant,
        members: sanitizeMembersArray(Array.isArray(parsed.members) ? parsed.members : []),
        boardMembers: Array.isArray(parsed.boardMembers) ? parsed.boardMembers : [],
        contributions: reconciled.contributions,
        operations: reconciled.operations,
        registrationFields: ensureMandatoryRegistrationPasswordFields(
          Array.isArray(parsed.registrationFields) && parsed.registrationFields.length > 0
            ? parsed.registrationFields
            : readGlobalRegistrationFieldsFromDisk()
        ),
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        subAdmins: parsedSubAdmins,
        adCampaigns: Array.isArray(parsed.adCampaigns) ? parsed.adCampaigns : [],
        deletedOperationIds,
        deletedContributionIds,
        updatedAt: parsed.updatedAt || COLD_SEED_EPOCH,
      };
      if (reconciled.didChange || didSubAdminsChange || didStripAutoDeletedOps) {
        writeTenantRecordsToDisk(dbObj, cleanTenant, false, true);
      }
      return dbObj;
    }
  }

  const seeded = createInitialTenantRecords(cleanTenant);
  writeTenantRecordsToDisk(seeded, cleanTenant, false, true);
  return seeded;
}

export function writeTenantRecordsToDisk(
  db: TenantRecordsDatabase,
  tenantId?: string | null,
  syncFirestore: boolean = false,
  preserveTimestamp: boolean = false
): TenantRecordsDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId || db.tenantId);
  const filePath = getTenantRecordsFile(cleanTenant);

  const deletedOperationIds = (Array.isArray(db.deletedOperationIds) ? db.deletedOperationIds : []).filter(
    (id) => Boolean(id) && !String(id).startsWith('op-unpaid-deduction-')
  );
  const deletedContributionIds = Array.isArray(db.deletedContributionIds) ? db.deletedContributionIds.filter(Boolean) : [];
  const deletedMemberIds = Array.isArray(db.deletedMemberIds) ? db.deletedMemberIds.filter(Boolean) : [];
  const deletedBoardMemberIds = Array.isArray(db.deletedBoardMemberIds) ? db.deletedBoardMemberIds.filter(Boolean) : [];
  const deletedSubAdminIds = Array.isArray(db.deletedSubAdminIds) ? db.deletedSubAdminIds.filter(Boolean) : [];

  const deletedMemberSet = new Set(deletedMemberIds);
  const deletedBoardSet = new Set(deletedBoardMemberIds);
  const deletedSubAdminSet = new Set(deletedSubAdminIds);

  const reconciled = reconcileServerUnpaidContributionsAndOperations(
    db.contributions,
    db.operations,
    cleanTenant,
    deletedOperationIds,
    deletedContributionIds
  );

  const nextUpdatedAt = preserveTimestamp && db.updatedAt ? db.updatedAt : new Date().toISOString();

  const sanitizedDb = offloadEmbeddedMediaDeep(
    {
      ...db,
      members: sanitizeMembersArray(db.members).filter((m) => m && m.id && !deletedMemberSet.has(m.id)),
      boardMembers: (Array.isArray(db.boardMembers) ? db.boardMembers : []).filter(
        (b) => b && b.id && !deletedBoardSet.has(b.id)
      ),
      subAdmins: (Array.isArray(db.subAdmins) ? db.subAdmins : []).filter(
        (s) => s && s.id && !deletedSubAdminSet.has(s.id)
      ),
      contributions: reconciled.contributions,
      operations: reconciled.operations,
      registrationFields: ensureMandatoryRegistrationPasswordFields(db.registrationFields),
      deletedOperationIds,
      deletedContributionIds,
      deletedMemberIds,
      deletedBoardMemberIds,
      deletedSubAdminIds,
      tenantId: cleanTenant,
      updatedAt: nextUpdatedAt,
    },
    `record_${cleanTenant}`
  );

  writeJsonFileAtomicSync(filePath, sanitizedDb, `record_${cleanTenant}`);
  if (nextUpdatedAt !== COLD_SEED_EPOCH) {
    tenantRecordsCloudReconcileCache.set(cleanTenant, Date.now());
  }

  if (syncFirestore) {
    syncTenantCollectionToFirebaseServer('members', cleanTenant, sanitizedDb.members, deletedMemberIds, {
      reconcileDeletions: true,
    }).catch(() => {});
    syncTenantCollectionToFirebaseServer('board_members', cleanTenant, sanitizedDb.boardMembers || [], deletedBoardMemberIds, {
      reconcileDeletions: true,
    }).catch(() => {});
    syncTenantCollectionToFirebaseServer(
      'contributions',
      cleanTenant,
      sanitizedDb.contributions,
      deletedContributionIds,
      { reconcileDeletions: true }
    ).catch(() => {});
    syncTenantCollectionToFirebaseServer(
      'operations',
      cleanTenant,
      sanitizedDb.operations,
      Array.from(new Set([...reconciled.removedOperationIds, ...deletedOperationIds])),
      { reconcileDeletions: true }
    ).catch(() => {});
    if (Array.isArray(sanitizedDb.subAdmins)) {
      syncTenantCollectionToFirebaseServer('sub_admins', cleanTenant, sanitizedDb.subAdmins, deletedSubAdminIds, {
        reconcileDeletions: true,
      }).catch(() => {});
    }
    saveDocToFirebaseServer('settings', `${cleanTenant}_registration_fields`, {
      tenantId: cleanTenant,
      registrationFields: sanitizedDb.registrationFields,
      _updatedAt: sanitizedDb.updatedAt,
    }).catch(() => {});
    syncTenantBoardAccessToFirebaseServer(cleanTenant, sanitizedDb.members, sanitizedDb.boardMembers || []).catch(() => {});
    const unifiedBalances = computeServerUnifiedBalances(sanitizedDb, cleanTenant);
    syncTenantFinancialBalanceToFirebaseServer(
      cleanTenant,
      unifiedBalances.currentBalance,
      unifiedBalances.operationalBalance
    ).catch(() => {});
    saveDocToFirebaseServer('settings', `${cleanTenant}_records_meta`, {
      tenantId: cleanTenant,
      updatedAt: sanitizedDb.updatedAt,
      _updatedAt: sanitizedDb.updatedAt,
      deletedOperationIds,
      deletedContributionIds,
      deletedMemberIds,
      deletedBoardMemberIds,
      deletedSubAdminIds,
    }).catch(() => {});
  }

  return sanitizedDb;
}

export async function writeTenantRecordsToDiskAndCloud(
  db: TenantRecordsDatabase,
  tenantId?: string | null,
  touchedCollections?: Set<string>,
  explicitRemovedIds?: {
    removedMemberIds?: string[];
    removedBoardMemberIds?: string[];
    removedSubAdminIds?: string[];
    replaceAll?: boolean;
  }
): Promise<TenantRecordsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId || db.tenantId);
  const saved = writeTenantRecordsToDisk(db, cleanTenant, false, false);
  const deletedOperationIds = Array.isArray(saved.deletedOperationIds) ? saved.deletedOperationIds : [];
  const deletedContributionIds = Array.isArray(saved.deletedContributionIds) ? saved.deletedContributionIds : [];
  const removedMemberIds = Array.from(
    new Set([
      ...(Array.isArray(saved.deletedMemberIds) ? saved.deletedMemberIds : []),
      ...(Array.isArray(explicitRemovedIds?.removedMemberIds) ? explicitRemovedIds!.removedMemberIds! : []),
    ].filter(Boolean))
  );
  const removedBoardMemberIds = Array.from(
    new Set([
      ...(Array.isArray(saved.deletedBoardMemberIds) ? saved.deletedBoardMemberIds : []),
      ...(Array.isArray(explicitRemovedIds?.removedBoardMemberIds) ? explicitRemovedIds!.removedBoardMemberIds! : []),
    ].filter(Boolean))
  );
  const removedSubAdminIds = Array.from(
    new Set([
      ...(Array.isArray(saved.deletedSubAdminIds) ? saved.deletedSubAdminIds : []),
      ...(Array.isArray(explicitRemovedIds?.removedSubAdminIds) ? explicitRemovedIds!.removedSubAdminIds! : []),
    ].filter(Boolean))
  );
  const allowFullReconcile = explicitRemovedIds?.replaceAll === true;

  const syncAll = !touchedCollections || touchedCollections.size === 0;
  const collectionTasks: Promise<boolean>[] = [];

  await awaitPendingOffloadBackups();

  if (syncAll || touchedCollections.has('members') || removedMemberIds.length > 0) {
    collectionTasks.push(
      syncTenantCollectionToFirebaseServer('members', cleanTenant, saved.members || [], removedMemberIds, {
        reconcileDeletions: allowFullReconcile,
      })
    );
  }
  if (syncAll || touchedCollections.has('boardMembers') || removedBoardMemberIds.length > 0) {
    collectionTasks.push(
      syncTenantCollectionToFirebaseServer('board_members', cleanTenant, saved.boardMembers || [], removedBoardMemberIds, {
        reconcileDeletions: allowFullReconcile,
      })
    );
  }
  if (syncAll || touchedCollections.has('contributions') || touchedCollections.has('operations')) {
    collectionTasks.push(
      syncTenantCollectionToFirebaseServer(
        'contributions',
        cleanTenant,
        saved.contributions || [],
        deletedContributionIds,
        { reconcileDeletions: true }
      )
    );
    collectionTasks.push(
      syncTenantCollectionToFirebaseServer(
        'operations',
        cleanTenant,
        saved.operations || [],
        deletedOperationIds,
        { reconcileDeletions: true }
      )
    );
    const unifiedBalances = computeServerUnifiedBalances(saved, cleanTenant);
    collectionTasks.push(
      syncTenantFinancialBalanceToFirebaseServer(
        cleanTenant,
        unifiedBalances.currentBalance,
        unifiedBalances.operationalBalance
      )
    );
  }
  if (
    syncAll ||
    touchedCollections.has('members') ||
    touchedCollections.has('boardMembers') ||
    removedMemberIds.length > 0 ||
    removedBoardMemberIds.length > 0
  ) {
    collectionTasks.push(
      syncTenantBoardAccessToFirebaseServer(cleanTenant, saved.members || [], saved.boardMembers || [])
    );
  }
  if ((syncAll || touchedCollections.has('subAdmins') || removedSubAdminIds.length > 0) && Array.isArray(saved.subAdmins)) {
    collectionTasks.push(
      syncTenantCollectionToFirebaseServer('sub_admins', cleanTenant, saved.subAdmins, removedSubAdminIds, {
        reconcileDeletions: true,
      })
    );
  }
  if (syncAll || touchedCollections.has('registrationFields')) {
    collectionTasks.push(
      saveDocToFirebaseServer('settings', `${cleanTenant}_registration_fields`, {
        tenantId: cleanTenant,
        registrationFields: saved.registrationFields,
        _updatedAt: saved.updatedAt,
      })
    );
  }

  const syncResults = await Promise.all(collectionTasks);
  const allCollectionsSynced = syncResults.length === 0 || syncResults.every((ok) => ok === true);

  // Only advance records_meta AFTER all touched collection documents have committed cleanly
  // so reconciliation never sees a newer meta timestamp paired with a partial/failed cloud collection.
  if (allCollectionsSynced) {
    await saveDocToFirebaseServer('settings', `${cleanTenant}_records_meta`, {
      tenantId: cleanTenant,
      updatedAt: saved.updatedAt,
      _updatedAt: saved.updatedAt,
      deletedOperationIds,
      deletedContributionIds,
      deletedMemberIds: removedMemberIds,
      deletedBoardMemberIds: removedBoardMemberIds,
      deletedSubAdminIds: removedSubAdminIds,
    });
  }

  return saved;
}

/**
 * High-efficiency O(1) writer for single financial operation create/update:
 * Persists atomically to disk and writes ONLY the affected operation document,
 * any newly generated/updated linked contribution, and `records_meta` to Cloud Firestore
 * (eliminating O(N) full-collection scans & batch rewrites under concurrent financial load).
 */
export async function writeSingleOperationToDiskAndCloud(
  db: TenantRecordsDatabase,
  tenantId: string,
  operationId: string
): Promise<TenantRecordsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId || db.tenantId);
  const saved = writeTenantRecordsToDisk(db, cleanTenant, false, false);
  const nowIso = saved.updatedAt || new Date().toISOString();

  await awaitPendingOffloadBackups();

  const persistedOp = (saved.operations || []).find((o: any) => o && o.id === operationId);
  const linkedContrib = (saved.contributions || []).find(
    (c: any) => c && (c.financialOperationId === operationId || c.id === `contrib-op-${operationId}`)
  );

  const cloudTasks: Promise<boolean>[] = [];
  if (persistedOp) {
    cloudTasks.push(
      saveSingleTenantDocToFirebaseServer('operations', cleanTenant, persistedOp, nowIso, false)
    );
  }
  if (linkedContrib) {
    cloudTasks.push(
      saveSingleTenantDocToFirebaseServer('contributions', cleanTenant, linkedContrib, nowIso, false)
    );
  }
  const unifiedBalances = computeServerUnifiedBalances(saved, cleanTenant);
  cloudTasks.push(
    syncTenantFinancialBalanceToFirebaseServer(
      cleanTenant,
      unifiedBalances.currentBalance,
      unifiedBalances.operationalBalance
    )
  );

  const results = await Promise.all(cloudTasks);
  if (results.length === 0 || results.every(Boolean)) {
    await saveDocToFirebaseServer('settings', `${cleanTenant}_records_meta`, {
      tenantId: cleanTenant,
      updatedAt: nowIso,
      _updatedAt: nowIso,
      deletedOperationIds: saved.deletedOperationIds || [],
      deletedContributionIds: saved.deletedContributionIds || [],
      deletedMemberIds: saved.deletedMemberIds || [],
      deletedBoardMemberIds: saved.deletedBoardMemberIds || [],
      deletedSubAdminIds: saved.deletedSubAdminIds || [],
    });
  }

  return saved;
}

export async function reconcileTenantRecordsFromCloudFirestore(
  tenantId: string,
  force = false
): Promise<TenantRecordsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localDb = readTenantRecordsFromDisk(cleanTenant);
  const isColdLocal = localDb.updatedAt === COLD_SEED_EPOCH;
  if (isFirestoreReadQuotaCoolingDown()) {
    return localDb;
  }
  const hasUnsyncedLocalMutations =
    hasPendingCloudSyncForCollection('members', cleanTenant) ||
    hasPendingCloudSyncForCollection('board_members', cleanTenant) ||
    hasPendingCloudSyncForCollection('operations', cleanTenant) ||
    hasPendingCloudSyncForCollection('contributions', cleanTenant) ||
    hasPendingCloudSyncForCollection('sub_admins', cleanTenant) ||
    hasPendingCloudSyncForCollection('settings', cleanTenant);
  if (hasUnsyncedLocalMutations && !isColdLocal) {
    return localDb;
  }
  const lastCheck = tenantRecordsCloudReconcileCache.get(cleanTenant) || 0;
  if (!force && !isColdLocal && Date.now() - lastCheck < TENANT_RECORDS_RECONCILE_TTL_MS) {
    return localDb;
  }

  return singleflight(`reconcile:tenant_records:${cleanTenant}`, async () => {
    const freshLocalDb = readTenantRecordsFromDisk(cleanTenant);
    const freshIsCold = freshLocalDb.updatedAt === COLD_SEED_EPOCH;
    if (isFirestoreReadQuotaCoolingDown()) {
      return freshLocalDb;
    }
    const prevCheck = tenantRecordsCloudReconcileCache.get(cleanTenant) || 0;
    if (!force && !freshIsCold && Date.now() - prevCheck < TENANT_RECORDS_RECONCILE_TTL_MS) {
      return freshLocalDb;
    }
    tenantRecordsCloudReconcileCache.set(cleanTenant, Date.now());

    try {
      const [
        cloudMembers,
        cloudBoard,
        cloudOps,
        cloudContribs,
        cloudSubAdmins,
        cloudGlobalFields,
        cloudTenantFields,
        cloudMeta,
      ] = await Promise.all([
        fetchTenantCollectionFromFirebaseServer<any>('members', cleanTenant, { allowTenantVaultAuth: true }),
        fetchTenantCollectionFromFirebaseServer<any>('board_members', cleanTenant),
        fetchTenantCollectionFromFirebaseServer<any>('operations', cleanTenant),
        fetchTenantCollectionFromFirebaseServer<any>('contributions', cleanTenant),
        fetchTenantCollectionFromFirebaseServer<any>('sub_admins', cleanTenant, { allowTenantVaultAuth: true }),
        getDocFromFirebaseServer<any>('settings', 'global_registration_fields'),
        getDocFromFirebaseServer<any>('settings', `${cleanTenant}_registration_fields`),
        getDocFromFirebaseServer<any>('settings', `${cleanTenant}_records_meta`),
      ]);

    const localTs = isColdLocal ? 0 : new Date(localDb.updatedAt || 0).getTime();
    const metaTs = cloudMeta ? new Date(cloudMeta._updatedAt || cloudMeta.updatedAt || 0).getTime() : 0;
    const isMetaNewer = metaTs > localTs;

    let changed = false;
    const nextDb: TenantRecordsDatabase = { ...localDb };
    let newestTs = localTs;

    if (cloudMeta && Array.isArray(cloudMeta.deletedOperationIds)) {
      const mergedDelOps = Array.from(
        new Set([...(nextDb.deletedOperationIds || []), ...cloudMeta.deletedOperationIds])
      );
      if (mergedDelOps.length !== (nextDb.deletedOperationIds || []).length) {
        nextDb.deletedOperationIds = mergedDelOps;
        changed = true;
      }
    }
    if (cloudMeta && Array.isArray(cloudMeta.deletedContributionIds)) {
      const mergedDelContribs = Array.from(
        new Set([...(nextDb.deletedContributionIds || []), ...cloudMeta.deletedContributionIds])
      );
      if (mergedDelContribs.length !== (nextDb.deletedContributionIds || []).length) {
        nextDb.deletedContributionIds = mergedDelContribs;
        changed = true;
      }
    }
    if (cloudMeta && Array.isArray(cloudMeta.deletedMemberIds)) {
      const mergedDelMembers = Array.from(
        new Set([...(nextDb.deletedMemberIds || []), ...cloudMeta.deletedMemberIds])
      );
      if (mergedDelMembers.length !== (nextDb.deletedMemberIds || []).length) {
        nextDb.deletedMemberIds = mergedDelMembers;
        changed = true;
      }
    }
    if (cloudMeta && Array.isArray(cloudMeta.deletedBoardMemberIds)) {
      const mergedDelBoard = Array.from(
        new Set([...(nextDb.deletedBoardMemberIds || []), ...cloudMeta.deletedBoardMemberIds])
      );
      if (mergedDelBoard.length !== (nextDb.deletedBoardMemberIds || []).length) {
        nextDb.deletedBoardMemberIds = mergedDelBoard;
        changed = true;
      }
    }
    if (cloudMeta && Array.isArray(cloudMeta.deletedSubAdminIds)) {
      const mergedDelSubs = Array.from(
        new Set([...(nextDb.deletedSubAdminIds || []), ...cloudMeta.deletedSubAdminIds])
      );
      if (mergedDelSubs.length !== (nextDb.deletedSubAdminIds || []).length) {
        nextDb.deletedSubAdminIds = mergedDelSubs;
        changed = true;
      }
    }

    const deletedMemberSet = new Set(nextDb.deletedMemberIds || []);
    const deletedBoardSet = new Set(nextDb.deletedBoardMemberIds || []);
    const deletedSubAdminSet = new Set(nextDb.deletedSubAdminIds || []);

    const getMaxTs = (arr: any[]) => {
      let max = 0;
      for (const item of arr || []) {
        const ts = new Date(item?._updatedAt || item?.updatedAt || item?.createdAt || 0).getTime();
        if (ts > max) max = ts;
      }
      return max;
    };

    const membersMax = getMaxTs(cloudMembers);
    if (Array.isArray(cloudMembers)) {
      const filteredCloudMembers = sanitizeMembersArray(cloudMembers).filter(
        (m: any) => m && m.id && !deletedMemberSet.has(m.id)
      );
      if (filteredCloudMembers.length > 0 && (isColdLocal || membersMax > localTs || isMetaNewer)) {
        if (isColdLocal || isMetaNewer) {
          const prevLocalById = new Map<string, any>();
          for (const lm of nextDb.members || []) {
            if (lm && lm.id) prevLocalById.set(lm.id, lm);
          }
          nextDb.members = filteredCloudMembers.map((cm: any) => {
            const lm = prevLocalById.get(cm.id);
            if (!lm) return cm;
            return {
              ...cm,
              ...(lm.passwordHash && !cm.passwordHash ? { passwordHash: lm.passwordHash, passwordSalt: lm.passwordSalt || '' } : {}),
              ...(lm.firebaseAuthEmail && !cm.firebaseAuthEmail ? { firebaseAuthEmail: lm.firebaseAuthEmail, firebaseAuthUid: lm.firebaseAuthUid, firebaseAuthVersion: lm.firebaseAuthVersion } : {}),
            };
          });
          if (membersMax > newestTs) newestTs = membersMax;
          changed = true;
        } else if (filteredCloudMembers.length > 0) {
          const localById = new Map<string, any>();
          let removedDeletedLocally = false;
          for (const lm of nextDb.members || []) {
            if (!lm || !lm.id) continue;
            if (deletedMemberSet.has(lm.id)) {
              removedDeletedLocally = true;
              continue;
            }
            localById.set(lm.id, lm);
          }
          const mergedById = new Map<string, any>(localById);
          let membersChanged = removedDeletedLocally;
          const mTs = (m: any) =>
            Math.max(
              new Date(m?._updatedAt || 0).getTime() || 0,
              new Date(m?.updatedAt || 0).getTime() || 0
            );
          for (const cm of filteredCloudMembers) {
            const lm = localById.get(cm.id);
            if (!lm || mTs(cm) > mTs(lm)) {
              mergedById.set(cm.id, lm ? { ...lm, ...cm } : cm);
              membersChanged = true;
            }
          }
          if (membersChanged) {
            nextDb.members = Array.from(mergedById.values());
            if (membersMax > newestTs) newestTs = membersMax;
            changed = true;
          }
        }
      } else if (deletedMemberSet.size > 0 && (nextDb.members || []).some((m: any) => m && deletedMemberSet.has(m.id))) {
        nextDb.members = (nextDb.members || []).filter((m: any) => m && m.id && !deletedMemberSet.has(m.id));
        changed = true;
      }
    }

    const boardMax = getMaxTs(cloudBoard);
    if (Array.isArray(cloudBoard)) {
      const filteredCloudBoard = cloudBoard.filter((b: any) => b && b.id && !deletedBoardSet.has(b.id));
      if ((filteredCloudBoard.length > 0 || isMetaNewer) && (isColdLocal || boardMax > localTs || isMetaNewer)) {
        if (isColdLocal || isMetaNewer) {
          nextDb.boardMembers = filteredCloudBoard;
          if (boardMax > newestTs) newestTs = boardMax;
          changed = true;
        } else if (filteredCloudBoard.length > 0) {
          const bTs = (it: any) =>
            Math.max(
              new Date(it?._updatedAt || 0).getTime() || 0,
              new Date(it?.updatedAt || 0).getTime() || 0,
              new Date(it?.createdAt || 0).getTime() || 0
            );
          const localById = new Map<string, any>();
          let removedDeletedLocally = false;
          for (const lb of nextDb.boardMembers || []) {
            if (!lb || !lb.id) continue;
            if (deletedBoardSet.has(lb.id)) {
              removedDeletedLocally = true;
              continue;
            }
            localById.set(lb.id, lb);
          }
          const mergedById = new Map<string, any>(localById);
          let boardChanged = removedDeletedLocally;
          for (const cb of filteredCloudBoard) {
            const lb = localById.get(cb.id);
            if (!lb || bTs(cb) > bTs(lb)) {
              mergedById.set(cb.id, lb ? { ...lb, ...cb } : cb);
              boardChanged = true;
            }
          }
          if (boardChanged) {
            nextDb.boardMembers = Array.from(mergedById.values());
            if (boardMax > newestTs) newestTs = boardMax;
            changed = true;
          }
        }
      } else if (deletedBoardSet.size > 0 && (nextDb.boardMembers || []).some((b: any) => b && deletedBoardSet.has(b.id))) {
        nextDb.boardMembers = (nextDb.boardMembers || []).filter((b: any) => b && b.id && !deletedBoardSet.has(b.id));
        changed = true;
      }
    }

    const opsMax = getMaxTs(cloudOps);
    if (Array.isArray(cloudOps)) {
      const deletedOpSet = new Set(nextDb.deletedOperationIds || []);
      const filteredCloudOps = cloudOps.filter(
        (op: any) =>
          op &&
          op.id &&
          !deletedOpSet.has(op.id) &&
          !op.isUnpaidContributionDeduction &&
          !String(op.id).startsWith('op-unpaid-deduction-')
      );

      if (isColdLocal && filteredCloudOps.length > 0) {
        nextDb.operations = filteredCloudOps;
        if (opsMax > newestTs) newestTs = opsMax;
        changed = true;
      } else {
        // STRICT APPEND-ONLY NON-DESTRUCTIVE UNION MERGE:
        // Never overwrite or wipe existing operations with a partial/smaller cloud list even when isMetaNewer is true.
        // Only omit operations explicitly tombstoned in deletedOperationIds.
        const oTs = (it: any) =>
          Math.max(
            new Date(it?._updatedAt || 0).getTime() || 0,
            new Date(it?.updatedAt || 0).getTime() || 0,
            new Date(it?.createdAt || 0).getTime() || 0
          );
        const localById = new Map<string, any>();
        let removedDeletedLocally = false;
        for (const lo of nextDb.operations || []) {
          if (!lo || !lo.id) continue;
          if (
            deletedOpSet.has(lo.id) ||
            lo.isUnpaidContributionDeduction ||
            String(lo.id).startsWith('op-unpaid-deduction-')
          ) {
            removedDeletedLocally = true;
            continue;
          }
          localById.set(lo.id, lo);
        }
        const mergedById = new Map<string, any>(localById);
        let opsChanged = removedDeletedLocally;
        for (const co of filteredCloudOps) {
          const lo = localById.get(co.id);
          if (!lo) {
            mergedById.set(co.id, co);
            opsChanged = true;
          } else {
            const cTs = oTs(co);
            const lTs = oTs(lo);
            if (cTs > lTs || (cTs === lTs && isMetaNewer)) {
              mergedById.set(co.id, { ...lo, ...co });
              opsChanged = true;
            }
          }
        }
        if (opsChanged) {
          nextDb.operations = Array.from(mergedById.values());
          if (opsMax > newestTs) newestTs = opsMax;
          changed = true;
        }
      }
    }

    const contribsMax = getMaxTs(cloudContribs);
    if (Array.isArray(cloudContribs)) {
      const deletedContribSet = new Set(nextDb.deletedContributionIds || []);
      const filteredCloudContribs = cloudContribs.filter(
        (cc: any) => cc && cc.id && !deletedContribSet.has(cc.id)
      );
      if (isColdLocal && filteredCloudContribs.length > 0) {
        nextDb.contributions = filteredCloudContribs;
        if (contribsMax > newestTs) newestTs = contribsMax;
        changed = true;
      } else {
        // STRICT NON-DESTRUCTIVE UNION MERGE: never wipe local contributions to [] on isMetaNewer
        const itemTs = (it: any) =>
          Math.max(
            new Date(it?.updatedAt || 0).getTime() || 0,
            new Date(it?._updatedAt || 0).getTime() || 0,
            new Date(it?.createdAt || 0).getTime() || 0
          );
        const localById = new Map<string, any>();
        let removedDeletedLocally = false;
        for (const lc of nextDb.contributions || []) {
          if (!lc || !lc.id) continue;
          if (deletedContribSet.has(lc.id)) {
            removedDeletedLocally = true;
            continue;
          }
          localById.set(lc.id, lc);
        }
        const mergedById = new Map<string, any>(localById);
        let contribsChanged = removedDeletedLocally;
        for (const cc of filteredCloudContribs) {
          const localItem = localById.get(cc.id);
          if (!localItem) {
            mergedById.set(cc.id, cc);
            contribsChanged = true;
          } else {
            const cTs = itemTs(cc);
            const lTs = itemTs(localItem);
            if (cTs > lTs || (cTs === lTs && isMetaNewer && cc.status !== localItem.status)) {
              mergedById.set(cc.id, { ...localItem, ...cc });
              contribsChanged = true;
            }
          }
        }
        if (contribsChanged) {
          nextDb.contributions = Array.from(mergedById.values());
          if (contribsMax > newestTs) newestTs = contribsMax;
          changed = true;
        }
      }
    }

    const subsMax = getMaxTs(cloudSubAdmins);
    if (Array.isArray(cloudSubAdmins)) {
      const filteredSubs = cloudSubAdmins.filter((s: any) => s && s.id && !deletedSubAdminSet.has(s.id));
      if ((filteredSubs.length > 0 || isMetaNewer) && (isColdLocal || subsMax > localTs || isMetaNewer)) {
        const prevSubsById = new Map<string, any>();
        for (const ls of nextDb.subAdmins || []) {
          if (ls && ls.id) prevSubsById.set(ls.id, ls);
        }
        nextDb.subAdmins = filteredSubs.map((cs: any) => {
          const ls = prevSubsById.get(cs.id);
          if (!ls) return cs;
          return {
            ...cs,
            ...(ls.passwordHash && !cs.passwordHash ? { passwordHash: ls.passwordHash, passwordSalt: ls.passwordSalt || '' } : {}),
            ...(ls.firebaseAuthEmail && !cs.firebaseAuthEmail ? { firebaseAuthEmail: ls.firebaseAuthEmail, firebaseAuthUid: ls.firebaseAuthUid, firebaseAuthVersion: ls.firebaseAuthVersion } : {}),
          };
        });
        if (subsMax > newestTs) newestTs = subsMax;
        changed = true;
      } else if (deletedSubAdminSet.size > 0 && (nextDb.subAdmins || []).some((s: any) => s && deletedSubAdminSet.has(s.id))) {
        nextDb.subAdmins = (nextDb.subAdmins || []).filter((s: any) => s && s.id && !deletedSubAdminSet.has(s.id));
        changed = true;
      }
    }

    const tenantFieldsTs = cloudTenantFields ? new Date(cloudTenantFields._updatedAt || 0).getTime() : 0;
    const globalFieldsTs = cloudGlobalFields ? new Date(cloudGlobalFields._updatedAt || 0).getTime() : 0;
    if (
      cloudTenantFields &&
      Array.isArray(cloudTenantFields.registrationFields) &&
      cloudTenantFields.registrationFields.length > 0 &&
      (isColdLocal || tenantFieldsTs > localTs) &&
      tenantFieldsTs >= globalFieldsTs
    ) {
      nextDb.registrationFields = ensureMandatoryRegistrationPasswordFields(cloudTenantFields.registrationFields);
      if (tenantFieldsTs > newestTs) newestTs = tenantFieldsTs;
      changed = true;
    } else if (
      cloudGlobalFields &&
      Array.isArray(cloudGlobalFields.registrationFields) &&
      cloudGlobalFields.registrationFields.length > 0 &&
      (isColdLocal || globalFieldsTs > localTs)
    ) {
      nextDb.registrationFields = ensureMandatoryRegistrationPasswordFields(cloudGlobalFields.registrationFields);
      writeGlobalRegistrationFieldsToDisk(nextDb.registrationFields, false);
      if (globalFieldsTs > newestTs) newestTs = globalFieldsTs;
      changed = true;
    }

    if (metaTs > newestTs) newestTs = metaTs;

      if (changed) {
        nextDb.updatedAt = newestTs > 0 ? new Date(newestTs).toISOString() : new Date().toISOString();
        bumpTenantProjectionVersion(cleanTenant);
        return writeTenantRecordsToDisk(nextDb, cleanTenant, false, true);
      }
    } catch {}

    return freshLocalDb;
  });
}

export function propagateRegistrationFieldsToAllTenantsOnDisk(fields: any[]): any[] {
  ensureStorageDirectories();
  const normalized = writeGlobalRegistrationFieldsToDisk(fields, true);

  const tenantIds = new Set<string>(['tenant_nour']);

  try {
    const tenantsDbFile = path.join(DATA_DIR, 'tenants_database.json');
    if (fs.existsSync(tenantsDbFile)) {
      const parsedTenants = readJsonFileSync<any>(tenantsDbFile, () => null);
      const list = Array.isArray(parsedTenants?.tenants)
        ? parsedTenants.tenants
        : Array.isArray(parsedTenants)
        ? parsedTenants
        : [];
      for (const t of list) {
        if (t && t.id) {
          tenantIds.add(normalizeTenantId(t.id));
        }
      }
    }
  } catch {}

  try {
    if (fs.existsSync(DATA_DIR)) {
      const files = fs.readdirSync(DATA_DIR);
      for (const file of files) {
        if (file.startsWith('tenant_records_database_') && file.endsWith('.json')) {
          const extracted = file
            .replace(/^tenant_records_database_/, '')
            .replace(/\.json$/, '');
          if (extracted) {
            tenantIds.add(normalizeTenantId(extracted));
          }
        }
      }
    }
  } catch {}

  for (const tId of tenantIds) {
    try {
      const existing = readTenantRecordsFromDisk(tId);
      existing.registrationFields = normalized;
      writeTenantRecordsToDisk(existing, tId, true);
    } catch (err) {
      console.warn(`[tenantRecordsApiHandler] Warning propagating registrationFields to ${tId}:`, err);
    }
  }

  return normalized;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, data);
  return true;
}

export async function handleTenantRecordsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = (req.url || '').split('?')[0].replace(/\/$/, '') || '/';
  if (!url.startsWith('/api/tenant-records')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  } catch {
    parsedUrl = new URL('http://localhost' + (req.url || ''));
  }

  const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const queryTenant = parsedUrl.searchParams.get('tenantId')?.trim();
  const tenantId = normalizeTenantId(headerTenant || queryTenant);
  const method = req.method?.toUpperCase();

  try {
    const forceCloud = parsedUrl.searchParams.get('force') === 'true';

    // 1. GET /api/tenant-records -> Fetch all persistent records for the tenant (reconciled with Cloud Firestore)
    if (method === 'GET' && url === '/api/tenant-records') {
      const preDiskDb = readTenantRecordsFromDisk(tenantId);
      const preAccess = resolveTenantRecordsAccess(req, tenantId, preDiskDb);
      const isVerifiedSameTenantMember =
        preAccess.caller?.role === 'member' &&
        normalizeTenantId(preAccess.caller.tenantId) === tenantId;
      if (preAccess.role === 'master_super_admin' || preAccess.canPropagateGlobally) {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      if (preAccess.isAdmin || isVerifiedSameTenantMember) {
        authorizeTenantCloudContextForCurrentRequest(tenantId);
      }
      const needsMemberHydration =
        isVerifiedSameTenantMember &&
        (!Array.isArray(preDiskDb.members) ||
          !preDiskDb.members.some((m: any) => m && m.id === preAccess.caller?.subjectId) ||
          !Array.isArray(preDiskDb.boardMembers));
      const effectiveForce =
        needsMemberHydration ||
        shouldAllowForceReconcile(
          `tenant_records:${tenantId}`,
          forceCloud,
          preAccess.isAdmin,
          15_000
        );
      const db = await reconcileTenantRecordsFromCloudFirestore(tenantId, effectiveForce);
      const access = resolveTenantRecordsAccess(req, tenantId, db);
      const safeDb = sanitizeRecordsForCaller(db, access);
      const globalRegistrationFields = readGlobalRegistrationFieldsFromDisk();
      const pendingContributionIds = getPendingCloudSyncIdsForCollection('contributions', tenantId);
      const pendingOperationIds = getPendingCloudSyncIdsForCollection('operations', tenantId);
      return sendJson(res, 200, {
        success: true,
        tenantId,
        records: safeDb,
        accessCapabilities: {
          isBoardMember: access.isBoardMember,
          canViewFinancialBalance: access.canViewFinancialBalance,
        },
        pendingCloudSync: {
          contributions: pendingContributionIds,
          operations: pendingOperationIds,
        },
        globalRegistrationFields,
        updatedAt: db.updatedAt,
      }, req);
    }

    // 1.5 PATCH or POST /api/tenant-records/contributions/:id/status -> Atomic persistent status update for a single contribution
    const contribStatusMatch = url.match(/^\/api\/tenant-records\/contributions\/([^/]+)\/status$/);
    if (contribStatusMatch && (method === 'PATCH' || method === 'POST' || method === 'PUT')) {
      const contribId = decodeURIComponent(contribStatusMatch[1]).trim();
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body?.tenantId || tenantId);

      // Verified Bearer Token Admin Authorization & Tenant Isolation Check
      const authDb = await reconcileTenantRecordsFromCloudFirestore(targetTenant, false);
      const access = resolveTenantRecordsAccess(req, targetTenant, authDb);
      if (!access.authenticated) {
        return sendJson(res, 401, {
          success: false,
          error: 'غير مصرح بالوصول: يلزم تسجيل الدخول كمسؤول.',
        }, req);
      }
      if (!access.isAdmin || (access.caller?.role === 'sub_admin' && !hasTenantSectionPermission(access.caller, 'contributions', 'canEdit'))) {
        return sendJson(res, 403, {
          success: false,
          error: 'Access Denied (403 Forbidden): غير مصرح لك بتعديل حالة المساهمات والانخراطات.',
        }, req);
      }
      if (access.role === 'master_super_admin' || access.canPropagateGlobally) {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      authorizeTenantCloudContextForCurrentRequest(targetTenant);

      const validStatuses = new Set(['completed', 'pending', 'approved', 'unpaid', 'rejected']);
      const nextStatus = String(body?.status || '').trim();
      if (!validStatuses.has(nextStatus)) {
        return sendJson(res, 400, {
          success: false,
          error: 'قيمة الحالة غير صالحة.',
        }, req);
      }

      let current = await reconcileTenantRecordsFromCloudFirestore(targetTenant, false);
      const findTargetIdx = (list: any[]) =>
        (list || []).findIndex(
          (c: any) =>
            c &&
            (c.id === contribId ||
              c.id === `contrib-don-${contribId}` ||
              c.financialOperationId === `op-camp-${contribId}`)
        );
      let targetIdx = findTargetIdx(current.contributions);
      if (targetIdx === -1) {
        current = await reconcileTenantRecordsFromCloudFirestore(targetTenant, true);
        targetIdx = findTargetIdx(current.contributions);
      }

      if (targetIdx === -1) {
        return sendJson(res, 404, {
          success: false,
          error: 'تعذر العثور على سجل المساهمة المطلوب في قاعدة البيانات.',
        }, req);
      }

      const existingContrib = current.contributions[targetIdx];
      const resolvedContribId = String(existingContrib.id || contribId);
      const isUnpaid = (st?: string | null) => st === 'approved' || st === 'unpaid';
      const existingPaymentStatus = String(existingContrib.paymentStatus || '').trim().toLowerCase();
      const wasUnpaid =
        existingContrib.status !== 'rejected' &&
        (isUnpaid(existingContrib.status) ||
          existingContrib.isNegative === true ||
          existingContrib.amountSign === '-' ||
          existingPaymentStatus === 'unpaid' ||
          existingPaymentStatus === 'not_paid');
      const isNowUnpaid = isUnpaid(nextStatus);
      const isNowNegative = isNowUnpaid || nextStatus === 'rejected';
      const nextAmountSign: '+' | '-' = isNowNegative ? '-' : '+';
      const nextPaymentStatus = isNowUnpaid
        ? 'unpaid'
        : nextStatus === 'completed'
        ? 'paid'
        : nextStatus === 'rejected'
        ? 'rejected'
        : 'pending';
      const nextIsPaid = nextStatus === 'completed' && !isNowNegative;
      // Server-authoritative strictly monotonic timestamp (defeats browser clock skew rollback)
      const linkedOpBeforeSave = existingContrib.financialOperationId
        ? (current.operations || []).find((op: any) => op && op.id === existingContrib.financialOperationId)
        : null;
      const nowIso = computeMonotonicServerTimestampIso(
        existingContrib.updatedAt,
        existingContrib._updatedAt,
        linkedOpBeforeSave?.updatedAt,
        linkedOpBeforeSave?._updatedAt,
        current.updatedAt
      );

      const updatedContrib = {
        ...existingContrib,
        status: nextStatus,
        isNegative: isNowNegative,
        amountSign: nextAmountSign,
        paymentStatus: nextPaymentStatus,
        isPaid: nextIsPaid,
        updatedAt: nowIso,
        _updatedAt: nowIso,
        tenantId: targetTenant,
        associationId: targetTenant,
      };

      const updatedSiblingContribs: any[] = [];
      const nextContributions = current.contributions.map((c: any, idx: number) => {
        if (idx === targetIdx) {
          return updatedContrib;
        }
        // Keep synthetic/original duplicate membership_fee pairs for the exact same member/amount/date coherent
        if (
          c &&
          existingContrib.category === 'membership_fee' &&
          c.category === 'membership_fee' &&
          existingContrib.memberId &&
          c.memberId === existingContrib.memberId &&
          Math.abs(Number(c.amount) - Number(existingContrib.amount)) < 0.01 &&
          c.date &&
          c.date === existingContrib.date &&
          (c.id === `contrib-fee-${existingContrib.memberId}` ||
            existingContrib.id === `contrib-fee-${existingContrib.memberId}`)
        ) {
          const updatedSibling = {
            ...c,
            status: nextStatus,
            isNegative: isNowNegative,
            amountSign: nextAmountSign,
            paymentStatus: nextPaymentStatus,
            isPaid: nextIsPaid,
            updatedAt: nowIso,
            _updatedAt: nowIso,
          };
          updatedSiblingContribs.push(updatedSibling);
          return updatedSibling;
        }
        return c;
      });
      current.contributions = nextContributions;

      // Also stamp linked FinancialOperation with the exact same monotonic timestamp before disk save
      const targetLinkedOpId = updatedContrib.financialOperationId;
      if (targetLinkedOpId && targetLinkedOpId !== 'op-inc-1' && targetLinkedOpId !== 'op-inc-2') {
        const expectedOpState = isNowUnpaid ? 'unpaid' : nextStatus;
        const expectedOpIsPaid = expectedOpState === 'completed';
        const expectedOpPayStatus = expectedOpState === 'completed' ? 'paid' : expectedOpState;
        current.operations = (current.operations || []).map((op: any) =>
          op && op.id === targetLinkedOpId && op.type === 'income'
            ? {
                ...op,
                status: expectedOpState,
                isPaid: expectedOpIsPaid,
                paymentStatus: expectedOpPayStatus,
                updatedAt: nowIso,
                _updatedAt: nowIso,
              }
            : op
        );
      }

      current.updatedAt = nowIso;

      // Save atomically to disk with the exact same monotonic timestamp (preserveTimestamp = true)
      const saved = writeTenantRecordsToDisk(current, targetTenant, false, true);
      const savedContrib =
        saved.contributions.find((c: any) => c && c.id === resolvedContribId) || updatedContrib;

      // Persist modified contribution doc(s) + linked operation FIRST, then verify cloud write success
      const primaryContribTask = saveSingleTenantDocToFirebaseServer(
        'contributions',
        targetTenant,
        savedContrib,
        nowIso,
        false
      );
      const siblingContribTasks = updatedSiblingContribs.map((sib) => {
        const savedSib = saved.contributions.find((c: any) => c && c.id === sib.id) || sib;
        return saveSingleTenantDocToFirebaseServer('contributions', targetTenant, savedSib, nowIso, false);
      });

      const linkedOpId = savedContrib.financialOperationId;
      const linkedOp =
        linkedOpId && linkedOpId !== 'op-inc-1' && linkedOpId !== 'op-inc-2'
          ? saved.operations.find((op: any) => op && op.id === linkedOpId) || null
          : null;
      const linkedOpTask = linkedOp
        ? saveSingleTenantDocToFirebaseServer('operations', targetTenant, linkedOp, nowIso, false)
        : Promise.resolve(true);

      const auxCloudTasks: Promise<any>[] = [];

      // Sync linked CampaignContribution & campaign totals when toggling a campaign donation status
      const ccIdCandidate = String(resolvedContribId).startsWith('contrib-don-')
        ? String(resolvedContribId).replace(/^contrib-don-/, '')
        : String(savedContrib.financialOperationId || '').startsWith('op-camp-')
        ? String(savedContrib.financialOperationId).replace(/^op-camp-/, '')
        : '';
      if (ccIdCandidate) {
        try {
          const campFile =
            targetTenant === 'tenant_nour'
              ? path.join(DATA_DIR, 'campaigns_database.json')
              : path.join(DATA_DIR, `campaigns_database_${targetTenant}.json`);
          if (fs.existsSync(campFile)) {
            const campDb = readJsonFileSync<any>(campFile, null);
            if (campDb && Array.isArray(campDb.contributions)) {
              let campChanged = false;
              campDb.contributions = campDb.contributions.map((cc: any) => {
                if (!cc || cc.id !== ccIdCandidate) return cc;
                campChanged = true;
                return {
                  ...cc,
                  status: nextStatus,
                  isNegative: isNowNegative,
                  amountSign: nextAmountSign,
                  paymentStatus: nextPaymentStatus,
                  isPaid: nextIsPaid,
                  updatedAt: nowIso,
                };
              });
              if (campChanged) {
                if (Array.isArray(campDb.campaigns)) {
                  campDb.campaigns = campDb.campaigns.map((camp: any) => {
                    const campPaid = campDb.contributions.filter(
                      (c: any) => c && c.campaignId === camp.id && isPaidCompletedContribution(c)
                    );
                    const collected = campPaid.reduce((s: number, c: any) => s + (Number(c.amount) || 0), 0);
                    const targetAmt = Number(camp.targetAmount) || 0;
                    const progress = targetAmt > 0 ? Math.round((collected / targetAmt) * 1000) / 10 : 0;
                    return { ...camp, collectedAmount: collected, progressPercentage: progress };
                  });
                }
                campDb.lastUpdated = nowIso;
                writeJsonFileAtomicSync(campFile, campDb, `campaigns_${targetTenant}`);
                auxCloudTasks.push(
                  syncTenantCollectionToFirebaseServer('campaign_contributions', targetTenant, campDb.contributions).catch(() => false),
                  syncTenantCollectionToFirebaseServer('campaigns', targetTenant, campDb.campaigns || [], campDb.deletedCampaignIds || []).catch(() => false)
                );
              }
            }
          }
        } catch {}
      }

      // Delete any legacy synthetic offset doc cleanly
      const deductionOpId = `op-unpaid-deduction-${resolvedContribId}`;
      const docId = `${targetTenant}_${deductionOpId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      auxCloudTasks.push(deleteDocFromFirebaseServer('operations', docId).catch(() => false));
      const patchUnifiedBalances = computeServerUnifiedBalances(saved, targetTenant);
      auxCloudTasks.push(
        syncTenantFinancialBalanceToFirebaseServer(
          targetTenant,
          patchUnifiedBalances.currentBalance,
          patchUnifiedBalances.operationalBalance
        ).catch(() => false)
      );

      const [contribCloudOk, opCloudOk, siblingResults] = await Promise.all([
        primaryContribTask,
        linkedOpTask,
        Promise.all(siblingContribTasks),
        Promise.all(auxCloudTasks),
      ]);

      const allPrimaryCloudSynced =
        Boolean(contribCloudOk) &&
        Boolean(opCloudOk) &&
        siblingResults.every(Boolean);

      // Advance records_meta ONLY after primary contribution & linked operation succeeded in Cloud Firestore
      if (allPrimaryCloudSynced) {
        await saveDocToFirebaseServer('settings', `${targetTenant}_records_meta`, {
          tenantId: targetTenant,
          updatedAt: nowIso,
          _updatedAt: nowIso,
          deletedOperationIds: saved.deletedOperationIds || [],
          deletedContributionIds: saved.deletedContributionIds || [],
          deletedMemberIds: saved.deletedMemberIds || [],
          deletedBoardMemberIds: saved.deletedBoardMemberIds || [],
          deletedSubAdminIds: saved.deletedSubAdminIds || [],
        }).catch(() => false);
      }

      return sendJson(res, 200, {
        success: true,
        cloudSynced: allPrimaryCloudSynced,
        pendingCloudSync: !allPrimaryCloudSynced,
        tenantId: targetTenant,
        accessCapabilities: {
          isBoardMember: access.isBoardMember,
          canViewFinancialBalance: access.canViewFinancialBalance,
        },
        contribution: stripCredentialFieldsFromObj(savedContrib),
        linkedOperation: linkedOp ? stripCredentialFieldsFromObj(linkedOp) : undefined,
        contributions: saved.contributions,
        operations: saved.operations,
        updatedAt: nowIso,
        message: 'تم تحديث وحفظ حالة المساهمة بشكل دائم في قاعدة البيانات بنجاح.',
      }, req);
    }

    // 1.6 DELETE /api/tenant-records/contributions/:id -> Strictly forbidden for all association admins
    if (
      method === 'DELETE' &&
      (url === '/api/tenant-records/contributions' || url.startsWith('/api/tenant-records/contributions/'))
    ) {
      const preDiskDb = readTenantRecordsFromDisk(tenantId);
      const delAccess = resolveTenantRecordsAccess(req, tenantId, preDiskDb);
      if (!delAccess.isAdmin) {
        return sendJson(res, 401, {
          success: false,
          error: 'غير مصرح بالوصول.',
        }, req);
      }
      if (delAccess.role !== 'master_super_admin') {
        return sendJson(res, 403, {
          success: false,
          errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
          error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
        }, req);
      }
      return sendJson(res, 405, {
        success: false,
        error: 'Method not allowed.',
      }, req);
    }

    // 2. POST or PUT /api/tenant-records -> Save/Update one or more collections for the tenant
    if ((method === 'POST' || method === 'PUT') && url === '/api/tenant-records') {
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const preDiskDb = readTenantRecordsFromDisk(targetTenant);
      const preAccess = resolveTenantRecordsAccess(req, targetTenant, preDiskDb);
      if (preAccess.role === 'master_super_admin' || preAccess.canPropagateGlobally) {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      if (preAccess.isAdmin) {
        authorizeTenantCloudContextForCurrentRequest(targetTenant);
      }
      const current = await reconcileTenantRecordsFromCloudFirestore(targetTenant, false);

      // Authoritative Verified Token Role & Authorization Check (never trust spoofable headers alone)
      const access = resolveTenantRecordsAccess(req, targetTenant, current);
      if (access.role === 'master_super_admin' || access.canPropagateGlobally) {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      if (access.isAdmin) {
        authorizeTenantCloudContextForCurrentRequest(targetTenant);
      }
      const hasValidAdminSession = access.isAdmin;
      const canPropagateGlobally = access.canPropagateGlobally;
      const verifiedMemberId = access.isActiveMember ? access.subjectId : '';

      if (!hasValidAdminSession) {
        if (!enforceRateLimit(req, res, 'tenant_records_public_write', 30, 15 * 60 * 1000)) {
          return true;
        }
      }

      if (body.propagateToAllTenants === true && !canPropagateGlobally) {
        return sendJson(res, 403, {
          success: false,
          error: 'Access Denied (403 Forbidden): تعديل إعدادات هذا القسم وتعميمه على جميع الجمعيات حصري للمدير العام للمنصة فقط.',
        }, req);
      }

      const isRestrictedNonAdminCaller = !hasValidAdminSession;
      const strictAdminOnlyCollections: Array<keyof TenantRecordsDatabase> = [
        'boardMembers',
        'registrationFields',
        'subAdmins',
        'adCampaigns',
      ];
      const allProtectedNonAdminCollections: Array<keyof TenantRecordsDatabase> = [
        'boardMembers',
        'registrationFields',
        'subAdmins',
        'adCampaigns',
        'operations',
        'auditLogs',
      ];

      const validCollections: Array<keyof TenantRecordsDatabase> = [
        'members',
        'boardMembers',
        'contributions',
        'operations',
        'registrationFields',
        'auditLogs',
        'subAdmins',
        'adCampaigns',
      ];

      const COLLECTION_TO_SECTION: Partial<Record<keyof TenantRecordsDatabase, AdminSectionKey>> = {
        members: 'members',
        boardMembers: 'boardMembers',
        contributions: 'contributions',
        operations: 'operations',
        registrationFields: 'fields',
        subAdmins: 'subAdmins',
        adCampaigns: 'createAd',
      };

      let refreshedAuthToken: string | undefined;
      let rejectedError: { status: number; error: string } | null = null;
      const pendingMemberFirebaseEnrollments: Array<{
        memberId: string;
        newPassword: string;
        currentPassword?: string;
        displayName?: string;
        knownAuthEmail?: string;
        knownAuthVersion?: number;
      }> = [];

      // Track explicit deletion IDs ONLY when caller is a verified admin
      const incomingDeletedOpIds: string[] = hasValidAdminSession
        ? [
            ...(Array.isArray(body.removedOperationIds) ? body.removedOperationIds : []),
            ...(Array.isArray(body.deletedOperationIds) ? body.deletedOperationIds : []),
          ].filter((id) => Boolean(id) && !String(id).startsWith('op-unpaid-deduction-'))
        : [];

      const rawRequestedDeletedContribIds: string[] = [
        ...(Array.isArray(body.removedContributionIds) ? body.removedContributionIds : []),
        ...(Array.isArray(body.deletedContributionIds) ? body.deletedContributionIds : []),
      ].filter(Boolean);

      // Strictly forbid association admins (primary & secondary) from deleting any contributions or membership fees
      if (rawRequestedDeletedContribIds.length > 0 && access.role !== 'master_super_admin') {
        return sendJson(res, 403, {
          success: false,
          errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
          error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
        }, req);
      }

      const incomingDeletedContribIds: string[] =
        access.role === 'master_super_admin' ? rawRequestedDeletedContribIds : [];

      const incomingDeletedMemberIds: string[] = hasValidAdminSession
        ? [
            ...(Array.isArray(body.removedMemberIds) ? body.removedMemberIds : []),
            ...(Array.isArray(body.deletedMemberIds) ? body.deletedMemberIds : []),
          ].filter(Boolean)
        : [];

      const incomingDeletedBoardMemberIds: string[] = hasValidAdminSession
        ? [
            ...(Array.isArray(body.removedBoardMemberIds) ? body.removedBoardMemberIds : []),
            ...(Array.isArray(body.deletedBoardMemberIds) ? body.deletedBoardMemberIds : []),
          ].filter(Boolean)
        : [];

      const incomingDeletedSubAdminIds: string[] = hasValidAdminSession
        ? [
            ...(Array.isArray(body.removedSubAdminIds) ? body.removedSubAdminIds : []),
            ...(Array.isArray(body.deletedSubAdminIds) ? body.deletedSubAdminIds : []),
          ].filter(Boolean)
        : [];

      // Collect media URLs from any items being permanently deleted so we clean up Firebase Storage & media_files too
      const mediaUrlsFromDeletedRecords: string[] = [];
      const collectRecordMedia = (rec: any) => {
        if (!rec || typeof rec !== 'object') return;
        for (const k of ['photoUrl', 'avatar', 'avatarUrl', 'proofImageUrl', 'receiptUrl', 'receiptImageUrl', 'proofDocumentUrl']) {
          if (typeof rec[k] === 'string' && rec[k].trim()) mediaUrlsFromDeletedRecords.push(rec[k].trim());
        }
        if (Array.isArray(rec.proofUrls)) {
          for (const u of rec.proofUrls) if (typeof u === 'string' && u.trim()) mediaUrlsFromDeletedRecords.push(u.trim());
        }
      };
      if (incomingDeletedOpIds.length > 0) {
        const s = new Set(incomingDeletedOpIds);
        for (const op of current.operations || []) if (op && s.has(op.id)) collectRecordMedia(op);
      }
      if (incomingDeletedContribIds.length > 0) {
        const s = new Set(incomingDeletedContribIds);
        for (const c of current.contributions || []) if (c && s.has(c.id)) collectRecordMedia(c);
      }
      if (incomingDeletedMemberIds.length > 0) {
        const s = new Set(incomingDeletedMemberIds);
        for (const m of current.members || []) if (m && s.has(m.id)) collectRecordMedia(m);
      }
      if (incomingDeletedBoardMemberIds.length > 0) {
        const s = new Set(incomingDeletedBoardMemberIds);
        for (const b of current.boardMembers || []) if (b && s.has(b.id)) collectRecordMedia(b);
      }

      const mergedDeletedOpIds = Array.from(
        new Set([
          ...(current.deletedOperationIds || []).filter((id) => Boolean(id) && !String(id).startsWith('op-unpaid-deduction-')),
          ...incomingDeletedOpIds,
        ])
      );
      const mergedDeletedContribIds = Array.from(
        new Set([...(current.deletedContributionIds || []), ...incomingDeletedContribIds])
      );
      const mergedDeletedMemberIds = Array.from(
        new Set([...(current.deletedMemberIds || []), ...incomingDeletedMemberIds])
      );
      const mergedDeletedBoardMemberIds = Array.from(
        new Set([...(current.deletedBoardMemberIds || []), ...incomingDeletedBoardMemberIds])
      );
      const mergedDeletedSubAdminIds = Array.from(
        new Set([...(current.deletedSubAdminIds || []), ...incomingDeletedSubAdminIds])
      );
      current.deletedOperationIds = mergedDeletedOpIds;
      current.deletedContributionIds = mergedDeletedContribIds;
      current.deletedMemberIds = mergedDeletedMemberIds;
      current.deletedBoardMemberIds = mergedDeletedBoardMemberIds;
      current.deletedSubAdminIds = mergedDeletedSubAdminIds;

      const deletedOpSet = new Set(mergedDeletedOpIds);
      const deletedContribSet = new Set(mergedDeletedContribIds);
      const deletedMemberSet = new Set(mergedDeletedMemberIds);
      const deletedBoardMemberSet = new Set(mergedDeletedBoardMemberIds);
      const deletedSubAdminSet = new Set(mergedDeletedSubAdminIds);

      const applyCollectionUpdateSafely = (col: keyof TenantRecordsDatabase, incomingData: any[]) => {
        if (!Array.isArray(incomingData) || rejectedError) return;

        // Block non-admin sessions from modifying protected admin-only collections
        if (isRestrictedNonAdminCaller && allProtectedNonAdminCollections.includes(col)) {
          return;
        }

        // Enforce sub_admin section-level permission
        if (access.caller?.role === 'sub_admin') {
          const secKey = COLLECTION_TO_SECTION[col];
          if (secKey) {
            const hasPerm =
              hasTenantSectionPermission(access.caller, secKey, 'canEdit') ||
              hasTenantSectionPermission(access.caller, secKey, 'canAdd');
            if (!hasPerm) {
              rejectedError = {
                status: 403,
                error: 'Access Denied (403 Forbidden): حسابك الثانوي لا يملك صلاحية تعديل هذا القسم.',
              };
              return;
            }
          }
        }

        // If caller is not a verified admin, protect existing records from deletion or unauthorized tampering
        if (isRestrictedNonAdminCaller) {
          if (col === 'members') {
            const existingMap = new Map<string, any>();
            const existingUsernames = new Set<string>();
            for (const m of current.members || []) {
              if (m && m.id) existingMap.set(m.id, m);
              if (m && m.username) existingUsernames.add(normalizeLoginUsername(m.username));
            }
            for (const inc of incomingData) {
              if (!inc || !inc.id) continue;
              if (!existingMap.has(inc.id)) {
                // Public self-registration of a NEW member ONLY (server scrypt + Firebase Auth enrollment; financial contributions remain strictly pending)
                const cleanName = String(inc.fullName || '').trim();
                const cleanUsername = String(inc.username || '').trim();
                const normUser = normalizeLoginUsername(cleanUsername);
                if (!cleanName || !normUser || existingUsernames.has(normUser)) {
                  continue;
                }
                existingUsernames.add(normUser);

                const newRegItem: Record<string, any> = { ...inc };
                const rawPw =
                  typeof newRegItem.password === 'string' && newRegItem.password.trim()
                    ? newRegItem.password.trim()
                    : typeof newRegItem.plainPassword === 'string' && newRegItem.plainPassword.trim()
                    ? newRegItem.plainPassword.trim()
                    : '';
                delete newRegItem.password;
                delete newRegItem.confirmPassword;
                delete newRegItem.plainPassword;
                if (rawPw.length >= 4) {
                  const hashed = hashPasswordScrypt(rawPw);
                  newRegItem.passwordHash = hashed.hash;
                  newRegItem.passwordSalt = hashed.salt;
                  pendingMemberFirebaseEnrollments.push({
                    memberId: String(inc.id),
                    newPassword: rawPw,
                    displayName: cleanName,
                  });
                }
                existingMap.set(inc.id, {
                  ...newRegItem,
                  id: String(inc.id),
                  fullName: cleanName,
                  username: cleanUsername,
                  status: newRegItem.status === 'pending' ? 'pending' : 'active',
                  tenantId: targetTenant,
                  associationId: targetTenant,
                  updatedAt: new Date().toISOString(),
                });
              } else if (verifiedMemberId && inc.id === verifiedMemberId) {
                // Strict Member Self-Edit Whitelist: ONLY permitted personal fields may be modified by the verified member themselves
                const prev = existingMap.get(inc.id);
                const safePersonalFields = pickMemberSelfEditableFields(inc);
                const updatedMember: Record<string, any> = {
                  ...prev,
                  ...safePersonalFields,
                  id: prev.id,
                  username: prev.username,
                  memberCode: prev.memberCode,
                  status: prev.status,
                  joinDate: prev.joinDate,
                  tenantId: prev.tenantId || targetTenant,
                  associationId: prev.associationId || targetTenant,
                  updatedAt: new Date().toISOString(),
                };

                const requestedNewPass =
                  typeof inc.newPassword === 'string' && inc.newPassword.trim()
                    ? inc.newPassword.trim()
                    : typeof inc.password === 'string' && inc.password.trim()
                    ? inc.password.trim()
                    : '';

                if (requestedNewPass) {
                  const providedCurrentPass = String(
                    inc.currentPassword || body?.currentPassword || ''
                  ).trim();
                  if (!providedCurrentPass) {
                    rejectedError = {
                      status: 403,
                      error: 'يلزم إدخال كلمة المرور الحالية للتحقق قبل تغيير كلمة المرور.',
                    };
                    return;
                  }
                  const verifiedOld = verifyPasswordHashServer(
                    providedCurrentPass,
                    prev.passwordHash,
                    prev.passwordSalt
                  );
                  if (!verifiedOld.valid) {
                    rejectedError = {
                      status: 403,
                      error: 'كلمة المرور الحالية غير صحيحة.',
                    };
                    return;
                  }
                  if (requestedNewPass.length < 4) {
                    rejectedError = {
                      status: 400,
                      error: 'يجب أن تتكون كلمة المرور الجديدة من 4 أحرف على الأقل.',
                    };
                    return;
                  }
                  const hashed = hashPasswordScrypt(requestedNewPass);
                  const nowIso = new Date().toISOString();
                  updatedMember.passwordHash = hashed.hash;
                  updatedMember.passwordSalt = hashed.salt;
                  updatedMember.credentialsUpdatedAt = nowIso;
                  pendingMemberFirebaseEnrollments.push({
                    memberId: prev.id,
                    newPassword: requestedNewPass,
                    currentPassword: providedCurrentPass,
                    displayName: updatedMember.fullName || prev.fullName,
                    knownAuthEmail: prev.firebaseAuthEmail,
                    knownAuthVersion: Number(prev.firebaseAuthVersion) || undefined,
                  });
                  refreshedAuthToken = signAuthSessionToken({
                    role: 'member',
                    tenantId: targetTenant,
                    subjectId: prev.id,
                    loginOrigin: 'association_member',
                  });
                }

                existingMap.set(inc.id, updatedMember);
              }
            }
            current.members = Array.from(existingMap.values());
            return;
          }

          if (col === 'contributions') {
            const existingList = Array.isArray(current.contributions) ? current.contributions : [];
            const existingIds = new Set(existingList.map((item: any) => item?.id).filter(Boolean));
            const newItems = incomingData
              .filter((item: any) => {
                if (!item || !item.id || existingIds.has(item.id)) return false;
                const amt = Number(item.amount);
                return Number.isFinite(amt) && amt > 0;
              })
              .map((item: any) => {
                const safeItem: Record<string, any> = { ...item };
                delete safeItem.reviewedAt;
                delete safeItem.reviewedBy;
                delete safeItem.unpaidDeductionOperationId;
                return {
                  ...safeItem,
                  amount: Number(item.amount),
                  status: 'pending',
                  isPaid: false,
                  paymentStatus: 'pending',
                  isNegative: false,
                  amountSign: '+',
                  tenantId: targetTenant,
                  associationId: targetTenant,
                  ...(verifiedMemberId && !safeItem.memberId ? { memberId: verifiedMemberId } : {}),
                };
              });
            current.contributions = [...newItems, ...existingList];
            return;
          }
          return;
        }

        // CRITICAL FIX FOR PERMANENT PERSISTENCE OF MEMBERS, BOARD MEMBERS, FINANCIAL OPERATIONS, CONTRIBUTIONS & SUB-ADMINS:
        // Never allow a stale or partial client array to accidentally wipe out existing members, board members, financial records or sub-admins on disk!
        // Financial operations and contributions are STRICTLY append-only / ID-preserving even if replaceAll is passed — items are ONLY removed via explicit deletedOperationIds/deletedContributionIds.
        if (
          col === 'operations' ||
          col === 'contributions' ||
          ((col === 'members' || col === 'boardMembers' || col === 'subAdmins') &&
            body.replaceAll !== true)
        ) {
          const existingList: any[] = Array.isArray((current as any)[col]) ? (current as any)[col] : [];
          const delSet =
            col === 'operations'
              ? deletedOpSet
              : col === 'contributions'
              ? deletedContribSet
              : col === 'members'
              ? deletedMemberSet
              : col === 'boardMembers'
              ? deletedBoardMemberSet
              : col === 'subAdmins'
              ? deletedSubAdminSet
              : new Set<string>();

          const orderedResult: any[] = [];
          const addedIds = new Set<string>();

          // First place incoming items in their order (merging with existing properties if present)
          const existingById = new Map<string, any>();
          for (const ex of existingList) {
            if (ex && ex.id && !delSet.has(ex.id)) {
              existingById.set(ex.id, ex);
            }
          }

          const mergeNowIso = new Date().toISOString();
          for (const item of incomingData) {
            if (!item || !item.id || delSet.has(item.id) || addedIds.has(item.id)) continue;
            // Strictly block soft-deletion tampering on contributions by association admins
            if (
              col === 'contributions' &&
              access.role !== 'master_super_admin' &&
              (item.isDeleted === true || item.deleted === true)
            ) {
              rejectedError = {
                status: 403,
                error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
              };
              return;
            }
            const prev = existingById.get(item.id);
            const prevTs = prev
              ? Math.max(parseTimestampMsSafe(prev.updatedAt), parseTimestampMsSafe(prev._updatedAt))
              : 0;
            const incomingTs = Math.max(
              parseTimestampMsSafe(item.updatedAt),
              parseTimestampMsSafe(item._updatedAt)
            );
            const isStaleContributionPayload =
              Boolean(prev) &&
              col === 'contributions' &&
              item.status !== prev.status &&
              prevTs > 0 &&
              incomingTs > 0 &&
              incomingTs < prevTs - 1000;
            const isStaleOperationPayload =
              Boolean(prev) &&
              col === 'operations' &&
              item.status !== prev.status &&
              prevTs > 0 &&
              incomingTs > 0 &&
              incomingTs < prevTs - 1000;
            const statusChanged =
              Boolean(prev) &&
              (col === 'contributions' || col === 'operations') &&
              item.status !== prev.status &&
              !isStaleContributionPayload &&
              !isStaleOperationPayload;
            const monotonicStatusIso = statusChanged
              ? computeMonotonicServerTimestampIso(prev?.updatedAt, prev?._updatedAt, mergeNowIso)
              : undefined;
            let nextItem: any = prev
              ? {
                  ...prev,
                  ...item,
                  ...(isStaleContributionPayload
                    ? {
                        status: prev.status,
                        isPaid: prev.isPaid,
                        paymentStatus: prev.paymentStatus,
                        isNegative: prev.isNegative,
                        amountSign: prev.amountSign,
                        updatedAt: prev.updatedAt,
                        _updatedAt: prev._updatedAt || prev.updatedAt,
                      }
                    : isStaleOperationPayload
                    ? {
                        status: prev.status,
                        isPaid: prev.isPaid,
                        paymentStatus: prev.paymentStatus,
                        updatedAt: prev.updatedAt,
                        _updatedAt: prev._updatedAt || prev.updatedAt,
                      }
                    : monotonicStatusIso
                    ? { updatedAt: monotonicStatusIso, _updatedAt: monotonicStatusIso }
                    : {}),
                  tenantId: item.tenantId || prev.tenantId || targetTenant,
                  associationId: item.associationId || prev.associationId || targetTenant,
                }
              : {
                  ...item,
                  tenantId: item.tenantId || targetTenant,
                  associationId: item.associationId || targetTenant,
                };
            if (col === 'members') {
              const rawAdminSetPass = String(item.newPassword || item.password || item.plainPassword || '').trim();
              delete nextItem.password;
              delete nextItem.confirmPassword;
              delete nextItem.plainPassword;
              delete nextItem.newPassword;
              if (rawAdminSetPass.length >= 4) {
                const hashed = hashPasswordScrypt(rawAdminSetPass);
                nextItem.passwordHash = hashed.hash;
                nextItem.passwordSalt = hashed.salt;
                pendingMemberFirebaseEnrollments.push({
                  memberId: String(nextItem.id),
                  newPassword: rawAdminSetPass,
                  displayName: String(nextItem.fullName || ''),
                  knownAuthEmail: prev?.firebaseAuthEmail,
                  knownAuthVersion: Number(prev?.firebaseAuthVersion) || undefined,
                });
              }
            }
            orderedResult.push(nextItem);
            addedIds.add(item.id);
          }

          // Preserve any server-side items that were not in the incoming payload (unless explicitly deleted)
          for (const ex of existingList) {
            if (!ex || !ex.id || delSet.has(ex.id) || addedIds.has(ex.id)) continue;
            // Skip auto-deduction operations that will be freshly reconciled
            if (
              col === 'operations' &&
              (ex.isUnpaidContributionDeduction || String(ex.id).startsWith('op-unpaid-deduction-'))
            ) {
              continue;
            }
            orderedResult.push({
              ...ex,
              tenantId: ex.tenantId || targetTenant,
              associationId: ex.associationId || targetTenant,
            });
            addedIds.add(ex.id);
          }

          (current as any)[col] = orderedResult;
          return;
        }

        (current as any)[col] = incomingData;
      };

      const touchedCollections = new Set<string>();

      // 1. Support single collection update via `{ collection: 'members', data: [...] }` or `{ key: 'members', data: [...] }`
      const targetCollection = (body.collection || body.key) as keyof TenantRecordsDatabase | undefined;
      if (targetCollection && validCollections.includes(targetCollection) && Array.isArray(body.data)) {
        if (isRestrictedNonAdminCaller && allProtectedNonAdminCollections.includes(targetCollection)) {
          return sendJson(res, 403, {
            success: false,
            error: 'Access Denied (403 Forbidden): لا تملك صلاحية تعديل إعدادات أو سجلات لوحة تحكم الجمعية.',
          }, req);
        }
        applyCollectionUpdateSafely(targetCollection, body.data);
        if (rejectedError) {
          return sendJson(res, (rejectedError as any).status, {
            success: false,
            error: (rejectedError as any).error,
          }, req);
        }
        touchedCollections.add(String(targetCollection));
      }

      // 2. Support nested `{ records: { members: [...], ... } }`
      const sourceObj = body.records && typeof body.records === 'object' ? body.records : body;
      if (isRestrictedNonAdminCaller) {
        const sentCols = validCollections.filter((col) => Array.isArray(sourceObj[col]));
        if (sentCols.some((c) => strictAdminOnlyCollections.includes(c))) {
          return sendJson(res, 403, {
            success: false,
            error: 'Access Denied (403 Forbidden): تعديل سجلات الإدارة مقتصر على إدارة الجمعية فقط.',
          }, req);
        }
        const onlyProtectedSent =
          sentCols.length > 0 && sentCols.every((c) => allProtectedNonAdminCollections.includes(c));
        if (onlyProtectedSent) {
          return sendJson(res, 403, {
            success: false,
            error: 'Access Denied (403 Forbidden): تعديل العمليات المالية وسجلات التدقيق مقتصر على إدارة الجمعية فقط.',
          }, req);
        }
      }
      for (const col of validCollections) {
        if (Array.isArray(sourceObj[col])) {
          if (isRestrictedNonAdminCaller && allProtectedNonAdminCollections.includes(col)) {
            continue;
          }
          applyCollectionUpdateSafely(col, sourceObj[col]);
          if (rejectedError) {
            return sendJson(res, (rejectedError as any).status, {
              success: false,
              error: (rejectedError as any).error,
            }, req);
          }
          touchedCollections.add(String(col));
        }
      }

      if (body.propagateToAllTenants === true && canPropagateGlobally && Array.isArray(current.registrationFields)) {
        current.registrationFields = propagateRegistrationFieldsToAllTenantsOnDisk(current.registrationFields);
      } else if (
        hasValidAdminSession &&
        targetTenant === 'tenant_nour' &&
        (targetCollection === 'registrationFields' || Array.isArray(sourceObj.registrationFields)) &&
        Array.isArray(current.registrationFields)
      ) {
        writeGlobalRegistrationFieldsToDisk(current.registrationFields, true);
      }

      // Enroll any newly registered or password-updated members in Firebase Authentication
      // BEFORE committing to Cloud Firestore so cross-device & cold-server logins work permanently
      if (pendingMemberFirebaseEnrollments.length > 0 && Array.isArray(current.members)) {
        for (const reqEnroll of pendingMemberFirebaseEnrollments) {
          const fbRes = await enrollOrUpdateScopedFirebaseAccount({
            kind: 'member',
            tenantId: targetTenant,
            accountId: reqEnroll.memberId,
            newPassword: reqEnroll.newPassword,
            currentPassword: reqEnroll.currentPassword,
            displayName: reqEnroll.displayName,
            knownAuthEmail: reqEnroll.knownAuthEmail,
            knownAuthVersion: reqEnroll.knownAuthVersion,
          }).catch(() => null);
          if (fbRes?.success && fbRes.firebaseAuthEmail && fbRes.firebaseAuthUid) {
            current.members = current.members.map((m: any) =>
              m && m.id === reqEnroll.memberId
                ? {
                    ...m,
                    firebaseAuthEmail: fbRes.firebaseAuthEmail,
                    firebaseAuthUid: fbRes.firebaseAuthUid,
                    firebaseAuthVersion: fbRes.firebaseAuthVersion || 1,
                    passwordHash: fbRes.passwordHash,
                    passwordSalt: fbRes.passwordSalt,
                  }
                : m
            );
          }
        }
      }

      const saved = await writeTenantRecordsToDiskAndCloud(current, targetTenant, touchedCollections, {
        removedMemberIds: mergedDeletedMemberIds,
        removedBoardMemberIds: mergedDeletedBoardMemberIds,
        removedSubAdminIds: mergedDeletedSubAdminIds,
        replaceAll: hasValidAdminSession && body.replaceAll === true,
      });
      if (mediaUrlsFromDeletedRecords.length > 0) {
        await deleteMediaUrlsFromServerAndCloud(mediaUrlsFromDeletedRecords, targetTenant).catch(() => {});
      }
      const safeSaved = sanitizeRecordsForCaller(saved, access);
      return sendJson(res, 200, {
        success: true,
        tenantId: targetTenant,
        records: safeSaved,
        accessCapabilities: {
          isBoardMember: access.isBoardMember,
          canViewFinancialBalance: access.canViewFinancialBalance,
        },
        ...(refreshedAuthToken ? { authToken: refreshedAuthToken } : {}),
        propagatedToAllTenants: Boolean(body.propagateToAllTenants && canPropagateGlobally),
        updatedAt: saved.updatedAt,
        message: 'تم حفظ بيانات وسجلات الجمعية في قاعدة البيانات السحابية بنجاح.',
      }, req);
    }

    return sendJson(res, 404, { success: false, error: 'Tenant records endpoint not found' }, req);
  } catch (err: any) {
    console.error('[tenantRecordsApiHandler] Error:', err);
    return sendJson(res, 500, {
      success: false,
      error: err?.message || 'خطأ في خادم سجلات الجمعية',
    }, req);
  }
}
