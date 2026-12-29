import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_DONATION_PRESETS,
  type DonationCampaign,
  type CampaignContribution,
  type ContributionTypeConfig,
  type CampaignStatus,
} from '../types';
import { initialCampaigns, initialCampaignContributions, initialContributionTypes } from '../initialData';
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
  fetchTenantCollectionFromFirebaseServer,
  getDocFromFirebaseServer,
  saveDocToFirebaseServer,
  deleteDocFromFirebaseServer,
  deleteMediaUrlsFromServerAndCloud,
  awaitPendingOffloadBackups,
  hasTenantCloudWriteCapability,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
  authorizeTenantCloudContextForCurrentRequest,
  authorizeSuperAdminCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import { readTenantRecordsFromDisk, writeTenantRecordsToDisk } from './tenantRecordsApiHandler';
import {
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  requireTenantAdmin,
  hasTenantSectionPermission,
  enforceRateLimit,
  stripSecretsDeep,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import { isPaidCompletedContribution, resolveActualPaymentState } from '../utils/paymentStatus';
import {
  singleflight,
  shouldAllowForceReconcile,
  bumpTenantProjectionVersion,
  sendCachedPublicJson,
} from './concurrencyEngine';

export interface CampaignsDatabase {
  campaigns: DonationCampaign[];
  contributions: CampaignContribution[];
  contributionTypes: ContributionTypeConfig[];
  presets?: number[];
  deletedCampaignIds?: string[];
  lastUpdated: string;
}

const DEFAULT_SEED_UNSPLASH_COVERS = new Set([
  'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1541544741938-0af808871cc0?auto=format&fit=crop&w=1200&q=80',
  'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1200&q=80',
]);

function isSeedUnsplashCover(url?: string): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  return DEFAULT_SEED_UNSPLASH_COVERS.has(trimmed);
}

function getCampaignTimestampMs(camp?: Partial<DonationCampaign> | null): number {
  if (!camp) return 0;
  const raw = (camp as any).updatedAt || camp.createdAt || (camp as any)._updatedAt || '';
  if (!raw) return 0;
  const parsed = new Date(raw).getTime();
  return isNaN(parsed) ? 0 : parsed;
}

export function mergeCampaignRecordsAuthoritatively(
  existing: DonationCampaign,
  incoming: DonationCampaign
): DonationCampaign {
  const existingTs = getCampaignTimestampMs(existing);
  const incomingTs = getCampaignTimestampMs(incoming);

  const incomingIsNewerOrEqual = incomingTs >= existingTs;
  const primary = incomingIsNewerOrEqual ? incoming : existing;
  const secondary = incomingIsNewerOrEqual ? existing : incoming;

  let resolvedCover = primary.coverImage || secondary.coverImage || '';
  // Never allow a stale seed Unsplash placeholder to overwrite a custom uploaded cover image
  if (
    isSeedUnsplashCover(primary.coverImage) &&
    secondary.coverImage &&
    !isSeedUnsplashCover(secondary.coverImage)
  ) {
    resolvedCover = secondary.coverImage;
  }

  let resolvedVideo = primary.videoUrl;
  if (
    (!resolvedVideo || !String(resolvedVideo).trim()) &&
    secondary.videoUrl &&
    String(secondary.videoUrl).trim() &&
    existingTs === incomingTs
  ) {
    resolvedVideo = secondary.videoUrl;
  }

  const latestIso =
    incomingTs >= existingTs
      ? incoming.updatedAt || existing.updatedAt || new Date().toISOString()
      : existing.updatedAt || incoming.updatedAt || new Date().toISOString();

  return {
    ...secondary,
    ...primary,
    coverImage: resolvedCover,
    videoUrl: resolvedVideo && String(resolvedVideo).trim() ? String(resolvedVideo).trim() : undefined,
    updatedAt: latestIso,
  };
}

const GLOBAL_TYPES_FILE = path.join(DATA_DIR, 'global_contribution_types.json');
const GLOBAL_PRESETS_FILE = path.join(DATA_DIR, 'global_donation_presets.json');

function getTenantCampaignsFile(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'campaigns_database.json');
  }
  return path.join(DATA_DIR, `campaigns_database_${clean}.json`);
}

function normalizeContributionType(raw: any, idx = 0): ContributionTypeConfig {
  return {
    id: String(raw?.id || `type-${Date.now()}-${idx}`),
    nameAr: String(raw?.nameAr || raw?.name || 'نوع مساهمة').trim(),
    nameFr: raw?.nameFr ? String(raw.nameFr).trim() : '',
    nameEn: raw?.nameEn ? String(raw.nameEn).trim() : '',
    isFinancial: raw?.isFinancial !== undefined ? Boolean(raw.isFinancial) : true,
    isDefault: Boolean(raw?.isDefault),
    enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : raw?.isActive !== undefined ? Boolean(raw.isActive) : true,
    order: typeof raw?.order === 'number' ? raw.order : idx + 1,
    showInStore: raw?.showInStore !== false,
    descriptionAr: raw?.descriptionAr ? String(raw.descriptionAr).trim() : raw?.description ? String(raw.description).trim() : '',
    descriptionFr: raw?.descriptionFr ? String(raw.descriptionFr).trim() : '',
    descriptionEn: raw?.descriptionEn ? String(raw.descriptionEn).trim() : '',
    isDeleted: Boolean(raw?.isDeleted),
    deletedAt: raw?.deletedAt || undefined,
  };
}

function isExcludedContributionType(raw: any): boolean {
  if (!raw) return false;
  if (raw.id === 'type-in-kind-materials') return true;
  const name = String(raw.nameAr || raw.name || '').trim();
  if (name.includes('الدعاء بنية الشفاء') || (name.includes('الدعاء') && name.includes('الشفاء'))) {
    return true;
  }
  return false;
}

function getMasterContributionTypes(): ContributionTypeConfig[] {
  try {
    ensureStorageDirectories();
    if (fs.existsSync(GLOBAL_TYPES_FILE)) {
      const parsed = readJsonFileSync<any[]>(GLOBAL_TYPES_FILE, () => []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((t) => !isExcludedContributionType(t))
          .map((t, i) => normalizeContributionType(t, i));
      }
    }
    const masterFile = path.join(DATA_DIR, 'campaigns_database.json');
    if (fs.existsSync(masterFile)) {
      const parsed = readJsonFileSync<any>(masterFile, null);
      if (Array.isArray(parsed?.contributionTypes) && parsed.contributionTypes.length > 0) {
        return parsed.contributionTypes
          .filter((t: any) => !isExcludedContributionType(t))
          .map((t: any, i: number) => normalizeContributionType(t, i));
      }
    }
  } catch {}
  return initialContributionTypes
    .filter((t) => !isExcludedContributionType(t))
    .map((t, i) => normalizeContributionType(t, i));
}

function getTenantRecordsFileForCampaigns(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'tenant_records_database.json');
  }
  return path.join(DATA_DIR, `tenant_records_database_${clean}.json`);
}

export function reconcileDeletedContributionTypesAcrossAllTenants(
  allTypesInput?: ContributionTypeConfig[]
): void {
  try {
    ensureStorageDirectories();
    const allTypes = allTypesInput || getMasterContributionTypes();
    const deletedTypeIds = new Set<string>();
    const deletedTypeNames = new Set<string>();

    for (const t of allTypes) {
      if (t && t.isDeleted) {
        if (t.id) deletedTypeIds.add(t.id.trim());
        if (t.nameAr) deletedTypeNames.add(t.nameAr.trim());
      }
    }

    if (!fs.existsSync(DATA_DIR)) return;
    const campFiles = fs
      .readdirSync(DATA_DIR)
      .filter((f) => f.startsWith('campaigns_database') && f.endsWith('.json'));

    for (const file of campFiles) {
      const tenantId =
        file === 'campaigns_database.json'
          ? 'tenant_nour'
          : file.replace(/^campaigns_database_/, '').replace(/\.json$/, '');
      const campPath = path.join(DATA_DIR, file);
      const recordsPath = getTenantRecordsFileForCampaigns(tenantId);

      const campDb = readJsonFileSync<any>(campPath, null);
      if (!campDb || typeof campDb !== 'object') continue;

      const recordsDb = readTenantRecordsFromDisk(tenantId);

      const memberContribs: any[] = Array.isArray(recordsDb?.contributions)
        ? recordsDb.contributions
        : [];
      const memberContribById = new Map<string, any>();
      for (const mc of memberContribs) {
        if (mc && mc.id) memberContribById.set(mc.id, mc);
      }

      const initialSampleCcIds = new Set(['cc-1', 'cc-2', 'cc-3', 'cc-4', 'cc-5', 'cc-6']);
      const deletedContribSet = new Set(recordsDb.deletedContributionIds || []);
      const deletedOpSet = new Set(recordsDb.deletedOperationIds || []);

      let campChanged = false;
      let recordsChanged = false;

      if (Array.isArray(campDb.contributions)) {
        campDb.contributions = campDb.contributions.map((cc: any) => {
          if (!cc || !cc.id) return cc;
          const isTypeDeleted =
            (cc.contributionTypeId && deletedTypeIds.has(String(cc.contributionTypeId).trim())) ||
            (cc.contributionTypeName && deletedTypeNames.has(String(cc.contributionTypeName).trim()));

          const linkedMc =
            memberContribById.get(`contrib-don-${cc.id}`) || memberContribById.get(cc.id);

          const isLinkedMcUnpaid =
            linkedMc &&
            (linkedMc.status === 'unpaid' ||
              linkedMc.status === 'approved' ||
              linkedMc.isNegative === true ||
              linkedMc.amountSign === '-');

          const isCcMarkedUnpaidStatus =
            cc.status === 'unpaid' ||
            cc.status === 'approved' ||
            cc.isNegative === true ||
            cc.amountSign === '-';
          if (
            isLinkedMcUnpaid ||
            isCcMarkedUnpaidStatus ||
            ((cc.status === 'pending' || cc.status === 'unpaid') && isTypeDeleted)
          ) {
            if (cc.status !== 'unpaid' || cc.isNegative !== true || cc.amountSign !== '-') {
              campChanged = true;
              cc = {
                ...cc,
                status: 'unpaid',
                isNegative: true,
                amountSign: '-',
                paymentStatus: 'unpaid',
                isPaid: false,
              };
            }
            if (
              linkedMc &&
              (linkedMc.status !== 'unpaid' ||
                linkedMc.isNegative !== true ||
                linkedMc.amountSign !== '-')
            ) {
              Object.assign(linkedMc, {
                status: 'unpaid',
                isNegative: true,
                amountSign: '-',
                paymentStatus: 'unpaid',
                isPaid: false,
              });
              recordsChanged = true;
            }
          } else if (linkedMc) {
            const ccState = resolveActualPaymentState(cc as any, isTypeDeleted);
            const mcState = resolveActualPaymentState(linkedMc as any, isTypeDeleted);
            const ccTs = new Date(cc.updatedAt || cc._updatedAt || cc.createdAt || 0).getTime() || 0;
            const mcTs = new Date(linkedMc.updatedAt || linkedMc._updatedAt || linkedMc.createdAt || 0).getTime() || 0;
            if (ccState === 'rejected' || mcState === 'rejected') {
              if (cc.status !== 'rejected' || cc.isPaid !== false) {
                campChanged = true;
                cc = {
                  ...cc,
                  status: 'rejected',
                  isNegative: true,
                  amountSign: '-',
                  paymentStatus: 'rejected',
                  isPaid: false,
                };
              }
              if (linkedMc.status !== 'rejected' || linkedMc.isPaid !== false) {
                Object.assign(linkedMc, {
                  status: 'rejected',
                  isNegative: true,
                  amountSign: '-',
                  paymentStatus: 'rejected',
                  isPaid: false,
                });
                recordsChanged = true;
              }
            } else if (ccState === 'pending' && mcState === 'completed' && ccTs >= mcTs) {
              Object.assign(linkedMc, {
                status: 'pending',
                isNegative: false,
                amountSign: '+',
                paymentStatus: 'pending',
                isPaid: false,
                updatedAt: cc.updatedAt || cc._updatedAt,
              });
              recordsChanged = true;
            } else if (mcState === 'pending' && ccState === 'completed' && mcTs > ccTs) {
              campChanged = true;
              cc = {
                ...cc,
                status: 'pending',
                isNegative: false,
                amountSign: '+',
                paymentStatus: 'pending',
                isPaid: false,
                updatedAt: linkedMc.updatedAt || linkedMc._updatedAt,
              };
            }
          }

          // Sync linked FinancialOperation (op-camp-<cc.id>) status if it exists so split-brain never happens
          if (Array.isArray(recordsDb?.operations)) {
            const resolvedState = resolveActualPaymentState(cc as any, isTypeDeleted);
            const targetIsPaid = resolvedState === 'completed';
            const targetPayStatus = targetIsPaid ? 'paid' : resolvedState;
            const linkedOpIdx = recordsDb.operations.findIndex(
              (op: any) => op && op.id === `op-camp-${cc.id}`
            );
            if (linkedOpIdx !== -1) {
              const existingOp = recordsDb.operations[linkedOpIdx];
              if (
                existingOp.status !== resolvedState ||
                existingOp.isPaid !== targetIsPaid ||
                existingOp.paymentStatus !== targetPayStatus
              ) {
                recordsDb.operations[linkedOpIdx] = {
                  ...existingOp,
                  status: resolvedState,
                  isPaid: targetIsPaid,
                  paymentStatus: targetPayStatus,
                };
                recordsChanged = true;
              }
            }
          }

          // Ensure any non-sample financial campaign contribution exists in tenant_records_database.json (contributions & operations)
          const amt = Number(cc.amount) || 0;
          if (amt > 0 && !initialSampleCcIds.has(cc.id)) {
            const memberContribId = `contrib-don-${cc.id}`;
            const newOpId = `op-camp-${cc.id}`;
            if (
              !linkedMc &&
              !deletedContribSet.has(memberContribId) &&
              !deletedOpSet.has(newOpId)
            ) {
              const actualState = resolveActualPaymentState(cc as any, isTypeDeleted);
              const isPaidNow = actualState === 'completed';
              const isNegNow = actualState === 'unpaid' || actualState === 'rejected';
              const newMc = {
                id: memberContribId,
                memberId: cc.isAnonymous ? 'anonymous-donor' : `donor-${cc.id}`,
                memberCode: cc.isAnonymous ? 'فاعل خير' : 'متبرع',
                memberName: cc.donorName || 'فاعل خير',
                amount: amt,
                date: cc.date || new Date().toISOString().slice(0, 10),
                time: cc.time || '12:00:00',
                createdAt: cc.createdAt || new Date().toISOString(),
                status: actualState,
                isPaid: isPaidNow,
                paymentStatus: isPaidNow ? 'paid' : actualState,
                isNegative: isNegNow ? true : undefined,
                amountSign: isNegNow ? '-' : undefined,
                category: 'donation',
                paymentMethod: cc.paymentMethod || 'bank_transfer',
                notes: `تبرع لحملة: ${cc.campaignTitle || ''}${cc.notes ? ` - ${cc.notes}` : ''}`,
                financialOperationId: newOpId,
                contributionTypeId: cc.contributionTypeId,
                contributionTypeName: cc.contributionTypeName,
                tenantId,
                associationId: tenantId,
                campaignId: cc.campaignId,
                campaignTitle: cc.campaignTitle,
                donorPhone: cc.donorPhone || '',
                isAnonymous: Boolean(cc.isAnonymous),
                proofImageUrl: cc.proofImageUrl || cc.receiptUrl || undefined,
                receiptUrl: cc.receiptUrl || cc.proofImageUrl || undefined,
              };
              recordsDb.contributions.unshift(newMc);
              memberContribById.set(memberContribId, newMc);
              recordsChanged = true;
            }
          }

          return cc;
        });
      }

      if (recordsDb && Array.isArray(recordsDb.contributions)) {
        recordsDb.contributions = recordsDb.contributions.map((mc: any) => {
          if (!mc || !mc.id) return mc;
          const isMcTypeDeleted =
            (mc.contributionTypeId && deletedTypeIds.has(String(mc.contributionTypeId).trim())) ||
            (mc.contributionTypeName && deletedTypeNames.has(String(mc.contributionTypeName).trim())) ||
            (mc.category &&
              (deletedTypeIds.has(String(mc.category).trim()) ||
                deletedTypeNames.has(String(mc.category).trim())));

          if (mc.status === 'pending' && isMcTypeDeleted) {
            recordsChanged = true;
            return {
              ...mc,
              status: 'unpaid',
              isNegative: true,
              amountSign: '-',
            };
          }
          return mc;
        });
      }

      if (campChanged) {
        campDb.campaigns = recalculateCampaignTotals(
          campDb.campaigns || [],
          campDb.contributions || []
        );
        campDb.lastUpdated = new Date().toISOString();
        writeJsonFileAtomicSync(campPath, campDb, `campaign_${tenantId}`);
        syncTenantCollectionToFirebaseServer(
          'campaign_contributions',
          tenantId,
          campDb.contributions
        ).catch(() => {});
        syncTenantCollectionToFirebaseServer('campaigns', tenantId, campDb.campaigns).catch(
          () => {}
        );
      }

      if (recordsChanged && recordsDb) {
        writeTenantRecordsToDisk(recordsDb, tenantId, true);
      }
    }
  } catch (err) {
    console.warn('[CampaignsDB] Error reconciling deleted contribution types:', err);
  }
}

function saveGlobalContributionTypesToDisk(types: ContributionTypeConfig[]): void {
  try {
    ensureStorageDirectories();
    // Preserve any existing soft-deleted types so linked pending contributions know their type was deleted
    let existingOnDisk: ContributionTypeConfig[] = [];
    if (fs.existsSync(GLOBAL_TYPES_FILE)) {
      const parsed = readJsonFileSync<any[]>(GLOBAL_TYPES_FILE, () => []);
      if (Array.isArray(parsed)) {
        existingOnDisk = parsed
          .filter((t) => !isExcludedContributionType(t))
          .map((t, i) => normalizeContributionType(t, i));
      }
    }

    const normalizedIncoming = types
      .filter((t) => !isExcludedContributionType(t))
      .map((t, i) => normalizeContributionType(t, i));

    const incomingIds = new Set(normalizedIncoming.map((t) => t.id));
    // Any type that existed previously on disk and is now omitted from `types` was deleted—mark it isDeleted: true!
    for (const prev of existingOnDisk) {
      if (!incomingIds.has(prev.id)) {
        normalizedIncoming.push({
          ...prev,
          isDeleted: true,
          enabled: false,
          deletedAt: prev.deletedAt || new Date().toISOString(),
        });
      }
    }

    writeJsonFileAtomicSync(GLOBAL_TYPES_FILE, normalizedIncoming, 'contrib_types');

    // Propagate to all existing tenant campaign files on disk
    if (fs.existsSync(DATA_DIR)) {
      const files = fs.readdirSync(DATA_DIR).filter(
        (f) => f.startsWith('campaigns_database') && f.endsWith('.json')
      );
      for (const file of files) {
        const fullPath = path.join(DATA_DIR, file);
        try {
          const parsed = readJsonFileSync<any>(fullPath, null);
          if (parsed && typeof parsed === 'object') {
            parsed.contributionTypes = normalizedIncoming;
            parsed.lastUpdated = new Date().toISOString();
            writeJsonFileAtomicSync(fullPath, parsed, 'campaign');
          }
        } catch {}
      }
    }

    // Reconcile all pending operations linked to deleted contribution types across all tenants
    reconcileDeletedContributionTypesAcrossAllTenants(normalizedIncoming);
  } catch (err) {
    console.error('[CampaignsDB] Error saving global contribution types:', err);
  }
}

function getGlobalPresetsFromDisk(): number[] {
  try {
    ensureStorageDirectories();
    if (fs.existsSync(GLOBAL_PRESETS_FILE)) {
      const parsed = readJsonFileSync<any[]>(GLOBAL_PRESETS_FILE, () => []);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(Number).filter((n) => !isNaN(n) && n > 0);
      }
    }
  } catch {}
  return [...DEFAULT_DONATION_PRESETS];
}

function saveGlobalPresetsToDisk(presets: number[]): void {
  try {
    ensureStorageDirectories();
    const clean = presets.map(Number).filter((n) => !isNaN(n) && n > 0);
    writeJsonFileAtomicSync(GLOBAL_PRESETS_FILE, clean, 'presets');
  } catch (err) {
    console.error('[CampaignsDB] Error saving global presets:', err);
  }
}

function getMasterCampaignsOnServer(): DonationCampaign[] {
  try {
    ensureStorageDirectories();
    const masterFile = path.join(DATA_DIR, 'campaigns_database.json');
    if (fs.existsSync(masterFile)) {
      const parsed = readJsonFileSync<any>(masterFile, null);
      if (parsed && Array.isArray(parsed.campaigns) && parsed.campaigns.length > 0) {
        const deletedSet = new Set<string>(
          Array.isArray(parsed.deletedCampaignIds) ? parsed.deletedCampaignIds : []
        );
        const filtered = parsed.campaigns.filter((c: any) => c && c.id && !deletedSet.has(c.id));
        if (filtered.length > 0) {
          return filtered.map((c: DonationCampaign) => offloadEmbeddedMediaDeep({ ...c }, 'campaign_tenant_nour'));
        }
      }
    }
  } catch {}
  return [...initialCampaigns];
}

export function cloneReferenceCampaignsForServerTenant(tenantId: string): DonationCampaign[] {
  const cleanTenant = normalizeTenantId(tenantId);
  const masterCampaigns = getMasterCampaignsOnServer();
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  return masterCampaigns.map((camp, idx) => ({
    ...camp,
    id: `camp_${cleanTenant}_${idx + 1}`,
    collectedAmount: 0,
    progressPercentage: 0,
    status: 'active' as CampaignStatus,
    isVisibleOnStore: true,
    startDate: camp.startDate || today,
    tenantId: cleanTenant,
    associationId: cleanTenant,
    createdAt: camp.createdAt || nowIso,
    updatedAt: nowIso,
  }));
}

function recalculateCampaignTotals(
  campaigns: DonationCampaign[],
  contributions: CampaignContribution[],
  forceZeroIfNoContributions = false
): DonationCampaign[] {
  const contribsList = Array.isArray(contributions) ? contributions : [];
  return (campaigns || []).map((camp) => {
    const hasRecordsForCamp = contribsList.some((c) => c && c.campaignId === camp.id);
    let collected: number;
    if (hasRecordsForCamp || forceZeroIfNoContributions) {
      const campContribs = contribsList.filter(
        (c) => c && c.campaignId === camp.id && isPaidCompletedContribution(c as any)
      );
      collected = campContribs.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    } else {
      collected = Number(camp.collectedAmount) || 0;
    }
    const target = Number(camp.targetAmount) || 0;
    const rawPct = target > 0 ? (collected / target) * 100 : 0;
    const progress = Math.round(rawPct * 10) / 10;
    let status = camp.status;
    if (status === 'active' && target > 0 && collected >= target && !camp.allowOverfunding) {
      status = 'completed';
    }
    return {
      ...camp,
      isVisibleOnStore: camp.isVisibleOnStore !== false,
      collectedAmount: collected,
      progressPercentage: progress,
      status,
    };
  });
}

let hasRunInitialDeletedTypesReconciliation = false;

export function loadCampaignsDatabase(tenantId?: string | null): CampaignsDatabase {
  ensureStorageDirectories();
  if (!hasRunInitialDeletedTypesReconciliation) {
    hasRunInitialDeletedTypesReconciliation = true;
    reconcileDeletedContributionTypesAcrossAllTenants();
  }
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantCampaignsFile(cleanTenant);

  if (fs.existsSync(dbFile)) {
    const parsed = readJsonFileSync<any>(dbFile, null);
    if (parsed && typeof parsed === 'object') {
      const globalTypes = getMasterContributionTypes();
      const deletedSet = new Set<string>(Array.isArray(parsed.deletedCampaignIds) ? parsed.deletedCampaignIds : []);
      const rawCampaigns: DonationCampaign[] = Array.isArray(parsed.campaigns)
        ? parsed.campaigns
        : cleanTenant === 'tenant_nour'
        ? [...initialCampaigns]
        : [];
      return {
        campaigns: rawCampaigns.filter((c) => c && c.id && !deletedSet.has(c.id)),
        contributions: Array.isArray(parsed.contributions)
          ? parsed.contributions
          : cleanTenant === 'tenant_nour'
          ? [...initialCampaignContributions]
          : [],
        contributionTypes:
          globalTypes.length > 0
            ? globalTypes
            : Array.isArray(parsed.contributionTypes) && parsed.contributionTypes.length > 0
            ? parsed.contributionTypes.map((t: any, i: number) => normalizeContributionType(t, i))
            : initialContributionTypes.map((t, i) => normalizeContributionType(t, i)),
        presets: Array.isArray(parsed.presets) ? parsed.presets : getGlobalPresetsFromDisk(),
        deletedCampaignIds: Array.from(deletedSet),
        lastUpdated: parsed.lastUpdated || '1970-01-01T00:00:00.000Z',
      };
    }
  }

  const clonedTypes = getMasterContributionTypes();
  const initialTenantCampaigns =
    cleanTenant === 'tenant_nour'
      ? getMasterCampaignsOnServer()
      : cloneReferenceCampaignsForServerTenant(cleanTenant);

  const defaultDb: CampaignsDatabase = {
    campaigns: initialTenantCampaigns,
    contributions: cleanTenant === 'tenant_nour' ? [...initialCampaignContributions] : [],
    contributionTypes: clonedTypes,
    presets: getGlobalPresetsFromDisk(),
    deletedCampaignIds: [],
    lastUpdated: '1970-01-01T00:00:00.000Z',
  };

  saveCampaignsDatabase(defaultDb, cleanTenant, false);
  return defaultDb;
}

export function saveCampaignsDatabase(
  db: CampaignsDatabase,
  tenantId?: string | null,
  syncFirestore = true
): void {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantCampaignsFile(cleanTenant);
  const deletedSet = new Set<string>(Array.isArray(db.deletedCampaignIds) ? db.deletedCampaignIds : []);
  const cleanCampaigns = (db.campaigns || []).filter((c) => c && c.id && !deletedSet.has(c.id));
  const sanitized = offloadEmbeddedMediaDeep(
    {
      ...db,
      campaigns: cleanCampaigns,
      deletedCampaignIds: Array.from(deletedSet),
      lastUpdated: db.lastUpdated || new Date().toISOString(),
    },
    `campaign_${cleanTenant}`
  );
  writeJsonFileAtomicSync(dbFile, sanitized, `campaign_${cleanTenant}`);
  bumpTenantProjectionVersion(cleanTenant);
  lastCloudHydrationByTenant.set(cleanTenant, Date.now());
  if (syncFirestore) {
    // Sync campaigns, campaign bundle, and campaign contributions to Firebase Firestore for real-time transparency
    syncTenantCollectionToFirebaseServer('campaign_contributions', cleanTenant, sanitized.contributions).catch(() => {});
    syncTenantCollectionToFirebaseServer(
      'campaigns',
      cleanTenant,
      sanitized.campaigns,
      sanitized.deletedCampaignIds || []
    ).catch(() => {});
    saveDocToFirebaseServer('settings', `${cleanTenant}_campaigns_bundle`, {
      tenantId: cleanTenant,
      campaigns: sanitized.campaigns,
      removedIds: sanitized.deletedCampaignIds || [],
      lastUpdated: sanitized.lastUpdated,
      _updatedAt: sanitized.lastUpdated,
    }).catch(() => {});
  }
}

async function persistCampaignsDatabaseAndCloud(
  db: CampaignsDatabase,
  tenantId: string,
  options?: { syncContributions?: boolean; removedContributionIds?: string[] }
): Promise<{ db: CampaignsDatabase; cloudPersisted: boolean }> {
  const cleanTenant = normalizeTenantId(tenantId);
  const nowIso = db.lastUpdated && db.lastUpdated !== '1970-01-01T00:00:00.000Z'
    ? db.lastUpdated
    : new Date().toISOString();
  const deletedSet = new Set<string>(Array.isArray(db.deletedCampaignIds) ? db.deletedCampaignIds : []);
  const cleanCampaigns = (db.campaigns || []).filter((c) => c && c.id && !deletedSet.has(c.id));
  const nextDb: CampaignsDatabase = {
    ...db,
    campaigns: cleanCampaigns,
    deletedCampaignIds: Array.from(deletedSet),
    lastUpdated: nowIso,
  };

  saveCampaignsDatabase(nextDb, cleanTenant, false);
  lastCloudHydrationByTenant.set(cleanTenant, Date.now());

  const tasks: Promise<any>[] = [
    awaitPendingOffloadBackups(),
    syncTenantCollectionToFirebaseServer(
      'campaigns',
      cleanTenant,
      nextDb.campaigns,
      nextDb.deletedCampaignIds || []
    ).catch(() => false),
    saveDocToFirebaseServer('settings', `${cleanTenant}_campaigns_bundle`, {
      tenantId: cleanTenant,
      campaigns: nextDb.campaigns,
      removedIds: nextDb.deletedCampaignIds || [],
      lastUpdated: nowIso,
      _updatedAt: nowIso,
    }).catch(() => false),
  ];

  if (options?.syncContributions) {
    tasks.push(
      syncTenantCollectionToFirebaseServer(
        'campaign_contributions',
        cleanTenant,
        nextDb.contributions || [],
        options.removedContributionIds || []
      ).catch(() => false)
    );
  }

  const results = await Promise.all(tasks);
  const campaignsOk = Boolean(results[1]);
  const bundleOk = Boolean(results[2]);
  const contribsOk = options?.syncContributions ? Boolean(results[3]) : true;
  return {
    db: nextDb,
    cloudPersisted: campaignsOk && bundleOk && contribsOk,
  };
}

const lastCloudHydrationByTenant = new Map<string, number>();
const CAMPAIGNS_RECONCILE_TTL_MS = 5 * 60_000;

async function ensureCampaignsHydratedFromCloud(
  tenantId: string,
  force = false
): Promise<CampaignsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localDb = loadCampaignsDatabase(cleanTenant);
  const isColdLocal = localDb.lastUpdated === '1970-01-01T00:00:00.000Z';
  if (isFirestoreReadQuotaCoolingDown()) {
    return localDb;
  }
  if (
    !isColdLocal &&
    (hasPendingCloudSyncForCollection('campaigns', cleanTenant) ||
      hasPendingCloudSyncForCollection('campaign_contributions', cleanTenant))
  ) {
    return localDb;
  }
  const now = Date.now();
  const lastHydrated = lastCloudHydrationByTenant.get(cleanTenant) || 0;

  if (!force && !isColdLocal && localDb.campaigns.length > 0 && now - lastHydrated < CAMPAIGNS_RECONCILE_TTL_MS) {
    return localDb;
  }

  return singleflight(`reconcile:campaigns:${cleanTenant}`, async () => {
    const innerNow = Date.now();
    if (isFirestoreReadQuotaCoolingDown()) {
      return loadCampaignsDatabase(cleanTenant);
    }
    const prevHydrated = lastCloudHydrationByTenant.get(cleanTenant) || 0;
    if (!force && !isColdLocal && localDb.campaigns.length > 0 && innerNow - prevHydrated < CAMPAIGNS_RECONCILE_TTL_MS) {
      return loadCampaignsDatabase(cleanTenant);
    }
    lastCloudHydrationByTenant.set(cleanTenant, innerNow);

    try {
      const [bundleDoc, cloudDocs, cloudContribs] = await Promise.all([
        getDocFromFirebaseServer<any>('settings', `${cleanTenant}_campaigns_bundle`).catch(() => null),
        fetchTenantCollectionFromFirebaseServer<DonationCampaign>('campaigns', cleanTenant).catch(() => []),
        fetchTenantCollectionFromFirebaseServer<CampaignContribution>('campaign_contributions', cleanTenant).catch(() => []),
      ]);

    const deletedSet = new Set<string>(localDb.deletedCampaignIds || []);
    let deletedGrew = false;
    if (bundleDoc && Array.isArray(bundleDoc.removedIds)) {
      for (const remId of bundleDoc.removedIds) {
        if (remId && !deletedSet.has(String(remId))) {
          deletedSet.add(String(remId));
          deletedGrew = true;
        }
      }
    }

    // Merge local and cloud campaign contributions cleanly by ID
    const contribById = new Map<string, CampaignContribution>();
    for (const lc of localDb.contributions || []) {
      if (lc && lc.id) contribById.set(lc.id, lc);
    }
    let contribsChanged = false;
    for (const fc of Array.isArray(cloudContribs) ? cloudContribs : []) {
      if (!fc || !fc.id) continue;
      const existingC = contribById.get(fc.id);
      if (!existingC) {
        contribById.set(fc.id, {
          ...fc,
          tenantId: cleanTenant,
          associationId: cleanTenant,
        });
        contribsChanged = true;
      } else {
        const exCTs = new Date((existingC as any).updatedAt || (existingC as any)._updatedAt || existingC.createdAt || 0).getTime() || 0;
        const fcCTs = new Date((fc as any).updatedAt || (fc as any)._updatedAt || fc.createdAt || 0).getTime() || 0;
        if (fcCTs > exCTs || (fc.status === 'unpaid' && existingC.status === 'pending')) {
          contribById.set(fc.id, {
            ...existingC,
            ...fc,
            tenantId: cleanTenant,
            associationId: cleanTenant,
          });
          contribsChanged = true;
        }
      }
    }
    const mergedContribs = Array.from(contribById.values()).sort(
      (a, b) => new Date(b.createdAt || b.date || 0).getTime() - new Date(a.createdAt || a.date || 0).getTime()
    );

    const byId = new Map<string, DonationCampaign>();
    for (const c of localDb.campaigns || []) {
      if (c && c.id && !deletedSet.has(c.id)) {
        byId.set(c.id, c);
      }
    }

    const incomingCloudList: DonationCampaign[] = [];
    if (bundleDoc && Array.isArray(bundleDoc.campaigns)) {
      incomingCloudList.push(...bundleDoc.campaigns);
    }
    if (Array.isArray(cloudDocs)) {
      incomingCloudList.push(...cloudDocs);
    }

    let didChange = deletedGrew || contribsChanged;
    for (const fc of incomingCloudList) {
      if (!fc || !fc.id || deletedSet.has(fc.id)) continue;
      const normalizedFc: DonationCampaign = {
        ...fc,
        coverImage: fc.coverImage ? String(fc.coverImage).trim() : '',
        videoUrl: fc.videoUrl && String(fc.videoUrl).trim() ? String(fc.videoUrl).trim() : undefined,
        tenantId: cleanTenant,
        associationId: cleanTenant,
      };
      const existing = byId.get(fc.id);
      if (!existing) {
        byId.set(fc.id, normalizedFc);
        didChange = true;
      } else {
        const merged = mergeCampaignRecordsAuthoritatively(existing, normalizedFc);
        if (
          merged.coverImage !== existing.coverImage ||
          (merged.videoUrl || '') !== (existing.videoUrl || '') ||
          merged.title !== existing.title ||
          merged.description !== existing.description ||
          merged.targetProject !== existing.targetProject ||
          Number(merged.targetAmount) !== Number(existing.targetAmount) ||
          Number(merged.collectedAmount) !== Number(existing.collectedAmount) ||
          Number(merged.progressPercentage) !== Number(existing.progressPercentage) ||
          merged.startDate !== existing.startDate ||
          (merged.endDate || '') !== (existing.endDate || '') ||
          merged.status !== existing.status ||
          merged.allowOverfunding !== existing.allowOverfunding ||
          merged.isVisibleOnStore !== existing.isVisibleOnStore
        ) {
          didChange = true;
        }
        byId.set(fc.id, merged);
      }
    }

    // Restore template campaigns ONLY for a brand-new tenant that has never been synced to cloud
    // and has zero explicit deletions (NEVER resurrect after an admin intentionally deleted all campaigns!)
    if (byId.size === 0 && deletedSet.size === 0 && !bundleDoc && isColdLocal) {
      const restoredList =
        cleanTenant === 'tenant_nour'
          ? getMasterCampaignsOnServer()
          : cloneReferenceCampaignsForServerTenant(cleanTenant);
      for (const rc of restoredList) {
        if (rc && rc.id) {
          byId.set(rc.id, rc);
        }
      }
      if (byId.size > 0) {
        didChange = true;
      }
    }

    if (didChange || (isColdLocal && incomingCloudList.length > 0)) {
      localDb.contributions = mergedContribs;
      localDb.campaigns = recalculateCampaignTotals(Array.from(byId.values()), mergedContribs, false);
      localDb.deletedCampaignIds = Array.from(deletedSet);
      localDb.lastUpdated =
        incomingCloudList.length > 0 || !isColdLocal
          ? new Date().toISOString()
          : '1970-01-01T00:00:00.000Z';
      const dbFile = getTenantCampaignsFile(cleanTenant);
      writeJsonFileAtomicSync(dbFile, localDb, `campaign_${cleanTenant}`);
    }
    } catch (err) {
      console.warn(`[CampaignsDB] Cloud hydration notice for ${cleanTenant}:`, err);
    }

    return localDb;
  });
}

export function initializeTenantCampaigns(tenantId: string): CampaignsDatabase {
  const cleanTenant = normalizeTenantId(tenantId);
  const db = loadCampaignsDatabase(cleanTenant);
  if (db.campaigns.length > 0) {
    syncTenantCollectionToFirebaseServer(
      'campaigns',
      cleanTenant,
      db.campaigns,
      db.deletedCampaignIds || []
    ).catch(() => {});
  }
  return db;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, stripSecretsDeep(data));
}

function isCallerTenantAdmin(req: IncomingMessage, targetTenant: string): boolean {
  const caller = resolveVerifiedCaller(req);
  if (!caller) return false;
  if (caller.role === 'master_super_admin') return true;
  if (caller.role === 'platform_sub_admin') {
    return Boolean(
      caller.platformPermissions?.associations_manage ||
        caller.platformPermissions?.donations_manage ||
        caller.platformPermissions?.content_manage
    );
  }
  if (caller.role === 'admin' && caller.tenantId === targetTenant) return true;
  if (caller.role === 'sub_admin' && caller.tenantId === targetTenant) {
    return (
      hasTenantSectionPermission(caller, 'campaigns', 'canView') ||
      hasTenantSectionPermission(caller, 'contributions', 'canView')
    );
  }
  return false;
}

function sanitizeCampaignContributionsForCaller(
  list: CampaignContribution[],
  isAdminCaller: boolean
): CampaignContribution[] {
  if (isAdminCaller) return list;
  return (list || []).map((c) => {
    if (!c) return c;
    const copy: any = { ...c };
    copy.donorPhone = '';
    delete copy.proofImageUrl;
    delete copy.receiptUrl;
    if (copy.isAnonymous) {
      copy.donorName = 'فاعل خير';
    }
    return copy as CampaignContribution;
  });
}

function validateCampaignMediaUrl(rawUrl: any, allowDoc = false): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('data:')) return null;
  const commaIdx = rawUrl.indexOf(',');
  if (commaIdx === -1) return 'صيغة الملف المرفق غير صالحة.';
  const header = rawUrl.slice(0, commaIdx);
  const b64 = rawUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  if (!mimeMatch || !b64) return 'صيغة البيانات Base64 غير صالحة.';
  const buf = Buffer.from(b64, 'base64');
  const check = validateSafeUploadedBuffer(buf, mimeMatch[1], '', { allowVideo: false });
  if (!check.ok) return check.error;
  if (!allowDoc && check.kind !== 'image') {
    return 'يُسمح فقط برفع الصور الآمنة (JPG, PNG, WEBP, GIF).';
  }
  return null;
}

export async function handleCampaignsApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (
    !url.startsWith('/api/campaigns') &&
    !url.startsWith('/api/contribution-types') &&
    !url.startsWith('/api/donation-presets')
  ) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    parsedUrl = new URL('http://localhost' + url);
  }
  const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const queryTenant = parsedUrl.searchParams.get('tenantId')?.trim();
  const tenantId = normalizeTenantId(headerTenant || queryTenant);
  const cleanPath = parsedUrl.pathname;
  const method = req.method?.toUpperCase() || 'GET';

  const forceCloud = parsedUrl.searchParams.get('force') === 'true';
  const isAdminCaller = Boolean(forceCloud && resolveVerifiedCaller(req));
  const effectiveForce = shouldAllowForceReconcile(
    `campaigns:${tenantId}`,
    forceCloud,
    isAdminCaller,
    15_000
  );
  const db = await ensureCampaignsHydratedFromCloud(tenantId, effectiveForce);

  // ================= 0. GLOBAL CONTRIBUTION TYPES & PRESETS =================
  if (
    cleanPath === '/api/contribution-types' ||
    cleanPath === '/api/campaigns/contribution-types' ||
    cleanPath === '/api/campaigns/types'
  ) {
    if (method === 'GET') {
      const wantAll = parsedUrl.searchParams.get('includeAll') === 'true';
      const caller = wantAll ? resolveVerifiedCaller(req) : null;
      const includeAll =
        wantAll &&
        Boolean(
          caller &&
            (caller.role === 'master_super_admin' ||
              caller.role === 'platform_sub_admin' ||
              caller.role === 'admin' ||
              caller.role === 'sub_admin')
        );
      const allTypes = getMasterContributionTypes();
      const filtered = includeAll ? allTypes : allTypes.filter((t) => !t.isDeleted);
      sendJson(
        res,
        200,
        {
          success: true,
          tenantId,
          types: filtered,
          contributionTypes: filtered,
          lastUpdated: db.lastUpdated,
        },
        req
      );
      return true;
    }

    if (method === 'POST' || method === 'PUT') {
      const caller = requirePlatformAdmin(req, res, 'contribution_types_manage');
      if (!caller) return true;

      try {
        const body = await readLargeJsonBody(req);
        const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
        const targetDb = loadCampaignsDatabase(targetTenant);

        // Bulk array update
        const incomingArray = body?.types || body?.contributionTypes || (Array.isArray(body) ? body : null);
        if (Array.isArray(incomingArray)) {
          const sanitizedTypes = incomingArray.map((t: any, idx: number) => normalizeContributionType(t, idx));
          saveGlobalContributionTypesToDisk(sanitizedTypes);
          targetDb.contributionTypes = sanitizedTypes;
          targetDb.lastUpdated = new Date().toISOString();
          saveCampaignsDatabase(targetDb, targetTenant);

          sendJson(
            res,
            200,
            {
              success: true,
              tenantId: targetTenant,
              types: sanitizedTypes,
              contributionTypes: sanitizedTypes,
              lastUpdated: targetDb.lastUpdated,
              message: 'تم حفظ وتعميم أنواع المساهمة بنجاح على جميع منصات الجمعيات',
            },
            req
          );
          return true;
        }

        // Single contribution type create/update
        if (body && (body.nameAr || body.name || body.id)) {
          const currentTypes = getMasterContributionTypes();
          const newType = normalizeContributionType(body, currentTypes.length);
          const existingIdx = currentTypes.findIndex((t) => t.id === newType.id);
          if (existingIdx >= 0) {
            currentTypes[existingIdx] = newType;
          } else {
            currentTypes.push(newType);
          }
          saveGlobalContributionTypesToDisk(currentTypes);
          targetDb.contributionTypes = currentTypes;
          targetDb.lastUpdated = new Date().toISOString();
          saveCampaignsDatabase(targetDb, targetTenant);

          sendJson(
            res,
            200,
            {
              success: true,
              type: newType,
              types: currentTypes,
              contributionTypes: currentTypes,
            },
            req
          );
          return true;
        }

        sendJson(res, 400, { success: false, error: 'بيانات أنواع المساهمة غير صالحة.' }, req);
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'فشل حفظ أنواع المساهمة.' }, req);
        return true;
      }
    }
  }

  // Toggle contribution type: PATCH /api/campaigns/types/:typeId/toggle (Platform Admin only)
  const typeToggleMatch = cleanPath.match(/^\/api\/(?:campaigns\/types|contribution-types)\/([^/]+)\/toggle$/);
  if (typeToggleMatch && (method === 'PATCH' || method === 'POST' || method === 'PUT')) {
    const caller = requirePlatformAdmin(req, res, 'contribution_types_manage');
    if (!caller) return true;

    const typeId = decodeURIComponent(typeToggleMatch[1]).trim();
    const currentTypes = getMasterContributionTypes();
    const idx = currentTypes.findIndex((t) => t.id === typeId);
    if (idx === -1) {
      sendJson(res, 404, { success: false, error: 'نوع المساهمة غير موجود.' }, req);
      return true;
    }
    currentTypes[idx] = {
      ...currentTypes[idx],
      enabled: !currentTypes[idx].enabled,
    };
    saveGlobalContributionTypesToDisk(currentTypes);
    db.contributionTypes = currentTypes;
    db.lastUpdated = new Date().toISOString();
    saveCampaignsDatabase(db, tenantId);

    sendJson(
      res,
      200,
      {
        success: true,
        type: currentTypes[idx],
        types: currentTypes,
      },
      req
    );
    return true;
  }

  // Delete contribution type: DELETE /api/campaigns/types/:typeId (Platform Admin only)
  const typeDeleteMatch = cleanPath.match(/^\/api\/(?:campaigns\/types|contribution-types)\/([^/]+)$/);
  if (typeDeleteMatch && method === 'DELETE') {
    const caller = requirePlatformAdmin(req, res, 'contribution_types_manage');
    if (!caller) return true;

    const typeId = decodeURIComponent(typeDeleteMatch[1]).trim();
    const currentTypes = getMasterContributionTypes();
    const updatedTypes: ContributionTypeConfig[] = currentTypes.map((t) =>
      t.id === typeId ? { ...t, isDeleted: true, enabled: false, deletedAt: new Date().toISOString() } : t
    );
    saveGlobalContributionTypesToDisk(updatedTypes);
    const refreshedDb = loadCampaignsDatabase(tenantId);

    sendJson(
      res,
      200,
      {
        success: true,
        isSoftDeleted: true,
        types: updatedTypes,
        activeTypes: updatedTypes.filter((t) => !t.isDeleted),
        contributions: refreshedDb.contributions,
        campaigns: refreshedDb.campaigns,
        message: 'تم حذف نوع المساهمة وتحديث العمليات المرتبطة به إلى «لم يتم الدفع» بنجاح.',
      },
      req
    );
    return true;
  }

  // Presets: GET / POST /api/campaigns/presets OR /api/donation-presets
  if (cleanPath === '/api/campaigns/presets' || cleanPath === '/api/donation-presets') {
    if (method === 'GET') {
      sendJson(
        res,
        200,
        {
          success: true,
          presets: getGlobalPresetsFromDisk(),
        },
        req
      );
      return true;
    }
    if (method === 'POST' || method === 'PUT') {
      const caller = requirePlatformAdmin(req, res, ['contribution_types_manage', 'content_manage', 'portal_settings_manage']);
      if (!caller) return true;

      try {
        const body = await readLargeJsonBody(req);
        const incoming = Array.isArray(body?.presets) ? body.presets : Array.isArray(body) ? body : [];
        const clean = incoming
          .map((item: any) => (typeof item === 'number' ? item : Number(item?.amount)))
          .filter((n: number) => !isNaN(n) && n > 0);
        saveGlobalPresetsToDisk(clean);
        sendJson(
          res,
          200,
          {
            success: true,
            presets: clean,
          },
          req
        );
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'فشل حفظ المبالغ المقترحة.' }, req);
        return true;
      }
    }
  }

  // ================= 1. GET / POST /api/campaigns =================
  if (cleanPath === '/api/campaigns' || cleanPath === '/api/campaigns/') {
    if (method === 'GET') {
      const isAdminCaller = isCallerTenantAdmin(req, tenantId);
      if (!isAdminCaller) {
        const cacheKey = `campaigns:pub:${tenantId}:${db.lastUpdated || '0'}:${db.campaigns.length}:${db.contributions.length}:${(db.deletedCampaignIds || []).length}`;
        return sendCachedPublicJson(
          req,
          res,
          cacheKey,
          () =>
            stripSecretsDeep({
              success: true,
              tenantId,
              campaigns: db.campaigns,
              contributions: sanitizeCampaignContributionsForCaller(db.contributions, false),
              contributionTypes: db.contributionTypes,
              deletedCampaignIds: db.deletedCampaignIds || [],
              lastUpdated: db.lastUpdated,
            }),
          20_000
        );
      }
      sendJson(
        res,
        200,
        {
          success: true,
          tenantId,
          campaigns: db.campaigns,
          contributions: sanitizeCampaignContributionsForCaller(db.contributions, true),
          contributionTypes: db.contributionTypes,
          deletedCampaignIds: db.deletedCampaignIds || [],
          lastUpdated: db.lastUpdated,
        },
        req
      );
      return true;
    }

    if (method === 'POST') {
      if (!resolveVerifiedCaller(req)) {
        sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول لإنشاء حملة.' }, req);
        return true;
      }
      try {
        const body = await readLargeJsonBody(req);
        const rawCamp = body?.campaign || body || {};
        const targetTenant = normalizeTenantId(rawCamp.tenantId || rawCamp.associationId || headerTenant || queryTenant || tenantId);
        const caller = requireTenantAdmin(req, res, targetTenant, {
          section: 'campaigns',
          action: 'canAdd',
          allowPlatformSubAdminPermission: 'content_manage',
        });
        if (!caller) return true;
        if (caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin') {
          authorizeSuperAdminCloudContextForCurrentRequest();
        }
        authorizeTenantCloudContextForCurrentRequest(targetTenant);

        const mediaErr = validateCampaignMediaUrl(rawCamp.coverImage, false);
        if (mediaErr) {
          sendJson(res, 400, { success: false, error: mediaErr }, req);
          return true;
        }

        const targetDb = await ensureCampaignsHydratedFromCloud(targetTenant);
        const nowIso = new Date().toISOString();
        const initTarget = Number(rawCamp.targetAmount) || 0;
        const newCamp: DonationCampaign = {
          id: rawCamp.id || `camp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: String(rawCamp.title || '').trim(),
          description: String(rawCamp.description || '').trim(),
          targetProject: String(rawCamp.targetProject || '').trim(),
          targetAmount: initTarget,
          collectedAmount: 0,
          progressPercentage: 0,
          coverImage:
            rawCamp.coverImage && String(rawCamp.coverImage).trim()
              ? String(rawCamp.coverImage).trim()
              : 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
          videoUrl:
            rawCamp.videoUrl && typeof rawCamp.videoUrl === 'string' && rawCamp.videoUrl.trim()
              ? rawCamp.videoUrl.trim()
              : undefined,
          startDate: rawCamp.startDate || nowIso.slice(0, 10),
          endDate: rawCamp.endDate || '',
          status: (rawCamp.status || 'active') as CampaignStatus,
          allowOverfunding: rawCamp.allowOverfunding ?? true,
          isVisibleOnStore: rawCamp.isVisibleOnStore !== false,
          createdAt: rawCamp.createdAt || nowIso,
          updatedAt: nowIso,
          tenantId: targetTenant,
          associationId: targetTenant,
        };

        targetDb.deletedCampaignIds = (targetDb.deletedCampaignIds || []).filter((id) => id !== newCamp.id);
        targetDb.campaigns = recalculateCampaignTotals(
          [newCamp, ...targetDb.campaigns.filter((c) => c.id !== newCamp.id)],
          targetDb.contributions || [],
          true
        );
        targetDb.lastUpdated = nowIso;
        const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(targetDb, targetTenant);
        if (!cloudPersisted && hasTenantCloudWriteCapability(targetTenant)) {
          sendJson(
            res,
            502,
            {
              success: false,
              cloudPersisted: false,
              error: 'تعذر حفظ الحملة في قاعدة البيانات السحابية (Firebase Firestore). يرجى المحاولة مرة أخرى.',
            },
            req
          );
          return true;
        }

        const savedCamp = persistedDb.campaigns.find((c) => c.id === newCamp.id) || newCamp;
        sendJson(
          res,
          201,
          {
            success: true,
            cloudPersisted,
            campaign: savedCamp,
            campaigns: persistedDb.campaigns,
          },
          req
        );
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'فشل إنشاء حملة التبرع.' }, req);
        return true;
      }
    }
  }

  // ================= 2. POST /api/campaigns/sync =================
  if ((method === 'POST' || method === 'PUT') && cleanPath === '/api/campaigns/sync') {
    if (!resolveVerifiedCaller(req)) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول للمزامنة.' }, req);
      return true;
    }
    try {
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'campaigns',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const targetDb = await ensureCampaignsHydratedFromCloud(targetTenant, true);
      const deletedSet = new Set<string>(targetDb.deletedCampaignIds || []);

      if (Array.isArray(body?.deletedCampaignIds)) {
        for (const delId of body.deletedCampaignIds) {
          if (delId) deletedSet.add(String(delId));
        }
      }

      if (Array.isArray(body?.campaigns)) {
        const existingById = new Map<string, DonationCampaign>();
        for (const c of targetDb.campaigns || []) {
          if (c && c.id && !deletedSet.has(c.id)) {
            existingById.set(c.id, c);
          }
        }

        const mergedList: DonationCampaign[] = [];
        const seenIds = new Set<string>();

        for (const inc of body.campaigns) {
          if (!inc || !inc.id || deletedSet.has(inc.id)) continue;
          seenIds.add(inc.id);
          const existing = existingById.get(inc.id);
          if (existing) {
            mergedList.push(mergeCampaignRecordsAuthoritatively(existing, inc));
          } else {
            mergedList.push({
              ...inc,
              tenantId: targetTenant,
              associationId: targetTenant,
              updatedAt: inc.updatedAt || inc.createdAt || new Date().toISOString(),
            });
          }
        }

        for (const [id, existing] of existingById.entries()) {
          if (!seenIds.has(id) && !deletedSet.has(id)) {
            mergedList.push(existing);
          }
        }

        targetDb.campaigns = mergedList;
      }
      const rawDeletedCampContribIds = [
        ...(Array.isArray(body?.deletedContributionIds) ? body.deletedContributionIds : []),
        ...(Array.isArray(body?.removedContributionIds) ? body.removedContributionIds : []),
      ].filter(Boolean);
      if (rawDeletedCampContribIds.length > 0 && caller.role !== 'master_super_admin') {
        sendJson(
          res,
          403,
          {
            success: false,
            errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
            error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
          },
          req
        );
        return true;
      }
      if (Array.isArray(body?.contributions)) {
        if (caller.role === 'master_super_admin') {
          targetDb.contributions = body.contributions;
        } else {
          const hasSoftDeleteAttempt = body.contributions.some(
            (inc: any) => inc && (inc.isDeleted === true || inc.deleted === true)
          );
          if (hasSoftDeleteAttempt) {
            sendJson(
              res,
              403,
              {
                success: false,
                errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
                error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
              },
              req
            );
            return true;
          }
          // Strictly non-destructive ID-preserving merge: association admins can NEVER drop existing contributions
          const existingContribMap = new Map<string, CampaignContribution>();
          for (const ex of targetDb.contributions || []) {
            if (ex && ex.id) existingContribMap.set(ex.id, ex);
          }
          const mergedContribs: CampaignContribution[] = [];
          const seenContribIds = new Set<string>();
          for (const inc of body.contributions) {
            if (!inc || !inc.id || seenContribIds.has(inc.id)) continue;
            seenContribIds.add(inc.id);
            const prev = existingContribMap.get(inc.id);
            mergedContribs.push(
              prev
                ? {
                    ...prev,
                    ...inc,
                    tenantId: prev.tenantId || targetTenant,
                    associationId: prev.associationId || targetTenant,
                  }
                : {
                    ...inc,
                    tenantId: inc.tenantId || targetTenant,
                    associationId: inc.associationId || targetTenant,
                  }
            );
          }
          for (const [id, ex] of existingContribMap.entries()) {
            if (!seenContribIds.has(id)) {
              mergedContribs.push(ex);
            }
          }
          targetDb.contributions = mergedContribs;
        }
      }
      if (Array.isArray(body?.contributionTypes)) {
        // Only platform admins can overwrite global contribution types
        if (caller.role === 'master_super_admin' || (caller.role === 'platform_sub_admin' && caller.platformPermissions?.contribution_types_manage)) {
          const sanitizedTypes = body.contributionTypes.map((t: any, i: number) => normalizeContributionType(t, i));
          targetDb.contributionTypes = sanitizedTypes;
          saveGlobalContributionTypesToDisk(sanitizedTypes);
        }
      }
      targetDb.deletedCampaignIds = Array.from(deletedSet);
      targetDb.campaigns = recalculateCampaignTotals(
        targetDb.campaigns || [],
        targetDb.contributions || [],
        Array.isArray(body?.contributions)
      );
      targetDb.lastUpdated = new Date().toISOString();
      const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(
        targetDb,
        targetTenant,
        { syncContributions: true }
      );
      if (!cloudPersisted && hasTenantCloudWriteCapability(targetTenant)) {
        sendJson(
          res,
          502,
          {
            success: false,
            cloudPersisted: false,
            error: 'تعذر حفظ تعديلات الحملات في قاعدة البيانات السحابية. يرجى إعادة المحاولة.',
          },
          req
        );
        return true;
      }

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted,
          tenantId: targetTenant,
          campaigns: persistedDb.campaigns,
          contributions: persistedDb.contributions,
          contributionTypes: persistedDb.contributionTypes,
          lastUpdated: persistedDb.lastUpdated,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'فشل مزامنة بيانات الحملات' }, req);
      return true;
    }
  }

  // ================= 3. CONTRIBUTIONS (/api/campaigns/contributions*) =================
  if (cleanPath === '/api/campaigns/contributions') {
    if (method === 'GET') {
      const isAdminCaller = isCallerTenantAdmin(req, tenantId);
      const qCampId = parsedUrl.searchParams.get('campaignId');
      const qTypeId = parsedUrl.searchParams.get('typeId');
      const qSearch = (parsedUrl.searchParams.get('search') || '').toLowerCase().trim();

      let list = [...db.contributions];
      if (qCampId && qCampId !== 'all') {
        list = list.filter((c) => c.campaignId === qCampId);
      }
      if (qTypeId && qTypeId !== 'all') {
        list = list.filter((c) => c.contributionTypeId === qTypeId);
      }
      if (qSearch) {
        list = list.filter(
          (c) =>
            (c.donorName || '').toLowerCase().includes(qSearch) ||
            (c.campaignTitle || '').toLowerCase().includes(qSearch) ||
            (c.contributionTypeName || '').toLowerCase().includes(qSearch)
        );
      }

      const totalAmount = list
        .filter((c) => isPaidCompletedContribution(c as any))
        .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

      sendJson(
        res,
        200,
        {
          success: true,
          contributions: sanitizeCampaignContributionsForCaller(list, isAdminCaller),
          totalContributionsCount: list.length,
          totalAmountCollected: totalAmount,
        },
        req
      );
      return true;
    }

    if (method === 'POST') {
      if (!enforceRateLimit(req, res, 'campaign_donation_submit', 15, 15 * 60 * 1000)) return true;

      try {
        const body = await readLargeJsonBody(req);
        const targetTenant = normalizeTenantId(body?.tenantId || body?.associationId || tenantId);
        const isAdminCaller = isCallerTenantAdmin(req, targetTenant);

        if (body?.source === 'admin_manual' && !isAdminCaller) {
          sendJson(
            res,
            401,
            { success: false, error: 'غير مصرح: التسجيل اليدوي المباشر مقتصر على إدارة الجمعية.' },
            req
          );
          return true;
        }

        const cleanProofUrl =
          typeof body?.proofImageUrl === 'string' && body.proofImageUrl.trim()
            ? body.proofImageUrl.trim()
            : typeof body?.receiptUrl === 'string' && body.receiptUrl.trim()
            ? body.receiptUrl.trim()
            : undefined;

        const proofErr = validateCampaignMediaUrl(cleanProofUrl, true);
        if (proofErr) {
          sendJson(res, 400, { success: false, error: proofErr }, req);
          return true;
        }

        const targetDb = await ensureCampaignsHydratedFromCloud(targetTenant, true);

        let campaign = targetDb.campaigns.find((c) => c.id === body?.campaignId);
        if (!campaign) {
          const nourDb = await ensureCampaignsHydratedFromCloud('tenant_nour');
          campaign = nourDb.campaigns.find((c) => c.id === body?.campaignId);
        }

        const masterTypes = getMasterContributionTypes();
        const matchedType =
          masterTypes.find((t) => t.id === body?.contributionTypeId) ||
          targetDb.contributionTypes.find((t) => t.id === body?.contributionTypeId) || {
            id: body?.contributionTypeId || 'type-charity-donation',
            nameAr: body?.contributionTypeName || 'تبرع ومساعدة خيرية',
            isFinancial: true,
          };

        const MIN_CAMPAIGN_DONATION_AMOUNT = 100;
        const rawAmount = body?.amount;
        const isValidAmountType =
          typeof rawAmount === 'number' ||
          (typeof rawAmount === 'string' && rawAmount.trim() !== '');
        const parsedAmount = isValidAmountType ? Number(rawAmount) : Number.NaN;
        if (matchedType.isFinancial !== false) {
          if (body?.source === 'admin_manual' && isAdminCaller) {
            if (!isValidAmountType || !Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 100_000_000) {
              sendJson(res, 400, { success: false, error: 'يرجى إدخال مبلغ صحيح أكبر من صفر.' }, req);
              return true;
            }
          } else if (
            !isValidAmountType ||
            !Number.isFinite(parsedAmount) ||
            parsedAmount < MIN_CAMPAIGN_DONATION_AMOUNT ||
            parsedAmount > 10_000_000
          ) {
            sendJson(res, 400, { success: false, error: 'الحد الأدنى لمبلغ التبرع هو 100 درهم' }, req);
            return true;
          }
        }

        // Security: unauthenticated / non-admin donors CANNOT self-approve a contribution as 'completed'
        const enforcedStatus = isAdminCaller && body?.status ? body.status : 'pending';
        const isEnforcedPaid = enforcedStatus === 'completed';
        const isEnforcedUnpaidOrRejected = enforcedStatus === 'unpaid' || enforcedStatus === 'rejected';
        const enforcedPaymentStatus = isEnforcedPaid ? 'paid' : enforcedStatus;

        const now = new Date();
        const newContribution: CampaignContribution = {
          id: body?.id || `cc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          campaignId: String(body?.campaignId || campaign?.id || ''),
          campaignTitle: campaign?.title || body?.campaignTitle || 'حملة تبرع',
          donorName: body?.isAnonymous ? 'فاعل خير' : String(body?.donorName || 'فاعل خير').trim(),
          donorPhone: body?.donorPhone ? String(body.donorPhone).trim() : '',
          isAnonymous: Boolean(body?.isAnonymous),
          contributionTypeId: matchedType.id,
          contributionTypeName: matchedType.nameAr,
          isFinancial: matchedType.isFinancial,
          amount: matchedType.isFinancial ? parsedAmount : 0,
          date: now.toISOString().slice(0, 10),
          time: now.toTimeString().slice(0, 8),
          createdAt: now.toISOString(),
          status: enforcedStatus as any,
          isPaid: isEnforcedPaid,
          paymentStatus: enforcedPaymentStatus,
          isNegative: isEnforcedUnpaidOrRejected,
          amountSign: isEnforcedUnpaidOrRejected ? '-' : '+',
          paymentMethod: body?.paymentMethod || 'bank_transfer',
          notes: body?.notes ? String(body.notes).trim() : '',
          proofImageUrl: cleanProofUrl,
          receiptUrl: cleanProofUrl,
          tenantId: targetTenant,
          associationId: targetTenant,
        };

        targetDb.contributions = [
          newContribution,
          ...targetDb.contributions.filter((c) => c.id !== newContribution.id),
        ];
        targetDb.campaigns = recalculateCampaignTotals(targetDb.campaigns, targetDb.contributions);
        targetDb.lastUpdated = now.toISOString();
        const { db: persistedDb, cloudPersisted: contribCloudPersisted } =
          await persistCampaignsDatabaseAndCloud(targetDb, targetTenant, { syncContributions: true });
        if (isAdminCaller && !contribCloudPersisted && hasTenantCloudWriteCapability(targetTenant)) {
          sendJson(
            res,
            502,
            {
              success: false,
              cloudPersisted: false,
              error: 'تعذر حفظ المساهمة في قاعدة البيانات السحابية. يرجى إعادة المحاولة.',
            },
            req
          );
          return true;
        }
        targetDb.campaigns = persistedDb.campaigns;
        targetDb.contributions = persistedDb.contributions;

        // Persist linked MemberContribution (and FinancialOperation ONLY if confirmed/completed by verified admin)
        if (newContribution.isFinancial !== false && Number(newContribution.amount) > 0) {
          try {
            const recordsDb = readTenantRecordsFromDisk(targetTenant);
            const newOpId = `op-camp-${newContribution.id}`;
            const memberContribId = `contrib-don-${newContribution.id}`;

            const contribExists = recordsDb.contributions.some(
              (c: any) => c && (c.id === memberContribId || c.financialOperationId === newOpId)
            );
            if (!contribExists) {
              const newMemberContribution = {
                id: memberContribId,
                memberId: newContribution.isAnonymous ? 'anonymous-donor' : `donor-${Date.now().toString(36)}`,
                memberCode: newContribution.isAnonymous ? 'فاعل خير' : 'متبرع',
                memberName: newContribution.donorName || 'فاعل خير',
                amount: Number(newContribution.amount),
                date: newContribution.date,
                time: newContribution.time,
                createdAt: newContribution.createdAt,
                status: enforcedStatus,
                isPaid: isEnforcedPaid,
                paymentStatus: enforcedPaymentStatus,
                isNegative: isEnforcedUnpaidOrRejected,
                amountSign: isEnforcedUnpaidOrRejected ? '-' : '+',
                category: 'donation',
                contributionTypeId: newContribution.contributionTypeId,
                contributionTypeName: newContribution.contributionTypeName,
                paymentMethod: newContribution.paymentMethod || 'bank_transfer',
                notes: `تبرع لحملة: ${newContribution.campaignTitle}${newContribution.notes ? ` - ${newContribution.notes}` : ''}`,
                financialOperationId: newOpId,
                tenantId: targetTenant,
                associationId: targetTenant,
                campaignId: newContribution.campaignId,
                campaignTitle: newContribution.campaignTitle,
                donorPhone: newContribution.donorPhone,
                isAnonymous: newContribution.isAnonymous,
                proofImageUrl: cleanProofUrl,
                receiptUrl: cleanProofUrl,
              };
              recordsDb.contributions = [newMemberContribution, ...recordsDb.contributions];
            }

            if (enforcedStatus === 'completed') {
              const opExists = recordsDb.operations.some((op: any) => op && op.id === newOpId);
              if (!opExists) {
                const newOperation = {
                  id: newOpId,
                  code: `OP-${now.getFullYear()}-${String(recordsDb.operations.length + 1).padStart(3, '0')}`,
                  type: 'income',
                  category: 'donation',
                  title: `تبرع لحملة: ${newContribution.campaignTitle} (${newContribution.donorName})`,
                  description: `مساهمة (${newContribution.contributionTypeName || 'تبرع مالي'}) - طريقة الدفع: ${newContribution.paymentMethod || 'نقداً'}`,
                  amount: Number(newContribution.amount),
                  date: newContribution.date,
                  paymentMethod: newContribution.paymentMethod || 'bank_transfer',
                  memberName: newContribution.donorName || 'فاعل خير',
                  proofUrls: cleanProofUrl ? [cleanProofUrl] : undefined,
                  addedBy: newContribution.donorName || 'فاعل خير',
                  createdAt: newContribution.createdAt,
                  tenantId: targetTenant,
                  associationId: targetTenant,
                  status: 'completed',
                  isPaid: true,
                  paymentStatus: 'paid',
                };
                recordsDb.operations = [newOperation, ...recordsDb.operations];
              }
            }

            writeTenantRecordsToDisk(recordsDb, targetTenant, true);
          } catch (syncErr) {
            console.warn('[CampaignsDB] Error syncing new contribution to tenant records:', syncErr);
          }
        }

        const updatedCamp = targetDb.campaigns.find((c) => c.id === newContribution.campaignId) || campaign;

        sendJson(
          res,
          201,
          {
            success: true,
            message:
              enforcedStatus === 'completed'
                ? 'تم تسجيل وتوثيق تبرعكم بنجاح! جزاكم الله خيراً.'
                : 'تم استلام طلب تبرعكم وهو قيد المراجعة والاعتماد من طرف إدارة الجمعية.',
            contribution: newContribution,
            campaign: updatedCamp,
            tenantId: targetTenant,
            associationId: targetTenant,
          },
          req
        );
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'فشل تسجيل المساهمة.' }, req);
        return true;
      }
    }
  }

  const contribIdMatch = cleanPath.match(/^\/api\/campaigns\/contributions\/([^/]+)$/);
  if (contribIdMatch && method === 'DELETE') {
    const caller = requireTenantAdmin(req, res, tenantId, {
      section: 'campaigns',
      action: 'canDelete',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    // Strictly forbid association admins (primary & secondary) from deleting contributions across all associations
    if (caller.role !== 'master_super_admin') {
      sendJson(
        res,
        403,
        {
          success: false,
          errorCode: 'CONTRIBUTION_DELETION_FORBIDDEN',
          error: 'Access Denied (403 Forbidden): حذف المساهمات والانخراطات ممنوع نهائياً لأدمن الجمعية.',
        },
        req
      );
      return true;
    }

    const contribId = decodeURIComponent(contribIdMatch[1]).trim();
    db.contributions = db.contributions.map((c) =>
      c.id === contribId
        ? {
            ...c,
            status: 'unpaid',
            paymentStatus: 'unpaid',
            isPaid: false,
            isNegative: true,
            amountSign: '-',
          }
        : c
    );
    db.campaigns = recalculateCampaignTotals(db.campaigns, db.contributions, true);
    db.lastUpdated = new Date().toISOString();
    const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(db, tenantId, {
      syncContributions: true,
    });
    if (!cloudPersisted && hasTenantCloudWriteCapability(tenantId)) {
      sendJson(
        res,
        502,
        {
          success: false,
          cloudPersisted: false,
          error: 'تعذر حفظ إلغاء المساهمة في قاعدة البيانات السحابية. يرجى إعادة المحاولة.',
        },
        req
      );
      return true;
    }

    try {
      const recordsDb = readTenantRecordsFromDisk(tenantId);
      const linkedOpId = `op-camp-${contribId}`;
      recordsDb.contributions = (recordsDb.contributions || []).map((mc: any) =>
        mc && (mc.id === `contrib-don-${contribId}` || mc.id === contribId || mc.financialOperationId === linkedOpId)
          ? {
              ...mc,
              status: 'unpaid',
              paymentStatus: 'unpaid',
              isPaid: false,
              isNegative: true,
              amountSign: '-',
            }
          : mc
      );
      recordsDb.operations = (recordsDb.operations || []).map((op: any) =>
        op && op.id === linkedOpId
          ? {
              ...op,
              status: 'unpaid',
              paymentStatus: 'unpaid',
              isPaid: false,
              isNegative: true,
              amountSign: '-',
            }
          : op
      );
      const savedRecords = writeTenantRecordsToDisk(recordsDb, tenantId, true);
      await Promise.all([
        syncTenantCollectionToFirebaseServer('contributions', tenantId, savedRecords.contributions).catch(() => {}),
        syncTenantCollectionToFirebaseServer('operations', tenantId, savedRecords.operations).catch(() => {}),
      ]);
    } catch {}

    sendJson(
      res,
      200,
      {
        success: true,
        cloudPersisted,
        contributions: persistedDb.contributions,
        campaigns: persistedDb.campaigns,
      },
      req
    );
    return true;
  }

  // ================= 4. CAMPAIGN VISIBILITY & STATUS & CRUD =================
  const visMatch = cleanPath.match(/^\/api\/campaigns\/([^/]+)\/visibility$/);
  if (visMatch && (method === 'PATCH' || method === 'PUT' || method === 'POST')) {
    const caller = requireTenantAdmin(req, res, tenantId, {
      section: 'campaigns',
      action: 'canEdit',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    const campaignId = decodeURIComponent(visMatch[1]).trim();
    const body = await readLargeJsonBody(req).catch(() => ({}));
    const idx = db.campaigns.findIndex((c) => c.id === campaignId);
    if (idx === -1) {
      sendJson(res, 404, { success: false, error: 'الحملة غير موجودة.' }, req);
      return true;
    }
    const current = db.campaigns[idx];
    const nextVis =
      typeof body?.isVisibleOnStore === 'boolean'
        ? body.isVisibleOnStore
        : !(current.isVisibleOnStore !== false);
    db.campaigns[idx] = {
      ...current,
      isVisibleOnStore: nextVis,
      updatedAt: new Date().toISOString(),
    };
    db.lastUpdated = new Date().toISOString();
    const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(db, tenantId);
    if (!cloudPersisted && hasTenantCloudWriteCapability(tenantId)) {
      sendJson(
        res,
        502,
        {
          success: false,
          cloudPersisted: false,
          error: 'تعذر حفظ حالة ظهور الحملة في قاعدة البيانات السحابية (Firebase Firestore).',
        },
        req
      );
      return true;
    }
    sendJson(
      res,
      200,
      {
        success: true,
        cloudPersisted,
        campaign: persistedDb.campaigns.find((c) => c.id === campaignId) || persistedDb.campaigns[idx],
        campaigns: persistedDb.campaigns,
        message: nextVis ? 'تم تفعيل ظهور الحملة على المتجر.' : 'تم إخفاء الحملة من المتجر.',
      },
      req
    );
    return true;
  }

  const statusMatch = cleanPath.match(/^\/api\/campaigns\/([^/]+)\/status$/);
  if (statusMatch && (method === 'PATCH' || method === 'PUT' || method === 'POST')) {
    const caller = requireTenantAdmin(req, res, tenantId, {
      section: 'campaigns',
      action: 'canEdit',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    const campaignId = decodeURIComponent(statusMatch[1]).trim();
    const body = await readLargeJsonBody(req).catch(() => ({}));
    const idx = db.campaigns.findIndex((c) => c.id === campaignId);
    if (idx === -1) {
      sendJson(res, 404, { success: false, error: 'الحملة غير موجودة.' }, req);
      return true;
    }
    const current = db.campaigns[idx];
    const nextStatus: CampaignStatus =
      body?.status === 'active' || body?.status === 'paused' || body?.status === 'completed'
        ? body.status
        : current.status === 'active'
        ? 'paused'
        : 'active';
    db.campaigns[idx] = {
      ...current,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    db.lastUpdated = new Date().toISOString();
    const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(db, tenantId);
    if (!cloudPersisted && hasTenantCloudWriteCapability(tenantId)) {
      sendJson(
        res,
        502,
        {
          success: false,
          cloudPersisted: false,
          error: 'تعذر حفظ حالة الحملة في قاعدة البيانات السحابية (Firebase Firestore).',
        },
        req
      );
      return true;
    }
    sendJson(
      res,
      200,
      {
        success: true,
        cloudPersisted,
        campaign: persistedDb.campaigns.find((c) => c.id === campaignId) || persistedDb.campaigns[idx],
        campaigns: persistedDb.campaigns,
      },
      req
    );
    return true;
  }

  const campItemMatch = cleanPath.match(/^\/api\/campaigns\/([^/]+)$/);
  if (
    campItemMatch &&
    !['sync', 'contributions', 'contribution-types', 'types', 'presets'].includes(campItemMatch[1])
  ) {
    const campaignId = decodeURIComponent(campItemMatch[1]).trim();

    if (method === 'PUT' || method === 'PATCH') {
      if (!resolveVerifiedCaller(req)) {
        sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
        return true;
      }
      try {
        const body = await readLargeJsonBody(req);
        const incoming = body?.campaign || body || {};
        const targetTenant = normalizeTenantId(incoming.tenantId || incoming.associationId || headerTenant || queryTenant || tenantId);
        const caller = requireTenantAdmin(req, res, targetTenant, {
          section: 'campaigns',
          action: 'canEdit',
          allowPlatformSubAdminPermission: 'content_manage',
        });
        if (!caller) return true;

        const mediaErr = validateCampaignMediaUrl(incoming.coverImage, false);
        if (mediaErr) {
          sendJson(res, 400, { success: false, error: mediaErr }, req);
          return true;
        }

        const targetDb = await ensureCampaignsHydratedFromCloud(targetTenant);

        let idx = targetDb.campaigns.findIndex((c) => c.id === campaignId);
        if (idx === -1 && targetTenant !== 'tenant_nour') {
          const nourDb = await ensureCampaignsHydratedFromCloud('tenant_nour');
          const nourCamp = nourDb.campaigns.find((c) => c.id === campaignId);
          if (nourCamp) {
            targetDb.campaigns.push({ ...nourCamp, tenantId: targetTenant, associationId: targetTenant });
            idx = targetDb.campaigns.length - 1;
          }
        }

        if (idx === -1) {
          sendJson(res, 404, { success: false, error: 'الحملة غير موجودة.' }, req);
          return true;
        }

        const currentCamp = targetDb.campaigns[idx];
        let resolvedVideoUrl = currentCamp.videoUrl;
        if (incoming.videoUrl !== undefined) {
          if (typeof incoming.videoUrl === 'string' && incoming.videoUrl.trim()) {
            resolvedVideoUrl = incoming.videoUrl.trim();
          } else if (incoming.clearVideo === true || incoming.videoUrl === null || incoming.videoUrl === '') {
            resolvedVideoUrl = undefined;
          }
        }

        const resolvedCoverImage =
          incoming.coverImage && typeof incoming.coverImage === 'string' && incoming.coverImage.trim()
            ? incoming.coverImage.trim()
            : currentCamp.coverImage;

        const nowIso = new Date().toISOString();
        const nextTarget = incoming.targetAmount !== undefined ? Number(incoming.targetAmount) : currentCamp.targetAmount;
        const updatedRecord: DonationCampaign = {
          ...currentCamp,
          ...incoming,
          coverImage: resolvedCoverImage,
          videoUrl: resolvedVideoUrl,
          targetAmount: nextTarget,
          id: campaignId,
          tenantId: targetTenant,
          associationId: targetTenant,
          updatedAt: nowIso,
        };
        delete (updatedRecord as any).clearVideo;

        targetDb.campaigns[idx] = updatedRecord;
        targetDb.campaigns = recalculateCampaignTotals(targetDb.campaigns, targetDb.contributions || [], true);
        targetDb.lastUpdated = nowIso;
        const { db: persistedDb, cloudPersisted } = await persistCampaignsDatabaseAndCloud(targetDb, targetTenant);
        if (!cloudPersisted && hasTenantCloudWriteCapability(targetTenant)) {
          sendJson(
            res,
            502,
            {
              success: false,
              cloudPersisted: false,
              error: 'تعذر حفظ تعديلات الحملة في قاعدة البيانات السحابية (Firebase Firestore). يرجى المحاولة مرة أخرى.',
            },
            req
          );
          return true;
        }

        const savedCamp = persistedDb.campaigns.find((c) => c.id === campaignId) || persistedDb.campaigns[idx];
        sendJson(
          res,
          200,
          {
            success: true,
            cloudPersisted,
            campaign: savedCamp,
            campaigns: persistedDb.campaigns,
          },
          req
        );
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'فشل تحديث الحملة.' }, req);
        return true;
      }
    }

    if (method === 'DELETE') {
      const targetTenant = normalizeTenantId(headerTenant || queryTenant || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'campaigns',
        action: 'canDelete',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      if (caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin') {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      authorizeTenantCloudContextForCurrentRequest(targetTenant);

      // Load local DB directly (avoid slow forced full-collection Firestore scans prior to deleting)
      const prevDb = loadCampaignsDatabase(targetTenant);
      const targetCampaign = prevDb.campaigns.find((c) => c.id === campaignId);
      const removedContribs = prevDb.contributions.filter((c) => c.campaignId === campaignId);
      const removedContribIds = removedContribs.map((c) => c.id).filter(Boolean);

      const mediaUrlsToDelete: Array<string | undefined> = [
        targetCampaign?.coverImage,
        targetCampaign?.videoUrl,
        ...removedContribs.flatMap((c) => [c.proofImageUrl, c.receiptUrl]),
      ];

      const deletedSet = new Set<string>(Array.isArray(prevDb.deletedCampaignIds) ? prevDb.deletedCampaignIds : []);
      deletedSet.add(campaignId);
      const nextDeletedCampaignIds = Array.from(deletedSet);
      const nowIso = new Date().toISOString();

      const nextDb: CampaignsDatabase = {
        ...prevDb,
        campaigns: (prevDb.campaigns || []).filter((c) => c && c.id && !deletedSet.has(c.id)),
        contributions: (prevDb.contributions || []).filter((c) => c && c.campaignId !== campaignId),
        deletedCampaignIds: nextDeletedCampaignIds,
        lastUpdated: nowIso,
      };

      // Direct O(1) Firestore deletion of target campaign doc + bundle update + linked contribution docs in parallel
      const primaryCampaignDocId = `${targetTenant}_${campaignId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const legacyPortalCampaignDocId =
        targetTenant === 'tenant_nour'
          ? `portal_${campaignId}`.replace(/[^a-zA-Z0-9_.-]/g, '_')
          : null;

      const [campaignDocOk, bundleOk, contribsOk] = await Promise.all([
        deleteDocFromFirebaseServer('campaigns', primaryCampaignDocId, targetTenant).catch(() => false),
        saveDocToFirebaseServer('settings', `${targetTenant}_campaigns_bundle`, {
          tenantId: targetTenant,
          campaigns: nextDb.campaigns,
          removedIds: nextDeletedCampaignIds,
          lastUpdated: nowIso,
          _updatedAt: nowIso,
        }).catch(() => false),
        removedContribIds.length > 0
          ? Promise.all(
              removedContribIds.map((cid) =>
                deleteDocFromFirebaseServer(
                  'campaign_contributions',
                  `${targetTenant}_${cid}`.replace(/[^a-zA-Z0-9_.-]/g, '_'),
                  targetTenant
                ).catch(() => false)
              )
            ).then((results) => results.every(Boolean))
          : Promise.resolve(true),
        ...(legacyPortalCampaignDocId && legacyPortalCampaignDocId !== primaryCampaignDocId
          ? [deleteDocFromFirebaseServer('campaigns', legacyPortalCampaignDocId, targetTenant).catch(() => true)]
          : []),
      ]);

      const cloudPersisted = Boolean(campaignDocOk && bundleOk && contribsOk);
      if (!cloudPersisted && hasTenantCloudWriteCapability(targetTenant)) {
        sendJson(
          res,
          502,
          {
            success: false,
            cloudPersisted: false,
            error: 'تعذر حذف الحملة من قاعدة البيانات السحابية (Firebase Firestore). يرجى المحاولة مرة أخرى.',
          },
          req
        );
        return true;
      }

      // Commit atomically to disk and invalidate caches ONLY after cloud deletion succeeds
      saveCampaignsDatabase(nextDb, targetTenant, false);
      lastCloudHydrationByTenant.set(targetTenant, Date.now());

      // Run orphaned media cleanup in background so deletion responds immediately
      if (mediaUrlsToDelete.filter(Boolean).length > 0) {
        deleteMediaUrlsFromServerAndCloud(mediaUrlsToDelete, targetTenant).catch(() => {});
      }

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted,
          deletedId: campaignId,
          campaigns: nextDb.campaigns,
          contributions: sanitizeCampaignContributionsForCaller(nextDb.contributions, true),
          deletedCampaignIds: nextDeletedCampaignIds,
          lastUpdated: nextDb.lastUpdated,
          message: 'تم حذف الحملة وملفاتها نهائياً بنجاح.',
        },
        req
      );
      return true;
    }
  }

  sendJson(res, 404, { success: false, error: 'مسار الحملات غير موجود.' }, req);
  return true;
}
