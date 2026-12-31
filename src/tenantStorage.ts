import { 
  AssociationTenant, 
  AssociationOwner, 
  AssociationStatus,
  AssociationLegalDocument,
  PlatformMasterStats, 
  SubscriptionTier,
  CurrentAdminSession,
  AssociationSettings,
  Member,
  FinancialOperation,
  ActivityItem,
  DonationCampaign,
  MemberContribution,
  CampaignContribution,
  SubAdmin,
  BoardMember,
  AuditLog,
  UserRole,
  DEFAULT_DONATION_PRESETS,
  MasterAdminSession
} from './types';
import { 
  initialMembers, 
  initialBoardMembers, 
  initialContributions, 
  initialOperations, 
  initialActivities, 
  initialSettings, 
  initialRegistrationFields, 
  initialUIElements, 
  initialPolls, 
  initialMemberCardSettings, 
  initialSubAdmins, 
  initialCampaigns, 
  initialCampaignContributions, 
  initialContributionTypes, 
  defaultStoreThemeColors
} from './initialData';
import { hashPasswordSync, generateSalt, verifyPasswordAnyFormat, authenticateMember } from './security';
import { loadData, saveData, saveActivities, saveCampaigns, saveSettings, getStoredContributionTypes, getStoredUIElements, KEYS, saveCurrentAdminSession, clearCurrentAdminSession, getStoredMembers, saveMembers, saveBoardMembers, getStoredSubAdmins, saveSubAdmins, saveRegistrationFields, saveUIElements, saveAuditLogs, saveLoggedInMemberId, clearLoggedInMemberId, clonePollsFromMasterForTenant, savePolls, getStoredActivities, getStoredOperations, getStoredContributions, getStoredCampaignContributions, getStoredCampaigns } from './storage';
import { cloneReferenceActivitiesForNewTenant } from './utils/referenceContentVersioning';
import { calculateUnifiedAssociationFinancials } from './utils/transparencyUtils';
import { firestoreSyncService } from './services/firestoreSyncService';
import { campaignsApi } from './api/campaignsApi';
import {
  auth,
  db,
  getAllFromFirestore,
  getFromFirestore,
  getFirebaseIdTokenHeader,
  deleteFromFirebaseStorage,
  deleteTenantStorageFolder,
} from './firebase';
import { doc, getDoc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { ensurePermanentImageUrl } from './api/imageApi';
import {
  extractRecordTimestampMs,
  getLocalMutationTimestamp,
  recordLocalMutationTimestamp,
} from './utils/mediaPersistenceGuard';
import { dedupeInFlight, extractAuthoritativeTimestampMs } from './utils/cacheSyncManager';
import { setTenantAuthToken, clearMasterAuthToken, getMasterAuthToken, getEffectiveAuthTokenForTenant } from './authSessionClient';
import { getCurrencyByCode, getCurrencyForCountry, resolveAssociationCurrency, resolveCountryIsoCode } from './utils/currencyEngine';
import { getDefaultLanguageForCountry, hasArabicText, isSupportedLanguage } from './utils/languageEngine';

export const MASTER_TEMPLATE_TENANT_ID = 'tenant_nour';

export const TENANT_DATA_KEYS = {
  CURRENT_ADMIN_SESSION: 'current_admin_session',
  SUB_ADMINS: 'sub_admins',
  MEMBERS: 'members',
  OPERATIONS: 'financial_operations',
  CONTRIBUTIONS: 'member_contributions',
  ACTIVITIES: 'activities',
  SETTINGS: 'settings',
  AUDIT_LOGS: 'audit_logs',
  CAMPAIGNS: 'donation_campaigns',
  CAMPAIGN_CONTRIBUTIONS: 'campaign_contributions',
};

const TENANT_STORAGE_KEYS = {
  ALL_TENANTS: 'chayef_all_tenants_v2',
  ALL_OWNERS: 'chayef_all_owners_v2',
  ACTIVE_TENANT_ID: 'chayef_active_tenant_id_v2',
  MASTER_ADMIN_SESSION: 'chayef_master_admin_session_v2',
  DELETED_TENANT_IDS: 'chayef_deleted_tenant_ids_v1',
};

export interface TenantRegistrationOutcome {
  ok: boolean;
  authToken: string | null;
  tenant?: AssociationTenant;
  error?: string;
  errorCode?: string;
}

const pendingTenantRegistrations = new Map<string, Promise<string | null>>();
const pendingTenantRegistrationOutcomes = new Map<string, Promise<TenantRegistrationOutcome>>();

/**
 * Ensures any newly created association tenant registration has finished
 * POST /api/tenants so its server-signed authToken is ready before checkout.
 */
export async function ensureTenantRegisteredAndAuthed(tenantId: string): Promise<string | null> {
  if (!tenantId) return null;
  const inFlight = pendingTenantRegistrations.get(tenantId);
  if (inFlight) {
    try {
      await inFlight;
    } catch {}
  }
  return getEffectiveAuthTokenForTenant(tenantId);
}

/**
 * Awaits the authoritative server + Firebase persistence of a newly created association.
 * Returns { ok: false, error } if the server/Firebase rejected or could not persist the account.
 */
export async function waitForTenantRegistrationResult(
  tenantId: string
): Promise<TenantRegistrationOutcome> {
  if (!tenantId) {
    return { ok: false, authToken: null, error: 'معرف الجمعية غير صالح.' };
  }
  const inFlight = pendingTenantRegistrationOutcomes.get(tenantId);
  if (inFlight) {
    return inFlight;
  }
  const token = getEffectiveAuthTokenForTenant(tenantId);
  return { ok: true, authToken: token };
}

// Pre-seeded Demo Associations
export const defaultTenants: AssociationTenant[] = [
  {
    id: MASTER_TEMPLATE_TENANT_ID,
    name: 'جمعية النور للتنمية والتضامن',
    nameFr: 'Association An-Nour pour le Développement et la Solidarité',
    nameEn: 'An-Nour Association for Development and Solidarity',
    country: 'المغرب',
    city: 'الدار البيضاء',
    slug: 'nour',
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
    ownerId: 'owner_nour_master',
    ownerUsername: 'nour2024',
    ownerName: 'أحمد المنصوري (رئيس الجمعية)',
    ownerPhone: '0661000001',
    status: 'active',
    createdAt: '2024-01-01T00:00:00.000Z',
    subscriptionStartedAt: '2026-01-01T00:00:00.000Z',
    subscriptionExpiresAt: '2027-01-01T00:00:00.000Z',
    activationFeePaid: 199,
    activationFeeCurrency: 'MAD',
    activationFeeDate: '2026-01-01T00:00:00.000Z',
    tier: 'pro',
    monthlyFee: 399,
    isTemplate: true,
    isVisibleOnPublicPortal: true,
    enablePublicDonations: true,
    tagline: 'الشفافية والتكافل والتنمية المجتمعية المستدامة (القالب الأساسي Master Template)',
    stats: {
      membersCount: 14,
      activitiesCount: 8,
      campaignsCount: 3,
    },
  },
  {
    id: 'tenant_amal',
    name: 'جمعية الأمل لرعاية الأيتام والتنمية الاجتماعية',
    nameFr: 'Association Al Amal pour la Protection des Orphelins',
    nameEn: 'Al Amal Association for Orphan Care',
    country: 'المغرب',
    city: 'الرباط',
    slug: 'amal',
    logoUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1532629345422-7515f3d16bb6?auto=format&fit=crop&w=1600&q=80',
    ownerId: 'owner_amal_khadija',
    ownerUsername: 'amal2024',
    ownerName: 'خديجة العلمي',
    ownerPhone: '0662000002',
    status: 'active',
    createdAt: '2024-03-15T10:30:00.000Z',
    tier: 'basic',
    monthlyFee: 199,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    tagline: 'رعاية الأيتام والنهوض بالتعليم والتكافل المجتمعي',
    stats: {
      membersCount: 8,
      activitiesCount: 4,
      campaignsCount: 2,
    },
  },
  {
    id: 'tenant_1789045972557_t35i',
    name: 'جمعية أطلس للتنمية والأعمال الاجتماعية',
    nameFr: "Association Atlas pour le Développement et l'Action Sociale",
    nameEn: 'Atlas Association for Development',
    country: 'المغرب',
    city: 'خنيفرة',
    slug: 'atlas-khenifra',
    logoUrl: 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
    ownerId: 'owner_1789045972557_8ycr',
    ownerUsername: 'atlas2024',
    ownerName: 'يوسف الرباحي',
    ownerPhone: '0612458765',
    status: 'active',
    createdAt: '2024-04-10T09:00:00.000Z',
    tier: 'pro',
    monthlyFee: 299,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    tagline: 'تأهيل دور الأيتام، فك العزلة عن القرى الجبلية، والمبادرات الصحية والتعليمية',
    stats: {
      membersCount: 12,
      activitiesCount: 6,
      campaignsCount: 3,
    },
  },
  {
    id: 'tenant_1789212385161_k79d',
    name: 'جمعية البر والإحسان للتضامن الإنساني',
    nameFr: 'Association Al-Birr pour la Solidarité Humaine',
    nameEn: 'Al-Birr Association for Human Solidarity',
    country: 'المغرب',
    city: 'مراكش',
    slug: 'albir-marrakech',
    logoUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1200&q=80',
    ownerId: 'owner_1789212385161_ud49',
    ownerName: 'سليمان بن',
    ownerPhone: '+212 6 89 56 23 56',
    status: 'active',
    createdAt: '2024-05-12T14:30:00.000Z',
    tier: 'pro',
    monthlyFee: 349,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    tagline: 'قوافل الإغاثة الشتوية، إفطار الصائم، ومشاريع كفالة الأيتام والأسر المعوزة',
    stats: {
      membersCount: 15,
      activitiesCount: 5,
      campaignsCount: 2,
    },
  },
  {
    id: 'tenant_ihsan_sa',
    name: 'جمعية الإحسان للتنمية والتكافل الاجتماعي',
    nameFr: 'Association Al-Ihsan pour le Développement',
    nameEn: 'Al-Ihsan Society for Social Solidarity',
    country: 'السعودية',
    city: 'الرياض',
    slug: 'al-ihsan-sa',
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1559027615-cd4628902d4a?auto=format&fit=crop&w=1200&q=80',
    ownerId: 'owner_ihsan_sa',
    ownerName: 'عبدالرحمن بن سعود',
    ownerPhone: '+966501234567',
    status: 'active',
    createdAt: '2024-06-01T10:00:00.000Z',
    tier: 'enterprise',
    monthlyFee: 599,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    tagline: 'مشاريع التمكين المجتمعي، سلال العطاء، ودعم الأسر المتعففة والطلاب',
    stats: {
      membersCount: 24,
      activitiesCount: 7,
      campaignsCount: 2,
    },
  },
  {
    id: 'tenant_takafol_eg',
    name: 'جمعية تكافل وبناء للرعاية والتنمية',
    nameFr: 'Association Takaful et Construction',
    nameEn: 'Takaful & Building Society',
    country: 'مصر',
    city: 'القاهرة',
    slug: 'takafol-cairo',
    logoUrl: 'https://images.unsplash.com/photo-1532629345422-7515f3d16bb6?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1532629345422-7515f3d16bb6?auto=format&fit=crop&w=1200&q=80',
    ownerId: 'owner_takafol_eg',
    ownerName: 'محمود حسن الشريف',
    ownerPhone: '+201012345678',
    status: 'active',
    createdAt: '2024-07-01T11:00:00.000Z',
    tier: 'pro',
    monthlyFee: 299,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    tagline: 'تنمية القرى الأكثر احتياجاً، تيسير الزواج، والقوافل الطبية المجانية',
    stats: {
      membersCount: 18,
      activitiesCount: 6,
      campaignsCount: 2,
    },
  },
  {
    id: 'tenant_1792430222354_klrf',
    name: 'جمعية بسمة للتنمية',
    nameFr: 'Association Basma pour le Développement',
    nameEn: 'Basma Association for Development',
    country: 'المغرب',
    city: 'فاس',
    slug: 'assoc-1792430222354',
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
    ownerId: 'owner_1792430222354_0140',
    ownerName: 'سعيد الفاسي',
    ownerPhone: '0611223344',
    status: 'active',
    paymentVerified: true,
    createdAt: '2026-10-19T17:17:02.354Z',
    tier: 'pro',
    monthlyFee: 299,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    enablePublicDonations: true,
    tagline: 'الشفافية والتكافل والتنمية المجتمعية المستدامة',
    stats: {
      membersCount: 1,
      activitiesCount: 8,
      campaignsCount: 3,
    },
  },
  {
    id: 'tenant_borj_nador',
    name: 'جمعية برج الناضور',
    nameFr: 'Association Borj Nador',
    nameEn: 'Borj Nador Association',
    country: 'المغرب',
    city: 'الناظور',
    slug: 'borj-nador',
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
    ownerId: 'owner_borj_nador',
    ownerName: 'مسؤول جمعية برج الناضور',
    ownerPhone: '0661000101',
    status: 'active',
    paymentVerified: true,
    createdAt: '2026-10-19T18:00:00.000Z',
    tier: 'pro',
    monthlyFee: 299,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    enablePublicDonations: true,
    tagline: 'العمل الجمعوي التنموي والتكافل الاجتماعي بخدمة ساكنة برج الناضور',
    stats: {
      membersCount: 1,
      activitiesCount: 8,
      campaignsCount: 3,
    },
  },
  {
    id: 'tenant_al_istithmar',
    name: 'جمعية الاستثمار',
    nameFr: 'Association Al Istithmar',
    nameEn: 'Al Istithmar Association',
    country: 'المغرب',
    city: 'الدار البيضاء',
    slug: 'al-istithmar',
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
    ownerId: 'owner_al_istithmar',
    ownerName: 'مسؤول جمعية الاستثمار',
    ownerPhone: '0661000202',
    status: 'active',
    paymentVerified: true,
    createdAt: '2026-10-19T18:10:00.000Z',
    tier: 'pro',
    monthlyFee: 299,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    enablePublicDonations: true,
    tagline: 'دعم المبادرات التنموية والاستثمار الاجتماعي المستدام',
    stats: {
      membersCount: 1,
      activitiesCount: 8,
      campaignsCount: 3,
    },
  },
];

// Pre-seeded Association Owners
export const defaultOwners: AssociationOwner[] = [
  {
    id: 'owner_nour_master',
    username: 'nour2024',
    fullName: 'أحمد المنصوري',
    phone: '0661000001',
    passwordHash: '',
    passwordSalt: '',
    hasCustomPassword: false,
    tenantId: MASTER_TEMPLATE_TENANT_ID,
    status: 'active',
    createdAt: '2024-01-01T00:00:00.000Z',
  },
  {
    id: 'owner_amal_khadija',
    username: 'amal2024',
    fullName: 'خديجة العلمي',
    phone: '0662000002',
    passwordHash: '',
    passwordSalt: '',
    hasCustomPassword: false,
    tenantId: 'tenant_amal',
    status: 'active',
    createdAt: '2024-03-15T10:30:00.000Z',
  },
  {
    id: 'owner_borj_nador',
    username: 'borj2024',
    fullName: 'مسؤول جمعية برج الناضور',
    phone: '0661000101',
    passwordHash: '',
    passwordSalt: '',
    hasCustomPassword: false,
    tenantId: 'tenant_borj_nador',
    status: 'active',
    createdAt: '2026-10-19T18:00:00.000Z',
  },
  {
    id: 'owner_al_istithmar',
    username: 'istithmar24',
    fullName: 'مسؤول جمعية الاستثمار',
    phone: '0661000202',
    passwordHash: '',
    passwordSalt: '',
    hasCustomPassword: false,
    tenantId: 'tenant_al_istithmar',
    status: 'active',
    createdAt: '2026-10-19T18:10:00.000Z',
  },
];

function getDeletedTenantIds(): Set<string> {
  try {
    const raw = loadData<string[]>(TENANT_STORAGE_KEYS.DELETED_TENANT_IDS, []);
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

function addDeletedTenantId(tenantId: string): void {
  try {
    const current = getDeletedTenantIds();
    current.add(tenantId);
    saveData(TENANT_STORAGE_KEYS.DELETED_TENANT_IDS, Array.from(current));
  } catch {}
}

// ==================== TENANTS MANAGEMENT ====================

export function getAllTenants(): AssociationTenant[] {
  const loaded = loadData<AssociationTenant[]>(TENANT_STORAGE_KEYS.ALL_TENANTS, defaultTenants);
  const deletedIds = getDeletedTenantIds();
  let needsUpdate = false;
  const uniqueTenantsMap = new Map<string, AssociationTenant>();

  const rawList = Array.isArray(loaded) ? loaded : defaultTenants;
  for (const t of rawList) {
    if (t && t.id && !deletedIds.has(t.id)) {
      uniqueTenantsMap.set(t.id, t);
    }
  }

  // Ensure core known tenants (including جمعية برج الناضور and جمعية الاستثمار) are present unless explicitly deleted
  for (const defT of defaultTenants) {
    if (defT && defT.id && (defT.id === MASTER_TEMPLATE_TENANT_ID || !deletedIds.has(defT.id)) && !uniqueTenantsMap.has(defT.id)) {
      // Check if user already has a locally created tenant with the same normalized Arabic name
      const alreadyHasSameName = Array.from(uniqueTenantsMap.values()).some(
        (existing) => normalizeArabicText(existing.name) === normalizeArabicText(defT.name)
      );
      if (!alreadyHasSameName || defT.id === MASTER_TEMPLATE_TENANT_ID) {
        uniqueTenantsMap.set(defT.id, defT);
        needsUpdate = true;
      }
    }
  }

  // NOTE: Do NOT scan localStorage for orphaned `chayef_tenant_*_settings` keys.
  // Authoritative tenants come strictly from Firebase Firestore & backend API;
  // scanning stale localStorage keys would resurrect deleted associations across devices.

  const merged = Array.from(uniqueTenantsMap.values());

  const sanitized = merged.map((t) => {
    const isMaster = t.id === MASTER_TEMPLATE_TENANT_ID || t.isTemplate;
    if (isMaster) {
      if (t.isVisibleOnPublicPortal !== true || !t.isTemplate) {
        needsUpdate = true;
        return { ...t, isTemplate: true, isVisibleOnPublicPortal: true };
      }
    } else {
      if (t.isVisibleOnPublicPortal !== false) {
        needsUpdate = true;
        return { ...t, isTemplate: false, isVisibleOnPublicPortal: false };
      }
    }
    return t;
  });

  if (needsUpdate || (Array.isArray(loaded) && loaded.length !== sanitized.length)) {
    saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, sanitized);
  }

  return sanitized;
}

/**
 * Returns only the associations that should appear on the public platform portal.
 * As strictly requested: ONLY «جمعية النور للتنمية والتضامن» (Master Template) is shown to users!
 * Any association created by users is strictly hidden from the public portal.
 */
export function getPublicPortalTenants(): AssociationTenant[] {
  const all = getAllTenants();
  return all.filter((t) => (t.isTemplate || t.id === MASTER_TEMPLATE_TENANT_ID) && t.isVisibleOnPublicPortal === true);
}

export function saveAllTenants(tenants: AssociationTenant[]): void {
  saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, tenants);
  if (Array.isArray(tenants)) {
    const now = Date.now();
    for (const t of tenants) {
      if (t?.id) {
        const ts = extractRecordTimestampMs(t);
        if (ts > 0) recordLocalMutationTimestamp(`tenant_meta:${t.id}`, Math.max(ts, now));
      }
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: tenants }));
  }
  // Push to server API asynchronously (Master Admin only; non-destructive merge on server)
  try {
    const masterTok = getMasterAuthToken();
    if (masterTok) {
      const owners = loadData<AssociationOwner[]>(TENANT_STORAGE_KEYS.ALL_OWNERS, defaultOwners);
      const deletedTenantIds = Array.from(getDeletedTenantIds());
      getFirebaseIdTokenHeader()
        .catch(() => ({}))
        .then((fbHeaders) =>
          fetch('/api/tenants/sync', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${masterTok}`,
              ...fbHeaders,
            },
            body: JSON.stringify({ tenants, owners, deletedTenantIds }),
          })
        )
        .catch(() => {});
    }
  } catch {}
}

/**
 * Applies realtime updates from Firestore `settings/deleted_tenants_registry` so every open device/tab
 * immediately purges deleted associations from localStorage & UI without waiting for refresh.
 */
export function applyRealtimeDeletedTenantIds(incomingDeletedIds: string[]): void {
  if (!Array.isArray(incomingDeletedIds) || incomingDeletedIds.length === 0) return;
  const deletedIds = getDeletedTenantIds();
  let addedAny = false;
  const newlyRemoved: string[] = [];

  for (const rawId of incomingDeletedIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || id === MASTER_TEMPLATE_TENANT_ID) continue;
    if (!deletedIds.has(id)) {
      deletedIds.add(id);
      addedAny = true;
      newlyRemoved.push(id);
    }
  }

  if (addedAny) {
    saveData(TENANT_STORAGE_KEYS.DELETED_TENANT_IDS, Array.from(deletedIds));
  }

  const currentTenants = loadData<AssociationTenant[]>(TENANT_STORAGE_KEYS.ALL_TENANTS, defaultTenants);
  const filteredTenants = (Array.isArray(currentTenants) ? currentTenants : defaultTenants).filter(
    (t) => t && t.id && !deletedIds.has(t.id)
  );
  const removedFromList = filteredTenants.length !== (Array.isArray(currentTenants) ? currentTenants.length : 0);

  if (removedFromList) {
    saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, filteredTenants);
    const currentOwners = loadData<AssociationOwner[]>(TENANT_STORAGE_KEYS.ALL_OWNERS, defaultOwners);
    const filteredOwners = (Array.isArray(currentOwners) ? currentOwners : defaultOwners).filter(
      (o) => o && !deletedIds.has(o.tenantId)
    );
    saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, filteredOwners);
  }

  for (const delId of newlyRemoved) {
    cleanIsolatedTenantLocalStorage(delId);
    if (getActiveTenantId() === delId) {
      setActiveTenantId('portal');
    }
  }

  if ((removedFromList || addedAny) && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: filteredTenants }));
  }
}

/**
 * Applies live Cloud Firestore tenant snapshot updates to local cache & UI without triggering write-back loops.
 * Treats authoritative server snapshots from Firestore as the source of truth so tenants deleted on another
 * device are IMMEDIATELY removed from localStorage and UI instead of staying alive and resurrecting later.
 */
export function applyRealtimeTenants(
  incomingTenants: AssociationTenant[],
  options?: { authoritative?: boolean }
): void {
  if (!Array.isArray(incomingTenants) || incomingTenants.length === 0) return;
  const isAuthoritative = options?.authoritative !== false;
  const deletedIds = getDeletedTenantIds();
  const currentTenants = getAllTenants();
  const currentById = new Map<string, AssociationTenant>();
  for (const existing of currentTenants) {
    if (existing && existing.id) {
      currentById.set(existing.id, existing);
    }
  }

  const incomingIds = new Set(
    incomingTenants
      .filter((t) => t && t.id && t.name && !deletedIds.has(t.id))
      .map((t) => t.id)
  );
  const nowMs = Date.now();
  const mergedMap = new Map<string, AssociationTenant>();

  // If NOT authoritative, keep existing non-deleted tenants;
  // if authoritative (server-confirmed Firestore snapshot), ONLY keep tenants present in Firestore
  // OR brand-new local creations (< 25s) still committing to cloud, OR master template.
  for (const existing of currentTenants) {
    if (!existing || !existing.id || deletedIds.has(existing.id)) continue;
    if (!isAuthoritative || existing.id === MASTER_TEMPLATE_TENANT_ID || incomingIds.has(existing.id)) {
      mergedMap.set(existing.id, existing);
    } else {
      const createdMs = new Date(existing.createdAt || 0).getTime() || 0;
      const localMutMs = getLocalMutationTimestamp(`tenant_meta:${existing.id}`);
      const isFreshCreation = createdMs > 0 && nowMs - createdMs < 25_000 && localMutMs > 0 && nowMs - localMutMs < 25_000;
      if (isFreshCreation) {
        mergedMap.set(existing.id, existing);
      } else {
        // Deleted in Cloud Firestore — purge isolated local storage cache immediately
        cleanIsolatedTenantLocalStorage(existing.id);
        if (getActiveTenantId() === existing.id) {
          setActiveTenantId('portal');
        }
      }
    }
  }

  for (const rawIncoming of incomingTenants) {
    if (!rawIncoming || !rawIncoming.id || !rawIncoming.name || deletedIds.has(rawIncoming.id)) continue;
    const incoming: AssociationTenant = rawIncoming.stats && typeof rawIncoming.stats === 'object'
      ? (() => {
          const cleanStats = { ...(rawIncoming.stats as any) };
          delete cleanStats.totalBalance;
          return { ...rawIncoming, stats: cleanStats };
        })()
      : rawIncoming;
    const prev = mergedMap.get(incoming.id) || currentById.get(incoming.id);
    if (!prev) {
      mergedMap.set(incoming.id, incoming);
    } else {
      const incomingTs = extractRecordTimestampMs(incoming);
      const prevTs = Math.max(
        extractRecordTimestampMs(prev),
        getLocalMutationTimestamp(`tenant_meta:${incoming.id}`),
        getLocalMutationTimestamp(`tenant:${incoming.id}:settings`)
      );
      if (prevTs > 0 && (incomingTs <= 0 || incomingTs + 500 < prevTs)) {
        // Stale Firestore snapshot — keep newer local logoUrl / bannerImageUrl and fields
        mergedMap.set(incoming.id, prev);
        continue;
      }
      mergedMap.set(incoming.id, {
        ...prev,
        ...incoming,
        logoUrl: incoming.logoUrl || prev.logoUrl,
        bannerImageUrl: incoming.bannerImageUrl || prev.bannerImageUrl,
      });
    }
  }

  const mergedList = Array.from(mergedMap.values());
  saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, mergedList);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: mergedList }));
  }
}

/**
 * Fetches authoritative tenants & owners from Firebase Firestore and backend API.
 * Firebase Firestore + Server are treated as the single source of truth; stale localStorage
 * entries are never pushed back over newer remote records or resurrected after deletion.
 */
export async function syncTenantsFromBackend(force = false): Promise<AssociationTenant[]> {
  return dedupeInFlight(`tenants:sync:${force ? 'force' : 'normal'}`, async () => {
    try {
      const deletedIds = getDeletedTenantIds();
      const q = force ? `?force=true&_t=${Date.now()}` : `?_t=${Date.now()}`;
      const masterTok = getMasterAuthToken();
      const activeTenant = getActiveTenantId();
      const tenantTok = masterTok || getEffectiveAuthTokenForTenant(activeTenant);
      const tenantHeaders: Record<string, string> = {
        'Cache-Control': 'no-cache',
      };
      if (tenantTok) {
        tenantHeaders['Authorization'] = `Bearer ${tenantTok}`;
      }
      if (activeTenant && activeTenant !== 'portal') {
        tenantHeaders['x-tenant-id'] = activeTenant;
      }

      const [tenantsRes, firestoreTenants, cloudDeletedRegistry, ownersRes] = await Promise.all([
        fetch(`/api/tenants${q}`, { cache: 'no-store', headers: tenantHeaders }).catch(() => null),
        getAllFromFirestore<AssociationTenant>('tenants').catch(() => [] as AssociationTenant[]),
        getFromFirestore<{ deletedTenantIds?: string[] }>('settings', 'deleted_tenants_registry').catch(() => null),
        masterTok
          ? fetch(`/api/tenants/owners?_t=${Date.now()}`, {
              cache: 'no-store',
              headers: {
                'Authorization': `Bearer ${masterTok}`,
                'Cache-Control': 'no-cache',
              },
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      let deletedChanged = false;
      if (cloudDeletedRegistry && Array.isArray(cloudDeletedRegistry.deletedTenantIds)) {
        for (const delId of cloudDeletedRegistry.deletedTenantIds) {
          if (typeof delId === 'string' && delId.trim() && delId !== MASTER_TEMPLATE_TENANT_ID && !deletedIds.has(delId.trim())) {
            deletedIds.add(delId.trim());
            deletedChanged = true;
            cleanIsolatedTenantLocalStorage(delId.trim());
          }
        }
      }

      let serverTenants: AssociationTenant[] | null = null;
      if (tenantsRes && tenantsRes.ok) {
        const data = await tenantsRes.json().catch(() => null);
        if (data && Array.isArray(data.deletedTenantIds)) {
          for (const delId of data.deletedTenantIds) {
            if (typeof delId === 'string' && delId.trim() && delId !== MASTER_TEMPLATE_TENANT_ID && !deletedIds.has(delId.trim())) {
              deletedIds.add(delId.trim());
              deletedChanged = true;
              cleanIsolatedTenantLocalStorage(delId.trim());
            }
          }
        }
        if (data && Array.isArray(data.tenants)) {
          serverTenants = data.tenants;
        }
      }

      if (deletedChanged) {
        saveData(TENANT_STORAGE_KEYS.DELETED_TENANT_IDS, Array.from(deletedIds));
      }

      const hasFirestoreData = Array.isArray(firestoreTenants) && firestoreTenants.length > 0;
      const hasServerData = Array.isArray(serverTenants);

      if (hasServerData || hasFirestoreData) {
        const localTenants = getAllTenants();
        const localMap = new Map<string, AssociationTenant>();
        for (const lt of localTenants) {
          if (lt && lt.id && !deletedIds.has(lt.id)) {
            localMap.set(lt.id, lt);
          }
        }

        const firestoreIdSet = new Set(
          (firestoreTenants || [])
            .filter((ft) => ft && ft.id && ft.name && !deletedIds.has(ft.id))
            .map((ft) => ft.id)
        );
        const nowMs = Date.now();
        const remoteMap = new Map<string, AssociationTenant>();

        // 1. Apply server tenants (when Firestore returned authoritative data, drop stale server tenants absent from Firestore)
        if (Array.isArray(serverTenants)) {
          for (const st of serverTenants) {
            if (!st || !st.id || deletedIds.has(st.id)) continue;
            if (hasFirestoreData && st.id !== MASTER_TEMPLATE_TENANT_ID && !firestoreIdSet.has(st.id)) {
              const createdMs = new Date(st.createdAt || 0).getTime() || 0;
              const isVeryNew = createdMs > 0 && nowMs - createdMs < 25_000;
              if (!isVeryNew) continue;
            }
            remoteMap.set(st.id, st);
          }
        }

        // 2. Reconcile Cloud Firestore tenants (authoritative source of truth on tie or newer timestamp)
        if (Array.isArray(firestoreTenants)) {
          for (const ft of firestoreTenants) {
            if (!ft || !ft.id || !ft.name || deletedIds.has(ft.id)) continue;
            const existingServer = remoteMap.get(ft.id);
            if (!existingServer) {
              remoteMap.set(ft.id, ft);
            } else {
              const fbTs = Math.max(extractRecordTimestampMs(ft), extractAuthoritativeTimestampMs(ft));
              const srvTs = Math.max(extractRecordTimestampMs(existingServer), extractAuthoritativeTimestampMs(existingServer));
              if (fbTs >= srvTs) {
                remoteMap.set(ft.id, {
                  ...existingServer,
                  ...ft,
                  ownerUsername: ft.ownerUsername || existingServer.ownerUsername,
                  status: ft.status || existingServer.status,
                  logoUrl: ft.logoUrl !== undefined && ft.logoUrl !== '' ? ft.logoUrl : existingServer.logoUrl,
                  bannerImageUrl: ft.bannerImageUrl !== undefined && ft.bannerImageUrl !== '' ? ft.bannerImageUrl : existingServer.bannerImageUrl,
                  legalDocument: ft.legalDocument || existingServer.legalDocument,
                });
              } else {
                remoteMap.set(ft.id, {
                  ...ft,
                  ...existingServer,
                  logoUrl: existingServer.logoUrl !== undefined && existingServer.logoUrl !== '' ? existingServer.logoUrl : ft.logoUrl,
                  bannerImageUrl: existingServer.bannerImageUrl !== undefined && existingServer.bannerImageUrl !== '' ? existingServer.bannerImageUrl : ft.bannerImageUrl,
                });
              }
            }
          }
        }

        // 3. Reconcile with active in-flight local mutations ONLY (auto-expiring 20s TTL or pending registration)
        const mergedMap = new Map<string, AssociationTenant>();
        for (const [id, remote] of remoteMap.entries()) {
          const local = localMap.get(id);
          const activeLocalGuardTs = Math.max(
            getLocalMutationTimestamp(`tenant_meta:${id}`),
            getLocalMutationTimestamp(`tenant:${id}:settings`)
          );
          if (local && activeLocalGuardTs > 0) {
            const remoteTs = Math.max(extractRecordTimestampMs(remote), extractAuthoritativeTimestampMs(remote));
            if (remoteTs <= 0 || remoteTs + 500 < activeLocalGuardTs) {
              mergedMap.set(id, {
                ...remote,
                ...local,
                logoUrl: local.logoUrl || remote.logoUrl,
                bannerImageUrl: local.bannerImageUrl || remote.bannerImageUrl,
              });
              continue;
            }
          }
          mergedMap.set(id, {
            ...remote,
            ownerUsername: remote.ownerUsername || local?.ownerUsername,
            status: remote.status || local?.status || 'active',
            logoUrl: remote.logoUrl !== undefined && remote.logoUrl !== '' ? remote.logoUrl : (local?.logoUrl || ''),
            bannerImageUrl: remote.bannerImageUrl !== undefined && remote.bannerImageUrl !== '' ? remote.bannerImageUrl : (local?.bannerImageUrl || ''),
            legalDocument: remote.legalDocument || local?.legalDocument,
          });
        }

        // Keep brand-new locally registered tenant while its async registration POST is still in-flight
        for (const lt of localTenants) {
          if (!lt || !lt.id || deletedIds.has(lt.id) || mergedMap.has(lt.id)) continue;
          const isPendingReg = pendingTenantRegistrations.has(lt.id);
          const activeGuard = getLocalMutationTimestamp(`tenant_meta:${lt.id}`) > 0;
          if (isPendingReg || activeGuard) {
            mergedMap.set(lt.id, lt);
          }
        }

        const masterDefault = defaultTenants.find((d) => d.id === MASTER_TEMPLATE_TENANT_ID) || defaultTenants[0];
        if (masterDefault && !mergedMap.has(masterDefault.id)) {
          mergedMap.set(masterDefault.id, masterDefault);
        }

        const mergedTenants = Array.from(mergedMap.values());
        saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, mergedTenants);

        // 4. Sync authoritative owners from backend (preserving local password hashes if server omits them)
        if (ownersRes && ownersRes.ok) {
          const ownersData = await ownersRes.json().catch(() => null);
          if (ownersData && Array.isArray(ownersData.owners)) {
            const localOwnersMap = new Map<string, AssociationOwner>();
            for (const lo of getAllOwners()) {
              if (lo && lo.id) localOwnersMap.set(lo.id, lo);
            }
            const ownersMap = new Map<string, AssociationOwner>();
            for (const so of ownersData.owners) {
              if (!so || !so.id || deletedIds.has(so.tenantId)) continue;
              const existingO = localOwnersMap.get(so.id);
              ownersMap.set(so.id, {
                ...(existingO || {}),
                ...so,
                username: so.username || existingO?.username,
                hasCustomPassword: so.hasCustomPassword ?? existingO?.hasCustomPassword,
                passwordHash: so.passwordHash || existingO?.passwordHash,
                passwordSalt: so.passwordSalt || existingO?.passwordSalt,
              });
            }
            // Keep owners for any in-flight pending registrations
            for (const [ownerId, lo] of localOwnersMap.entries()) {
              if (!ownersMap.has(ownerId) && pendingTenantRegistrations.has(lo.tenantId)) {
                ownersMap.set(ownerId, lo);
              }
            }
            saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, Array.from(ownersMap.values()));
          }
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: mergedTenants }));
        }
        return mergedTenants;
      }
    } catch (err) {
      console.warn('[tenantStorage] syncTenantsFromBackend failed:', err);
    }
    return getAllTenants();
  });
}

export function getTenantById(tenantId: string): AssociationTenant | undefined {
  if (!tenantId) return undefined;
  const tenants = getAllTenants();
  const found = tenants.find((t) => t.id === tenantId);
  if (found) return found;

  // Fallback: Check if there is a session or cached tenant in storage
  try {
    const session = loadTenantData<any>(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, tenantId);
    if (session && session.tenantId === tenantId) {
      syncTenantsFromBackend().catch(() => {});
    }
  } catch {}

  return undefined;
}

export function resolveTenantIdFromUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('portal') === 'true' || params.get('view') === 'portal') {
        return 'portal';
      }

      const rawParam = (params.get('tenant') || params.get('association') || '').trim();
      let candidate = rawParam;

      if (!candidate) {
        const pathMatch = window.location.pathname.match(/^\/(?:association|tenant|a)\/([^/?#]+)/i);
        if (pathMatch && pathMatch[1]) {
          candidate = decodeURIComponent(pathMatch[1]).trim();
        }
      }

      if (candidate && candidate.toLowerCase() !== 'portal') {
        const lower = candidate.toLowerCase();
        const all = getAllTenants();
        const matched = all.find(
          (t) =>
            t.id === candidate ||
            (t.slug && t.slug.toLowerCase() === lower)
        );
        if (matched) return matched.id;

        const defMatch = defaultTenants.find(
          (t) =>
            t.id === candidate ||
            (t.slug && t.slug.toLowerCase() === lower)
        );
        if (defMatch) return defMatch.id;

        return candidate;
      }
    } catch {}
  }

  return 'portal';
}

export function getActiveTenantId(): string {
  // Always honor direct URL routing first; root "/" strictly defaults to the SYOMAX main platform portal
  if (typeof window !== 'undefined') {
    const resolvedFromUrl = resolveTenantIdFromUrl();
    if (resolvedFromUrl !== 'portal') {
      return resolvedFromUrl;
    }
    // If the user is on the root domain "/" with no tenant param/path, return 'portal'
    const params = new URLSearchParams(window.location.search);
    if (!params.get('tenant') && !params.get('association')) {
      return 'portal';
    }
  }

  const saved = loadData<string>(TENANT_STORAGE_KEYS.ACTIVE_TENANT_ID, 'portal');
  return saved || 'portal';
}

export function setActiveTenantId(tenantId: string): void {
  saveData(TENANT_STORAGE_KEYS.ACTIVE_TENANT_ID, tenantId);
}

// ==================== NORMALIZATION HELPERS ====================

export function normalizePhone(phone: string): string {
  if (!phone) return '';
  let cleaned = String(phone).replace(/[\s\-\(\)\.]/g, '');
  if (cleaned.startsWith('+212')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('00212')) {
    cleaned = '0' + cleaned.slice(5);
  } else if (cleaned.startsWith('212') && cleaned.length > 9) {
    cleaned = '0' + cleaned.slice(3);
  }
  return cleaned;
}

export function phonesMatch(phoneA?: string, phoneB?: string): boolean {
  if (!phoneA || !phoneB) return false;
  const normA = normalizePhone(phoneA);
  const normB = normalizePhone(phoneB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const digitsA = normA.replace(/\D/g, '');
  const digitsB = normB.replace(/\D/g, '');
  if (digitsA.length >= 8 && digitsB.length >= 8) {
    if (digitsA.slice(-8) === digitsB.slice(-8)) return true;
  }
  return false;
}

export function normalizeArabicText(text: string): string {
  if (!text) return '';
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/\s+/g, ' ');
}

export function namesMatch(candidateName?: string, queryText?: string): boolean {
  if (!candidateName || !queryText) return false;
  const normCandidate = normalizeArabicText(candidateName);
  const normQuery = normalizeArabicText(queryText);
  if (!normCandidate || !normQuery || normQuery.length < 2) return false;
  if (normCandidate === normQuery || normCandidate.includes(normQuery) || normQuery.includes(normCandidate)) {
    return true;
  }
  const strippedCandidate = normCandidate.replace(/^(جمعيه|جمعية|association)\s+/i, '').trim();
  const strippedQuery = normQuery.replace(/^(جمعيه|جمعية|association)\s+/i, '').trim();
  if (strippedCandidate && strippedQuery && strippedQuery.length >= 3) {
    if (
      strippedCandidate === strippedQuery ||
      strippedCandidate.includes(strippedQuery) ||
      strippedQuery.includes(strippedCandidate)
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeOwnerUsername(username?: string): string {
  if (!username) return '';
  return String(username)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/\s+/g, ' ');
}

export function validateOwnerUsernameFormat(username?: string): { valid: boolean; error?: string } {
  const clean = (username || '').trim();
  if (!clean) {
    return {
      valid: false,
      error: 'يرجى إدخال اسم المستخدم لمدير الجمعية.',
    };
  }
  // Must consist strictly of letters and numbers only (Arabic/English letters and Arabic/Western digits, no spaces or symbols)
  const alphanumericRegex = /^[A-Za-z0-9\u0600-\u06FF\u0660-\u0669\u06F0-\u06F9]+$/;
  if (!alphanumericRegex.test(clean)) {
    return {
      valid: false,
      error: 'يجب أن يتكون اسم المستخدم من حروف وأرقام فقط (دون مسافات أو رموز خاصة).',
    };
  }
  const letterMatches = clean.match(/[A-Za-z\u0600-\u06FF]/g) || [];
  const digitMatches = clean.match(/[0-9\u0660-\u0669\u06F0-\u06F9]/g) || [];
  if (letterMatches.length < 4 || digitMatches.length < 2) {
    return {
      valid: false,
      error: 'يجب أن يتكون اسم المستخدم من 4 حروف على الأقل ورقمين على الأقل، ويجب الجمع بين الحروف والأرقام.',
    };
  }
  return { valid: true };
}

export function isOwnerUsernameTaken(username?: string, excludeTenantId?: string): boolean {
  const norm = normalizeOwnerUsername(username);
  if (!norm) return false;

  const owners = getAllOwners();
  const tenants = getAllTenants();

  for (const o of owners) {
    if (!o) continue;
    if (excludeTenantId && o.tenantId === excludeTenantId) continue;
    if (o.username && normalizeOwnerUsername(o.username) === norm) {
      return true;
    }
  }

  for (const t of tenants) {
    if (!t) continue;
    if (excludeTenantId && t.id === excludeTenantId) continue;
    if (t.ownerUsername && normalizeOwnerUsername(t.ownerUsername) === norm) {
      return true;
    }
  }

  return false;
}

export async function checkOwnerUsernameAvailability(
  username: string,
  excludeTenantId?: string
): Promise<{ available: boolean; error?: string }> {
  const formatCheck = validateOwnerUsernameFormat(username);
  if (!formatCheck.valid) {
    return { available: false, error: formatCheck.error };
  }

  if (isOwnerUsernameTaken(username, excludeTenantId)) {
    return {
      available: false,
      error: 'اسم المستخدم هذا مستخدم بالفعل لجمعية أخرى. يرجى اختيار اسم مستخدم فريد.',
    };
  }

  try {
    const res = await fetch('/api/tenants/check-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.trim(), excludeTenantId }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.available === false) {
        return {
          available: false,
          error: data.error || 'اسم المستخدم هذا مستخدم بالفعل لجمعية أخرى. يرجى اختيار اسم مستخدم فريد.',
        };
      }
    }
  } catch {}

  return { available: true };
}

// ==================== OWNERS MANAGEMENT ====================

export function getAllOwners(): AssociationOwner[] {
  const loaded = loadData<AssociationOwner[]>(TENANT_STORAGE_KEYS.ALL_OWNERS, defaultOwners);
  const deletedIds = getDeletedTenantIds();

  // Deduplicate loaded owners by unique ID
  const uniqueOwnersMap = new Map<string, AssociationOwner>();
  const rawList = Array.isArray(loaded) ? loaded : defaultOwners;
  for (const o of rawList) {
    if (o && o.id && !deletedIds.has(o.tenantId)) {
      uniqueOwnersMap.set(o.id, o);
    }
  }

  for (const defO of defaultOwners) {
    if (defO && defO.id && !deletedIds.has(defO.tenantId) && !uniqueOwnersMap.has(defO.id)) {
      uniqueOwnersMap.set(defO.id, defO);
    }
  }

  // Reconcile with any existing tenants that might have been created
  // IMPORTANT: Match by o.id === existingOwnerId || o.tenantId === t.id so multiple associations with the same phone each have their own owner record!
  const tenants = getAllTenants();
  let updated = false;

  for (const t of tenants) {
    const existingOwnerId = t.ownerId || `owner_${t.id}`;
    const allCurrent = Array.from(uniqueOwnersMap.values());
    const existingOwner = allCurrent.find(
      (o) => o.id === existingOwnerId || (t.id && o.tenantId === t.id)
    );

    if (existingOwner && t.ownerUsername && !existingOwner.username) {
      existingOwner.username = t.ownerUsername;
      uniqueOwnersMap.set(existingOwner.id, existingOwner);
      updated = true;
    }

    if (!existingOwner && (t.ownerPhone || t.ownerName || t.ownerUsername)) {
      uniqueOwnersMap.set(existingOwnerId, {
        id: existingOwnerId,
        ...(t.ownerUsername ? { username: t.ownerUsername } : {}),
        fullName: t.ownerName || 'مدير الجمعية',
        phone: t.ownerPhone || '',
        passwordHash: '',
        passwordSalt: '',
        hasCustomPassword: false,
        tenantId: t.id,
        status: 'active',
        createdAt: t.createdAt || new Date().toISOString(),
      });
      updated = true;
    }
  }

  const reconciled = Array.from(uniqueOwnersMap.values());

  if (updated || (Array.isArray(loaded) && loaded.length !== reconciled.length)) {
    saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, reconciled);
  }

  return reconciled;
}

export function saveAllOwners(owners: AssociationOwner[]): void {
  saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, owners);
  try {
    const masterTok = getMasterAuthToken();
    if (masterTok) {
      const tenants = loadData<AssociationTenant[]>(TENANT_STORAGE_KEYS.ALL_TENANTS, defaultTenants);
      const deletedTenantIds = Array.from(getDeletedTenantIds());
      getFirebaseIdTokenHeader()
        .catch(() => ({}))
        .then((fbHeaders) =>
          fetch('/api/tenants/sync', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${masterTok}`,
              ...fbHeaders,
            },
            body: JSON.stringify({ tenants, owners, deletedTenantIds }),
          })
        )
        .catch(() => {});
    }
  } catch {}
}

export function getOwnerByPhone(phone: string): AssociationOwner | undefined {
  const owners = getAllOwners();
  return owners.find((o) => phonesMatch(o.phone, phone));
}

// ==================== MASTER PLATFORM ADMIN SESSION ====================

export function getMasterAdminSession(): MasterAdminSession | null {
  return loadData<MasterAdminSession | null>(TENANT_STORAGE_KEYS.MASTER_ADMIN_SESSION, null);
}

export function setMasterAdminSession(session: MasterAdminSession | null): void {
  saveData(TENANT_STORAGE_KEYS.MASTER_ADMIN_SESSION, session);
  if (session) {
    saveData(KEYS.ROLE, 'admin');
  } else {
    clearMasterAuthToken();
    if (typeof window !== 'undefined') {
      try {
        window.localStorage?.removeItem('chayef_master_admin_session_v1');
        window.localStorage?.removeItem('smart_platform_master_admin_session_v1');
        window.sessionStorage?.removeItem('chayef_master_admin_session_v1');
        window.sessionStorage?.removeItem('chayef_master_admin_session_v2');
      } catch {}
    }
  }
}

// ==================== CREATE NEW ASSOCIATION PLATFORM ====================

export interface CreateAssociationInput {
  ownerFullName: string;
  ownerUsername?: string;
  ownerPhone: string;
  password: string;
  associationName: string;
  associationNameFr: string;
  country: string;
  city: string;
  legalDocument?: AssociationLegalDocument;
}

export function createAssociationPlatform(input: CreateAssociationInput): { tenant: AssociationTenant; owner: AssociationOwner } {
  const allTenants = getAllTenants();
  const allOwners = getAllOwners();

  const cleanUsername = (input.ownerUsername || '').trim();
  if (cleanUsername) {
    const formatValidation = validateOwnerUsernameFormat(cleanUsername);
    if (!formatValidation.valid) {
      throw new Error(formatValidation.error || 'يرجى إدخال اسم مستخدم صالح عبارة عن كلمات وحروف.');
    }
    if (isOwnerUsernameTaken(cleanUsername)) {
      throw new Error('اسم المستخدم هذا مستخدم بالفعل لجمعية أخرى. يرجى اختيار اسم مستخدم فريد.');
    }
  }

  const timestamp = Date.now();
  const newTenantId = `tenant_${timestamp}_${Math.random().toString(36).substring(2, 6)}`;
  const newOwnerId = `owner_${timestamp}_${Math.random().toString(36).substring(2, 6)}`;
  const cleanPassword = input.password.trim();
  const salt = generateSalt(16);
  const passwordHash = hashPasswordSync(cleanPassword, salt);

  // 1. Create Owner Record (hashed with cryptographic salt, never storing cleartext password in localStorage)
  const newOwner: AssociationOwner = {
    id: newOwnerId,
    ...(cleanUsername ? { username: cleanUsername } : {}),
    fullName: input.ownerFullName.trim(),
    phone: input.ownerPhone.trim(),
    passwordHash,
    passwordSalt: salt,
    hasCustomPassword: true,
    tenantId: newTenantId,
    status: 'active',
    createdAt: new Date().toISOString(),
  };

  // 2. Create Tenant Record with automatic country-based official currency & default language
  const cleanAssocName = input.associationName.trim();
  const cleanAssocNameFr =
    (input.associationNameFr || '').trim() ||
    (hasArabicText(cleanAssocName) ? `Association ${cleanAssocName}` : cleanAssocName);
  const cleanAssocNameEn = cleanAssocNameFr;
  const cleanCountry = input.country.trim() || 'المغرب';
  const cleanCity = input.city.trim();
  const autoCurrency = getCurrencyForCountry(cleanCountry);
  const countryIso = resolveCountryIsoCode(cleanCountry);
  const autoDefaultLanguage = getDefaultLanguageForCountry(cleanCountry);

  const newTenant: AssociationTenant = {
    id: newTenantId,
    name: cleanAssocName,
    nameFr: cleanAssocNameFr,
    nameEn: cleanAssocNameEn,
    country: cleanCountry,
    city: cleanCity,
    currency: autoCurrency.code,
    defaultLanguage: autoDefaultLanguage,
    isAutoLanguage: true,
    isAutoCurrency: true,
    slug: `assoc-${timestamp}`,
    logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
    bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
    legalDocument: input.legalDocument,
    ownerId: newOwnerId,
    ...(cleanUsername ? { ownerUsername: cleanUsername } : {}),
    ownerName: newOwner.fullName,
    ownerPhone: newOwner.phone,
    status: 'pending_subscription',
    paymentVerified: false,
    subscriptionStatusHistory: [
      {
        status: 'pending_subscription',
        label: 'في انتظار الدفع',
        timestamp: new Date().toISOString(),
        actor: newOwner.fullName,
        note: 'تم إنشاء المنصة بحالة «في انتظار الدفع» وبانتظار تسديد مبلغ الاشتراك المطلوب وتأكيد التفعيل من الإدارة العامة.',
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    tier: 'pro',
    monthlyFee: 180,
    isTemplate: false,
    isVisibleOnPublicPortal: false, // User created associations are strictly hidden from public portal
    enablePublicDonations: false, // معطّلة افتراضياً للجمعيات الجديدة ولا تُفعّل إلا يدوياً من طرف مسؤول الجمعية
    tagline: `منصة العمل الجمعوي الشفاف والتنمية المستدامة - ${input.city}`,
    stats: {
      membersCount: 1,
      activitiesCount: initialActivities.length,
      totalBalance: 0,
      campaignsCount: initialCampaigns.length,
    },
  };

  // 3. Clone Template Structure from Nour Association Model with Strict Financial Zeroing & Data Isolation!
  
  // Clone Activities: pulls the latest active version of photos, gallery, media & videos directly from جمعية النور للتنمية والتضامن
  // Resets all financial properties to 0 to maintain absolute financial independence
  const clonedActivities: ActivityItem[] = cloneReferenceActivitiesForNewTenant(newTenantId);
  saveActivities(clonedActivities, true, newTenantId);
  saveData(`chayef_tenant_${newTenantId}_activities`, clonedActivities);
  saveData(`chayef_tenant_${newTenantId}_chayef_assoc_activities_v1`, clonedActivities);

  // Clone Donation Campaigns: copy targets, titles, descriptions, cover images
  // Reset collected amount and progress percentage strictly to 0
  const nowCampIso = new Date().toISOString();
  const clonedCampaigns: DonationCampaign[] = initialCampaigns.map((camp, idx) => ({
    ...camp,
    id: `camp_${newTenantId}_${idx + 1}`,
    collectedAmount: 0, // Strict zeroing of donations
    progressPercentage: 0, // Starts at 0%
    status: 'active',
    isVisibleOnStore: true,
    tenantId: newTenantId,
    associationId: newTenantId,
    associationName: cleanAssocName,
    createdAt: camp.createdAt || nowCampIso,
    updatedAt: nowCampIso,
  }));
  saveCampaigns(clonedCampaigns, newTenantId, true);
  saveData(`chayef_tenant_${newTenantId}_campaigns`, clonedCampaigns);
  campaignsApi.saveCampaigns(clonedCampaigns, newTenantId).catch(() => {});

  // Clone Polls and Resolutions from the approved model (جمعية النور للتنمية والتضامن)
  const clonedPolls = clonePollsFromMasterForTenant(newTenantId, cleanAssocName);
  savePolls(clonedPolls, newTenantId);
  saveData(`chayef_tenant_${newTenantId}_polls`, clonedPolls);
  saveData(`chayef_tenant_${newTenantId}_chayef_assoc_polls_v1`, clonedPolls);

  // Strict Financial Independence: Empty operations, contributions, and campaign contributions
  saveData(`chayef_tenant_${newTenantId}_operations`, []);
  saveData(`chayef_tenant_${newTenantId}_contributions`, []);
  saveData(`chayef_tenant_${newTenantId}_campaign_contributions`, []);

  // Founding Member (The Owner) with 0 fee so that financial balance remains strictly 0
  const founderMember: Member = {
    id: `mem_${timestamp}_01`,
    fullName: newOwner.fullName,
    memberCode: 'MEM-001',
    annualFee: 0, // Zero fee ensures 0 operations and 0 balance
    status: 'active',
    phone: newOwner.phone,
    joinDate: new Date().toISOString().slice(0, 10),
    renewalDate: `${new Date().getFullYear() + 1}-12-31`,
    notes: 'عضو مؤسس ورئيس الجمعية',
  };
  saveData(`chayef_tenant_${newTenantId}_members`, [founderMember]);
  saveMembers([founderMember], newTenantId);

  // Initial Board Members with Owner as President
  const initialBoard: BoardMember[] = [
    {
      id: `bm_${timestamp}_01`,
      memberId: founderMember.id,
      roleAr: 'رئيس الجمعية',
      roleFr: 'Président',
      roleEn: 'President',
      order: 1,
      appointedDate: new Date().toISOString().slice(0, 10),
      notes: 'عضو مؤسس ورئيس المكتب المسير',
    },
  ];
  saveData(`chayef_tenant_${newTenantId}_board_members`, initialBoard);
  saveBoardMembers(initialBoard, newTenantId, false);
  saveData(`chayef_tenant_${newTenantId}_sub_admins`, []);
  saveSubAdmins([], false, newTenantId);

  // Cloned settings customized for the new association with official country currency
  const freshSettings: AssociationSettings = {
    ...initialSettings,
    enablePublicDonations: false,
    name: cleanAssocName,
    nameFr: cleanAssocNameFr,
    nameEn: cleanAssocNameEn,
    country: cleanCountry,
    city: cleanCity,
    currency: autoCurrency.shortAr,
    currencyFr: autoCurrency.shortFr,
    currencyEn: autoCurrency.code,
    currencyCode: autoCurrency.code,
    defaultLanguage: autoDefaultLanguage,
    isAutoLanguage: true,
    isAutoCurrency: true,
    phone: newOwner.phone,
    whatsapp: newOwner.phone,
    address: `${cleanCity}، ${cleanCountry}`,
    heroBadgeText: '',
    heroBadgeTextFr: '',
    heroBadgeTextEn: '',
    licenseNumber: `W/${new Date().getFullYear()}/${Math.floor(1000 + Math.random() * 9000)}-${countryIso}`,
    foundingYear: new Date().getFullYear().toString(),
    adminPin: '',
    adminUsername: cleanUsername,
    ribBank: (input as any).ribBank?.trim() || (input as any).rib?.trim() || initialSettings.ribBank,
    ibanBank: (input as any).ibanBank?.trim() || (input as any).iban?.trim() || initialSettings.ibanBank || '',
    bankName: (input as any).bankName?.trim() || initialSettings.bankName,
    email: `contact@${newTenant.slug}.org`,
    themeColors: { ...defaultStoreThemeColors },
  };
  saveSettings(freshSettings, true, newTenantId);
  saveData(`chayef_tenant_${newTenantId}_settings`, freshSettings);

  // Cloned configuration templates
  saveData(`chayef_tenant_${newTenantId}_registration_fields`, initialRegistrationFields);
  saveRegistrationFields(initialRegistrationFields, newTenantId);
  const masterUIElements = getStoredUIElements(MASTER_TEMPLATE_TENANT_ID);
  const clonedUIElements = (masterUIElements && masterUIElements.length > 0)
    ? JSON.parse(JSON.stringify(masterUIElements))
    : JSON.parse(JSON.stringify(initialUIElements));
  saveData(`chayef_tenant_${newTenantId}_ui_elements`, clonedUIElements);
  saveUIElements(clonedUIElements, newTenantId);
  saveData(`chayef_tenant_${newTenantId}_member_card_settings`, {
    ...initialMemberCardSettings,
    titleAr: `وصل وبطاقة انخراط - ${cleanAssocName}`,
    titleFr: `Reçu et Carte d'adhésion - ${cleanAssocNameFr}`,
    titleEn: `Receipt and Membership Card - ${cleanAssocNameEn}`,
    signatureImageUrl: undefined,
    stampImageUrl: undefined,
  });
  // Cloned configuration templates: clone live active contribution types directly from the approved model (جمعية النور للتنمية والتضامن)
  const masterContributionTypes = getStoredContributionTypes(MASTER_TEMPLATE_TENANT_ID);
  const clonedContributionTypes = (masterContributionTypes && masterContributionTypes.length > 0)
    ? JSON.parse(JSON.stringify(masterContributionTypes))
    : JSON.parse(JSON.stringify(initialContributionTypes));
  saveData(`chayef_tenant_${newTenantId}_contribution_types`, clonedContributionTypes);
  saveData(`chayef_tenant_${newTenantId}_donation_presets`, DEFAULT_DONATION_PRESETS);

  // Initial audit log
  const initialAudit: AuditLog[] = [
    {
      id: `log-init-${timestamp}`,
      timestamp: new Date().toISOString(),
      action: 'create',
      targetType: 'settings',
      description: `تم تدشين منصة «${cleanAssocName}» (${cleanAssocNameFr}) المستقلة استنادًا إلى القالب الأساسي لجمعية النور.`,
      performedBy: newOwner.fullName,
      adminType: 'super_admin',
      adminPhone: newOwner.phone,
    },
  ];
  saveData(`chayef_tenant_${newTenantId}_audit_logs`, initialAudit);
  saveAuditLogs(initialAudit, newTenantId);

  // 4. Save and append to global registries
  const updatedTenants = [newTenant, ...allTenants];
  const updatedOwners = [newOwner, ...allOwners];
  saveAllTenants(updatedTenants);
  saveAllOwners(updatedOwners);

  // 5. Save owner identity and active admin session strictly scoped to their tenant (never Master Platform Admin)
  setMasterAdminSession(null);
  const ownerSession: CurrentAdminSession = {
    type: 'super_admin',
    role: 'main_admin',
    id: newOwner.id,
    ...(cleanUsername ? { username: cleanUsername } : {}),
    fullName: newOwner.fullName,
    phone: newOwner.phone,
    tenantId: newTenantId,
    isMasterPlatformAdmin: false,
  };
  saveData(`chayef_tenant_${newTenantId}_current_admin_session`, ownerSession);
  saveCurrentAdminSession(ownerSession, newTenantId);
  saveData(KEYS.ROLE, 'admin');

  // 6. Set active tenant
  setActiveTenantId(newTenantId);

  // Sync to backend sequentially: POST /api/tenants FIRST (creates Firebase Auth account, persists to Cloud Firestore,
  // and returns signed authToken), then persist settings, cloned activities, and cloned polls with Authorization Bearer token.
  const previousActiveTenantId = getActiveTenantId();
  const rollbackFailedRegistration = () => {
    try {
      const currentT = getAllTenants().filter((t) => t.id !== newTenantId);
      saveAllTenants(currentT);
      const currentO = getAllOwners().filter((o) => o.tenantId !== newTenantId && o.id !== newOwnerId);
      saveAllOwners(currentO);
      clearCurrentAdminSession(newTenantId);
      saveData(`chayef_tenant_${newTenantId}_current_admin_session`, null);
      if (previousActiveTenantId && previousActiveTenantId !== newTenantId) {
        setActiveTenantId(previousActiveTenantId);
      } else {
        setActiveTenantId('portal');
      }
    } catch {}
  };

  const registrationOutcomePromise: Promise<TenantRegistrationOutcome> = (async () => {
    try {
      const masterToken = getMasterAuthToken();
      const fbHeaders = await getFirebaseIdTokenHeader();
      const tenantRes = await fetch('/api/tenants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
          ...fbHeaders,
        },
        body: JSON.stringify({
          ...newTenant,
          ownerUsername: cleanUsername || undefined,
          passwordHash,
          passwordSalt: salt,
          password: cleanPassword,
          hasCustomPassword: true,
        }),
      });
      const createdJson = await tenantRes.json().catch(() => null);
      if (!tenantRes.ok || !createdJson?.success) {
        rollbackFailedRegistration();
        return {
          ok: false,
          authToken: null,
          errorCode: createdJson?.errorCode || 'SERVER_ERROR',
          error:
            createdJson?.error ||
            'تعذر حفظ حساب الجمعية في الخادم السحابي (Firebase). يرجى المحاولة مرة أخرى.',
        };
      }
      if (createdJson?.authToken) {
        setTenantAuthToken(newTenantId, createdJson.authToken);
      }
      if (createdJson?.tenant) {
        const currentList = getAllTenants();
        saveAllTenants(
          currentList.map((t) => (t.id === newTenantId ? { ...t, ...createdJson.tenant } : t))
        );
      }
      const resolvedToken = createdJson?.authToken || getEffectiveAuthTokenForTenant(newTenantId);
      const authHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-tenant-id': newTenantId,
        ...(resolvedToken ? { 'Authorization': `Bearer ${resolvedToken}` } : {}),
        ...fbHeaders,
      };
      saveBoardMembers(initialBoard, newTenantId, true).catch(() => {});
      await Promise.all([
        fetch(`/api/settings?tenantId=${encodeURIComponent(newTenantId)}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            settings: freshSettings,
            lastUpdated: new Date().toISOString(),
          }),
        }).catch(() => {}),
        fetch(`/api/activities/sync?tenantId=${encodeURIComponent(newTenantId)}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            activities: clonedActivities,
            tenantId: newTenantId,
          }),
        }).catch(() => {}),
        fetch(`/api/polls/sync?tenantId=${encodeURIComponent(newTenantId)}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            polls: clonedPolls,
            tenantId: newTenantId,
          }),
        }).catch(() => {}),
      ]);
      return {
        ok: true,
        authToken: resolvedToken || null,
        tenant: createdJson?.tenant ? { ...newTenant, ...createdJson.tenant } : newTenant,
      };
    } catch {
      rollbackFailedRegistration();
      return {
        ok: false,
        authToken: null,
        errorCode: 'SERVER_ERROR',
        error: 'تعذر الاتصال بالخادم السحابي لحفظ حساب الجمعية. يرجى التحقق من الإنترنت وإعادة المحاولة.',
      };
    } finally {
      pendingTenantRegistrations.delete(newTenantId);
      pendingTenantRegistrationOutcomes.delete(newTenantId);
    }
  })();
  pendingTenantRegistrationOutcomes.set(newTenantId, registrationOutcomePromise);
  pendingTenantRegistrations.set(
    newTenantId,
    registrationOutcomePromise.then((r) => r.authToken)
  );

  // Sync cloned activities permanently to Cloud Firestore
  try {
    firestoreSyncService.syncActivitiesToFirestore(newTenantId, clonedActivities).catch(console.warn);
  } catch {}

  try {
    firestoreSyncService.syncPollsToFirestore(newTenantId, clonedPolls).catch(console.warn);
    if (cleanUsername) {
      firestoreSyncService
        .syncPlatformSessionWithFirebaseAuth({
          username: cleanUsername,
          password: cleanPassword,
          fullName: newOwner.fullName,
          role: 'admin',
          tenantId: newTenantId,
        })
        .catch(() => {});
    }
  } catch {}

  return { tenant: newTenant, owner: newOwner };
}

// ==================== TENANT DATA ACCESS HELPERS ====================

export function getTenantScopedKey(keyName: string, tenantId?: string): string {
  const currentTenant = tenantId || getActiveTenantId();
  // If master template or default legacy
  if (!currentTenant || currentTenant === MASTER_TEMPLATE_TENANT_ID || currentTenant === 'portal') {
    return `chayef_assoc_${keyName}_v1`;
  }
  return `chayef_tenant_${currentTenant}_${keyName}`;
}

// Load tenant-scoped data with automatic fallback
export function loadTenantData<T>(keyName: string, fallback: T, tenantId?: string): T {
  const scopedKey = getTenantScopedKey(keyName, tenantId);
  return loadData<T>(scopedKey, fallback);
}

// Save tenant-scoped data
export function saveTenantData<T>(keyName: string, data: T, tenantId?: string): void {
  const scopedKey = getTenantScopedKey(keyName, tenantId);
  saveData<T>(scopedKey, data);
}

// ==================== MASTER PLATFORM STATS & MANAGEMENT ====================

export function calculatePlatformMasterStats(): PlatformMasterStats {
  const tenants = getAllTenants();
  const owners = getAllOwners();

  const totalAssociations = tenants.length;
  const activeAssociations = tenants.filter((t) => t.status === 'active').length;
  const disabledAssociations = tenants.filter((t) => t.status === 'inactive').length;

  const tierDistribution: Record<SubscriptionTier, number> = {
    free: 0,
    basic: 0,
    pro: 0,
    enterprise: 0,
  };

  let totalProfits = 0;
  let totalSubscribers = 0;

  tenants.forEach((t) => {
    const tier = t.tier || 'basic';
    tierDistribution[tier] = (tierDistribution[tier] || 0) + 1;
    if (tier !== 'free') {
      totalSubscribers += 1;
      totalProfits += (Number(t.monthlyFee) || 0);
    }
  });

  // Calculate total members across all tenants
  let totalUsers = owners.length;
  tenants.forEach((t) => {
    const members = loadTenantData<any[]>('members', t.isTemplate ? initialMembers : [], t.id);
    const subAdmins = loadTenantData<any[]>('sub_admins', t.isTemplate ? initialSubAdmins : [], t.id);
    totalUsers += (members?.length || 0) + (subAdmins?.length || 0);
  });

  return {
    totalAssociations,
    activeAssociations,
    disabledAssociations,
    totalUsers,
    totalProfits,
    totalSubscribers,
    tierDistribution,
  };
}

// Get real-time live statistics for an association
export function getTenantLiveStats(tenantId: string, _isTemplate?: boolean) {
  try {
    const cleanTenant = !tenantId || tenantId === 'portal' ? MASTER_TEMPLATE_TENANT_ID : tenantId;
    const members = getStoredMembers(cleanTenant);
    const activities = getStoredActivities(cleanTenant);
    const operations = getStoredOperations(cleanTenant);
    const contributions = getStoredContributions(cleanTenant);
    const campaignContributions = getStoredCampaignContributions(cleanTenant);
    const contributionTypes = getStoredContributionTypes(cleanTenant);
    const campaigns = getStoredCampaigns(cleanTenant);

    const unified = calculateUnifiedAssociationFinancials({
      operations,
      contributions,
      campaignContributions,
      contributionTypes,
      campaigns,
      tenantId: cleanTenant,
    });

    return {
      membersCount: members?.length || 0,
      activitiesCount: activities?.length || 0,
      totalBalance: unified.currentBalance,
      campaignsCount: campaigns?.length || 0,
    };
  } catch {
    return {
      membersCount: 0,
      activitiesCount: 0,
      totalBalance: 0,
      campaignsCount: 0,
    };
  }
}

// Toggle association status (active / inactive)
export function toggleTenantStatus(tenantId: string): AssociationTenant | null {
  const tenants = getAllTenants();
  const index = tenants.findIndex((t) => t.id === tenantId);
  if (index === -1) return null;

  const current = tenants[index];
  const newStatus: AssociationStatus = current.status === 'active' ? 'inactive' : 'active';
  tenants[index] = {
    ...current,
    status: newStatus,
    updatedAt: new Date().toISOString(),
  };

  saveAllTenants(tenants);

  // Sync with backend API (Master Admin only)
  try {
    const masterTok = getMasterAuthToken();
    if (masterTok) {
      fetch(`/api/tenants/${tenantId}/toggle-status`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${masterTok}` },
      }).catch(() => {});
    }
  } catch {}

  return tenants[index];
}

// Set association status explicitly
export function setTenantStatus(tenantId: string, newStatus: AssociationStatus): AssociationTenant | null {
  const tenants = getAllTenants();
  const index = tenants.findIndex((t) => t.id === tenantId);
  if (index === -1) return null;

  const current = tenants[index];
  const now = new Date().toISOString();
  tenants[index] = {
    ...current,
    status: newStatus,
    ...(newStatus === 'active' ? { paymentVerified: true, paymentVerifiedAt: current.paymentVerifiedAt || now } : {}),
    updatedAt: now,
  };

  saveAllTenants(tenants);

  // Sync with backend API (Master Admin only)
  try {
    const masterTok = getMasterAuthToken();
    if (masterTok) {
      fetch(`/api/tenants/${tenantId}/toggle-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${masterTok}`,
        },
        body: JSON.stringify({ status: newStatus }),
      }).catch(() => {});
    }
  } catch {}

  // Persist status change directly to Cloud Firestore
  try {
    if (db) {
      const sanitized = JSON.parse(JSON.stringify({ ...tenants[index], _updatedAt: now }));
      setDoc(doc(db, 'tenants', tenantId), sanitized, { merge: true }).catch(() => {});
    }
  } catch {}

  return tenants[index];
}

// Clean isolated localStorage keys for a specific deleted tenant only
function cleanIsolatedTenantLocalStorage(tenantId: string): void {
  if (!tenantId || tenantId === MASTER_TEMPLATE_TENANT_ID || tenantId === 'portal') return;
  try {
    const prefix = `chayef_tenant_${tenantId}_`;
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));
  } catch (err) {
    console.error('[tenantStorage] Error cleaning tenant storage keys:', err);
  }
}

// Delete association permanently (Super Admin Only)
export function deleteTenant(tenantId: string): boolean {
  if (!tenantId || tenantId === MASTER_TEMPLATE_TENANT_ID) {
    // Cannot delete the master template
    return false;
  }

  // Enforce Super Admin permission check
  const masterSession = getMasterAdminSession();
  if (masterSession && masterSession.role === 'secondary_admin' && !masterSession.isMaster) {
    return false;
  }

  // 1. Mark tenantId as permanently deleted FIRST so getAllTenants() & getAllOwners() never resurrect it
  addDeletedTenantId(tenantId);

  // 2. Remove from local tenants & owners registries while preserving all other associations
  const currentTenants = loadData<AssociationTenant[]>(TENANT_STORAGE_KEYS.ALL_TENANTS, defaultTenants);
  const filteredTenants = (Array.isArray(currentTenants) ? currentTenants : defaultTenants).filter(
    (t) => t && t.id !== tenantId && ! getDeletedTenantIds().has(t.id)
  );
  saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, filteredTenants);

  const currentOwners = loadData<AssociationOwner[]>(TENANT_STORAGE_KEYS.ALL_OWNERS, defaultOwners);
  const filteredOwners = (Array.isArray(currentOwners) ? currentOwners : defaultOwners).filter(
    (o) => o && o.tenantId !== tenantId && !getDeletedTenantIds().has(o.tenantId)
  );
  saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, filteredOwners);

  // 3. If the deleted tenant was active, safely fall back to main SYOMAX platform portal
  if (getActiveTenantId() === tenantId) {
    setActiveTenantId('portal');
  }

  // 4. Clean all isolated localStorage keys for this tenant only
  cleanIsolatedTenantLocalStorage(tenantId);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: getAllTenants() }));
  }

  // 5. Sync deletion with backend database + Cloud Firestore + Storage (Master Admin Bearer + Firebase ID token)
  try {
    const masterTok = getMasterAuthToken();
    if (masterTok) {
      getFirebaseIdTokenHeader()
        .catch(() => ({}))
        .then((fbHeaders) =>
          fetch(`/api/tenants/${encodeURIComponent(tenantId)}`, {
            method: 'DELETE',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${masterTok}`,
              ...fbHeaders,
            },
          })
        )
        .catch(() => {});
    }
    if (auth.currentUser) {
      deleteDoc(doc(db, 'tenants', tenantId)).catch(() => {});
      deleteTenantStorageFolder(tenantId).catch(() => {});
    }
  } catch {}

  return true;
}

/**
 * Deletes an association permanently from Firebase Firestore, Firebase Storage,
 * backend database/mirrors, and local storage — restricted strictly to the Super Admin,
 * while protecting all other associations and their files/data.
 */
export async function deleteTenantFromDatabase(
  tenantId: string
): Promise<{ success: boolean; tenants: AssociationTenant[]; error?: string }> {
  if (!tenantId || tenantId === MASTER_TEMPLATE_TENANT_ID) {
    return {
      success: false,
      tenants: getAllTenants(),
      error: 'لا يمكن حذف القالب الأساسي للمنصة (جمعية النور للتنمية والتضامن).',
    };
  }

  const masterSession = getMasterAdminSession();
  if (masterSession && masterSession.role === 'secondary_admin' && !masterSession.isMaster) {
    return {
      success: false,
      tenants: getAllTenants(),
      error: 'عذراً، صلاحية حذف الجمعيات محصورة بالأدمن الرئيسي (Super Admin) فقط.',
    };
  }

  const masterTok = getMasterAuthToken();
  const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...fbHeaders,
  };
  if (masterTok) {
    headers['Authorization'] = `Bearer ${masterTok}`;
  }

  // 1. Execute authoritative permanent DELETE on backend (Firestore cascade + Storage + disk + mirrors) FIRST
  let serverCloudDeleted = false;
  let serverStoragePaths: string[] = [];
  let serverTenantsAfter: AssociationTenant[] | null = null;
  let serverDeletedIds: string[] = [];

  try {
    const res = await fetch(`/api/tenants/${encodeURIComponent(tenantId)}`, {
      method: 'DELETE',
      headers,
    });
    const payload = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      return {
        success: false,
        tenants: getAllTenants(),
        error: payload?.error || 'غير مصرح بتنفيذ عملية الحذف.',
      };
    }
    if (!res.ok) {
      return {
        success: false,
        tenants: getAllTenants(),
        error: payload?.error || 'تعذر تنفيذ الحذف النهائي للجمعية من الخادم.',
      };
    }
    serverCloudDeleted = Boolean(payload?.cloudDeleted);
    if (Array.isArray(payload?.allStoragePathsFound)) {
      serverStoragePaths = payload.allStoragePathsFound;
    }
    if (Array.isArray(payload?.tenants)) {
      serverTenantsAfter = payload.tenants;
    }
    if (Array.isArray(payload?.deletedTenantIds)) {
      serverDeletedIds = payload.deletedTenantIds;
    }
  } catch (err) {
    console.warn('[tenantStorage] Backend DELETE request warning:', err);
  }

  // 2. Direct browser-side Cloud Firestore + Firebase Storage verification & cleanup (when Super Admin Firebase Auth is active)
  let clientCloudDeleted = false;
  if (auth.currentUser) {
    try {
      // Update cloud `settings/deleted_tenants_registry` directly so all devices immediately receive the tombstone
      const registryRef = doc(db, 'settings', 'deleted_tenants_registry');
      const existingReg = await getDoc(registryRef).catch(() => null);
      const existingIds = Array.isArray(existingReg?.data()?.deletedTenantIds)
        ? (existingReg!.data()!.deletedTenantIds as string[])
        : [];
      const mergedDeletedIds = Array.from(
        new Set([...existingIds, ...Array.from(getDeletedTenantIds()), ...serverDeletedIds, tenantId])
      ).filter((id) => id && id !== MASTER_TEMPLATE_TENANT_ID);
      await setDoc(registryRef, {
        id: 'deleted_tenants_registry',
        tenantId: 'platform',
        deletedTenantIds: mergedDeletedIds,
        createdAt: existingReg?.exists() ? existingReg.data()?.createdAt || serverTimestamp() : serverTimestamp(),
        updatedAt: serverTimestamp(),
        _updatedAt: new Date().toISOString(),
      }).catch(() => {});

      // Delete primary tenant doc directly in Firestore
      await deleteDoc(doc(db, 'tenants', tenantId));
      clientCloudDeleted = true;
    } catch (fbErr) {
      console.warn('[tenantStorage] Client Firestore tenant delete notice:', fbErr);
    }

    // Recursively clean ALL files under `tenants/{tenantId}/` in Firebase Storage (strictly isolated to this tenant!)
    await deleteTenantStorageFolder(tenantId).catch(() => []);
    for (const sp of serverStoragePaths) {
      if (sp.startsWith(`tenants/${tenantId}/`)) {
        await deleteFromFirebaseStorage(sp).catch(() => false);
      }
    }
  }

  if (!serverCloudDeleted && !clientCloudDeleted) {
    // If neither server nor browser had verified Firebase Auth to delete the cloud record, warn clearly
    console.warn('[tenantStorage] Tenant deleted locally/server, but Cloud Firestore delete could not be verified — ensure Super Admin Firebase Auth is signed in.');
  }

  // 3. Mark tenant as deleted locally, purge localStorage & isolated keys
  addDeletedTenantId(tenantId);
  for (const dId of serverDeletedIds) {
    if (dId && dId !== MASTER_TEMPLATE_TENANT_ID) addDeletedTenantId(dId);
  }

  const deletedSet = getDeletedTenantIds();
  const baseTenants = serverTenantsAfter || loadData<AssociationTenant[]>(TENANT_STORAGE_KEYS.ALL_TENANTS, defaultTenants);
  const filteredTenants = (Array.isArray(baseTenants) ? baseTenants : defaultTenants).filter(
    (t) => t && t.id !== tenantId && !deletedSet.has(t.id)
  );
  saveData(TENANT_STORAGE_KEYS.ALL_TENANTS, filteredTenants);

  const currentOwners = loadData<AssociationOwner[]>(TENANT_STORAGE_KEYS.ALL_OWNERS, defaultOwners);
  const filteredOwners = (Array.isArray(currentOwners) ? currentOwners : defaultOwners).filter(
    (o) => o && o.tenantId !== tenantId && !deletedSet.has(o.tenantId)
  );
  saveData(TENANT_STORAGE_KEYS.ALL_OWNERS, filteredOwners);

  if (getActiveTenantId() === tenantId) {
    setActiveTenantId('portal');
  }

  cleanIsolatedTenantLocalStorage(tenantId);

  const updatedList = getAllTenants();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: updatedList }));
  }

  return {
    success: true,
    tenants: updatedList,
  };
}

// Update association details permanently in backend database, Firestore, and local state
export async function updateTenantDetailsPermanent(
  tenantId: string,
  updates: Partial<AssociationTenant>
): Promise<{ success: boolean; tenant?: AssociationTenant; error?: string }> {
  try {
    const tenants = getAllTenants();
    const index = tenants.findIndex((t) => t.id === tenantId);
    if (index === -1) {
      return { success: false, error: 'الجمعية المطلوبة غير مسجلة في النظام.' };
    }

    // 1. Ensure any data URLs in logoUrl or bannerImageUrl are uploaded to permanent storage
    let permanentLogoUrl = updates.logoUrl;
    if (permanentLogoUrl && permanentLogoUrl.startsWith('data:')) {
      try {
        permanentLogoUrl = await ensurePermanentImageUrl(permanentLogoUrl, { tenantId, category: 'branding' });
      } catch (imgErr) {
        console.warn('[tenantStorage] Error saving logo permanently, fallback to server upload:', imgErr);
      }
    }

    let permanentBannerUrl = updates.bannerImageUrl;
    if (permanentBannerUrl && permanentBannerUrl.startsWith('data:')) {
      try {
        permanentBannerUrl = await ensurePermanentImageUrl(permanentBannerUrl, { tenantId, category: 'banners' });
      } catch (imgErr) {
        console.warn('[tenantStorage] Error saving banner permanently, fallback to server upload:', imgErr);
      }
    }

    const cleanedUpdates: Partial<AssociationTenant> = {
      ...updates,
      logoUrl: permanentLogoUrl,
      bannerImageUrl: permanentBannerUrl,
      updatedAt: new Date().toISOString(),
    };

    // 2. Persist to server backend database via PUT /api/tenants/:id
    const authToken = getMasterAuthToken() || getEffectiveAuthTokenForTenant(tenantId);
    const putHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId,
      ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
    };
    const res = await fetch(`/api/tenants/${tenantId}`, {
      method: 'PUT',
      headers: putHeaders,
      body: JSON.stringify(cleanedUpdates),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      throw new Error(errData?.error || 'فشل الاتصال بالخادم لحفظ بيانات الجمعية في قاعدة البيانات.');
    }

    const resData = await res.json();
    const serverTenant: AssociationTenant = resData.tenant || {
      ...tenants[index],
      ...cleanedUpdates,
    };

    // 3. Update local state & localStorage
    tenants[index] = serverTenant;
    saveAllTenants(tenants);

    // 4. Synchronize settings for this tenant in localStorage
    let preservedRibBank = initialSettings.ribBank;
    let preservedIbanBank = initialSettings.ibanBank || '';
    let preservedBankName = initialSettings.bankName;
    try {
      const currentSettings = loadTenantData<AssociationSettings>('settings', initialSettings, tenantId);
      preservedRibBank =
        (serverTenant.rib && serverTenant.rib.trim()) ||
        ((serverTenant as any).ribBank && String((serverTenant as any).ribBank).trim()) ||
        (currentSettings.ribBank && currentSettings.ribBank.trim()) ||
        initialSettings.ribBank;
      preservedIbanBank =
        (serverTenant as any).ibanBank !== undefined
          ? String((serverTenant as any).ibanBank ?? '').trim()
          : serverTenant.iban !== undefined
            ? String(serverTenant.iban ?? '').trim()
            : currentSettings.ibanBank !== undefined
              ? String(currentSettings.ibanBank ?? '').trim()
              : (initialSettings.ibanBank || '');
      preservedBankName =
        (serverTenant.bankName && serverTenant.bankName.trim()) ||
        (currentSettings.bankName && currentSettings.bankName.trim()) ||
        initialSettings.bankName;
      const resolvedCurrDef = serverTenant.currency
        ? getCurrencyByCode(serverTenant.currency)
        : resolveAssociationCurrency(currentSettings, serverTenant);
      const resolvedTenantLang = isSupportedLanguage(serverTenant.defaultLanguage)
        ? serverTenant.defaultLanguage
        : isSupportedLanguage(currentSettings.defaultLanguage)
          ? currentSettings.defaultLanguage
          : getDefaultLanguageForCountry(serverTenant.country || currentSettings.country || 'المغرب');
      const updatedSettings: AssociationSettings = {
        ...currentSettings,
        name: serverTenant.name || currentSettings.name,
        nameFr: serverTenant.nameFr ?? currentSettings.nameFr,
        nameEn: serverTenant.nameEn ?? currentSettings.nameEn,
        country: serverTenant.country || currentSettings.country,
        city: serverTenant.city || currentSettings.city,
        currency: resolvedCurrDef.shortAr,
        currencyFr: resolvedCurrDef.shortFr,
        currencyEn: resolvedCurrDef.code,
        currencyCode: resolvedCurrDef.code,
        defaultLanguage: resolvedTenantLang,
        ...(serverTenant.isAutoLanguage !== undefined ? { isAutoLanguage: serverTenant.isAutoLanguage } : {}),
        ...(serverTenant.isAutoCurrency !== undefined ? { isAutoCurrency: serverTenant.isAutoCurrency } : {}),
        tagline: serverTenant.tagline ?? currentSettings.tagline,
        description: serverTenant.description ?? currentSettings.description,
        address: serverTenant.address || (serverTenant.city && serverTenant.country ? `${serverTenant.city}، ${serverTenant.country}` : currentSettings.address),
        phone: serverTenant.phone || serverTenant.ownerPhone || currentSettings.phone,
        whatsapp: serverTenant.whatsapp || currentSettings.whatsapp || serverTenant.ownerPhone || currentSettings.phone,
        email: serverTenant.email || currentSettings.email,
        logoUrl: serverTenant.logoUrl || currentSettings.logoUrl,
        bannerImageUrl: serverTenant.bannerImageUrl || currentSettings.bannerImageUrl,
        ribBank: preservedRibBank,
        ibanBank: preservedIbanBank,
        bankName: preservedBankName,
        licenseNumber: serverTenant.licenseNumber || currentSettings.licenseNumber,
      };
      saveTenantData('settings', updatedSettings, tenantId);
    } catch (sErr) {
      console.warn('[tenantStorage] Error syncing local settings:', sErr);
    }

    // 5. Synchronize owner in local storage if owner details changed
    if (serverTenant.ownerName || serverTenant.ownerPhone) {
      const owners = getAllOwners();
      const oIdx = owners.findIndex((o) => o.tenantId === tenantId || o.id === serverTenant.ownerId);
      if (oIdx !== -1) {
        owners[oIdx] = {
          ...owners[oIdx],
          fullName: serverTenant.ownerName ? serverTenant.ownerName.trim() : owners[oIdx].fullName,
          phone: serverTenant.ownerPhone ? serverTenant.ownerPhone.trim() : owners[oIdx].phone,
        };
        saveAllOwners(owners);
      }
    }

    // 6. Firestore synchronization: update tenant document and settings document
    try {
      if (db) {
        const fsCurrDef = serverTenant.currency
          ? getCurrencyByCode(serverTenant.currency)
          : getCurrencyForCountry(serverTenant.country || 'المغرب');
        const fsLang = isSupportedLanguage(serverTenant.defaultLanguage)
          ? serverTenant.defaultLanguage
          : getDefaultLanguageForCountry(serverTenant.country || 'المغرب');
        await Promise.all([
          setDoc(doc(db, 'tenants', tenantId), {
            ...serverTenant,
            _updatedAt: new Date().toISOString(),
          }, { merge: true }),
          setDoc(doc(db, 'settings', tenantId), {
            name: serverTenant.name,
            nameFr: serverTenant.nameFr || '',
            nameEn: serverTenant.nameEn || '',
            country: serverTenant.country || '',
            city: serverTenant.city || '',
            currency: fsCurrDef.shortAr,
            currencyFr: fsCurrDef.shortFr,
            currencyEn: fsCurrDef.code,
            currencyCode: fsCurrDef.code,
            defaultLanguage: fsLang,
            ...(serverTenant.isAutoLanguage !== undefined ? { isAutoLanguage: serverTenant.isAutoLanguage } : {}),
            ...(serverTenant.isAutoCurrency !== undefined ? { isAutoCurrency: serverTenant.isAutoCurrency } : {}),
            tagline: serverTenant.tagline || '',
            description: serverTenant.description || '',
            address: serverTenant.address || `${serverTenant.city}، ${serverTenant.country}`,
            phone: serverTenant.phone || serverTenant.ownerPhone || '',
            whatsapp: serverTenant.whatsapp || serverTenant.ownerPhone || '',
            email: serverTenant.email || '',
            logoUrl: serverTenant.logoUrl || '',
            bannerImageUrl: serverTenant.bannerImageUrl || '',
            ribBank: preservedRibBank,
            ibanBank: preservedIbanBank,
            bankName: preservedBankName,
            licenseNumber: serverTenant.licenseNumber || '',
            tenantId,
            _updatedAt: new Date().toISOString(),
          }, { merge: true }),
        ]);
      }
    } catch (fsErr) {
      console.warn('[tenantStorage] Firestore sync notice:', fsErr);
    }

    // 7. Verify by re-syncing from backend
    await syncTenantsFromBackend().catch(() => {});

    // 8. Notify all listeners
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chayef-tenants-changed'));
    }

    return {
      success: true,
      tenant: serverTenant,
    };
  } catch (err: any) {
    console.error('[tenantStorage] updateTenantDetailsPermanent error:', err);
    return {
      success: false,
      error: err?.message || 'حدث خطأ أثناء حفظ التعديلات في قاعدة البيانات.',
    };
  }
}

export function getOwnerUsernameForTenant(tenantId?: string | null): string {
  const cleanId = !tenantId || tenantId === 'portal' ? MASTER_TEMPLATE_TENANT_ID : tenantId;
  const tenant = getTenantById(cleanId) || defaultTenants.find((t) => t.id === cleanId);
  if (tenant?.ownerUsername && tenant.ownerUsername.trim()) {
    return tenant.ownerUsername.trim();
  }
  const owners = getAllOwners();
  const owner = owners.find(
    (o) =>
      o &&
      (o.tenantId === cleanId ||
        (tenant?.ownerId && o.id === tenant.ownerId))
  );
  if (owner?.username && owner.username.trim()) {
    return owner.username.trim();
  }
  if (cleanId === 'tenant_nour') return 'nour2024';
  if (cleanId === 'tenant_amal') return 'amal2024';
  return '';
}

export function updateLocalOwnerUsername(tenantId: string, newUsername: string): void {
  const cleanUsername = String(newUsername || '').trim();
  if (!cleanUsername || !tenantId) return;
  try {
    const owners = getAllOwners();
    const tenant = getTenantById(tenantId);
    const idx = owners.findIndex(
      (o) =>
        o &&
        (o.tenantId === tenantId ||
          (tenant?.ownerId && o.id === tenant.ownerId))
    );
    if (idx >= 0 && owners[idx].username !== cleanUsername) {
      owners[idx] = {
        ...owners[idx],
        username: cleanUsername,
      };
      saveAllOwners(owners);
    }
  } catch {}
}

// Synchronous wrapper for backwards compatibility
export function updateTenantDetails(tenantId: string, updates: Partial<AssociationTenant>): AssociationTenant | null {
  const tenants = getAllTenants();
  const index = tenants.findIndex((t) => t.id === tenantId);
  if (index === -1) return null;

  tenants[index] = {
    ...tenants[index],
    ...updates,
    updatedAt: new Date().toISOString(),
  };

  saveAllTenants(tenants);

  if (typeof updates.ownerUsername === 'string' && updates.ownerUsername.trim()) {
    updateLocalOwnerUsername(tenantId, updates.ownerUsername.trim());
  }

  // Trigger permanent async save in background
  updateTenantDetailsPermanent(tenantId, updates).catch((err) => {
    console.warn('[tenantStorage] Background permanent update note:', err);
  });

  return tenants[index];
}

// Safely reset owner password and persist to backend database
export function resetOwnerPassword(
  ownerPhone: string,
  newPassword: string,
  ownerId?: string,
  tenantId?: string
): boolean {
  const owners = getAllOwners();
  const cleanedPhone = ownerPhone.replace(/\s+/g, '').replace(/-/g, '');
  const index = owners.findIndex(
    (o) =>
      (ownerId && o.id === ownerId) ||
      (tenantId && o.tenantId === tenantId) ||
      o.phone.replace(/\s+/g, '').replace(/-/g, '') === cleanedPhone
  );

  if (index !== -1) {
    const salt = generateSalt(16);
    const passwordHash = hashPasswordSync(newPassword, salt);

    owners[index] = {
      ...owners[index],
      passwordHash,
      passwordSalt: salt,
    };

    saveAllOwners(owners);
  }

  // Persist permanently to backend owners_database.json
  try {
    const resolvedTid = tenantId || (index !== -1 ? owners[index].tenantId : undefined);
    const authToken = getMasterAuthToken() || getEffectiveAuthTokenForTenant(resolvedTid);
    const resetHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(resolvedTid ? { 'x-tenant-id': resolvedTid } : {}),
      ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
    };
    fetch('/api/tenants/reset-password', {
      method: 'POST',
      headers: resetHeaders,
      body: JSON.stringify({
        identifier: ownerPhone,
        phone: ownerPhone,
        ownerId: ownerId || (index !== -1 ? owners[index].id : undefined),
        tenantId: resolvedTid,
        newPassword,
      }),
    }).catch(() => {});
  } catch {}

  return index !== -1 || !!ownerPhone;
}

// ==================== PLATFORM MULTI-TENANT AUTHENTICATION ====================

export interface PlatformAuthResult {
  success: boolean;
  tenant?: AssociationTenant;
  session?: CurrentAdminSession;
  role?: UserRole;
  owner?: AssociationOwner;
  member?: Member;
  isBoardMember?: boolean;
  canViewFinancialBalance?: boolean;
  error?: string;
  errorCode?:
    | 'EMPTY_FIELDS'
    | 'NOT_FOUND'
    | 'USER_NOT_FOUND'
    | 'WRONG_PASSWORD'
    | 'INACTIVE'
    | 'TENANT_MISMATCH'
    | 'MEMBER_PORTAL_LOGIN_BLOCKED'
    | 'TOO_MANY_ATTEMPTS_TRY_LATER'
    | 'USER_DISABLED'
    | 'AUTH_SERVICE_UNAVAILABLE'
    | 'AUTH_CONFIG_ERROR'
    | 'SERVER_ERROR';
}

export interface PlatformLoginOptions {
  adminOnly?: boolean;
  loginContext?: 'main_portal' | 'association_member' | 'association_admin';
}

const CLIENT_INVISIBLE_UNICODE_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Authenticates an Association Owner, SubAdmin, or Member strictly against the authoritative
 * Cloud Firestore backend (/api/tenants/login) — never trusting stale localStorage credentials
 * after the server responds.
 */
export async function authenticatePlatformAccount(
  identifier: string,
  password: string,
  expectedTenantId?: string,
  options?: PlatformLoginOptions
): Promise<PlatformAuthResult> {
  const cleanId = identifier.replace(CLIENT_INVISIBLE_UNICODE_REGEX, '').trim();
  const cleanPass = password.replace(CLIENT_INVISIBLE_UNICODE_REGEX, '').trim();
  const cleanExpectedTenant = expectedTenantId?.trim() || undefined;
  const loginContext = options?.loginContext;
  const adminOnly = Boolean(options?.adminOnly) || loginContext === 'main_portal';

  if (!cleanId || !cleanPass) {
    return {
      success: false,
      errorCode: 'EMPTY_FIELDS',
      error: 'يرجى إدخال اسم المستخدم وكلمة المرور.',
    };
  }

  if (loginContext === 'association_member' && (!cleanExpectedTenant || cleanExpectedTenant === 'portal')) {
    return {
      success: false,
      errorCode: 'MEMBER_PORTAL_LOGIN_BLOCKED',
      error:
        'عذراً، لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية. يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».',
    };
  }

  // 1. Authoritative server-side authentication backed by Cloud Firestore
  try {
    const res = await fetch('/api/tenants/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
      body: JSON.stringify({
        loginIdentifier: cleanId,
        password: cleanPass,
        ...(cleanExpectedTenant ? { tenantId: cleanExpectedTenant } : {}),
        ...(adminOnly ? { adminOnly: true } : {}),
        ...(loginContext ? { loginContext } : {}),
      }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success && data.tenant) {
        // Strict context invariants before persisting any token or session
        if (
          (adminOnly || !cleanExpectedTenant || cleanExpectedTenant === 'portal') &&
          (data.role === 'member' || data.member)
        ) {
          return {
            success: false,
            errorCode: 'MEMBER_PORTAL_LOGIN_BLOCKED',
            error:
              'عذراً، هذا المدخل مخصص للإدارة فقط. لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية؛ يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».',
          };
        }

        if (
          loginContext === 'association_member' &&
          (data.role !== 'member' || !data.member || (cleanExpectedTenant && data.tenant.id !== cleanExpectedTenant))
        ) {
          return {
            success: false,
            errorCode: 'TENANT_MISMATCH',
            error:
              'عذراً، هذا الحساب غير تابع لهذه الجمعية أو غير مخصص لدخول المنخرطين هنا.',
          };
        }

        // Merge authoritative tenant into local cache so UI reflects latest ownerUsername & status immediately
        const all = getAllTenants();
        const existingIdx = all.findIndex((t) => t.id === data.tenant.id);
        const updated: AssociationTenant[] = existingIdx >= 0
          ? all.map((t) => (t.id === data.tenant.id ? { ...t, ...data.tenant } : t))
          : [data.tenant, ...all];
        saveAllTenants(updated);

        // Keep local owner cache synchronized with authoritative username (without storing password hashes locally)
        if (data.owner && data.tenant.ownerUsername) {
          updateLocalOwnerUsername(data.tenant.id, data.tenant.ownerUsername);
        }

        const resolvedAuthToken = data.authToken || data.session?.token;
        if (resolvedAuthToken) {
          setTenantAuthToken(data.tenant.id, resolvedAuthToken);
        }

        // Case A: Authenticated as a Member (منخرط) -> strictly role: 'member', NO admin session!
        if (data.role === 'member' && data.member) {
          clearCurrentAdminSession(data.tenant.id);
          saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, null, data.tenant.id);
          saveData(KEYS.ROLE, 'member');
          saveLoggedInMemberId(data.member.id, data.tenant.id);
          const currentMems = getStoredMembers(data.tenant.id);
          const nextMems = currentMems.some((m) => m.id === data.member.id)
            ? currentMems.map((m) => (m.id === data.member.id ? data.member : m))
            : [data.member, ...currentMems];
          saveMembers(nextMems, data.tenant.id, false);
          setActiveTenantId(data.tenant.id);
          firestoreSyncService
            .syncPlatformSessionWithFirebaseAuth({
              username: data.member.username || cleanId,
              password: cleanPass,
              fullName: data.member.fullName,
              role: 'member',
              tenantId: data.tenant.id,
              firebaseEmail: data.member.firebaseAuthEmail,
            })
            .catch(() => {});
          return {
            success: true,
            tenant: data.tenant,
            session: undefined,
            role: 'member',
            member: data.member,
            isBoardMember: Boolean(data.isBoardMember),
            canViewFinancialBalance: Boolean(data.canViewFinancialBalance ?? data.isBoardMember),
          };
        }

        // Case B: Authenticated as an Admin (Association Owner or SubAdmin)
        if (data.session) {
          setMasterAdminSession(null);
          clearLoggedInMemberId(data.tenant.id);
          saveData(KEYS.ROLE, 'admin');
          const safeSession: CurrentAdminSession = {
            ...data.session,
            tenantId: data.tenant.id,
            isMasterPlatformAdmin: false,
          };
          if (data.subAdmin || safeSession.subAdmin) {
            const subItem = data.subAdmin || safeSession.subAdmin;
            const currentSubs = getStoredSubAdmins(data.tenant.id);
            const nextSubs = currentSubs.some((s) => s.id === subItem.id)
              ? currentSubs.map((s) => (s.id === subItem.id ? { ...s, ...subItem } : s))
              : [subItem, ...currentSubs];
            saveSubAdmins(nextSubs, false, data.tenant.id);
          }
          saveTenantData(TENANT_DATA_KEYS.CURRENT_ADMIN_SESSION, safeSession, data.tenant.id);
          saveCurrentAdminSession(safeSession, data.tenant.id);
          setActiveTenantId(data.tenant.id);
          firestoreSyncService
            .syncPlatformSessionWithFirebaseAuth({
              username: safeSession.username || cleanId,
              password: cleanPass,
              fullName: safeSession.fullName,
              role: 'admin',
              tenantId: data.tenant.id,
              firebaseEmail:
                data.subAdmin?.firebaseAuthEmail ||
                safeSession.subAdmin?.firebaseAuthEmail ||
                (safeSession.type !== 'sub_admin' ? data.tenant?.firebaseAuthEmail : undefined),
            })
            .catch(() => {});
          return {
            success: true,
            tenant: data.tenant,
            session: safeSession,
            role: 'admin',
            owner: data.owner,
          };
        }
      }
    } else {
      // Authoritative server rejection: NEVER fall back to stale localStorage!
      const errData = await res.json().catch(() => ({}));
      const code = errData.errorCode as PlatformAuthResult['errorCode'] | undefined;
      if (code === 'MEMBER_PORTAL_LOGIN_BLOCKED') {
        return {
          success: false,
          errorCode: 'MEMBER_PORTAL_LOGIN_BLOCKED',
          error:
            errData.error ||
            'عذراً، هذا المدخل مخصص للإدارة فقط. لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية؛ يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».',
        };
      }
      if (code === 'INACTIVE') {
        return {
          success: false,
          errorCode: 'INACTIVE',
          error: errData.error || 'هذا الحساب غير مفعل حالياً من طرف إدارة الجمعية.',
        };
      }
      if (code === 'TENANT_MISMATCH') {
        return {
          success: false,
          errorCode: 'TENANT_MISMATCH',
          error: errData.error || 'عذراً، هذا الحساب مرتبط بجمعية أخرى مستقلة.',
        };
      }
      if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER' || res.status === 429) {
        return {
          success: false,
          errorCode: 'TOO_MANY_ATTEMPTS_TRY_LATER',
          error:
            errData.error ||
            'تم حظر محاولات تسجيل الدخول مؤقتاً بسبب كثرة المحاولات المتكررة. يرجى الانتظار بضع دقائق ثم إعادة المحاولة.',
        };
      }
      if (code === 'USER_DISABLED') {
        return {
          success: false,
          errorCode: 'USER_DISABLED',
          error: errData.error || 'تم تعطيل حساب المصادقة الخاص بهذه الجمعية. يرجى التواصل مع إدارة المنصة.',
        };
      }
      if (code === 'AUTH_SERVICE_UNAVAILABLE' || code === 'AUTH_CONFIG_ERROR' || res.status === 503) {
        return {
          success: false,
          errorCode: code || 'AUTH_SERVICE_UNAVAILABLE',
          error:
            errData.error ||
            'تعذر الاتصال بخدمة المصادقة السحابية (Firebase Authentication) حالياً. يرجى المحاولة مرة أخرى بعد قليل.',
        };
      }
      if (code === 'WRONG_PASSWORD') {
        return {
          success: false,
          errorCode: 'WRONG_PASSWORD',
          error: errData.error || 'كلمة المرور غير صحيحة. يرجى التحقق وإعادة المحاولة.',
        };
      }
      if (code === 'USER_NOT_FOUND' || code === 'NOT_FOUND' || res.status === 404) {
        return {
          success: false,
          errorCode: 'USER_NOT_FOUND',
          error: errData.error || 'اسم المستخدم غير موجود أو غير مسجل في النظام. يرجى التأكد من كتابة اسم المستخدم الصحيح.',
        };
      }
      if (res.status >= 500) {
        return {
          success: false,
          errorCode: 'SERVER_ERROR',
          error: errData.error || 'حدث خطأ مؤقت في قاعدة البيانات أثناء التحقق من الحساب. يرجى المحاولة مرة أخرى.',
        };
      }
      return {
        success: false,
        errorCode: code || 'SERVER_ERROR',
        error: errData.error || 'تعذر تسجيل الدخول حالياً. يرجى المحاولة مرة أخرى.',
      };
    }
  } catch (netErr) {
    console.warn('[tenantStorage] Server login unreachable:', netErr);
    return {
      success: false,
      errorCode: 'SERVER_ERROR',
      error: 'تعذر الاتصال بخادم قاعدة البيانات السحابية. يرجى التحقق من اتصالك بالإنترنت والمحاولة مجدداً.',
    };
  }

  return {
    success: false,
    errorCode: 'SERVER_ERROR',
    error: 'تعذر إتمام عملية تسجيل الدخول. يرجى المحاولة مجدداً.',
  };
}

/**
 * Live lookup to identify association name and owner by phone or name
 */
export async function lookupPlatformAccount(identifier: string): Promise<{
  found: boolean;
  associationName?: string;
  ownerName?: string;
  tenantId?: string;
  city?: string;
  requiresCurrentPasswordOrSupport?: boolean;
  error?: string;
}> {
  const cleanId = identifier.trim();
  if (!cleanId) return { found: false, error: 'يرجى إدخال الاسم أو رقم الهاتف للبحث.' };

  try {
    const res = await fetch('/api/tenants/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: cleanId }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && data.found) {
        return {
          found: true,
          associationName: data.associationName,
          ownerName: data.ownerName,
          tenantId: data.tenantId,
          city: data.city,
          requiresCurrentPasswordOrSupport: data.requiresCurrentPasswordOrSupport,
        };
      }
    }
  } catch {}

  // Local lookup fallback
  const normPhone = normalizePhone(cleanId);
  const normText = normalizeArabicText(cleanId);
  const normUser = normalizeOwnerUsername(cleanId);
  const owners = getAllOwners();
  const tenants = getAllTenants();

  const owner = owners.find((o) => {
    const oUser = normalizeOwnerUsername(o.username);
    const oPhone = normalizePhone(o.phone);
    const oName = normalizeArabicText(o.fullName);
    return (
      (normUser && oUser && oUser === normUser) ||
      (normPhone && oPhone === normPhone) ||
      (normText && oName.includes(normText))
    );
  });

  if (owner) {
    const tenant = tenants.find((t) => t.id === owner.tenantId);
    return {
      found: true,
      associationName: tenant?.name || 'منصة جمعيتك',
      ownerName: owner.fullName,
      tenantId: owner.tenantId,
      city: tenant?.city,
    };
  }

  const tenant = tenants.find((t) => {
    const tUser = normalizeOwnerUsername(t.ownerUsername);
    const tPhone = normalizePhone(t.ownerPhone);
    const tName = normalizeArabicText(t.ownerName);
    return (
      (normUser && tUser && tUser === normUser) ||
      (normPhone && tPhone === normPhone) ||
      (normText && tName.includes(normText))
    );
  });

  if (tenant) {
    return {
      found: true,
      associationName: tenant.name,
      ownerName: tenant.ownerName,
      tenantId: tenant.id,
      city: tenant.city,
    };
  }

  return { found: false, error: 'لم يتم العثور على أي جمعية مسجلة بهذه البيانات.' };
}

/**
 * Resets an owner's password safely via server API or local storage
 */
export async function resetPlatformOwnerPassword(
  identifier: string,
  newPassword: string,
  currentPassword?: string
): Promise<{ success: boolean; message: string; error?: string; tenantId?: string }> {
  const cleanId = identifier.trim();
  const cleanPass = newPassword.trim();
  const cleanCurrent = (currentPassword || '').trim();

  if (!cleanId || !cleanPass || cleanPass.length < 6) {
    return { success: false, message: '', error: 'يرجى إدخال كلمة مرور مكونة من 6 خانات على الأقل.' };
  }

  try {
    const authToken = getMasterAuthToken() || getEffectiveAuthTokenForTenant(getActiveTenantId());
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
    };
    const res = await fetch('/api/tenants/reset-password', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        identifier: cleanId,
        newPassword: cleanPass,
        ...(cleanCurrent ? { currentPassword: cleanCurrent } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      if (data.authToken && data.tenantId) {
        setTenantAuthToken(data.tenantId, data.authToken);
      }
      return { success: true, message: data.message || 'تم تحديث كلمة المرور بنجاح.', tenantId: data.tenantId };
    }
    return {
      success: false,
      message: '',
      error: data.error || 'تعذر التحقق أو تحديث كلمة المرور.',
    };
  } catch {
    return {
      success: false,
      message: '',
      error: 'تعذر الاتصال بقاعدة البيانات لتحديث كلمة المرور. يرجى المحاولة مجدداً.',
    };
  }
}

/**
 * Verifies that the admin session is strictly authorized for the requested tenant
 */
export function validateTenantAccess(tenantId: string, session: CurrentAdminSession | null): boolean {
  if (!session) return false;
  if (session.isMasterPlatformAdmin) return true;
  return session.tenantId === tenantId;
}

/**
 * Updates legal document verification status for an association tenant
 */
export function updateTenantLegalDocumentStatus(
  tenantId: string, 
  status: 'approved' | 'rejected' | 'pending', 
  options?: { rejectionReason?: string; verifiedBy?: string; activateTenant?: boolean }
): AssociationTenant | null {
  const tenants = getAllTenants();
  const index = tenants.findIndex((t) => t.id === tenantId);
  if (index === -1) return null;

  const tenant = { ...tenants[index] };
  if (!tenant.legalDocument) return null;

  const now = new Date().toISOString();
  tenant.legalDocument = {
    ...tenant.legalDocument,
    status,
    rejectionReason: status === 'rejected' ? (options?.rejectionReason || 'الوثيقة غير واضحة أو غير مطابقة للضوابط القانونية.') : undefined,
    verifiedAt: now,
    verifiedBy: options?.verifiedBy || 'الإدارة العامة للمنصة',
  };

  if (options?.activateTenant && status === 'approved' && tenant.paymentVerified) {
    tenant.status = 'active';
  }

  tenant.updatedAt = now;
  tenants[index] = tenant;
  saveAllTenants(tenants);

  // Sync to backend if possible
  try {
    const authToken = getMasterAuthToken() || getEffectiveAuthTokenForTenant(tenantId);
    if (authToken) {
      fetch(`/api/tenants/${encodeURIComponent(tenantId)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`,
          'x-tenant-id': tenantId,
        },
        body: JSON.stringify(tenant),
      }).catch(() => {});
    }
  } catch {}

  return tenant;
}

