import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { initializeTenantCampaigns } from './campaignsApiHandler';
import { initializeTenantActivities } from './activitiesApiHandler';
import { initializeTenantPolls } from './pollsApiHandler';
import { initializeTenantSettings, loadSettingsDatabase, saveSettingsDatabase } from './settingsApiHandler';
import {
  readTenantRecordsFromDisk,
  writeTenantRecordsToDisk,
  reconcileTenantRecordsFromCloudFirestore,
} from './tenantRecordsApiHandler';
import {
  loadSubAdminsDatabase,
  saveSubAdminsDatabase,
  hydrateSubAdminsFromFirestore,
  hydrateTenantSubAdminsFromFirestore,
} from './subAdminsApiHandler';
import { offloadBase64ToDisk, readLargeJsonBody, writeJsonFileAtomicSync, readJsonFileSync } from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  listCollectionFromFirebaseServerDetailed,
  syncTenantCollectionToFirebaseServer,
  deleteDocFromFirebaseServer,
  deleteTenantAllCloudDataFromFirebaseServer,
  ensureLocalImagePersistedToCloudFirestore,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
  syncTenantBoardAccessToFirebaseServer,
  authorizeTenantCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import {
  writeVaultFileWithPersistentMirror,
  readAllVaultFileCandidates,
  getPersistentMirrorDirs,
} from './persistentSecretsVault';
import {
  normalizeLoginUsername,
  sanitizePasswordInput,
  generateAuthSalt,
  hashPasswordScrypt,
  hashPasswordLegacySha256,
  legacyClientDjb2Hash,
  verifyPasswordHashServer,
  sanitizePublicTenant,
  sanitizePublicOwner,
  signAuthSessionToken,
  verifyAuthSessionToken,
  extractBearerTokenFromHeaders,
} from './authCrypto';
import {
  sendSecureJson,
  applyCorsAndSecurityHeaders,
  resolveVerifiedCaller,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  requireTenantAdmin,
  enforceRateLimit,
  resolveContainedPath,
  stripSecretsDeep,
} from './securityMiddleware';
import { normalizeAssociationDomains } from '../utils/associationDomains';
import { getCurrencyByCode, getCurrencyForCountry, resolveAssociationCurrency, resolveCountryIsoCode } from '../utils/currencyEngine';
import { getDefaultLanguageForCountry, isSupportedLanguage } from '../utils/languageEngine';
import {
  setOrUpdateTenantFirebasePassword,
  verifyTenantPasswordWithFirebaseAuth,
  getTenantVaultCredential,
  getTenantFirebaseOverrideAuth,
  deleteTenantVaultCredential,
  enrollOrUpdateScopedFirebaseAccount,
  verifyScopedFirebaseAccountPassword,
} from './firebaseAuthCredentials';
import { calculateUnifiedAssociationFinancials } from '../utils/transparencyUtils';
import {
  singleflight,
  shouldAllowForceReconcile,
  bumpTenantProjectionVersion,
  getGlobalProjectionVersion,
  BoundedLruCache,
  sendCachedPublicJson,
} from './concurrencyEngine';

let tenantsCloudReconcileLastTs = 0;
const TENANTS_RECONCILE_TTL_MS = 5 * 60_000;

const tenantStatsCache = new BoundedLruCache<Record<string, any>>({ maxEntries: 512 });

const DATA_DIR = path.join(process.cwd(), 'data');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const TENANTS_FILE = path.join(DATA_DIR, 'tenants_database.json');
const OWNERS_FILE = path.join(DATA_DIR, 'owners_database.json');
const SUBADMINS_FILE = path.join(DATA_DIR, 'subadmins_database.json');
const DELETED_TENANTS_FILE = path.join(DATA_DIR, 'deleted_tenants_database.json');

// Track explicitly deleted tenant IDs in memory and on disk so sync never resurrects an intentionally deleted tenant
const explicitlyDeletedTenantIds = new Set<string>();
let deletedTenantsLastLoadedAt = 0;
const DELETED_TENANTS_CACHE_TTL_MS = 30_000;

function loadDeletedTenantIdsFromDisk(forceDisk = false): Set<string> {
  const now = Date.now();
  if (!forceDisk && deletedTenantsLastLoadedAt > 0 && now - deletedTenantsLastLoadedAt < DELETED_TENANTS_CACHE_TTL_MS) {
    return explicitlyDeletedTenantIds;
  }
  ensureDataDir();
  try {
    // Union ALL candidates (primary data/ + persistent mirrors) so a redeploy/cold container never loses tombstones
    const candidates = readAllVaultFileCandidates('deleted_tenants_database.json');
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate.content);
        const ids = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.deletedTenantIds)
          ? parsed.deletedTenantIds
          : [];
        for (const id of ids) {
          if (typeof id === 'string' && id.trim() && id !== 'tenant_nour') {
            explicitlyDeletedTenantIds.add(id.trim());
          }
        }
      } catch {}
    }
    if (fs.existsSync(DELETED_TENANTS_FILE)) {
      const raw = fs.readFileSync(DELETED_TENANTS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      const ids = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.deletedTenantIds)
        ? parsed.deletedTenantIds
        : [];
      for (const id of ids) {
        if (typeof id === 'string' && id.trim() && id !== 'tenant_nour') {
          explicitlyDeletedTenantIds.add(id.trim());
        }
      }
    }
    deletedTenantsLastLoadedAt = now;
  } catch (err) {
    console.warn('[tenantsApiHandler] Could not read deleted_tenants_database.json:', err);
  }
  return explicitlyDeletedTenantIds;
}

function saveDeletedTenantIdsToDisk(): void {
  ensureDataDir();
  try {
    const arr = Array.from(explicitlyDeletedTenantIds).filter((id) => id && id !== 'tenant_nour');
    const serialized = JSON.stringify(arr, null, 2);
    fs.writeFileSync(DELETED_TENANTS_FILE, serialized, 'utf-8');
    writeVaultFileWithPersistentMirror('deleted_tenants_database.json', serialized);
    deletedTenantsLastLoadedAt = Date.now();
    bumpTenantProjectionVersion();
  } catch (err) {
    console.warn('[tenantsApiHandler] Could not write deleted_tenants_database.json:', err);
  }
}

async function syncDeletedTenantRegistryFromCloud(): Promise<Set<string>> {
  loadDeletedTenantIdsFromDisk();
  try {
    const deletedRegistry = await getDocFromFirebaseServer<any>('settings', 'deleted_tenants_registry');
    if (deletedRegistry && Array.isArray(deletedRegistry.deletedTenantIds)) {
      let addedDeleted = false;
      for (const delId of deletedRegistry.deletedTenantIds) {
        if (
          typeof delId === 'string' &&
          delId.trim() &&
          delId !== 'tenant_nour' &&
          !explicitlyDeletedTenantIds.has(delId.trim())
        ) {
          explicitlyDeletedTenantIds.add(delId.trim());
          addedDeleted = true;
        }
      }
      if (addedDeleted) saveDeletedTenantIdsToDisk();
    }
  } catch {}
  return explicitlyDeletedTenantIds;
}

async function addDeletedTenantIdOnServer(tenantId: string): Promise<boolean> {
  if (!tenantId || tenantId === 'tenant_nour') return false;
  await syncDeletedTenantRegistryFromCloud();
  explicitlyDeletedTenantIds.add(tenantId);
  saveDeletedTenantIdsToDisk();
  const saved = await saveDocToFirebaseServer('settings', 'deleted_tenants_registry', {
    tenantId: 'platform',
    deletedTenantIds: Array.from(explicitlyDeletedTenantIds),
    _updatedAt: new Date().toISOString(),
  }).catch(() => false);
  return saved;
}

function removeDeletedTenantIdOnServer(tenantId: string): void {
  if (!tenantId) return;
  loadDeletedTenantIdsFromDisk();
  if (explicitlyDeletedTenantIds.delete(tenantId)) {
    saveDeletedTenantIdsToDisk();
  }
}

const INITIAL_SERVER_TENANTS = [
  {
    id: 'tenant_nour',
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
    paymentVerified: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    tier: 'pro',
    monthlyFee: 399,
    isTemplate: true,
    isVisibleOnPublicPortal: true,
    enablePublicDonations: false,
    tagline: 'الشفافية والتكافل والتنمية المجتمعية المستدامة',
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
    paymentVerified: true,
    createdAt: '2024-03-15T10:30:00.000Z',
    tier: 'basic',
    monthlyFee: 199,
    isTemplate: false,
    isVisibleOnPublicPortal: false,
    enablePublicDonations: true,
    tagline: 'رعاية الأيتام والنهوض بالتعليم والتكافل المجتمعي وتمويل المشاريع الإنسانية',
    stats: {
      membersCount: 8,
      activitiesCount: 4,
      campaignsCount: 2,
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
    recoveredAccount: true,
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
    recoveredAccount: true,
  },
];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }
}

/**
 * Offloads any large base64 data: URLs in tenant fields (logoUrl, bannerImageUrl, legalDocument.fileUrl)
 * to disk in data/images/ and returns a lightweight /api/images/<filename> URL.
 */
function offloadBase64DataUrl(dataUrl?: string, prefix = 'doc'): string {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return dataUrl || '';
  }
  return offloadBase64ToDisk(dataUrl, prefix);
}

function sanitizeTenantMedia(tenant: any): any {
  if (!tenant || typeof tenant !== 'object') return tenant;
  const clone = { ...tenant };
  if (typeof clone.logoUrl === 'string' && clone.logoUrl.startsWith('data:')) {
    clone.logoUrl = offloadBase64DataUrl(clone.logoUrl, 'logo');
  }
  if (typeof clone.bannerImageUrl === 'string' && clone.bannerImageUrl.startsWith('data:')) {
    clone.bannerImageUrl = offloadBase64DataUrl(clone.bannerImageUrl, 'banner');
  }
  if (clone.legalDocument && typeof clone.legalDocument === 'object') {
    clone.legalDocument = { ...clone.legalDocument };
    if (typeof clone.legalDocument.fileUrl === 'string' && clone.legalDocument.fileUrl.startsWith('data:')) {
      clone.legalDocument.fileUrl = offloadBase64DataUrl(clone.legalDocument.fileUrl, 'legal-doc');
    }
  }
  return clone;
}

export function readTenantsFromDisk(): any[] {
  ensureDataDir();
  const deletedIds = loadDeletedTenantIdsFromDisk();
  const initialFiltered = INITIAL_SERVER_TENANTS.filter((t) => !deletedIds.has(t.id));

  try {
    const parsed = readJsonFileSync<any[] | null>(TENANTS_FILE, () => null);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed
        .filter((t) => t && t.id && !deletedIds.has(t.id))
        .map((t) => {
          if (!t.ownerUsername) {
            if (t.id === 'tenant_nour') return { ...t, ownerUsername: 'nour2024' };
            if (t.id === 'tenant_amal') return { ...t, ownerUsername: 'amal2024' };
            if (t.id === 'tenant_al_istithmar') return { ...t, ownerUsername: 'istithmar24' };
            return { ...t, ownerUsername: `admin${String(t.id).replace(/\D/g, '').slice(-4) || '2024'}` };
          }
          return t;
        });
    }
    writeJsonFileAtomicSync(TENANTS_FILE, initialFiltered, 'tenant');
    return [...initialFiltered];
  } catch (err) {
    console.error('[tenantsApiHandler] Error reading tenants_database.json:', err);
    return [...initialFiltered];
  }
}

export function writeTenantsToDisk(tenants: any[], syncFirestore = true): void {
  ensureDataDir();
  try {
    const existingTenants = readJsonFileSync<any[]>(TENANTS_FILE, () => []);

    const uniqueMap = new Map<string, any>();
    for (const rawT of tenants) {
      if (!rawT || !rawT.id) continue;
      let t = sanitizeTenantMedia(rawT);
      if (t.id !== 'tenant_nour' && t.name === 'جمعية الشايف') {
        const existing = existingTenants.find((ex: any) => ex.id === t.id && ex.name && ex.name !== 'جمعية الشايف');
        if (existing) {
          t = {
            ...t,
            name: existing.name,
            nameFr: existing.nameFr || t.nameFr,
            nameEn: existing.nameEn || t.nameEn,
          };
        }
      }
      uniqueMap.set(t.id, t);
    }

    const finalArray = Array.from(uniqueMap.values());
    writeJsonFileAtomicSync(TENANTS_FILE, finalArray, 'tenant');
    tenantsCloudReconcileLastTs = Date.now();
    bumpTenantProjectionVersion();

    if (syncFirestore) {
      const nowIso = new Date().toISOString();
      Promise.all(
        finalArray.map((t) =>
          saveDocToFirebaseServer('tenants', t.id, {
            ...t,
            _updatedAt: t.updatedAt || nowIso,
          }).catch(() => {})
        )
      ).catch(() => {});
    }
  } catch (err) {
    console.error('[tenantsApiHandler] Error writing tenants_database.json:', err);
  }
}

async function reconcileTenantsFromCloudFirestore(force = false): Promise<any[]> {
  const localTenants = readTenantsFromDisk();
  if (isFirestoreReadQuotaCoolingDown()) {
    return localTenants;
  }
  if (hasPendingCloudSyncForCollection('tenants') && localTenants.length > 0) {
    return localTenants;
  }
  if (!force && Date.now() - tenantsCloudReconcileLastTs < TENANTS_RECONCILE_TTL_MS) {
    return localTenants;
  }

  return singleflight('reconcile:tenants', async () => {
    const freshLocalTenants = readTenantsFromDisk();
    if (isFirestoreReadQuotaCoolingDown()) {
      return freshLocalTenants;
    }
    if (!force && Date.now() - tenantsCloudReconcileLastTs < TENANTS_RECONCILE_TTL_MS) {
      return freshLocalTenants;
    }
    tenantsCloudReconcileLastTs = Date.now();

    try {
      const [cloudResult, deletedRegistry] = await Promise.all([
        listCollectionFromFirebaseServerDetailed<any>('tenants'),
        getDocFromFirebaseServer<any>('settings', 'deleted_tenants_registry'),
      ]);
    const cloudTenants = cloudResult.items;

    const deletedIds = loadDeletedTenantIdsFromDisk();
    if (deletedRegistry && Array.isArray(deletedRegistry.deletedTenantIds)) {
      let addedDeleted = false;
      for (const delId of deletedRegistry.deletedTenantIds) {
        if (typeof delId === 'string' && delId.trim() && delId !== 'tenant_nour' && !deletedIds.has(delId.trim())) {
          explicitlyDeletedTenantIds.add(delId.trim());
          addedDeleted = true;
        }
      }
      if (addedDeleted) saveDeletedTenantIdsToDisk();
    }

    // If cloud list succeeded and returned tenants, treat Cloud Firestore as authoritative:
    // drop any local tenant that was deleted in Firestore (absent from cloudTenants) unless just created (< 30s)
    // OR explicitly tombstoned in deleted_tenants_registry.
    if (cloudResult.ok && Array.isArray(cloudTenants) && cloudTenants.length > 0) {
      const cloudIdSet = new Set(
        cloudTenants.filter((ct) => ct && ct.id && !explicitlyDeletedTenantIds.has(ct.id)).map((ct) => ct.id)
      );
      const nowMs = Date.now();
      const mergedMap = new Map<string, any>();
      let changed = false;

      for (const lt of localTenants) {
        if (!lt || !lt.id) continue;
        if (explicitlyDeletedTenantIds.has(lt.id)) {
          changed = true;
          continue;
        }
        const createdMs = new Date(lt.createdAt || 0).getTime() || 0;
        const isBrandNewPendingUpload = lt.id !== 'tenant_nour' && createdMs > 0 && nowMs - createdMs < 30_000;
        if (lt.id === 'tenant_nour' || cloudIdSet.has(lt.id) || isBrandNewPendingUpload) {
          mergedMap.set(lt.id, lt);
        } else {
          // Removed from Cloud Firestore by another device/session — do NOT keep stale local copy!
          changed = true;
        }
      }

      for (const ct of cloudTenants) {
        if (!ct || !ct.id || !ct.name || explicitlyDeletedTenantIds.has(ct.id)) continue;
        const existing = mergedMap.get(ct.id);
        if (!existing) {
          mergedMap.set(ct.id, sanitizeTenantMedia(ct));
          changed = true;
        } else {
          const cloudTs = new Date(ct._updatedAt || ct.updatedAt || ct.createdAt || 0).getTime();
          const localTs = new Date(existing._updatedAt || existing.updatedAt || existing.createdAt || 0).getTime();
          const cloudCredTs = new Date(ct.credentialsUpdatedAt || ct._updatedAt || ct.updatedAt || 0).getTime();
          const localCredTs = new Date(existing.credentialsUpdatedAt || existing.updatedAt || 0).getTime();

          const cloudFbVer = Number(ct.firebaseAuthVersion) || 0;
          const localFbVer = Number(existing.firebaseAuthVersion) || 0;
          const cloudHasNewerFirebaseBinding =
            (Boolean(ct.firebaseAuthEmail) && !existing.firebaseAuthEmail) ||
            (Boolean(ct.firebaseAuthEmail) &&
              (cloudFbVer > localFbVer ||
                (cloudFbVer === localFbVer && cloudCredTs >= localCredTs && ct.firebaseAuthEmail !== existing.firebaseAuthEmail)));

          const cloudHasNewerCreds =
            cloudHasNewerFirebaseBinding ||
            (Boolean(ct.passwordHash) && !existing.passwordHash) ||
            (Boolean(ct.passwordHash) && cloudCredTs >= localCredTs && (ct.passwordHash !== existing.passwordHash || ct.passwordSalt !== existing.passwordSalt)) ||
            (Boolean(ct.ownerUsername) && cloudCredTs >= localCredTs && ct.ownerUsername !== existing.ownerUsername);

          if (cloudTs > localTs || cloudHasNewerCreds) {
            const baseMerged = cloudTs > localTs ? { ...existing, ...ct } : { ...existing };
            // Always prefer authoritative cloud credentials when newer or missing locally
            if (cloudHasNewerCreds) {
              if (ct.ownerUsername) baseMerged.ownerUsername = ct.ownerUsername;
              if (ct.firebaseAuthEmail) {
                baseMerged.firebaseAuthEmail = ct.firebaseAuthEmail;
                if (ct.firebaseAuthUid) baseMerged.firebaseAuthUid = ct.firebaseAuthUid;
                if (ct.firebaseAuthVersion) baseMerged.firebaseAuthVersion = ct.firebaseAuthVersion;
              }
              if (ct.passwordHash) {
                baseMerged.passwordHash = ct.passwordHash;
                baseMerged.passwordSalt = ct.passwordSalt || baseMerged.passwordSalt || '';
                baseMerged.hasCustomPassword = true;
                delete baseMerged.plainPassword;
                delete baseMerged.password;
              }
              if (ct.credentialsUpdatedAt) {
                baseMerged.credentialsUpdatedAt = ct.credentialsUpdatedAt;
              }
            }
            // Never let a cloud doc lacking passwordHash erase a valid local passwordHash
            if (!baseMerged.passwordHash && existing.passwordHash) {
              baseMerged.passwordHash = existing.passwordHash;
              baseMerged.passwordSalt = existing.passwordSalt || '';
            }
            if (!baseMerged.firebaseAuthEmail && existing.firebaseAuthEmail) {
              baseMerged.firebaseAuthEmail = existing.firebaseAuthEmail;
              baseMerged.firebaseAuthUid = existing.firebaseAuthUid;
              baseMerged.firebaseAuthVersion = existing.firebaseAuthVersion;
            }
            mergedMap.set(ct.id, sanitizeTenantMedia(baseMerged));
            changed = true;
          }
        }
      }

      // Overlay persistent vault credentials ONLY when vault is newer or Cloud Firestore lacks a binding
      // (Never allow a stale local vault to revert a newer Cloud Firestore firebaseAuthVersion!)
      for (const [tId, tObj] of mergedMap.entries()) {
        const vaultCred = getTenantVaultCredential(tId);
        if (!vaultCred) continue;
        const vaultVer = Number(vaultCred.firebaseAuthVersion) || 1;
        const cloudVer = Number(tObj.firebaseAuthVersion) || 0;
        const vaultTs = new Date(vaultCred.credentialsUpdatedAt || vaultCred.updatedAt || 0).getTime();
        const tenantTs = new Date(tObj.credentialsUpdatedAt || tObj.updatedAt || 0).getTime();
        const cloudIsStrictlyNewer =
          Boolean(tObj.firebaseAuthEmail) &&
          tObj.firebaseAuthEmail !== vaultCred.firebaseAuthEmail &&
          (cloudVer > vaultVer || (cloudVer === vaultVer && tenantTs > vaultTs));

        if (cloudIsStrictlyNewer) {
          continue;
        }

        if (
          vaultTs >= tenantTs ||
          !tObj.firebaseAuthEmail ||
          !tObj.passwordHash ||
          tObj.firebaseAuthEmail !== vaultCred.firebaseAuthEmail
        ) {
          mergedMap.set(tId, {
            ...tObj,
            passwordHash: vaultCred.passwordHash || tObj.passwordHash,
            passwordSalt: vaultCred.passwordSalt || tObj.passwordSalt,
            hasCustomPassword: true,
            firebaseAuthEmail: vaultCred.firebaseAuthEmail,
            firebaseAuthUid: vaultCred.firebaseAuthUid,
            firebaseAuthVersion: vaultCred.firebaseAuthVersion,
            credentialsUpdatedAt: vaultCred.credentialsUpdatedAt || tObj.credentialsUpdatedAt,
          });
          changed = true;
        }
      }

      if (changed) {
        const mergedList = Array.from(mergedMap.values());
        writeTenantsToDisk(mergedList, false);
        // Immediately synchronize owners_database.json so revoked usernames/passwords are purged from disk
        syncOwnersWithTenantsList(mergedList);
        return mergedList;
      }
    }
    } catch (err) {
      console.warn('[tenantsApiHandler] Cloud Firestore reconciliation warning:', err);
    }

    return freshLocalTenants;
  });
}

function hashPasswordSha256(password: string, salt: string): string {
  return hashPasswordLegacySha256(password, salt);
}

function generateSalt(length = 16): string {
  return generateAuthSalt(Math.ceil(length / 2)).slice(0, length);
}

/**
 * Verifies an association admin / sub-admin password strictly against the single authoritative
 * credential hash (preferring Cloud Firestore tenant.passwordHash over local owner.passwordHash
 * so revoked passwords can NEVER remain valid).
 */
function verifyOwnerPasswordServer(
  password: string,
  owner: any,
  tenant?: any
): { valid: boolean; needsUpgrade: boolean } {
  if (!password || (!owner && !tenant)) return { valid: false, needsUpgrade: false };
  const cleanPass = String(password).trim();

  // Select ONE authoritative hash/salt pair (tenant from Cloud Firestore wins when present)
  let effectiveHash = '';
  let effectiveSalt = '';

  if (tenant?.passwordHash && String(tenant.passwordHash).trim()) {
    effectiveHash = String(tenant.passwordHash).trim();
    effectiveSalt = String(tenant.passwordSalt || owner?.passwordSalt || '').trim();
  } else if (tenant?.ownerPasswordHash && String(tenant.ownerPasswordHash).trim()) {
    effectiveHash = String(tenant.ownerPasswordHash).trim();
    effectiveSalt = String(tenant.ownerPasswordSalt || owner?.passwordSalt || '').trim();
  } else if (owner?.passwordHash && String(owner.passwordHash).trim()) {
    effectiveHash = String(owner.passwordHash).trim();
    effectiveSalt = String(owner.passwordSalt || '').trim();
  }

  if (effectiveHash) {
    return verifyPasswordHashServer(cleanPass, effectiveHash, effectiveSalt);
  }

  // Legacy fallback ONLY for unhashed migration records that still carry plainPassword
  if (owner?.plainPassword && cleanPass === String(owner.plainPassword).trim()) {
    return { valid: true, needsUpgrade: true };
  }
  if (tenant?.plainPassword && cleanPass === String(tenant.plainPassword).trim()) {
    return { valid: true, needsUpgrade: true };
  }

  return { valid: false, needsUpgrade: false };
}

/**
 * Server-authoritative check: only platform admins, own association admins/sub-admins,
 * and verified active board members of the association may access its financial balance.
 */
function isMemberInAssociationBoardOnDisk(
  memberId: string,
  tenantId: string,
  knownActive = false
): boolean {
  if (!memberId || !tenantId) return false;
  try {
    const recordsDb = readTenantRecordsFromDisk(tenantId);
    const membersList = Array.isArray(recordsDb?.members) ? recordsDb.members : [];
    const liveMember = membersList.find((m: any) => m && m.id === memberId);
    if (liveMember) {
      if (liveMember.status !== 'active') return false;
      if (liveMember.tenantId && String(liveMember.tenantId).trim() !== tenantId) return false;
    } else if (!knownActive && membersList.length > 0) {
      return false;
    }

    const boardList = Array.isArray(recordsDb?.boardMembers) ? recordsDb.boardMembers : [];
    return boardList.some((bm: any) => {
      if (!bm || typeof bm !== 'object') return false;
      if (bm.isActive === false || bm.status === 'inactive') return false;
      if (bm.tenantId && String(bm.tenantId).trim() !== tenantId) return false;
      if (bm.associationId && String(bm.associationId).trim() !== tenantId) return false;
      return bm.memberId === memberId || bm.id === memberId;
    });
  } catch {
    return false;
  }
}

function canCallerViewTenantBalance(
  tenantId: string,
  caller: ReturnType<typeof resolveVerifiedCaller>
): boolean {
  if (!caller || !tenantId) return false;
  const cleanId = String(tenantId).trim();
  if (!cleanId) return false;

  if (caller.role === 'master_super_admin') return true;
  if (
    caller.role === 'platform_sub_admin' &&
    Boolean(
      caller.platformPermissions?.associations_view ||
        caller.platformPermissions?.associations_manage ||
        caller.platformPermissions?.subscriptions_renewals_manage ||
        caller.platformPermissions?.payments_manage
    )
  ) {
    return true;
  }

  if ((caller.role === 'admin' || caller.role === 'sub_admin') && caller.tenantId === cleanId) {
    return true;
  }

  if (
    caller.role === 'member' &&
    caller.tenantId === cleanId &&
    caller.subjectId &&
    (!caller.tokenPayload?.loginOrigin || caller.tokenPayload.loginOrigin === 'association_member')
  ) {
    return isMemberInAssociationBoardOnDisk(caller.subjectId, cleanId);
  }

  return false;
}

function stripBalanceFromStatsObject(stats: any): Record<string, any> {
  if (!stats || typeof stats !== 'object') return {};
  const copy = { ...stats };
  delete copy.totalBalance;
  return copy;
}

/**
 * Scrubs sensitive owner/internal fields when serving tenant metadata to unauthenticated visitors
 * or callers belonging to a different association.
 */
function sanitizeTenantForCaller(tenant: any, caller: ReturnType<typeof resolveVerifiedCaller>): any {
  const base = sanitizePublicTenant(tenant);
  if (!base || typeof base !== 'object') return base;
  const isPlatformAdmin =
    caller?.role === 'master_super_admin' ||
    (caller?.role === 'platform_sub_admin' &&
      Boolean(
        caller.platformPermissions?.associations_view ||
          caller.platformPermissions?.associations_manage ||
          caller.platformPermissions?.subscriptions_renewals_manage ||
          caller.platformPermissions?.payments_manage
      ));
  const isOwnTenantAdmin =
    (caller?.role === 'admin' || caller?.role === 'sub_admin') && caller.tenantId === base.id;

  if (isPlatformAdmin || isOwnTenantAdmin) {
    return base;
  }

  const publicCopy: Record<string, any> = { ...base };
  delete publicCopy.ownerPhone;
  delete publicCopy.ownerEmail;
  delete publicCopy.ownerUsername;
  delete publicCopy.legalDocument;
  delete publicCopy.monthlyFee;
  delete publicCopy.subscriptionStatusHistory;
  delete publicCopy.credentialsUpdatedAt;
  delete publicCopy.recoveredAccount;
  delete publicCopy.firebaseAuthEmail;
  delete publicCopy.firebaseAuthUid;
  delete publicCopy.firebaseAuthVersion;
  if (publicCopy.stats && typeof publicCopy.stats === 'object' && !canCallerViewTenantBalance(base.id, caller)) {
    publicCopy.stats = stripBalanceFromStatsObject(publicCopy.stats);
  }
  return publicCopy;
}

/**
 * Computes live association stats strictly from unified paid/completed contributions and approved expenses
 * for every tenant on disk without mutating historical files.
 * Financial balance (`totalBalance`) is strictly omitted unless `includeBalance` is verified true.
 */
function computeLiveTenantStatsForServer(tenant: any, includeBalance = false): Record<string, any> {
  const existingStats = tenant?.stats && typeof tenant.stats === 'object' ? tenant.stats : {};
  const cleanId = tenant?.id ? String(tenant.id).trim() : '';
  if (!cleanId) return includeBalance ? existingStats : stripBalanceFromStatsObject(existingStats);

  const statsCacheKey = `${cleanId}:${getGlobalProjectionVersion()}`;
  const cachedStats = tenantStatsCache.get(statsCacheKey);
  if (cachedStats) {
    return includeBalance ? { ...cachedStats } : stripBalanceFromStatsObject(cachedStats);
  }

  try {
    const isMaster = cleanId === 'tenant_nour';
    const recordsFile = isMaster
      ? path.join(DATA_DIR, 'tenant_records_database.json')
      : path.join(DATA_DIR, `tenant_records_database_${cleanId}.json`);
    const campFile = isMaster
      ? path.join(DATA_DIR, 'campaigns_database.json')
      : path.join(DATA_DIR, `campaigns_database_${cleanId}.json`);
    const actFile = isMaster
      ? path.join(DATA_DIR, 'activities_database.json')
      : path.join(DATA_DIR, `activities_database_${cleanId}.json`);

    const hasRecords = fs.existsSync(recordsFile);
    const hasCamps = fs.existsSync(campFile);
    if (!hasRecords && !hasCamps) {
      const fallbackStats = {
        ...existingStats,
        totalBalance: Number(existingStats.totalBalance) || 0,
      };
      tenantStatsCache.set(statsCacheKey, fallbackStats, { ttlMs: 15_000 });
      return includeBalance ? { ...fallbackStats } : stripBalanceFromStatsObject(fallbackStats);
    }

    const recordsDb = hasRecords
      ? readTenantRecordsFromDisk(cleanId)
      : { members: [], operations: [], contributions: [] };
    const campDb = hasCamps ? readJsonFileSync<any>(campFile, null) : null;
    const actDb = fs.existsSync(actFile) ? readJsonFileSync<any>(actFile, null) : null;

    const campaigns = Array.isArray(campDb?.campaigns) ? campDb.campaigns : [];
    const campaignContributions = Array.isArray(campDb?.contributions) ? campDb.contributions : [];
    const contributionTypes = Array.isArray(campDb?.contributionTypes) ? campDb.contributionTypes : [];
    const activities = Array.isArray(actDb?.activities) ? actDb.activities : [];

    const unified = calculateUnifiedAssociationFinancials({
      operations: recordsDb.operations || [],
      contributions: recordsDb.contributions || [],
      campaignContributions,
      contributionTypes,
      campaigns,
      tenantId: cleanId,
    });

    const computedStats = {
      ...existingStats,
      membersCount:
        Array.isArray(recordsDb.members) && recordsDb.members.length > 0
          ? recordsDb.members.length
          : existingStats.membersCount ?? 0,
      activitiesCount:
        activities.length > 0 ? activities.length : existingStats.activitiesCount ?? 0,
      campaignsCount:
        campaigns.length > 0 ? campaigns.length : existingStats.campaignsCount ?? 0,
      totalBalance: unified.currentBalance,
      totalApprovedContributions: unified.totalIncomes,
      totalExpenses: unified.totalExpenses,
    };
    tenantStatsCache.set(statsCacheKey, computedStats, { ttlMs: 15_000 });
    return includeBalance ? { ...computedStats } : stripBalanceFromStatsObject(computedStats);
  } catch {
    return includeBalance ? existingStats : stripBalanceFromStatsObject(existingStats);
  }
}

const PRE_SEEDED_DEMO_MEMBER_IDS = new Set(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);

/**
 * Verifies a member's password strictly against stored scrypt / salted SHA-256 / legacy hashes.
 */
function verifyMemberPasswordServer(password: string, member: any): { valid: boolean; needsUpgrade: boolean } {
  if (!password || !member) return { valid: false, needsUpgrade: false };
  const cleanPass = String(password).trim();
  const storedHash = String(member.passwordHash || '').trim();
  const storedSalt = String(member.passwordSalt || '').trim();

  if (storedHash) {
    return verifyPasswordHashServer(cleanPass, storedHash, storedSalt);
  }

  // Only pre-seeded template demo members without an initialized hash may initialize via initial credentials
  if (PRE_SEEDED_DEMO_MEMBER_IDS.has(String(member.id || ''))) {
    if (member.phone && phonesMatch(member.phone, cleanPass)) return { valid: true, needsUpgrade: true };
    if (member.memberCode && cleanPass.toUpperCase() === String(member.memberCode).trim().toUpperCase()) {
      return { valid: true, needsUpgrade: true };
    }
  }

  return { valid: false, needsUpgrade: false };
}

export function readOwnersFromDisk(): any[] {
  ensureDataDir();
  let parsedOwners: any[] = [];
  try {
    const parsed = readJsonFileSync<any[]>(OWNERS_FILE, () => []);
    if (Array.isArray(parsed)) {
      parsedOwners = parsed;
    }
  } catch (err) {
    console.error('[tenantsApiHandler] Error reading owners_database.json:', err);
  }

  const seedPasswordPlain = String(process.env.DEMO_TENANT_INITIAL_PASSWORD || '').trim();
  const buildSeedCredential = () =>
    seedPasswordPlain ? hashPasswordScrypt(seedPasswordPlain) : { hash: '', salt: '' };
  const nourSeed = buildSeedCredential();
  const amalSeed = buildSeedCredential();

  const defaultOwners = [
    {
      id: 'owner_nour_master',
      username: 'nour2024',
      fullName: 'أحمد المنصوري',
      phone: '0661000001',
      passwordHash: nourSeed.hash,
      passwordSalt: nourSeed.salt,
      hasCustomPassword: Boolean(seedPasswordPlain),
      recoveredAccount: !seedPasswordPlain,
      tenantId: 'tenant_nour',
      status: 'active',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
    {
      id: 'owner_amal_khadija',
      username: 'amal2024',
      fullName: 'خديجة العلمي',
      phone: '0662000002',
      passwordHash: amalSeed.hash,
      passwordSalt: amalSeed.salt,
      hasCustomPassword: Boolean(seedPasswordPlain),
      recoveredAccount: !seedPasswordPlain,
      tenantId: 'tenant_amal',
      status: 'active',
      createdAt: '2024-03-15T10:30:00.000Z',
    },
  ];

  const deletedIds = loadDeletedTenantIdsFromDisk();
  const ownersMap = new Map<string, any>();
  for (const o of defaultOwners) {
    if (!deletedIds.has(o.tenantId)) {
      ownersMap.set(o.id, o);
    }
  }
  for (const item of parsedOwners) {
    if (item && item.id && !deletedIds.has(item.tenantId)) {
      ownersMap.set(item.id, item);
    }
  }

  // Reconcile any tenants existing in tenants_database.json with owners_database.json
  // CRITICAL: Always synchronize authoritative ownerUsername & passwordHash/passwordSalt from tenants so disk never retains revoked credentials!
  const tenants = readTenantsFromDisk();
  return syncOwnersMapWithTenants(ownersMap, tenants, parsedOwners.length === 0);
}

function syncOwnersWithTenantsList(tenants: any[]): any[] {
  ensureDataDir();
  let parsedOwners: any[] = [];
  if (fs.existsSync(OWNERS_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(OWNERS_FILE, 'utf-8'));
      if (Array.isArray(parsed)) parsedOwners = parsed;
    } catch {}
  }
  const deletedIds = loadDeletedTenantIdsFromDisk();
  const ownersMap = new Map<string, any>();
  for (const item of parsedOwners) {
    if (item && item.id && !deletedIds.has(item.tenantId)) {
      ownersMap.set(item.id, item);
    }
  }
  return syncOwnersMapWithTenants(ownersMap, tenants, false);
}

function syncOwnersMapWithTenants(
  ownersMap: Map<string, any>,
  tenants: any[],
  forceWrite: boolean
): any[] {
  let needsWrite = forceWrite;

  for (const t of tenants) {
    if (!t || !t.id) continue;
    const existingOwnerId = t.ownerId || `owner_${t.id}`;
    const allCurrent = Array.from(ownersMap.values());
    const existingOwner = allCurrent.find(
      (o) => o.id === existingOwnerId || o.tenantId === t.id
    );

    if (existingOwner) {
      let ownerChanged = false;
      const authTenantUser = typeof t.ownerUsername === 'string' ? t.ownerUsername.trim() : '';
      if (authTenantUser && existingOwner.username !== authTenantUser) {
        existingOwner.username = authTenantUser;
        ownerChanged = true;
      } else if (!existingOwner.username) {
        existingOwner.username =
          authTenantUser ||
          (t.id === 'tenant_nour'
            ? 'nour2024'
            : `admin${String(t.id).replace(/\D/g, '').slice(-4) || '2024'}`);
        ownerChanged = true;
      }

      const cloudHash = String(t.passwordHash || t.ownerPasswordHash || '').trim();
      const cloudSalt = String(t.passwordSalt || t.ownerPasswordSalt || '').trim();
      if (cloudHash && (existingOwner.passwordHash !== cloudHash || (cloudSalt && existingOwner.passwordSalt !== cloudSalt))) {
        existingOwner.passwordHash = cloudHash;
        if (cloudSalt) existingOwner.passwordSalt = cloudSalt;
        existingOwner.hasCustomPassword = true;
        delete existingOwner.plainPassword;
        existingOwner.recoveredAccount = false;
        ownerChanged = true;
      }

      if (ownerChanged) {
        ownersMap.set(existingOwner.id, existingOwner);
        needsWrite = true;
      }
    } else if (t.ownerPhone || t.ownerName || t.ownerUsername) {
      const cloudHash = String(t.passwordHash || t.ownerPasswordHash || '').trim();
      const cloudSalt = String(t.passwordSalt || t.ownerPasswordSalt || '').trim();
      const plainPass = typeof (t.plainPassword || t.password) === 'string'
        ? String(t.plainPassword || t.password).trim()
        : '';
      const computed = plainPass ? hashPasswordScrypt(plainPass) : null;

      ownersMap.set(existingOwnerId, {
        id: existingOwnerId,
        ...(t.ownerUsername ? { username: String(t.ownerUsername).trim() } : {}),
        fullName: t.ownerName || 'مدير الجمعية',
        phone: t.ownerPhone || '',
        passwordHash: computed ? computed.hash : cloudHash,
        passwordSalt: computed ? computed.salt : cloudSalt,
        hasCustomPassword: Boolean(computed || cloudHash || t.hasCustomPassword || t.ownerUsername),
        tenantId: t.id,
        status: 'active',
        createdAt: t.createdAt || new Date().toISOString(),
        recoveredAccount: !computed && !cloudHash,
      });
      needsWrite = true;
    }
  }

  const finalOwners = Array.from(ownersMap.values());
  if (needsWrite) {
    writeOwnersToDisk(finalOwners);
  }
  return finalOwners;
}

export function writeOwnersToDisk(owners: any[]): void {
  ensureDataDir();
  try {
    const map = new Map<string, any>();
    for (const o of owners) {
      if (o && o.id) {
        map.set(o.id, o);
      }
    }
    const finalOwners = Array.from(map.values());
    const tmpFile = `${OWNERS_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpFile, JSON.stringify(finalOwners, null, 2), 'utf-8');
    fs.renameSync(tmpFile, OWNERS_FILE);
  } catch (err) {
    console.error('[tenantsApiHandler] Error writing owners_database.json:', err);
  }
}

function normalizePhone(phone: string): string {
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

function phonesMatch(phoneA?: string, phoneB?: string): boolean {
  if (!phoneA || !phoneB) return false;
  const normA = normalizePhone(phoneA);
  const normB = normalizePhone(phoneB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const digitsA = normA.replace(/\D/g, '');
  const digitsB = normB.replace(/\D/g, '');
  if (digitsA.length >= 8 && digitsB.length >= 8) {
    const tailA = digitsA.slice(-8);
    const tailB = digitsB.slice(-8);
    if (tailA === tailB) return true;
  }
  return false;
}

function normalizeArabicText(text: string): string {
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

function stripAssociationPrefix(text: string): string {
  const norm = normalizeArabicText(text);
  return norm.replace(/^(جمعيه|جمعية|association)\s+/i, '').trim();
}

function namesMatch(candidateName?: string, queryText?: string): boolean {
  if (!candidateName || !queryText) return false;
  const normCandidate = normalizeArabicText(candidateName);
  const normQuery = normalizeArabicText(queryText);
  if (!normCandidate || !normQuery || normQuery.length < 2) return false;
  if (normCandidate === normQuery || normCandidate.includes(normQuery) || normQuery.includes(normCandidate)) {
    return true;
  }
  const strippedCandidate = stripAssociationPrefix(candidateName);
  const strippedQuery = stripAssociationPrefix(queryText);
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

function normalizeOwnerUsername(username?: string): string {
  return normalizeLoginUsername(username);
}

function validateOwnerUsernameFormatServer(username?: string): { valid: boolean; error?: string } {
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

function isOwnerUsernameTakenServer(
  username: string,
  owners: any[],
  tenants: any[],
  excludeTenantId?: string
): boolean {
  const norm = normalizeOwnerUsername(username);
  if (!norm) return false;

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

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, data);
  return true;
}

function readBody(req: IncomingMessage): Promise<any> {
  return readLargeJsonBody(req, 100 * 1024 * 1024);
}

export async function handleTenantsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const fullUrl = req.url || '';
  const pathname = fullUrl.split('?')[0].replace(/\/$/, '') || '/';

  if (!pathname.startsWith('/api/tenants')) {
    return false;
  }

  // Preflight CORS
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  const method = req.method?.toUpperCase();

   try {
    // 0a. POST /api/tenants/check-username -> Validate username format and uniqueness across associations
    if (method === 'POST' && pathname === '/api/tenants/check-username') {
      if (!enforceRateLimit(req, res, 'tenants_username_check', 30, 5 * 60_000)) return true;
      const body = await readBody(req);
      const username = (body.username || '').trim();
      const excludeTenantId = (body.excludeTenantId || '').trim() || undefined;

      const formatResult = validateOwnerUsernameFormatServer(username);
      if (!formatResult.valid) {
        return sendJson(res, 200, {
          success: true,
          available: false,
          error: formatResult.error,
        }, req);
      }

      const tenants = await reconcileTenantsFromCloudFirestore(true);
      const owners = readOwnersFromDisk();
      const taken = isOwnerUsernameTakenServer(username, owners, tenants, excludeTenantId);

      if (taken) {
        return sendJson(res, 200, {
          success: true,
          available: false,
          error: 'اسم المستخدم هذا مستخدم بالفعل لجمعية أخرى. يرجى اختيار اسم مستخدم فريد.',
        }, req);
      }

      return sendJson(res, 200, {
        success: true,
        available: true,
      }, req);
    }

    // 0b. POST /api/tenants/check-member-username -> Validate member username format and uniqueness across system
    if (method === 'POST' && pathname === '/api/tenants/check-member-username') {
      if (!enforceRateLimit(req, res, 'tenants_username_check', 30, 5 * 60_000)) return true;
      const body = await readBody(req);
      const username = (body.username || '').trim();
      const excludeMemberId = (body.excludeMemberId || '').trim() || undefined;

      if (!username) {
        return sendJson(res, 200, {
          success: true,
          available: false,
          error: 'يرجى ملء الحقل الإجباري: اسم المستخدم.',
        });
      }

      const alphanumericRegex = /^[A-Za-z0-9\u0600-\u06FF\u0660-\u0669\u06F0-\u06F9]+$/;
      if (!alphanumericRegex.test(username)) {
        return sendJson(res, 200, {
          success: true,
          available: false,
          error: 'يجب أن يتكون اسم المستخدم من حروف وأرقام فقط (دون مسافات أو رموز خاصة).',
        });
      }

      const letterMatches = username.match(/[A-Za-z\u0600-\u06FF]/g) || [];
      const digitMatches = username.match(/[0-9\u0660-\u0669\u06F0-\u06F9]/g) || [];
      if (letterMatches.length < 4 || digitMatches.length < 2) {
        return sendJson(res, 200, {
          success: true,
          available: false,
          error: 'يجب أن يتكون اسم المستخدم من 4 حروف على الأقل ورقمين على الأقل، ويجب الجمع بين الحروف والأرقام.',
        });
      }

      const norm = normalizeOwnerUsername(username);
      const tenants = readTenantsFromDisk();

      const requestedTenantId = String(body.tenantId || '').trim();
      for (const t of tenants) {
        if (!t || !t.id) continue;
        try {
          let rec = readTenantRecordsFromDisk(t.id);
          let membersList = Array.isArray(rec.members) ? rec.members : [];
          if (membersList.length === 0 && requestedTenantId && t.id === requestedTenantId && !isFirestoreReadQuotaCoolingDown()) {
            rec = await reconcileTenantRecordsFromCloudFirestore(t.id, false);
            membersList = Array.isArray(rec.members) ? rec.members : [];
          }
          for (const m of membersList) {
            if (!m) continue;
            if (excludeMemberId && m.id === excludeMemberId) continue;
            if (m.username && normalizeOwnerUsername(m.username) === norm) {
              return sendJson(res, 200, {
                success: true,
                available: false,
                error: 'اسم المستخدم هذا مستخدم بالفعل من طرف منخرط آخر ضمن النظام المعتمد. يرجى اختيار اسم مستخدم فريد.',
              });
            }
          }
        } catch {}
      }

      return sendJson(res, 200, {
        success: true,
        available: true,
      });
    }

    // 00. GET /api/tenants/verify-session -> Authoritative server check of active tenant/master admin session
    if (method === 'GET' && pathname === '/api/tenants/verify-session') {
      let caller = resolveVerifiedCaller(req);
      // Cold-server recovery: if a cryptographically valid sub_admin Bearer JWT arrives before
      // local subadmins_database.json is hydrated, hydrate that tenant's sub_admins from Cloud Firestore and re-verify
      if (!caller) {
        const rawBearer = extractBearerTokenFromHeaders(req.headers as Record<string, any>);
        const tokenPayload = rawBearer ? verifyAuthSessionToken(rawBearer) : null;
        if (
          tokenPayload &&
          tokenPayload.role === 'sub_admin' &&
          tokenPayload.tenantId &&
          tokenPayload.tenantId !== '*' &&
          tokenPayload.tenantId !== 'portal'
        ) {
          await hydrateTenantSubAdminsFromFirestore(tokenPayload.tenantId).catch(() => {});
          caller = resolveVerifiedCaller(req);
        }
      }

      if (!caller || caller.role === 'member') {
        return sendJson(res, 401, {
          success: false,
          valid: false,
          error: 'انتهت صلاحية الجلسة الإدارية أو لم يتم تسجيل الدخول.',
        });
      }
      const parsedVerifyUrl = new URL(req.url || '/', 'http://localhost');
      const requestedTenant = String(parsedVerifyUrl.searchParams.get('tenantId') || '').trim();
      const isMasterOrPlatform = caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin';
      if (!isMasterOrPlatform && requestedTenant && requestedTenant !== 'portal' && caller.tenantId !== requestedTenant) {
        return sendJson(res, 403, {
          success: false,
          valid: false,
          errorCode: 'TENANT_MISMATCH',
          error: 'الجلسة الحالية مرتبطة بجمعية أخرى مستقلة.',
        });
      }

      let refreshedToken: string | undefined;
      if (caller.tokenPayload.loginOrigin === 'firebase_verified') {
        refreshedToken = signAuthSessionToken({
          role: caller.role,
          tenantId: caller.tenantId,
          subjectId: caller.subjectId,
          loginOrigin: 'firebase_verified',
        });
      }

      let liveSubAdminPayload: any = undefined;
      if (caller.role === 'sub_admin') {
        try {
          const subDb = loadSubAdminsDatabase();
          const matchedSub = (subDb.subAdmins || []).find(
            (s) =>
              s &&
              s.id === caller!.subjectId &&
              (s.tenantId || s.associationId || 'tenant_nour') === caller!.tenantId
          );
          if (matchedSub) {
            liveSubAdminPayload = stripSecretsDeep(matchedSub);
          }
        } catch {}
      }

      return sendJson(res, 200, {
        success: true,
        valid: true,
        role: caller.role,
        tenantId: caller.tenantId,
        subjectId: caller.subjectId,
        displayName: caller.displayName,
        isMaster: caller.role === 'master_super_admin',
        ...(liveSubAdminPayload ? { subAdmin: liveSubAdminPayload } : {}),
        ...(refreshedToken ? { authToken: refreshedToken } : {}),
      });
    }

    // 0. POST /api/tenants/login -> Authoritative Cloud-backed login endpoint for multi-tenant platform
    if (method === 'POST' && pathname === '/api/tenants/login') {
      if (!enforceRateLimit(req, res, 'tenants_login', 20, 15 * 60_000)) return true;
      const body = await readBody(req);
      const identifier = String(body.loginIdentifier || body.identifier || body.username || '').trim();
      const password = sanitizePasswordInput(body.password);
      const expectedTenantId = String(body.tenantId || '').trim();
      const loginContext = String(body.loginContext || '').trim();
      const isPinOnly = Boolean(body.pinOnly) && !identifier && Boolean(expectedTenantId);

      const isMemberLoginPath = loginContext === 'association_member';
      const isMainPortalOrAdminOnly =
        Boolean(body.adminOnly) ||
        loginContext === 'main_portal' ||
        loginContext === 'association_admin' ||
        !expectedTenantId ||
        expectedTenantId === 'portal';

      // Block member login attempts from Main Portal or without an explicit association tenantId
      if (isMemberLoginPath && (!expectedTenantId || expectedTenantId === 'portal')) {
        return sendJson(res, 403, {
          success: false,
          errorCode: 'MEMBER_PORTAL_LOGIN_BLOCKED',
          error:
            'عذراً، لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية. يرجى الدخول إلى صفحة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».',
        });
      }

      if ((!identifier && !isPinOnly) || !password) {
        return sendJson(res, 400, {
          success: false,
          errorCode: 'EMPTY_FIELDS',
          error: 'يرجى إدخال اسم المستخدم وكلمة المرور.',
        });
      }

      // Always reconcile live credentials from Cloud Firestore before authenticating
      const tenants = await reconcileTenantsFromCloudFirestore(true);
      const owners = readOwnersFromDisk();

      const mapAuthErrorToHttpStatus = (errorCode?: string): number => {
        if (errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') return 429;
        if (errorCode === 'USER_DISABLED') return 403;
        if (errorCode === 'AUTH_SERVICE_UNAVAILABLE' || errorCode === 'AUTH_CONFIG_ERROR') return 503;
        return 401;
      };

      const checkLegacySettingsAdminPin = async (tenantIdToCheck: string): Promise<boolean> => {
        try {
          const cloudSettings = await getDocFromFirebaseServer<any>('settings', tenantIdToCheck);
          const cloudPin = sanitizePasswordInput(cloudSettings?.adminPin);
          if (cloudPin && password === cloudPin) {
            return true;
          }
        } catch {}
        try {
          const diskSettingsDb = loadSettingsDatabase(tenantIdToCheck);
          const diskPin = sanitizePasswordInput(diskSettingsDb?.settings?.adminPin);
          if (diskPin && password === diskPin) {
            return true;
          }
        } catch {}
        return false;
      };

      // Helper to transparently upgrade legacy hashes or enroll into Firebase Authentication on valid login
      const persistUpgradedScryptCredentials = async (
        tenantObj: any,
        ownerObj: any,
        plainPass: string,
        enrollFirebaseAuth = false,
        verifiedFirebaseMeta?: {
          firebaseAuthEmail?: string;
          firebaseAuthUid?: string;
          firebaseAuthVersion?: number;
          idToken?: string;
        }
      ) => {
        try {
          let hash = '';
          let salt = '';
          let nowIso = new Date().toISOString();
          let overrideAuth: { idToken: string; uid: string; allowUnverifiedTenantOwner: true } | undefined;

          if (verifiedFirebaseMeta?.firebaseAuthEmail && verifiedFirebaseMeta?.firebaseAuthUid) {
            tenantObj.firebaseAuthEmail = verifiedFirebaseMeta.firebaseAuthEmail;
            tenantObj.firebaseAuthUid = verifiedFirebaseMeta.firebaseAuthUid;
            tenantObj.firebaseAuthVersion = verifiedFirebaseMeta.firebaseAuthVersion || 1;
            if (verifiedFirebaseMeta.idToken) {
              overrideAuth = {
                idToken: verifiedFirebaseMeta.idToken,
                uid: verifiedFirebaseMeta.firebaseAuthUid,
                allowUnverifiedTenantOwner: true,
              };
            }
          }

          if (enrollFirebaseAuth && plainPass.trim().length >= 6) {
            const fbRes = await setOrUpdateTenantFirebasePassword({
              tenantId: tenantObj.id,
              newPassword: plainPass,
              displayName: tenantObj.name || ownerObj.fullName || tenantObj.id,
              knownAuthEmail: tenantObj.firebaseAuthEmail,
              knownAuthVersion: Number(tenantObj.firebaseAuthVersion) || undefined,
            });
            if (fbRes.success && fbRes.passwordHash && fbRes.passwordSalt) {
              hash = fbRes.passwordHash;
              salt = fbRes.passwordSalt;
              nowIso = fbRes.credentialsUpdatedAt || nowIso;
              tenantObj.firebaseAuthEmail = fbRes.firebaseAuthEmail;
              tenantObj.firebaseAuthUid = fbRes.firebaseAuthUid;
              tenantObj.firebaseAuthVersion = fbRes.firebaseAuthVersion;
              const authTokenForWrite = fbRes.previousIdToken || fbRes.idToken;
              const authUidForWrite = fbRes.previousIdToken ? fbRes.previousUid : fbRes.firebaseAuthUid;
              if (authTokenForWrite && authUidForWrite) {
                overrideAuth = {
                  idToken: authTokenForWrite,
                  uid: authUidForWrite,
                  allowUnverifiedTenantOwner: true,
                };
              }
            }
          }

          if (!hash) {
            const scryptPair = hashPasswordScrypt(plainPass);
            hash = scryptPair.hash;
            salt = scryptPair.salt;
          }

          tenantObj.passwordHash = hash;
          tenantObj.passwordSalt = salt;
          tenantObj.hasCustomPassword = true;
          tenantObj.credentialsUpdatedAt = nowIso;
          tenantObj.updatedAt = nowIso;
          delete tenantObj.plainPassword;
          delete tenantObj.ownerPasswordHash;
          delete tenantObj.ownerPasswordSalt;

          ownerObj.passwordHash = hash;
          ownerObj.passwordSalt = salt;
          ownerObj.hasCustomPassword = true;
          ownerObj.recoveredAccount = false;
          ownerObj.credentialsUpdatedAt = nowIso;
          ownerObj.updatedAt = nowIso;
          delete ownerObj.plainPassword;

          const tIdx = tenants.findIndex((item) => item.id === tenantObj.id);
          if (tIdx >= 0) tenants[tIdx] = { ...tenants[tIdx], ...tenantObj };
          writeTenantsToDisk(tenants, false);

          const oIdx = owners.findIndex((o) => o.id === ownerObj.id || o.tenantId === tenantObj.id);
          if (oIdx >= 0) owners[oIdx] = { ...owners[oIdx], ...ownerObj };
          else owners.unshift(ownerObj);
          writeOwnersToDisk(owners);

          await saveDocToFirebaseServer(
            'tenants',
            tenantObj.id,
            {
              ...tenantObj,
              _updatedAt: nowIso,
            },
            overrideAuth
          ).catch(() => {});
        } catch (upgErr) {
          console.warn('[tenantsApiHandler] Credential upgrade notice:', upgErr);
        }
      };

      const adminLoginOrigin =
        expectedTenantId && expectedTenantId !== 'portal' ? 'association_admin' : 'main_portal_admin';

      // Mode A: Password/PIN-only login scoped strictly to an active association (AdminAuthModal without username)
      if (!isMemberLoginPath && isPinOnly && expectedTenantId && expectedTenantId !== 'portal') {
        const targetTenant = tenants.find((t) => t && t.id === expectedTenantId);
        if (!targetTenant) {
          return sendJson(res, 404, {
            success: false,
            errorCode: 'USER_NOT_FOUND',
            error: 'لم يتم العثور على الجمعية المطلوبة في قاعدة البيانات.',
          });
        }
        const linkedOwner = owners.find(
          (o) => o && (o.id === targetTenant.ownerId || o.tenantId === targetTenant.id)
        ) || {
          id: targetTenant.ownerId || `owner_${targetTenant.id}`,
          username: targetTenant.ownerUsername || '',
          fullName: targetTenant.ownerName || 'مدير الجمعية',
          phone: targetTenant.ownerPhone || '',
          tenantId: targetTenant.id,
          status: 'active',
        };

        let pinCheck = await verifyTenantPasswordWithFirebaseAuth({
          tenantId: targetTenant.id,
          password,
          owner: linkedOwner,
          tenant: targetTenant,
          username: linkedOwner.username || targetTenant.ownerUsername,
        });

        const hasFirebaseBinding = Boolean(
          getTenantVaultCredential(targetTenant.id)?.firebaseAuthEmail || targetTenant.firebaseAuthEmail
        );

        // If tenant is NOT yet bound to Firebase Auth and has NO stored hash anywhere, check legacy settings.adminPin once
        if (
          !pinCheck.valid &&
          pinCheck.errorCode !== 'TOO_MANY_ATTEMPTS_TRY_LATER' &&
          pinCheck.errorCode !== 'USER_DISABLED' &&
          pinCheck.errorCode !== 'AUTH_SERVICE_UNAVAILABLE' &&
          pinCheck.errorCode !== 'AUTH_CONFIG_ERROR' &&
          !hasFirebaseBinding &&
          !targetTenant.passwordHash &&
          !linkedOwner.passwordHash
        ) {
          if (await checkLegacySettingsAdminPin(targetTenant.id)) {
            pinCheck = {
              valid: true,
              source: 'legacy_settings_pin',
              needsUpgrade: true,
              needsFirebaseEnrollment: password.length >= 6,
            };
          }
        }

        if (!pinCheck.valid) {
          return sendJson(res, mapAuthErrorToHttpStatus(pinCheck.errorCode), {
            success: false,
            errorCode: pinCheck.errorCode || 'WRONG_PASSWORD',
            error: pinCheck.error || 'كلمة المرور أو الرمز السري غير صحيح. يرجى التحقق وإعادة المحاولة.',
          });
        }

        if (linkedOwner.status === 'inactive') {
          return sendJson(res, 403, {
            success: false,
            errorCode: 'INACTIVE',
            error: 'هذا الحساب الإداري معطل حالياً.',
          });
        }

        if (
          pinCheck.needsUpgrade ||
          pinCheck.needsFirebaseEnrollment ||
          !targetTenant.passwordHash ||
          (pinCheck.firebaseAuthEmail && !targetTenant.firebaseAuthEmail) ||
          (pinCheck.firebaseAuthUid && targetTenant.firebaseAuthUid !== pinCheck.firebaseAuthUid)
        ) {
          await persistUpgradedScryptCredentials(
            targetTenant,
            linkedOwner,
            password,
            Boolean(pinCheck.needsFirebaseEnrollment),
            pinCheck.firebaseAuthEmail
              ? {
                  firebaseAuthEmail: pinCheck.firebaseAuthEmail,
                  firebaseAuthUid: pinCheck.firebaseAuthUid,
                  firebaseAuthVersion: pinCheck.firebaseAuthVersion,
                  idToken: pinCheck.idToken,
                }
              : undefined
          );
        }

        const safeTenant = sanitizePublicTenant(targetTenant);
        const safeOwner = sanitizePublicOwner(linkedOwner);
        const authToken = signAuthSessionToken({
          role: 'admin',
          tenantId: safeTenant.id,
          subjectId: safeOwner.id,
          loginOrigin: 'association_admin',
        });
        const session = {
          type: 'super_admin',
          role: 'main_admin',
          id: safeOwner.id,
          ...(safeTenant.ownerUsername || safeOwner.username
            ? { username: safeTenant.ownerUsername || safeOwner.username }
            : {}),
          fullName: safeOwner.fullName,
          phone: safeOwner.phone,
          tenantId: safeTenant.id,
          isMasterPlatformAdmin: false,
          token: authToken,
        };
        return sendJson(res, 200, {
          success: true,
          role: 'admin',
          owner: safeOwner,
          tenant: safeTenant,
          session,
          authToken,
        });
      }

      const isPhoneQuery = /\d{5,}/.test(identifier.replace(/[\s\-\(\)\.]/g, ''));
      const normUsernameQuery = normalizeOwnerUsername(identifier);
      const scopedAdminTenantId =
        expectedTenantId && expectedTenantId !== 'portal' ? expectedTenantId : '';

      interface CandidatePair {
        owner: any;
        tenant: any;
        exactUsernameMatch: boolean;
      }
      const candidates: CandidatePair[] = [];
      let hadSubAdminIdentifierMatch = false;
      let mostSpecificAuthError: { errorCode: string; error?: string } | null = null;

      // 1 & 2: Admin / Owner / Sub-Admin login is ONLY permitted via Main Portal or Admin login paths (never via Member login modal)
      if (!isMemberLoginPath) {
        for (const t of tenants) {
          if (!t || !t.id) continue;
          const linkedOwner = owners.find(
            (o) => o && (o.id === t.ownerId || o.tenantId === t.id)
          );
          let settingsFallbackUsername = '';
          if (!t.ownerUsername && !linkedOwner?.username) {
            try {
              const sDb = loadSettingsDatabase(t.id);
              settingsFallbackUsername = String(sDb?.settings?.adminUsername || '').trim();
            } catch {}
          }
          const authoritativeUsername =
            (typeof t.ownerUsername === 'string' && t.ownerUsername.trim()) ||
            (typeof linkedOwner?.username === 'string' && linkedOwner.username.trim()) ||
            settingsFallbackUsername ||
            '';

          if (normUsernameQuery && authoritativeUsername && normalizeOwnerUsername(authoritativeUsername) === normUsernameQuery) {
            const effectiveOwner = linkedOwner
              ? { ...linkedOwner, username: authoritativeUsername }
              : {
                  id: t.ownerId || `owner_${t.id}`,
                  username: authoritativeUsername,
                  fullName: t.ownerName || 'مدير الجمعية',
                  phone: t.ownerPhone || '',
                  passwordHash: t.passwordHash || t.ownerPasswordHash || '',
                  passwordSalt: t.passwordSalt || t.ownerPasswordSalt || '',
                  hasCustomPassword: Boolean(t.hasCustomPassword || t.passwordHash || authoritativeUsername),
                  tenantId: t.id,
                  status: 'active',
                  createdAt: t.createdAt || new Date().toISOString(),
                };
            candidates.push({
              owner: effectiveOwner,
              tenant: t,
              exactUsernameMatch: true,
            });
          }
        }

        if (candidates.length > 0) {
          candidates.sort((a, b) => {
            if (scopedAdminTenantId) {
              const aMatch = a.tenant.id === scopedAdminTenantId;
              const bMatch = b.tenant.id === scopedAdminTenantId;
              if (aMatch !== bMatch) return aMatch ? -1 : 1;
            }
            const timeA = new Date(a.tenant.updatedAt || a.tenant.createdAt || 0).getTime();
            const timeB = new Date(b.tenant.updatedAt || b.tenant.createdAt || 0).getTime();
            return timeB - timeA;
          });

          let verifiedCandidate: CandidatePair | undefined;
          let verifiedNeedsUpgrade = false;
          let verifiedNeedsFirebaseEnrollment = false;
          let verifiedFirebaseMeta:
            | {
                firebaseAuthEmail?: string;
                firebaseAuthUid?: string;
                firebaseAuthVersion?: number;
                idToken?: string;
              }
            | undefined;

          for (const c of candidates) {
            const check = await verifyTenantPasswordWithFirebaseAuth({
              tenantId: c.tenant.id,
              password,
              owner: c.owner,
              tenant: c.tenant,
              username: c.owner?.username || c.tenant?.ownerUsername,
            });
            if (check.valid) {
              verifiedCandidate = c;
              verifiedNeedsUpgrade = Boolean(check.needsUpgrade || !c.tenant.passwordHash);
              verifiedNeedsFirebaseEnrollment = Boolean(check.needsFirebaseEnrollment);
              if (check.firebaseAuthEmail) {
                verifiedFirebaseMeta = {
                  firebaseAuthEmail: check.firebaseAuthEmail,
                  firebaseAuthUid: check.firebaseAuthUid,
                  firebaseAuthVersion: check.firebaseAuthVersion,
                  idToken: check.idToken,
                };
              }
              break;
            }
            if (
              check.errorCode &&
              check.errorCode !== 'WRONG_PASSWORD' &&
              !mostSpecificAuthError
            ) {
              mostSpecificAuthError = {
                errorCode: check.errorCode,
                error: check.error,
              };
            }
          }

          // Legacy one-time migration ONLY if candidate is NOT bound to Firebase Auth and has NO hash in Cloud Firestore or disk yet
          if (!verifiedCandidate && !mostSpecificAuthError) {
            for (const c of candidates) {
              const hasFirebaseBinding = Boolean(
                getTenantVaultCredential(c.tenant.id)?.firebaseAuthEmail || c.tenant.firebaseAuthEmail
              );
              const hasAnyHash = Boolean(
                hasFirebaseBinding || c.tenant.passwordHash || c.tenant.ownerPasswordHash || c.owner.passwordHash
              );
              if (!hasAnyHash && (await checkLegacySettingsAdminPin(c.tenant.id))) {
                verifiedCandidate = c;
                verifiedNeedsUpgrade = true;
                verifiedNeedsFirebaseEnrollment = password.length >= 6;
                break;
              }
            }
          }

          if (verifiedCandidate) {
            const { owner: matchedOwner, tenant } = verifiedCandidate;

            // Strict tenant isolation when logging in from inside a specific association's page
            if (scopedAdminTenantId && tenant.id !== scopedAdminTenantId) {
              return sendJson(res, 403, {
                success: false,
                errorCode: 'TENANT_MISMATCH',
                error: `عذراً، هذا الحساب مرتبط بـ «${tenant.name}» ولا يُسمح له بالدخول إلى لوحة تحكم جمعية أخرى.`,
              });
            }

            if (matchedOwner.status === 'inactive') {
              return sendJson(res, 403, {
                success: false,
                errorCode: 'INACTIVE',
                error: 'هذا الحساب الإداري معطل حالياً. يرجى التواصل مع إدارة المنصة.',
              });
            }

            if (
              verifiedNeedsUpgrade ||
              verifiedNeedsFirebaseEnrollment ||
              (verifiedFirebaseMeta?.firebaseAuthEmail && !tenant.firebaseAuthEmail) ||
              (verifiedFirebaseMeta?.firebaseAuthUid && tenant.firebaseAuthUid !== verifiedFirebaseMeta.firebaseAuthUid)
            ) {
              await persistUpgradedScryptCredentials(
                tenant,
                matchedOwner,
                password,
                verifiedNeedsFirebaseEnrollment,
                verifiedFirebaseMeta
              );
            }

            const safeTenant = sanitizePublicTenant(tenant);
            const safeOwner = sanitizePublicOwner(matchedOwner);

            const authToken = signAuthSessionToken({
              role: 'admin',
              tenantId: safeTenant.id,
              subjectId: safeOwner.id,
              loginOrigin: adminLoginOrigin,
            });
            const session = {
              type: 'super_admin',
              role: 'main_admin',
              id: safeOwner.id,
              ...(safeTenant.ownerUsername || safeOwner.username
                ? { username: safeTenant.ownerUsername || safeOwner.username }
                : {}),
              fullName: safeOwner.fullName,
              phone: safeOwner.phone,
              tenantId: safeTenant.id,
              isMasterPlatformAdmin: false,
              token: authToken,
            };

            return sendJson(res, 200, {
              success: true,
              role: 'admin',
              owner: safeOwner,
              tenant: safeTenant,
              session,
              authToken,
              message: `مرحباً بك مجدداً يا ${safeOwner.fullName}! جاري توجيهك إلى منصة «${safeTenant.name}»...`,
            });
          }
        }

        // 2. Search Sub-Admins in subadmins_database.json, per-tenant records, and Cloud Firestore
        const collectAllSubAdmins = (): Array<{ sub: any; tenantId: string }> => {
          const list: Array<{ sub: any; tenantId: string }> = [];
          try {
            const subDb = loadSubAdminsDatabase();
            const subAdminsList = Array.isArray(subDb?.subAdmins) ? subDb.subAdmins : [];
            for (const s of subAdminsList) {
              if (s && s.id) {
                list.push({ sub: s, tenantId: s.tenantId || 'tenant_nour' });
              }
            }
          } catch {}
          for (const t of tenants) {
            if (!t || !t.id) continue;
            try {
              const rec = readTenantRecordsFromDisk(t.id);
              if (Array.isArray(rec.subAdmins)) {
                for (const s of rec.subAdmins) {
                  if (s && s.id && !list.some((item) => item.sub.id === s.id)) {
                    list.push({ sub: s, tenantId: s.tenantId || t.id });
                  }
                }
              }
            } catch {}
          }
          return list;
        };

        const doesSubAdminMatchIdentifier = (sub: any): boolean => {
          if (!sub) return false;
          if (normUsernameQuery && sub.username && normalizeOwnerUsername(sub.username) === normUsernameQuery) {
            return true;
          }
          if (isPhoneQuery && sub.phone && phonesMatch(sub.phone, identifier)) {
            return true;
          }
          return false;
        };

        let allSubAdminsToSearch = collectAllSubAdmins();
        if (!allSubAdminsToSearch.some(({ sub }) => doesSubAdminMatchIdentifier(sub))) {
          if (scopedAdminTenantId && scopedAdminTenantId !== 'portal') {
            await hydrateTenantSubAdminsFromFirestore(scopedAdminTenantId).catch(() => {});
            allSubAdminsToSearch = collectAllSubAdmins();
          }
        }
        if (!allSubAdminsToSearch.some(({ sub }) => doesSubAdminMatchIdentifier(sub))) {
          await hydrateSubAdminsFromFirestore().catch(() => {});
          for (const t of tenants) {
            if (!t || !t.id || t.id === 'portal' || t.id === scopedAdminTenantId) continue;
            await hydrateTenantSubAdminsFromFirestore(t.id).catch(() => {});
          }
          allSubAdminsToSearch = collectAllSubAdmins();
        }

        const verifySubAdminPasswordCloudOrLocal = async (
          rawPassword: string,
          subAdminObj: any,
          tenantIdForSub: string
        ): Promise<{ valid: boolean; needsFirebaseEnroll: boolean }> => {
          const fbCheck = await verifyScopedFirebaseAccountPassword({
            kind: 'sub_admin',
            tenantId: tenantIdForSub,
            accountId: subAdminObj.id,
            password: rawPassword,
            knownAuthEmail: subAdminObj.firebaseAuthEmail,
            knownAuthVersion: subAdminObj.firebaseAuthVersion,
          });
          if (fbCheck.valid) {
            return { valid: true, needsFirebaseEnroll: false };
          }
          const localCheck = verifyOwnerPasswordServer(rawPassword, subAdminObj);
          if (localCheck.valid) {
            return { valid: true, needsFirebaseEnroll: !subAdminObj.firebaseAuthUid };
          }
          return { valid: false, needsFirebaseEnroll: false };
        };

        for (const { sub: matchedSubAdmin, tenantId: subTenantId } of allSubAdminsToSearch) {
          if (doesSubAdminMatchIdentifier(matchedSubAdmin)) {
            hadSubAdminIdentifierMatch = true;
            const subCheck = await verifySubAdminPasswordCloudOrLocal(password, matchedSubAdmin, subTenantId);
            if (subCheck.valid) {
              const boundAssociationId = String(
                matchedSubAdmin.tenantId || matchedSubAdmin.associationId || subTenantId || ''
              ).trim();
              if (
                scopedAdminTenantId &&
                ((subTenantId && subTenantId !== scopedAdminTenantId) ||
                  (boundAssociationId && boundAssociationId !== scopedAdminTenantId))
              ) {
                return sendJson(res, 403, {
                  success: false,
                  errorCode: 'TENANT_MISMATCH',
                  error: 'عذراً، هذا الحساب الإداري مرتبط بجمعية أخرى مستقلة ولا يمكن تسجيل الدخول إلا من خلال صفحتها.',
                });
              }
              if (matchedSubAdmin.status !== 'active') {
                return sendJson(res, 403, {
                  success: false,
                  errorCode: 'INACTIVE',
                  error: 'تم تعطيل هذا الحساب الإداري من طرف الأدمن الرئيسي. لا يمكنك تسجيل الدخول.',
                });
              }

              // Auto-enroll legacy sub-admins into Firebase Auth on valid login so future cold-server logins work
              let finalSubAdmin: any = matchedSubAdmin;
              if (subCheck.needsFirebaseEnroll) {
                const enrolled = await enrollOrUpdateScopedFirebaseAccount({
                  kind: 'sub_admin',
                  tenantId: subTenantId,
                  accountId: matchedSubAdmin.id,
                  newPassword: password,
                  displayName: matchedSubAdmin.fullName || matchedSubAdmin.username,
                });
                if (enrolled.success) {
                  finalSubAdmin = {
                    ...matchedSubAdmin,
                    passwordHash: enrolled.passwordHash || matchedSubAdmin.passwordHash,
                    passwordSalt: enrolled.passwordSalt || matchedSubAdmin.passwordSalt,
                    firebaseAuthEmail: enrolled.firebaseAuthEmail,
                    firebaseAuthUid: enrolled.firebaseAuthUid,
                    firebaseAuthVersion: enrolled.firebaseAuthVersion,
                  };
                  try {
                    const sdb = loadSubAdminsDatabase();
                    sdb.subAdmins = sdb.subAdmins.map((s) => (s.id === finalSubAdmin.id ? finalSubAdmin : s));
                    saveSubAdminsDatabase(sdb);
                    const scopedSubs = sdb.subAdmins.filter(
                      (s) => (s.tenantId || 'tenant_nour') === subTenantId
                    );
                    await syncTenantCollectionToFirebaseServer(
                      'sub_admins',
                      subTenantId,
                      stripSecretsDeep(scopedSubs)
                    ).catch(() => {});
                  } catch {}
                }
              }

              const tenant = tenants.find((t) => t.id === subTenantId) || tenants[0];
              const authToken = signAuthSessionToken({
                role: 'sub_admin',
                tenantId: tenant?.id || subTenantId,
                subjectId: finalSubAdmin.id,
                loginOrigin: adminLoginOrigin,
              });
              const safeSubAdmin = stripSecretsDeep(finalSubAdmin);
              return sendJson(res, 200, {
                success: true,
                role: 'admin',
                subAdmin: safeSubAdmin,
                tenant: sanitizePublicTenant(tenant),
                authToken,
                session: {
                  type: 'sub_admin',
                  role: 'secondary_admin',
                  id: safeSubAdmin.id,
                  username: safeSubAdmin.username,
                  fullName: safeSubAdmin.fullName,
                  phone: safeSubAdmin.phone,
                  tenantId: tenant?.id,
                  subAdmin: safeSubAdmin,
                  token: authToken,
                },
              });
            }
          }
        }
      }

      // 3. Association Member Authentication:
      //    - Strictly requires loginContext === 'association_member' AND a concrete non-portal expectedTenantId.
      //    - Main Portal / admin-only logins NEVER authenticate members; if a member tries from Main Portal, return 403 MEMBER_PORTAL_LOGIN_BLOCKED.
      const cleanIdLower = identifier.toLowerCase();
      const findMembersMatchingIdentifier = async (tenantList: any[]) => {
        const list: Array<{ member: any; tenant: any }> = [];
        for (const t of tenantList) {
          if (!t || !t.id || t.id === 'portal') continue;
          try {
            let rec = readTenantRecordsFromDisk(t.id);
            let membersList = Array.isArray(rec.members) ? rec.members : [];
            const hasLocalMatch = membersList.some(
              (m: any) =>
                m &&
                Boolean(m.username) &&
                (String(m.username).trim().toLowerCase() === cleanIdLower ||
                  (Boolean(normUsernameQuery) && normalizeOwnerUsername(m.username) === normUsernameQuery))
            );
            if (!hasLocalMatch && !isFirestoreReadQuotaCoolingDown()) {
              rec = await reconcileTenantRecordsFromCloudFirestore(t.id, false);
              membersList = Array.isArray(rec.members) ? rec.members : [];
            }
            for (const m of membersList) {
              if (!m) continue;
              const matchByUsername =
                Boolean(m.username) &&
                (String(m.username).trim().toLowerCase() === cleanIdLower ||
                  (Boolean(normUsernameQuery) && normalizeOwnerUsername(m.username) === normUsernameQuery));

              if (matchByUsername) {
                list.push({ member: m, tenant: t });
              }
            }
          } catch {}
        }
        return list;
      };

      const verifyMemberPasswordCloudOrLocal = async (
        rawPassword: string,
        memberObj: any,
        tenantIdForMember: string
      ): Promise<{
        valid: boolean;
        needsUpgrade: boolean;
        needsFirebaseEnroll: boolean;
        fbEmail?: string;
        fbUid?: string;
      }> => {
        const fbCheck = await verifyScopedFirebaseAccountPassword({
          kind: 'member',
          tenantId: tenantIdForMember,
          accountId: memberObj.id,
          password: rawPassword,
          knownAuthEmail: memberObj.firebaseAuthEmail,
          knownAuthVersion: memberObj.firebaseAuthVersion,
        });
        if (fbCheck.valid) {
          return {
            valid: true,
            needsUpgrade: !String(memberObj.passwordHash || '').startsWith('scrypt$'),
            needsFirebaseEnroll: false,
            fbEmail: fbCheck.firebaseAuthEmail || memberObj.firebaseAuthEmail,
            fbUid: fbCheck.firebaseAuthUid || memberObj.firebaseAuthUid,
          };
        }
        const localCheck = verifyMemberPasswordServer(rawPassword, memberObj);
        if (localCheck.valid) {
          return {
            valid: true,
            needsUpgrade: localCheck.needsUpgrade || !String(memberObj.passwordHash || '').startsWith('scrypt$'),
            needsFirebaseEnroll: !memberObj.firebaseAuthUid,
          };
        }
        return { valid: false, needsUpgrade: false, needsFirebaseEnroll: false };
      };

      if (isMainPortalOrAdminOnly && !isMemberLoginPath) {
        if (candidates.length === 0 && !hadSubAdminIdentifierMatch) {
          const portalBlockedMemberMatches = await findMembersMatchingIdentifier(tenants);
          if (portalBlockedMemberMatches.length > 0) {
            return sendJson(res, 403, {
              success: false,
              errorCode: 'MEMBER_PORTAL_LOGIN_BLOCKED',
              error:
                'عذراً، هذا المدخل مخصص للإدارة فقط. لا يمكن للمنخرطين تسجيل الدخول من واجهة المنصة الرئيسية؛ يرجى الدخول إلى واجهة جمعيتك والضغط على زر «تسجيل الدخول كمنخرط».',
            });
          }
        }
      } else if (isMemberLoginPath && expectedTenantId && expectedTenantId !== 'portal') {
        const targetTenant = tenants.find((t) => t && t.id === expectedTenantId);
        if (!targetTenant) {
          return sendJson(res, 404, {
            success: false,
            errorCode: 'USER_NOT_FOUND',
            error: 'لم يتم العثور على الجمعية المطلوبة.',
          });
        }

        const scopedMemberCandidates = await findMembersMatchingIdentifier([targetTenant]);
        if (scopedMemberCandidates.length > 0) {
          let verifiedMemberCand: { member: any; tenant: any } | undefined;
          let memberNeedsUpgrade = false;
          let memberNeedsFirebaseEnroll = false;
          let verifiedFbEmail: string | undefined;
          let verifiedFbUid: string | undefined;
          for (const mc of scopedMemberCandidates) {
            const mCheck = await verifyMemberPasswordCloudOrLocal(password, mc.member, mc.tenant.id);
            if (mCheck.valid) {
              verifiedMemberCand = mc;
              memberNeedsUpgrade = mCheck.needsUpgrade;
              memberNeedsFirebaseEnroll = mCheck.needsFirebaseEnroll;
              verifiedFbEmail = mCheck.fbEmail;
              verifiedFbUid = mCheck.fbUid;
              break;
            }
          }

          if (verifiedMemberCand) {
            const { member: matchedMember, tenant: memberTenant } = verifiedMemberCand;

            // Enforce strict binding between member record and the association being accessed
            if (matchedMember.tenantId && matchedMember.tenantId !== memberTenant.id) {
              return sendJson(res, 403, {
                success: false,
                errorCode: 'TENANT_MISMATCH',
                error:
                  'عذراً، هذا الحساب مسجل لدى جمعية أخرى ولا يمكنك تسجيل الدخول إلا عبر واجهة الجمعية التي انخرطت فيها.',
              }, req);
            }

            if (matchedMember.status !== 'active') {
              return sendJson(res, 403, {
                success: false,
                errorCode: 'INACTIVE',
                error:
                  'حسابك غير مفعل حالياً من طرف إدارة الجمعية (حساب معطل أو قيد المراجعة). يرجى مراجعة إدارة الجمعية لتفعيل العضوية.',
              }, req);
            }

            const finalMember = {
              ...matchedMember,
              tenantId: matchedMember.tenantId || memberTenant.id,
              lastLoginDate: new Date().toISOString(),
              ...(verifiedFbEmail ? { firebaseAuthEmail: verifiedFbEmail } : {}),
              ...(verifiedFbUid ? { firebaseAuthUid: verifiedFbUid } : {}),
            };
            const fbBindingHydratedFromSignIn =
              (!matchedMember.firebaseAuthEmail && Boolean(verifiedFbEmail)) ||
              (!matchedMember.firebaseAuthUid && Boolean(verifiedFbUid));
            if (memberNeedsFirebaseEnroll) {
              const fbEnroll = await enrollOrUpdateScopedFirebaseAccount({
                kind: 'member',
                tenantId: memberTenant.id,
                accountId: finalMember.id,
                newPassword: password,
                displayName: finalMember.fullName || finalMember.username,
                knownAuthEmail: finalMember.firebaseAuthEmail,
                knownAuthVersion: finalMember.firebaseAuthVersion,
              });
              if (fbEnroll.success) {
                finalMember.firebaseAuthEmail = fbEnroll.firebaseAuthEmail;
                finalMember.firebaseAuthUid = fbEnroll.firebaseAuthUid;
                finalMember.firebaseAuthVersion = fbEnroll.firebaseAuthVersion;
                finalMember.passwordHash = fbEnroll.passwordHash || finalMember.passwordHash;
                finalMember.passwordSalt = fbEnroll.passwordSalt || finalMember.passwordSalt;
              }
            }
            if (memberNeedsUpgrade || !finalMember.passwordHash || !finalMember.passwordSalt) {
              const upgraded = hashPasswordScrypt(password);
              finalMember.passwordSalt = upgraded.salt;
              finalMember.passwordHash = upgraded.hash;
            }
            delete finalMember.password;
            delete finalMember.confirmPassword;

            try {
              authorizeTenantCloudContextForCurrentRequest(memberTenant.id);
              let rec = readTenantRecordsFromDisk(memberTenant.id);
              const hasLocalBoardAndMember =
                Array.isArray(rec.boardMembers) &&
                rec.boardMembers.length > 0 &&
                Array.isArray(rec.members) &&
                rec.members.some((m: any) => m && m.id === finalMember.id);
              rec = await reconcileTenantRecordsFromCloudFirestore(memberTenant.id, !hasLocalBoardAndMember).catch(
                () => rec
              );
              const currentRecMembers = Array.isArray(rec.members) ? rec.members : [];
              rec.members = currentRecMembers.some((m: any) => m && m.id === finalMember.id)
                ? currentRecMembers.map((m: any) => (m && m.id === finalMember.id ? finalMember : m))
                : [finalMember, ...currentRecMembers];
              writeTenantRecordsToDisk(rec, memberTenant.id);
              if ((memberNeedsFirebaseEnroll || fbBindingHydratedFromSignIn) && finalMember.firebaseAuthUid) {
                await syncTenantCollectionToFirebaseServer(
                  'members',
                  memberTenant.id,
                  stripSecretsDeep(rec.members)
                ).catch(() => {});
              }
              if (finalMember.firebaseAuthUid) {
                await syncTenantBoardAccessToFirebaseServer(
                  memberTenant.id,
                  rec.members,
                  rec.boardMembers || []
                ).catch(() => {});
              }
            } catch {}

            const safeMemberForClient = { ...finalMember };
            delete safeMemberForClient.passwordHash;
            delete safeMemberForClient.passwordSalt;
            delete safeMemberForClient.plainPassword;

            const isBoardMember = isMemberInAssociationBoardOnDisk(finalMember.id, memberTenant.id, true);
            const authToken = signAuthSessionToken({
              role: 'member',
              tenantId: memberTenant.id,
              subjectId: finalMember.id,
              loginOrigin: 'association_member',
            });
            const memberCaller = {
              role: 'member' as const,
              tenantId: memberTenant.id,
              subjectId: finalMember.id,
            };
            return sendJson(res, 200, {
              success: true,
              role: 'member',
              isBoardMember,
              canViewFinancialBalance: isBoardMember,
              member: safeMemberForClient,
              tenant: {
                ...sanitizeTenantForCaller(memberTenant, memberCaller as any),
                stats: computeLiveTenantStatsForServer(memberTenant, isBoardMember),
              },
              session: null,
              authToken,
              message: `مرحباً بك يا ${finalMember.fullName}! جاري توجيهك إلى واجهة «${memberTenant.name}»...`,
            }, req);
          }

          return sendJson(res, 401, {
            success: false,
            errorCode: 'WRONG_PASSWORD',
            error: 'كلمة المرور غير صحيحة. يرجى التحقق وإعادة المحاولة.',
          }, req);
        }

        // Not found in the current association: check other associations solely to return a clear TENANT_MISMATCH block
        const otherTenants = tenants.filter((t) => t && t.id && t.id !== expectedTenantId && t.id !== 'portal');
        const crossTenantCandidates = await findMembersMatchingIdentifier(otherTenants);
        for (const mc of crossTenantCandidates) {
          const crossCheck = await verifyMemberPasswordCloudOrLocal(password, mc.member, mc.tenant.id);
          if (crossCheck.valid) {
            return sendJson(res, 403, {
              success: false,
              errorCode: 'TENANT_MISMATCH',
              error:
                'عذراً، هذا الحساب مسجل لدى جمعية أخرى ولا يمكنك تسجيل الدخول إلا عبر واجهة الجمعية التي انخرطت فيها.',
            }, req);
          }
        }
      }

      if (mostSpecificAuthError) {
        return sendJson(res, mapAuthErrorToHttpStatus(mostSpecificAuthError.errorCode), {
          success: false,
          errorCode: mostSpecificAuthError.errorCode,
          error:
            mostSpecificAuthError.error ||
            'تعذر التحقق من بيانات الدخول عبر خدمة المصادقة السحابية حالياً. يرجى المحاولة مرة أخرى.',
        });
      }

      if (candidates.length > 0 || hadSubAdminIdentifierMatch) {
        return sendJson(res, 401, {
          success: false,
          errorCode: 'WRONG_PASSWORD',
          error: 'كلمة المرور غير صحيحة. يرجى التأكد من كلمة المرور وإعادة المحاولة.',
        });
      }

      return sendJson(res, 404, {
        success: false,
        errorCode: 'USER_NOT_FOUND',
        error: 'اسم المستخدم غير موجود أو غير مسجل في النظام. يرجى التأكد من كتابة اسم المستخدم الصحيح.',
      });
    }

    // POST /api/tenants/lookup -> Rate-limited, privacy-safe identification check for "نسيت كلمة المرور؟"
    if (method === 'POST' && pathname === '/api/tenants/lookup') {
      if (!enforceRateLimit(req, res, 'tenants_lookup', 15, 15 * 60_000)) return true;
      const body = await readBody(req);
      const identifier = (body.identifier || '').trim();
      if (!identifier) {
        return sendJson(res, 400, { success: false, error: 'يرجى إدخال اسم المستخدم أو اسم الجمعية للبحث.' }, req);
      }

      const caller = resolveVerifiedCaller(req);
      const isPlatformPrivileged =
        caller?.role === 'master_super_admin' ||
        (caller?.role === 'platform_sub_admin' && Boolean(caller.platformPermissions?.associations_manage));

      const tenants = await reconcileTenantsFromCloudFirestore(true);
      const owners = readOwnersFromDisk();
      const isPhoneQuery = /\d{5,}/.test(identifier.replace(/[\s\-\(\)\.]/g, ''));
      const normUser = normalizeOwnerUsername(identifier);

      const matchedTenant = tenants.find((item) => {
        if (!item) return false;
        if (normUser && item.ownerUsername && normalizeOwnerUsername(item.ownerUsername) === normUser) return true;
        if (isPhoneQuery && phonesMatch(item.ownerPhone, identifier)) return true;
        if (!isPhoneQuery && (namesMatch(item.ownerName, identifier) || namesMatch(item.name, identifier) || namesMatch(item.nameFr, identifier))) return true;
        return false;
      });

      if (matchedTenant) {
        return sendJson(res, 200, {
          success: true,
          found: true,
          ownerName: isPlatformPrivileged ? matchedTenant.ownerName : undefined,
          ownerPhone: isPlatformPrivileged ? matchedTenant.ownerPhone : undefined,
          associationName: matchedTenant.name,
          tenantId: matchedTenant.id,
          city: matchedTenant.city,
          requiresCurrentPasswordOrSupport: !isPlatformPrivileged,
        }, req);
      }

      const owner = owners.find((o) => {
        if (!o) return false;
        if (normUser && o.username && normalizeOwnerUsername(o.username) === normUser) return true;
        if (isPhoneQuery && phonesMatch(o.phone, identifier)) return true;
        if (!isPhoneQuery && namesMatch(o.fullName, identifier)) return true;
        return false;
      });

      if (!owner) {
        return sendJson(res, 404, { success: false, found: false, error: 'لم يتم العثور على أي جمعية مسجلة بهذه البيانات.' }, req);
      }

      const tenant = tenants.find((t) => t.id === owner.tenantId);

      return sendJson(res, 200, {
        success: true,
        found: true,
        ownerName: isPlatformPrivileged ? owner.fullName : undefined,
        ownerPhone: isPlatformPrivileged ? owner.phone : undefined,
        associationName: tenant?.name || 'منصة جمعيتك',
        tenantId: owner.tenantId,
        city: tenant?.city || '',
        requiresCurrentPasswordOrSupport: !isPlatformPrivileged,
      }, req);
    }

    // POST /api/tenants/reset-password -> Authenticated (Platform Admin, Own Tenant Admin, or verified currentPassword)
    if (method === 'POST' && pathname === '/api/tenants/reset-password') {
      if (!enforceRateLimit(req, res, 'tenants_reset_password', 10, 15 * 60_000)) return true;
      const body = await readBody(req);
      const identifier = (body.identifier || body.phone || '').trim();
      const ownerId = (body.ownerId || '').trim();
      const tenantId = (body.tenantId || '').trim();
      const newPassword = (body.newPassword || '').trim();
      const currentPassword = String(body.currentPassword || '').trim();

      if ((!identifier && !ownerId && !tenantId) || !newPassword || newPassword.length < 6) {
        return sendJson(res, 400, {
          success: false,
          error: 'يرجى إدخال معرف الحساب وكلمة مرور جديدة صالحة (6 أحرف على الأقل).',
        }, req);
      }

      const tenants = await reconcileTenantsFromCloudFirestore(true);
      const owners = readOwnersFromDisk();
      const isPhoneQuery = /\d{5,}/.test(identifier.replace(/[\s\-\(\)\.]/g, ''));
      const normUser = normalizeOwnerUsername(identifier);
      const nowIso = new Date().toISOString();

      let index = owners.findIndex((o) => {
        if (ownerId && o.id === ownerId) return true;
        if (tenantId && o.tenantId === tenantId) return true;
        if (normUser && o.username && normalizeOwnerUsername(o.username) === normUser) return true;
        if (isPhoneQuery && phonesMatch(o.phone, identifier)) return true;
        if (!isPhoneQuery && identifier && namesMatch(o.fullName, identifier)) return true;
        return false;
      });

      let targetTenantIdx = -1;
      if (index >= 0) {
        targetTenantIdx = tenants.findIndex(
          (t) => t.id === owners[index].tenantId || t.ownerId === owners[index].id
        );
      }

      if (index === -1 && (tenantId || ownerId || identifier)) {
        targetTenantIdx = tenants.findIndex(
          (t) =>
            (tenantId && t.id === tenantId) ||
            (ownerId && t.ownerId === ownerId) ||
            (normUser && t.ownerUsername && normalizeOwnerUsername(t.ownerUsername) === normUser) ||
            (isPhoneQuery && phonesMatch(t.ownerPhone, identifier)) ||
            (!isPhoneQuery && identifier && (namesMatch(t.ownerName, identifier) || namesMatch(t.name, identifier) || namesMatch(t.nameFr, identifier)))
        );
        if (targetTenantIdx >= 0) {
          index = owners.findIndex(
            (o) => o.tenantId === tenants[targetTenantIdx].id || o.id === tenants[targetTenantIdx].ownerId
          );
        }
      }

      if (index === -1 && targetTenantIdx === -1) {
        return sendJson(res, 404, { success: false, error: 'لم يتم العثور على الحساب لتحديث كلمة المرور.' }, req);
      }

      const targetOwner = index >= 0 ? owners[index] : undefined;
      const targetTenant = targetTenantIdx >= 0 ? tenants[targetTenantIdx] : undefined;
      const resolvedTenantCheckId = String(targetTenant?.id || targetOwner?.tenantId || tenantId || '').trim();

      const caller = resolveVerifiedCaller(req);
      const isPlatformAdmin =
        caller?.role === 'master_super_admin' ||
        (caller?.role === 'platform_sub_admin' && Boolean(caller.platformPermissions?.associations_manage));
      const isOwnOwnerAdmin =
        caller?.role === 'admin' && resolvedTenantCheckId && caller.tenantId === resolvedTenantCheckId;
      const hasValidCurrentPassword = Boolean(currentPassword)
        ? (
            await verifyTenantPasswordWithFirebaseAuth({
              tenantId: resolvedTenantCheckId,
              password: currentPassword,
              owner: targetOwner,
              tenant: targetTenant,
            })
          ).valid
        : false;

      if (!isPlatformAdmin && !isOwnOwnerAdmin && !hasValidCurrentPassword) {
        return sendJson(res, 401, {
          success: false,
          error:
            'لأسباب أمنية، لا يمكن تغيير كلمة المرور بدون التحقق: يرجى إدخال كلمة المرور الحالية أو التواصل مع الإدارة العامة للمنصة لإعادة التعيين.',
        }, req);
      }

      const fbUpdate = await setOrUpdateTenantFirebasePassword({
        tenantId: resolvedTenantCheckId,
        newPassword,
        currentPassword: currentPassword || undefined,
        displayName: targetTenant?.name || targetOwner?.fullName || resolvedTenantCheckId,
        knownAuthEmail: targetTenant?.firebaseAuthEmail,
        knownAuthVersion: Number(targetTenant?.firebaseAuthVersion) || undefined,
      });

      if (!fbUpdate.success || !fbUpdate.passwordHash || !fbUpdate.passwordSalt) {
        return sendJson(res, fbUpdate.errorCode === 'WEAK_PASSWORD' ? 400 : 502, {
          success: false,
          error: fbUpdate.error || 'تعذر تحديث كلمة المرور في نظام المصادقة (Firebase Authentication).',
        }, req);
      }

      const hash = fbUpdate.passwordHash;
      const salt = fbUpdate.passwordSalt;
      const effectiveNowIso = fbUpdate.credentialsUpdatedAt || nowIso;

      let resolvedTenantId = resolvedTenantCheckId || tenantId;
      let resolvedOwnerId = ownerId;

      if (index >= 0) {
        owners[index].passwordSalt = salt;
        owners[index].passwordHash = hash;
        owners[index].hasCustomPassword = true;
        delete owners[index].plainPassword;
        owners[index].recoveredAccount = false;
        owners[index].credentialsUpdatedAt = effectiveNowIso;
        owners[index].updatedAt = effectiveNowIso;
        resolvedTenantId = owners[index].tenantId;
        resolvedOwnerId = owners[index].id;
      } else if (targetTenantIdx >= 0) {
        const foundTenant = tenants[targetTenantIdx];
        const newOwner = {
          id: foundTenant.ownerId || ownerId || `owner_${foundTenant.id}`,
          ...(foundTenant.ownerUsername ? { username: foundTenant.ownerUsername } : {}),
          fullName: foundTenant.ownerName || 'مدير الجمعية',
          phone: foundTenant.ownerPhone || identifier,
          passwordHash: hash,
          passwordSalt: salt,
          hasCustomPassword: true,
          tenantId: foundTenant.id,
          status: 'active',
          credentialsUpdatedAt: effectiveNowIso,
          createdAt: foundTenant.createdAt || effectiveNowIso,
          updatedAt: effectiveNowIso,
        };
        owners.push(newOwner);
        resolvedTenantId = newOwner.tenantId;
        resolvedOwnerId = newOwner.id;
      }

      writeOwnersToDisk(owners);

      if (targetTenantIdx >= 0) {
        const updatedTenant = {
          ...tenants[targetTenantIdx],
          passwordHash: hash,
          passwordSalt: salt,
          hasCustomPassword: true,
          firebaseAuthEmail: fbUpdate.firebaseAuthEmail,
          firebaseAuthUid: fbUpdate.firebaseAuthUid,
          firebaseAuthVersion: fbUpdate.firebaseAuthVersion,
          credentialsUpdatedAt: effectiveNowIso,
          updatedAt: effectiveNowIso,
        };
        delete updatedTenant.plainPassword;
        delete updatedTenant.ownerPasswordHash;
        delete updatedTenant.ownerPasswordSalt;
        tenants[targetTenantIdx] = updatedTenant;
        writeTenantsToDisk(tenants, false);
        const resetWriteToken = fbUpdate.previousIdToken || fbUpdate.idToken;
        const resetWriteUid = fbUpdate.previousIdToken ? fbUpdate.previousUid : fbUpdate.firebaseAuthUid;
        const resetOverrideAuth =
          resetWriteToken && resetWriteUid
            ? { idToken: resetWriteToken, uid: resetWriteUid, allowUnverifiedTenantOwner: true as const }
            : undefined;
        await saveDocToFirebaseServer(
          'tenants',
          updatedTenant.id,
          {
            ...updatedTenant,
            _updatedAt: effectiveNowIso,
          },
          resetOverrideAuth
        ).catch(() => {});
      }

      const refreshedToken =
        isOwnOwnerAdmin || hasValidCurrentPassword
          ? signAuthSessionToken({
              role: 'admin',
              tenantId: resolvedTenantId,
              subjectId: resolvedOwnerId || `owner_${resolvedTenantId}`,
              loginOrigin: 'association_admin',
            })
          : undefined;

      return sendJson(res, 200, {
        success: true,
        firebaseAuthSynced: true,
        message: 'تم تحديث كلمة المرور بنجاح وتفعيلها في نظام المصادقة (Firebase Authentication).',
        tenantId: resolvedTenantId,
        ownerId: resolvedOwnerId,
        ...(refreshedToken ? { authToken: refreshedToken } : {}),
      }, req);
    }

    // GET /api/tenants/owners -> Get all owners (Platform Admin Only, credentials stripped)
    if (method === 'GET' && pathname === '/api/tenants/owners') {
      const caller = requirePlatformAdmin(req, res, ['associations_view', 'associations_manage']);
      if (!caller) return true;
      const owners = readOwnersFromDisk().map((o) => sanitizePublicOwner(o));
      return sendJson(res, 200, { success: true, owners }, req);
    }

    // 1. GET /api/tenants -> List tenants (PII & private metadata stripped for unauthenticated callers)
    if (method === 'GET' && pathname === '/api/tenants') {
      const caller = resolveVerifiedCaller(req);
      const isAuthenticatedAdmin = Boolean(
        caller &&
          (caller.role === 'master_super_admin' ||
            caller.role === 'platform_sub_admin' ||
            caller.role === 'admin' ||
            caller.role === 'sub_admin')
      );
      const isPublicOnly = fullUrl.includes('public=true') || fullUrl.includes('publicOnly=true');
      const requestedForce = fullUrl.includes('force=true') || fullUrl.includes('refresh=true');
      const effectiveForceSync = shouldAllowForceReconcile(
        'tenants_list',
        requestedForce,
        isAuthenticatedAdmin,
        15_000
      );
      let countryFilterParam = '';
      try {
        const parsedReqUrl = new URL(fullUrl, 'http://localhost:3000');
        countryFilterParam = (
          parsedReqUrl.searchParams.get('country') ||
          parsedReqUrl.searchParams.get('countryCode') ||
          ''
        ).trim();
      } catch {}
      const targetCountryIso = countryFilterParam
        ? resolveCountryIsoCode(countryFilterParam)
        : '';

      const allTenants = await reconcileTenantsFromCloudFirestore(effectiveForceSync);

      // Fast path for unauthenticated public directory requests: reuse pre-serialized + pre-gzipped projection
      if (!caller) {
        const publicCacheKey = `tenants:pub:${isPublicOnly ? 1 : 0}:${targetCountryIso}:${getGlobalProjectionVersion()}`;
        return sendCachedPublicJson(
          req,
          res,
          publicCacheKey,
          () => {
            const deletedIds = loadDeletedTenantIdsFromDisk();
            const baseFilteredTenants = isPublicOnly
              ? allTenants.filter((t) => (t.isTemplate || t.id === 'tenant_nour') && t.isVisibleOnPublicPortal !== false)
              : allTenants;
            const filteredTenants = targetCountryIso
              ? baseFilteredTenants.filter((t) => resolveCountryIsoCode(t.countryCode || t.country || '') === targetCountryIso)
              : baseFilteredTenants;
            const tenants = filteredTenants.map((t) => {
              const sanitized = sanitizeTenantForCaller(t, null);
              let rawDomains = sanitized.associationDomains;
              let tenantSettingsSnapshot: any = null;
              try {
                const settingsDb = loadSettingsDatabase(sanitized.id);
                tenantSettingsSnapshot = settingsDb?.settings || null;
                if (!Array.isArray(rawDomains) || rawDomains.length === 0) {
                  rawDomains = settingsDb?.settings?.associationDomains;
                }
              } catch {}
              const resolvedCurr = resolveAssociationCurrency(tenantSettingsSnapshot, sanitized).code;
              const countryAutoLang = getDefaultLanguageForCountry(sanitized.country || 'المغرب');
              const rawIsAutoLang = tenantSettingsSnapshot?.isAutoLanguage ?? sanitized.isAutoLanguage;
              const candidateLang = isSupportedLanguage(tenantSettingsSnapshot?.defaultLanguage)
                ? tenantSettingsSnapshot.defaultLanguage
                : isSupportedLanguage(sanitized.defaultLanguage)
                  ? sanitized.defaultLanguage
                  : countryAutoLang;
              const resolvedLang =
                rawIsAutoLang === false
                  ? candidateLang
                  : rawIsAutoLang === true
                    ? countryAutoLang
                    : candidateLang === 'ar' && countryAutoLang !== 'ar'
                      ? countryAutoLang
                      : candidateLang;
              return {
                ...sanitized,
                countryCode: resolveCountryIsoCode(sanitized.countryCode || sanitized.country || 'المغرب'),
                stats: computeLiveTenantStatsForServer(sanitized, false),
                currency: resolvedCurr,
                defaultLanguage: resolvedLang,
                isAutoLanguage: rawIsAutoLang ?? (resolvedLang === countryAutoLang),
                isAutoCurrency: tenantSettingsSnapshot?.isAutoCurrency ?? sanitized.isAutoCurrency ?? (resolvedCurr === getCurrencyForCountry(sanitized.country || 'المغرب').code),
                associationDomains: normalizeAssociationDomains(rawDomains),
              };
            });
            return {
              success: true,
              tenants,
              deletedTenantIds: Array.from(deletedIds),
              total: tenants.length,
              ...(targetCountryIso ? { countryCode: targetCountryIso } : {}),
            };
          },
          15_000
        );
      }

      if (caller.role === 'member' && caller.tenantId) {
        await reconcileTenantRecordsFromCloudFirestore(caller.tenantId, false).catch(() => null);
      }

      const deletedIds = loadDeletedTenantIdsFromDisk();
      const baseFilteredTenants = isPublicOnly
        ? allTenants.filter((t) => (t.isTemplate || t.id === 'tenant_nour') && t.isVisibleOnPublicPortal !== false)
        : allTenants;
      const filteredTenants = targetCountryIso
        ? baseFilteredTenants.filter((t) => resolveCountryIsoCode(t.countryCode || t.country || '') === targetCountryIso)
        : baseFilteredTenants;
      const tenants = filteredTenants.map((t) => {
        const sanitized = sanitizeTenantForCaller(t, caller);
        let rawDomains = sanitized.associationDomains;
        let tenantSettingsSnapshot: any = null;
        try {
          const settingsDb = loadSettingsDatabase(sanitized.id);
          tenantSettingsSnapshot = settingsDb?.settings || null;
          if (!Array.isArray(rawDomains) || rawDomains.length === 0) {
            rawDomains = settingsDb?.settings?.associationDomains;
          }
        } catch {}
        const resolvedCurr = resolveAssociationCurrency(tenantSettingsSnapshot, sanitized).code;
        const countryAutoLang = getDefaultLanguageForCountry(sanitized.country || 'المغرب');
        const rawIsAutoLang = tenantSettingsSnapshot?.isAutoLanguage ?? sanitized.isAutoLanguage;
        const candidateLang = isSupportedLanguage(tenantSettingsSnapshot?.defaultLanguage)
          ? tenantSettingsSnapshot.defaultLanguage
          : isSupportedLanguage(sanitized.defaultLanguage)
            ? sanitized.defaultLanguage
            : countryAutoLang;
        const resolvedLang =
          rawIsAutoLang === false
            ? candidateLang
            : rawIsAutoLang === true
              ? countryAutoLang
              : candidateLang === 'ar' && countryAutoLang !== 'ar'
                ? countryAutoLang
                : candidateLang;
        return {
          ...sanitized,
          countryCode: resolveCountryIsoCode(sanitized.countryCode || sanitized.country || 'المغرب'),
          stats: computeLiveTenantStatsForServer(sanitized, canCallerViewTenantBalance(sanitized.id, caller)),
          currency: resolvedCurr,
          defaultLanguage: resolvedLang,
          isAutoLanguage: rawIsAutoLang ?? (resolvedLang === countryAutoLang),
          isAutoCurrency: tenantSettingsSnapshot?.isAutoCurrency ?? sanitized.isAutoCurrency ?? (resolvedCurr === getCurrencyForCountry(sanitized.country || 'المغرب').code),
          associationDomains: normalizeAssociationDomains(rawDomains),
        };
      });
      return sendJson(res, 200, {
        success: true,
        tenants,
        deletedTenantIds: Array.from(deletedIds),
        total: tenants.length,
        ...(targetCountryIso ? { countryCode: targetCountryIso } : {}),
      }, req);
    }

    // 2. POST /api/tenants -> Create new tenant (Public self-signup forces pending_subscription; Platform Admin can pre-activate)
    if (method === 'POST' && pathname === '/api/tenants') {
      if (!enforceRateLimit(req, res, 'tenants_signup', 10, 15 * 60_000)) return true;
      const caller = resolveVerifiedCaller(req);
      const isPlatformAdmin =
        caller?.role === 'master_super_admin' ||
        (caller?.role === 'platform_sub_admin' && Boolean(caller.platformPermissions?.associations_manage));

      const body = await readBody(req);
      if (!body.name || !body.country || !body.city || !body.ownerName || !body.ownerPhone) {
        return sendJson(res, 400, {
          success: false,
          error: 'بيانات الجمعية غير مكتملة (الاسم، الدولة، المدينة، اسم وصاحب الجمعية).',
        }, req);
      }

      const existing = await reconcileTenantsFromCloudFirestore(true);
      const owners = readOwnersFromDisk();

      const requestedId = String(body.id || '').trim();
      if (!isPlatformAdmin && requestedId && existing.some((t) => t.id === requestedId)) {
        return sendJson(res, 409, {
          success: false,
          error: 'معرف الجمعية مستخدم بالفعل ولا يمكن تعديله عبر مسار التسجيل.',
        }, req);
      }

      const isMaster = isPlatformAdmin && (!!body.isTemplate || requestedId === 'tenant_nour');
      const isSafeClientTenantId =
        Boolean(requestedId) &&
        requestedId !== 'tenant_nour' &&
        /^tenant_[a-zA-Z0-9_-]{6,80}$/.test(requestedId) &&
        !existing.some((t) => t.id === requestedId);
      const newTenantId =
        isPlatformAdmin && requestedId
          ? requestedId
          : isSafeClientTenantId
          ? requestedId
          : `tenant_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const requestedOwnerId = String(body.ownerId || '').trim();
      const isSafeClientOwnerId =
        Boolean(requestedOwnerId) &&
        /^owner_[a-zA-Z0-9_-]{6,80}$/.test(requestedOwnerId) &&
        !owners.some((o) => o.id === requestedOwnerId);
      const newOwnerId =
        isPlatformAdmin && requestedOwnerId
          ? requestedOwnerId
          : isSafeClientOwnerId
          ? requestedOwnerId
          : `owner_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const cleanOwnerUsername = (body.ownerUsername || body.username || '').trim();

      if (cleanOwnerUsername) {
        const formatCheck = validateOwnerUsernameFormatServer(cleanOwnerUsername);
        if (!formatCheck.valid) {
          return sendJson(res, 400, {
            success: false,
            error: formatCheck.error,
          }, req);
        }
        if (isOwnerUsernameTakenServer(cleanOwnerUsername, owners, existing, newTenantId)) {
          return sendJson(res, 409, {
            success: false,
            error: 'اسم المستخدم هذا مستخدم بالفعل لجمعية أخرى. يرجى اختيار اسم مستخدم فريد.',
          }, req);
        }
      }

      const plainPassword = sanitizePasswordInput(body.plainPassword || body.password);
      if (!isPlatformAdmin && (!plainPassword || plainPassword.length < 6)) {
        return sendJson(res, 400, {
          success: false,
          error: 'يرجى تعيين كلمة مرور لا تقل عن 6 أحرف لحساب مدير الجمعية.',
        }, req);
      }

      removeDeletedTenantIdOnServer(newTenantId);

      let computedHash = '';
      let computedSalt = '';
      let createdFirebaseAuthEmail = '';
      let createdFirebaseAuthUid = '';
      let createdFirebaseAuthVersion: number | undefined;
      let createdFirebaseIdToken = '';
      if (plainPassword) {
        if (plainPassword.length >= 6) {
          const fbCreate = await setOrUpdateTenantFirebasePassword({
            tenantId: newTenantId,
            newPassword: plainPassword,
            displayName: String(body.name || newTenantId).trim(),
          });
          if (fbCreate.success && fbCreate.passwordHash && fbCreate.passwordSalt) {
            computedHash = fbCreate.passwordHash;
            computedSalt = fbCreate.passwordSalt;
            createdFirebaseAuthEmail = fbCreate.firebaseAuthEmail || '';
            createdFirebaseAuthUid = fbCreate.firebaseAuthUid || '';
            createdFirebaseAuthVersion = fbCreate.firebaseAuthVersion;
            createdFirebaseIdToken = fbCreate.idToken || '';
          } else {
            return sendJson(res, fbCreate.errorCode === 'WEAK_PASSWORD' ? 400 : 502, {
              success: false,
              errorCode: fbCreate.errorCode || 'FIREBASE_AUTH_SYNC_FAILED',
              error:
                fbCreate.error ||
                'تعذر إنشاء حساب المصادقة السحابي (Firebase Authentication) للجمعية حالياً. يرجى المحاولة مرة أخرى.',
            }, req);
          }
        } else {
          const hashed = hashPasswordScrypt(plainPassword);
          computedHash = hashed.hash;
          computedSalt = hashed.salt;
        }
      } else if (isPlatformAdmin && body.passwordHash && String(body.passwordHash).trim()) {
        computedHash = String(body.passwordHash).trim();
        computedSalt = String(body.passwordSalt || '').trim();
      }

      const enforcedStatus = isPlatformAdmin
        ? (body.status || (isMaster ? 'active' : 'pending_subscription'))
        : 'pending_subscription';
      const enforcedPaymentVerified = isPlatformAdmin
        ? Boolean(body.paymentVerified ?? (isMaster ? true : false))
        : false;

      const nowIso = new Date().toISOString();
      const existingTenantBeforeCreate = existing.find((t) => t.id === newTenantId);
      const rawTenant: Record<string, any> = {
        id: newTenantId,
        name: body.name.trim(),
        nameFr: body.nameFr?.trim() || `Association ${body.name.trim()}`,
        nameEn: body.nameEn?.trim() || body.nameFr?.trim() || `Association ${body.name.trim()}`,
        country: body.country.trim(),
        countryCode: resolveCountryIsoCode(body.country.trim()),
        city: body.city.trim(),
        currency: getCurrencyForCountry(body.country.trim()).code,
        defaultLanguage: isSupportedLanguage(body.defaultLanguage)
          ? body.defaultLanguage
          : getDefaultLanguageForCountry(body.country.trim()),
        isAutoLanguage: body.isAutoLanguage ?? true,
        isAutoCurrency: body.isAutoCurrency ?? true,
        slug: body.slug || `assoc-${Date.now()}`,
        logoUrl: body.logoUrl || 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
        bannerImageUrl: body.bannerImageUrl || 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
        legalDocument: body.legalDocument || undefined,
        ownerId: newOwnerId,
        ...(createdFirebaseAuthUid ? { ownerUid: createdFirebaseAuthUid } : {}),
        ...(cleanOwnerUsername ? { ownerUsername: cleanOwnerUsername } : {}),
        ...(computedHash
          ? {
              passwordHash: computedHash,
              passwordSalt: computedSalt,
              hasCustomPassword: true,
              credentialsUpdatedAt: nowIso,
            }
          : {}),
        ...(createdFirebaseAuthEmail ? { firebaseAuthEmail: createdFirebaseAuthEmail } : {}),
        ...(createdFirebaseAuthUid ? { firebaseAuthUid: createdFirebaseAuthUid } : {}),
        ...(createdFirebaseAuthVersion ? { firebaseAuthVersion: createdFirebaseAuthVersion } : {}),
        ownerName: body.ownerName.trim(),
        ownerPhone: body.ownerPhone.trim(),
        status: enforcedStatus,
        paymentVerified: enforcedPaymentVerified,
        subscriptionStatusHistory: [
          {
            status: enforcedStatus,
            label: enforcedStatus === 'active' ? 'مفعّلة' : 'في انتظار الدفع',
            timestamp: nowIso,
            actor: body.ownerName.trim(),
            note: 'تم إنشاء المنصة بحالة «في انتظار الدفع» وبانتظار تسديد مبلغ الاشتراك المطلوب وتأكيد التفعيل من الإدارة العامة.',
          },
        ],
        createdAt: isPlatformAdmin && body.createdAt ? body.createdAt : nowIso,
        updatedAt: nowIso,
        tier: body.tier || 'pro',
        monthlyFee: Number(body.monthlyFee) || 299,
        isTemplate: isMaster,
        isVisibleOnPublicPortal: isMaster,
        enablePublicDonations: isMaster
          ? (body.enablePublicDonations !== undefined ? Boolean(body.enablePublicDonations) : true)
          : existingTenantBeforeCreate?.enablePublicDonations !== undefined
            ? Boolean(existingTenantBeforeCreate.enablePublicDonations)
            : false,
        associationDomains: normalizeAssociationDomains(body.associationDomains),
        tagline: body.tagline || `منصة العمل الجمعوي الشفاف والتنمية المستدامة - ${body.city.trim()}`,
        stats: {
          membersCount: 1,
          activitiesCount: 8,
          campaignsCount: 3,
        },
      };

      const newTenant = sanitizeTenantMedia(rawTenant);

      const existingIdx = existing.findIndex((t) => t.id === newTenantId);
      if (existingIdx >= 0) {
        existing[existingIdx] = { ...existing[existingIdx], ...newTenant };
      } else {
        existing.unshift(newTenant);
      }
      writeTenantsToDisk(existing, false);
      const createOverrideAuth =
        createdFirebaseIdToken && createdFirebaseAuthUid
          ? {
              idToken: createdFirebaseIdToken,
              uid: createdFirebaseAuthUid,
              allowUnverifiedTenantOwner: true as const,
            }
          : undefined;
      let tenantCloudSaved = false;
      if (isPlatformAdmin) {
        tenantCloudSaved = await saveDocToFirebaseServer('tenants', newTenant.id, {
          ...newTenant,
          _updatedAt: newTenant.updatedAt || nowIso,
        }).catch(() => false);
      }
      if (!tenantCloudSaved && createOverrideAuth) {
        tenantCloudSaved = await saveDocToFirebaseServer(
          'tenants',
          newTenant.id,
          {
            ...newTenant,
            _updatedAt: newTenant.updatedAt || nowIso,
          },
          createOverrideAuth
        ).catch(() => false);
        // If Super Admin created an active association without an active Firebase Admin ID token,
        // still bootstrap the bound tenant document in Firestore with rules-permitted fields so
        // `isBoundTenantAdminByTenantDoc(tenantId)` authorizes all cloud writes immediately.
        if (!tenantCloudSaved && newTenant.id !== 'tenant_nour') {
          tenantCloudSaved = await saveDocToFirebaseServer(
            'tenants',
            newTenant.id,
            {
              ...newTenant,
              status: 'pending_subscription',
              paymentVerified: false,
              isTemplate: false,
              isVisibleOnPublicPortal: false,
              ownerUid: createdFirebaseAuthUid,
              firebaseAuthUid: createdFirebaseAuthUid,
              _updatedAt: newTenant.updatedAt || nowIso,
            },
            createOverrideAuth
          ).catch(() => false);
        }
      }

      // Persist the legal license document uploaded before registration (Step 2) into Cloud Firestore
      // now that the tenant document and Firebase Auth owner binding exist.
      if (newTenant.legalDocument?.fileUrl && typeof newTenant.legalDocument.fileUrl === 'string') {
        const docPersistedWithOwner = createOverrideAuth
          ? await ensureLocalImagePersistedToCloudFirestore(newTenant.legalDocument.fileUrl, {
              tenantId: newTenant.id,
              category: 'legal_documents',
              originalName: newTenant.legalDocument.fileName,
              mimeType: newTenant.legalDocument.fileType,
              uploadedBy: newTenant.ownerName,
              overrideAuth: createOverrideAuth,
            }).catch(() => false)
          : false;
        if (!docPersistedWithOwner && isPlatformAdmin) {
          await ensureLocalImagePersistedToCloudFirestore(newTenant.legalDocument.fileUrl, {
            tenantId: newTenant.id,
            category: 'legal_documents',
            originalName: newTenant.legalDocument.fileName,
            mimeType: newTenant.legalDocument.fileType,
            uploadedBy: newTenant.ownerName,
          }).catch(() => false);
        }
      }

      try {
        initializeTenantCampaigns(newTenantId);
      } catch (campErr) {
        console.warn(`[TenantsAPI] Could not initialize campaigns for ${newTenantId}:`, campErr);
      }
      try {
        initializeTenantActivities(newTenantId);
      } catch (actErr) {
        console.warn(`[TenantsAPI] Could not initialize activities for ${newTenantId}:`, actErr);
      }
      try {
        initializeTenantPolls(newTenantId, newTenant.name);
      } catch (pollsErr) {
        console.warn(`[TenantsAPI] Could not initialize polls for ${newTenantId}:`, pollsErr);
      }
      try {
        initializeTenantSettings(newTenant);
        const initSettingsDb = loadSettingsDatabase(newTenantId);
        if (initSettingsDb?.settings) {
          const settingsCloudPayload = {
            ...initSettingsDb.settings,
            enablePublicDonations: Boolean(newTenant.enablePublicDonations),
            tenantId: newTenantId,
            lastUpdated: nowIso,
            _updatedAt: nowIso,
          };
          if (createOverrideAuth) {
            await saveDocToFirebaseServer(
              'settings',
              newTenantId,
              settingsCloudPayload,
              createOverrideAuth
            ).catch(() => {});
          } else if (isPlatformAdmin) {
            await saveDocToFirebaseServer(
              'settings',
              newTenantId,
              settingsCloudPayload
            ).catch(() => {});
          }
        }
      } catch (settingsErr) {
        console.warn(`[TenantsAPI] Could not initialize settings for ${newTenantId}:`, settingsErr);
      }

      const ownerRecord = {
        id: newOwnerId,
        ...(cleanOwnerUsername ? { username: cleanOwnerUsername } : {}),
        fullName: body.ownerName.trim(),
        phone: body.ownerPhone.trim(),
        passwordHash: computedHash,
        passwordSalt: computedSalt,
        hasCustomPassword: Boolean(computedHash || body.hasCustomPassword || cleanOwnerUsername),
        tenantId: newTenantId,
        status: 'active',
        createdAt: newTenant.createdAt,
        updatedAt: nowIso,
      };

      const existingOwnerIdx = owners.findIndex(
        (o) => o.id === newOwnerId || o.tenantId === newTenantId
      );
      if (existingOwnerIdx >= 0) {
        const updatedOwner = {
          ...owners[existingOwnerIdx],
          ...ownerRecord,
        };
        delete updatedOwner.plainPassword;
        owners[existingOwnerIdx] = updatedOwner;
      } else {
        owners.unshift(ownerRecord);
      }
      writeOwnersToDisk(owners);

      const authToken = signAuthSessionToken({
        role: 'admin',
        tenantId: newTenantId,
        subjectId: newOwnerId,
        loginOrigin: 'association_admin',
      });

      return sendJson(res, 201, {
        success: true,
        tenant: sanitizeTenantForCaller(newTenant, {
          role: 'admin',
          tenantId: newTenantId,
          subjectId: newOwnerId,
        } as any),
        owner: sanitizePublicOwner(ownerRecord),
        authToken,
        message: 'تم إنشاء منصة الجمعية وحفظها في قاعدة البيانات السحابية بنجاح.',
      }, req);
    }

    // 6. POST or PUT /api/tenants/sync -> Non-destructive merge sync (Platform Admin Only)
    if ((method === 'POST' || method === 'PUT') && pathname === '/api/tenants/sync') {
      const caller = requirePlatformAdmin(req, res, 'associations_manage');
      if (!caller) return true;

      const body = await readBody(req);
      // ALWAYS reconcile cloud deleted_tenants_registry FIRST so stale offline tabs NEVER resurrect deleted tenants
      await syncDeletedTenantRegistryFromCloud();
      if (Array.isArray(body.deletedTenantIds)) {
        let addedAny = false;
        for (const delId of body.deletedTenantIds) {
          if (typeof delId === 'string' && delId.trim() && delId !== 'tenant_nour') {
            if (!explicitlyDeletedTenantIds.has(delId.trim())) {
              explicitlyDeletedTenantIds.add(delId.trim());
              addedAny = true;
            }
          }
        }
        if (addedAny) {
          saveDeletedTenantIdsToDisk();
          await saveDocToFirebaseServer('settings', 'deleted_tenants_registry', {
            tenantId: 'platform',
            deletedTenantIds: Array.from(explicitlyDeletedTenantIds),
            _updatedAt: new Date().toISOString(),
          }).catch(() => {});
        }
      }
      const diskTenants = readTenantsFromDisk();
      const diskOwners = readOwnersFromDisk();

      if (Array.isArray(body.tenants)) {
        const mergedTenantsMap = new Map<string, any>();

        for (const dt of diskTenants) {
          if (dt && dt.id && !explicitlyDeletedTenantIds.has(dt.id)) {
            mergedTenantsMap.set(dt.id, dt);
          }
        }

        for (const rawCt of body.tenants) {
          if (!rawCt || !rawCt.id || explicitlyDeletedTenantIds.has(rawCt.id)) continue;
          const ct = sanitizeTenantMedia(rawCt);

          if (ct.id.startsWith('tenant_17')) {
            for (const [existingId, existingT] of mergedTenantsMap.entries()) {
              if (
                existingId !== ct.id &&
                existingT.recoveredAccount &&
                normalizeArabicText(existingT.name) === normalizeArabicText(ct.name)
              ) {
                mergedTenantsMap.delete(existingId);
              }
            }
          }

          const existing = mergedTenantsMap.get(ct.id);
          if (!existing) {
            mergedTenantsMap.set(ct.id, ct);
          } else {
            const existingTime = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
            const incomingTime = new Date(ct.updatedAt || ct.createdAt || 0).getTime();
            const preferIncoming = incomingTime > existingTime;
            mergedTenantsMap.set(ct.id, {
              ...existing,
              ...(preferIncoming ? sanitizePublicTenant(ct) : {}),
              ...(existing.passwordHash ? { passwordHash: existing.passwordHash, passwordSalt: existing.passwordSalt } : {}),
              ...(existing.credentialsUpdatedAt ? { credentialsUpdatedAt: existing.credentialsUpdatedAt } : {}),
              status: preferIncoming ? (ct.status || existing.status) : (existing.status || ct.status),
              logoUrl: preferIncoming ? (ct.logoUrl || existing.logoUrl) : (existing.logoUrl || ct.logoUrl),
              bannerImageUrl: preferIncoming ? (ct.bannerImageUrl || existing.bannerImageUrl) : (existing.bannerImageUrl || ct.bannerImageUrl),
              legalDocument: preferIncoming ? (ct.legalDocument || existing.legalDocument) : (existing.legalDocument || ct.legalDocument),
            });
          }
        }

        const finalTenants = Array.from(mergedTenantsMap.values());
        writeTenantsToDisk(finalTenants);

        if (Array.isArray(body.owners)) {
          const mergedOwnersMap = new Map<string, any>();
          for (const doItem of diskOwners) {
            if (doItem && doItem.id && !explicitlyDeletedTenantIds.has(doItem.tenantId)) {
              mergedOwnersMap.set(doItem.id, doItem);
            }
          }
          for (const co of body.owners) {
            if (!co || !co.id || explicitlyDeletedTenantIds.has(co.tenantId)) continue;
            const existingO = mergedOwnersMap.get(co.id);
            const linkedT = mergedTenantsMap.get(co.tenantId);
            if (!existingO) {
              const plainPass = String(co.plainPassword || co.password || '').trim();
              const hashed = plainPass ? hashPasswordScrypt(plainPass) : null;
              const newItem: any = {
                ...co,
                ...(linkedT?.ownerUsername ? { username: linkedT.ownerUsername } : co.username ? { username: co.username } : {}),
                hasCustomPassword: Boolean(co.hasCustomPassword || hashed || co.username),
                passwordSalt: hashed ? hashed.salt : linkedT?.passwordSalt || co.passwordSalt || '',
                passwordHash: hashed ? hashed.hash : linkedT?.passwordHash || co.passwordHash || '',
              };
              delete newItem.plainPassword;
              delete newItem.password;
              mergedOwnersMap.set(co.id, newItem);
            } else {
              const mergedItem: any = {
                ...existingO,
                ...sanitizePublicOwner(co),
                username: linkedT?.ownerUsername || existingO.username || co.username,
                passwordSalt: linkedT?.passwordSalt || existingO.passwordSalt || '',
                passwordHash: linkedT?.passwordHash || existingO.passwordHash || '',
              };
              delete mergedItem.plainPassword;
              delete mergedItem.password;
              mergedOwnersMap.set(co.id, mergedItem);
            }
          }
          writeOwnersToDisk(Array.from(mergedOwnersMap.values()));
        } else {
          readOwnersFromDisk();
        }

        return sendJson(res, 200, {
          success: true,
          tenants: finalTenants.map((t) => sanitizeTenantForCaller(t, caller)),
          deletedTenantIds: Array.from(explicitlyDeletedTenantIds),
          count: finalTenants.length,
          message: 'تمت مزامنة جميع الجمعيات مع الخادم بنجاح.',
        }, req);
      }
      return sendJson(res, 400, { success: false, error: 'قائمة الجمعيات مطلوبة للمزامنة.' }, req);
    }

    // 3. PUT /api/tenants/:id -> Update tenant (Platform Admin or Own Tenant Admin; subscription fields protected)
    if (method === 'PUT' && pathname.startsWith('/api/tenants/') && pathname !== '/api/tenants/sync') {
      const id = decodeURIComponent(pathname.replace('/api/tenants/', '').split('?')[0]);
      const caller = requireTenantAdmin(req, res, id, {
        allowPlatformSubAdminPermission: 'associations_manage',
        section: 'settings',
        action: 'canEdit',
      });
      if (!caller) return true;

      const isPlatformAdmin =
        caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin';
      const isSubAdmin = caller.role === 'sub_admin';

      const body = await readBody(req);
      const tenants = await reconcileTenantsFromCloudFirestore(true);
      const index = tenants.findIndex((t) => t.id === id);

      if (index === -1) {
        return sendJson(res, 404, { success: false, error: 'الجمعية المطلوبة غير موجودة.' }, req);
      }

      const existingTenant = tenants[index];
      const nowIso = new Date().toISOString();

      const safeBody = sanitizePublicTenant(body);
      // Prevent association admins from self-activating unpaid subscriptions or altering billing/auth fields
      if (!isPlatformAdmin) {
        delete safeBody.status;
        delete safeBody.paymentVerified;
        delete safeBody.paymentVerifiedAt;
        delete safeBody.paymentVerifiedBy;
        delete safeBody.isTemplate;
        delete safeBody.tier;
        delete safeBody.monthlyFee;
        delete safeBody.subscriptionStartedAt;
        delete safeBody.subscriptionExpiresAt;
        delete safeBody.subscriptionStatusHistory;
        delete safeBody.ownerUid;
        delete safeBody.ownerId;
        delete safeBody.firebaseAuthEmail;
        delete safeBody.firebaseAuthUid;
        delete safeBody.firebaseAuthVersion;
        delete safeBody.isVisibleOnPublicPortal;
        delete safeBody.createdAt;
        delete safeBody.stats;
        delete safeBody.credentialsUpdatedAt;
        delete safeBody.hasCustomPassword;
      }
      if (isSubAdmin) {
        delete safeBody.ownerUsername;
        delete safeBody.ownerName;
        delete safeBody.ownerPhone;
      }

      const newPlainPassword = isSubAdmin ? '' : sanitizePasswordInput(body.plainPassword || body.password);
      const cleanIncomingUsername =
        !isSubAdmin && typeof body.ownerUsername === 'string' && body.ownerUsername.trim()
          ? body.ownerUsername.trim()
          : undefined;

      if (cleanIncomingUsername) {
        const ownersForCheck = readOwnersFromDisk();
        if (isOwnerUsernameTakenServer(cleanIncomingUsername, ownersForCheck, tenants, id)) {
          return sendJson(res, 409, {
            success: false,
            error: 'اسم المستخدم هذا مستخدم بالفعل لدى جمعية أخرى. يرجى اختيار اسم مستخدم مختلف.',
          }, req);
        }
      }

      let nextPasswordHash = existingTenant.passwordHash;
      let nextPasswordSalt = existingTenant.passwordSalt;
      let nextFirebaseAuthEmail = existingTenant.firebaseAuthEmail;
      let nextFirebaseAuthUid = existingTenant.firebaseAuthUid;
      let nextFirebaseAuthVersion = existingTenant.firebaseAuthVersion;
      let credentialsChanged = false;
      let putOverrideAuth: { idToken: string; uid: string; allowUnverifiedTenantOwner: true } | undefined;

      if (newPlainPassword) {
        if (newPlainPassword.length < 6) {
          return sendJson(res, 400, {
            success: false,
            error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل لتفعيلها في Firebase Authentication.',
          }, req);
        }
        const fbUpdate = await setOrUpdateTenantFirebasePassword({
          tenantId: id,
          newPassword: newPlainPassword,
          displayName: String(body.name || existingTenant.name || id),
          knownAuthEmail: existingTenant.firebaseAuthEmail,
          knownAuthVersion: Number(existingTenant.firebaseAuthVersion) || undefined,
        });
        if (!fbUpdate.success || !fbUpdate.passwordHash || !fbUpdate.passwordSalt) {
          return sendJson(res, fbUpdate.errorCode === 'WEAK_PASSWORD' ? 400 : 502, {
            success: false,
            error: fbUpdate.error || 'تعذر تحديث كلمة المرور في نظام المصادقة (Firebase Authentication).',
          }, req);
        }
        nextPasswordHash = fbUpdate.passwordHash;
        nextPasswordSalt = fbUpdate.passwordSalt;
        nextFirebaseAuthEmail = fbUpdate.firebaseAuthEmail;
        nextFirebaseAuthUid = fbUpdate.firebaseAuthUid;
        nextFirebaseAuthVersion = fbUpdate.firebaseAuthVersion;
        credentialsChanged = true;
        const putWriteToken = fbUpdate.previousIdToken || fbUpdate.idToken;
        const putWriteUid = fbUpdate.previousIdToken ? fbUpdate.previousUid : fbUpdate.firebaseAuthUid;
        if (putWriteToken && putWriteUid) {
          putOverrideAuth = {
            idToken: putWriteToken,
            uid: putWriteUid,
            allowUnverifiedTenantOwner: true,
          };
        }
      } else {
        putOverrideAuth = await getTenantFirebaseOverrideAuth(id).catch(() => undefined);
      }

      const updatedTenant: Record<string, any> = sanitizeTenantMedia({
        ...existingTenant,
        ...safeBody,
        id: existingTenant.id,
        ...(cleanIncomingUsername ? { ownerUsername: cleanIncomingUsername } : {}),
        ...(nextPasswordHash ? { passwordHash: nextPasswordHash, passwordSalt: nextPasswordSalt, hasCustomPassword: true } : {}),
        ...(nextFirebaseAuthEmail ? { firebaseAuthEmail: nextFirebaseAuthEmail } : {}),
        ...(nextFirebaseAuthUid ? { firebaseAuthUid: nextFirebaseAuthUid } : {}),
        ...(nextFirebaseAuthVersion ? { firebaseAuthVersion: nextFirebaseAuthVersion } : {}),
        ...(credentialsChanged || cleanIncomingUsername ? { credentialsUpdatedAt: nowIso } : {}),
        updatedAt: nowIso,
      });
      delete updatedTenant.plainPassword;
      delete updatedTenant.password;

      tenants[index] = updatedTenant;
      writeTenantsToDisk(tenants, false);
      await saveDocToFirebaseServer(
        'tenants',
        id,
        {
          ...updatedTenant,
          _updatedAt: nowIso,
        },
        putOverrideAuth
      ).catch(() => {});

      if (updatedTenant.legalDocument?.fileUrl && typeof updatedTenant.legalDocument.fileUrl === 'string') {
        await ensureLocalImagePersistedToCloudFirestore(updatedTenant.legalDocument.fileUrl, {
          tenantId: id,
          category: 'legal_documents',
          originalName: updatedTenant.legalDocument.fileName,
          mimeType: updatedTenant.legalDocument.fileType,
          uploadedBy: updatedTenant.ownerName,
          overrideAuth: putOverrideAuth,
        }).catch(() => false);
      }

      if (
        !isSubAdmin &&
        (body.ownerName !== undefined ||
          body.ownerPhone !== undefined ||
          cleanIncomingUsername !== undefined ||
          credentialsChanged)
      ) {
        try {
          const owners = readOwnersFromDisk();
          const ownerIdx = owners.findIndex(
            (o) => o.tenantId === id || (updatedTenant.ownerId && o.id === updatedTenant.ownerId)
          );
          if (ownerIdx !== -1) {
            if (body.ownerName) owners[ownerIdx].fullName = body.ownerName.trim();
            if (body.ownerPhone) owners[ownerIdx].phone = body.ownerPhone.trim();
            if (cleanIncomingUsername) owners[ownerIdx].username = cleanIncomingUsername;
            if (credentialsChanged && nextPasswordHash) {
              owners[ownerIdx].passwordSalt = nextPasswordSalt;
              owners[ownerIdx].passwordHash = nextPasswordHash;
              owners[ownerIdx].hasCustomPassword = true;
              owners[ownerIdx].credentialsUpdatedAt = nowIso;
              delete owners[ownerIdx].plainPassword;
            }
            owners[ownerIdx].updatedAt = nowIso;
            writeOwnersToDisk(owners);
          }
        } catch (ownerSyncErr) {
          console.warn('[tenantsApiHandler] Could not sync owner details:', ownerSyncErr);
        }
      }

      try {
        const settingsDb = loadSettingsDatabase(id);
        const targetCountry = body.country !== undefined ? body.country : (settingsDb.settings?.country || updatedTenant.country || 'المغرب');
        const nextAutoCurr = body.isAutoCurrency !== undefined
          ? Boolean(body.isAutoCurrency)
          : settingsDb.settings?.isAutoCurrency;
        const nextAutoLang = body.isAutoLanguage !== undefined
          ? Boolean(body.isAutoLanguage)
          : settingsDb.settings?.isAutoLanguage;
        const resolvedCurrDef =
          body.currency && nextAutoCurr !== true
            ? getCurrencyByCode(body.currency)
            : nextAutoCurr === true || (body.country !== undefined && nextAutoCurr !== false)
              ? getCurrencyForCountry(targetCountry)
              : resolveAssociationCurrency(settingsDb.settings, updatedTenant);
        const resolvedLangVal =
          isSupportedLanguage(body.defaultLanguage) && nextAutoLang !== true
            ? body.defaultLanguage
            : nextAutoLang === true || (body.country !== undefined && nextAutoLang !== false)
              ? getDefaultLanguageForCountry(targetCountry)
              : (settingsDb.settings?.defaultLanguage || getDefaultLanguageForCountry(targetCountry));
        const nextSettings = {
          ...settingsDb.settings,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.nameFr !== undefined ? { nameFr: body.nameFr } : {}),
          ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
          ...(body.country !== undefined ? { country: body.country } : {}),
          ...(body.city !== undefined ? { city: body.city } : {}),
          currency: resolvedCurrDef.shortAr,
          currencyFr: resolvedCurrDef.shortFr,
          currencyEn: resolvedCurrDef.code,
          currencyCode: resolvedCurrDef.code,
          defaultLanguage: resolvedLangVal,
          ...(nextAutoLang !== undefined ? { isAutoLanguage: nextAutoLang } : {}),
          ...(nextAutoCurr !== undefined ? { isAutoCurrency: nextAutoCurr } : {}),
          ...(updatedTenant.logoUrl !== undefined && updatedTenant.logoUrl ? { logoUrl: updatedTenant.logoUrl } : {}),
          ...(updatedTenant.bannerImageUrl !== undefined && updatedTenant.bannerImageUrl ? { bannerImageUrl: updatedTenant.bannerImageUrl } : {}),
          ...(body.tagline !== undefined ? { tagline: body.tagline } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.address !== undefined ? { address: body.address } : {}),
          ...(body.city !== undefined || body.country !== undefined ? {
            address: body.address || (body.city && body.country ? `${body.city}، ${body.country}` : settingsDb.settings?.address)
          } : {}),
          ...(body.ownerPhone !== undefined && body.ownerPhone && !isSubAdmin ? { phone: body.ownerPhone } : {}),
          ...(body.phone !== undefined ? { phone: body.phone } : {}),
          ...(body.whatsapp !== undefined ? { whatsapp: body.whatsapp } : {}),
          ...(body.email !== undefined ? { email: body.email } : {}),
          ...(body.rib !== undefined && String(body.rib).trim() ? { ribBank: String(body.rib).trim() } : {}),
          ...(body.ribBank !== undefined && String(body.ribBank).trim() ? { ribBank: String(body.ribBank).trim() } : {}),
          ...(body.iban !== undefined ? { ibanBank: String(body.iban ?? '').trim() } : {}),
          ...(body.ibanBank !== undefined ? { ibanBank: String(body.ibanBank ?? '').trim() } : {}),
          ...(body.bankName !== undefined && String(body.bankName).trim() ? { bankName: String(body.bankName).trim() } : {}),
          ...(body.licenseNumber !== undefined ? { licenseNumber: body.licenseNumber } : {}),
          ...(body.enablePublicDonations !== undefined ? { enablePublicDonations: Boolean(body.enablePublicDonations) } : {}),
          ...(body.associationDomains !== undefined ? { associationDomains: normalizeAssociationDomains(body.associationDomains) } : {}),
          ...(cleanIncomingUsername ? { adminUsername: cleanIncomingUsername } : {}),
        };
        saveSettingsDatabase(
          {
            settings: nextSettings,
            lastUpdated: nowIso,
          },
          id,
          false
        );
        await saveDocToFirebaseServer(
          'settings',
          id,
          {
            ...nextSettings,
            tenantId: id,
            lastUpdated: nowIso,
            _updatedAt: nowIso,
          },
          putOverrideAuth
        ).catch(() => {});
      } catch (settingsSyncErr) {
        console.warn('[tenantsApiHandler] Could not sync tenant settings:', settingsSyncErr);
      }

      const refreshedToken =
        caller.role === 'admin' && (credentialsChanged || cleanIncomingUsername)
          ? signAuthSessionToken({
              role: 'admin',
              tenantId: updatedTenant.id,
              subjectId: caller.subjectId,
              loginOrigin: 'association_admin',
            })
          : undefined;

      return sendJson(res, 200, {
        success: true,
        tenant: sanitizeTenantForCaller(updatedTenant, caller),
        ...(refreshedToken ? { authToken: refreshedToken } : {}),
        message: 'تم تحديث بيانات الجمعية وحفظها بشكل دائم في قاعدة البيانات الرئيسية.',
      }, req);
    }

    // 4. POST /api/tenants/:id/toggle-status -> Activate or Disable tenant (Platform Admin Only)
    if (method === 'POST' && pathname.includes('/toggle-status')) {
      const caller = requirePlatformAdmin(req, res, [
        'associations_manage',
        'associations_toggle_status',
        'subscriptions_renewals_manage',
      ]);
      if (!caller) return true;

      const id = decodeURIComponent(pathname.replace('/api/tenants/', '').replace('/toggle-status', '').split('?')[0]);
      const body = await readBody(req).catch(() => ({}));
      const tenants = readTenantsFromDisk();
      const index = tenants.findIndex((t) => t.id === id);

      if (index === -1) {
        return sendJson(res, 404, { success: false, error: 'الجمعية المطلوبة غير موجودة.' }, req);
      }

      const now = new Date().toISOString();
      const currentStatus = tenants[index].status;
      const VALID_TENANT_STATUSES = new Set([
        'active',
        'inactive',
        'suspended',
        'pending_subscription',
        'pending_activation',
      ]);
      const requestedStatus = body?.status !== undefined ? String(body.status).trim() : undefined;
      if (requestedStatus !== undefined && !VALID_TENANT_STATUSES.has(requestedStatus)) {
        return sendJson(res, 400, { success: false, error: 'قيمة حالة الجمعية غير صالحة.' }, req);
      }
      const nextStatus = requestedStatus || (currentStatus === 'active' ? 'inactive' : 'active');
      tenants[index].status = nextStatus;
      if (nextStatus === 'active') {
        tenants[index].paymentVerified = true;
        tenants[index].paymentVerifiedAt = tenants[index].paymentVerifiedAt || now;
      }
      tenants[index].updatedAt = now;
      writeTenantsToDisk(tenants, false);
      await saveDocToFirebaseServer('tenants', tenants[index].id, {
        ...tenants[index],
        _updatedAt: now,
      }).catch(() => {});

      if (nextStatus === 'active') {
        try {
          const { reconcilePaymentsFromCloudFirestore, writePaymentsToDisk } = await import('./platformPaymentsApiHandler');
          const allPayments = await reconcilePaymentsFromCloudFirestore(true);
          let payChanged = false;
          const updatedPayments = allPayments.map((p: any) => {
            if (p && p.tenantId === id && (!p.type || p.type === 'activation') && (p.status === 'pending' || p.status === 'verified')) {
              payChanged = true;
              return {
                ...p,
                status: 'confirmed',
                paymentVerified: true,
                reviewedAt: now,
                reviewedBy: caller.displayName || 'الإدارة العامة',
                _updatedAt: now,
              };
            }
            return p;
          });
          if (payChanged) {
            writePaymentsToDisk(updatedPayments, true);
          }
        } catch {}
      }

      return sendJson(res, 200, {
        success: true,
        tenant: sanitizeTenantForCaller(tenants[index], caller),
        newStatus: tenants[index].status,
        message: tenants[index].status === 'active' ? 'تم تفعيل منصة الجمعية بنجاح.' : 'تم تعطيل منصة الجمعية بنجاح.',
      }, req);
    }

    // 5. DELETE /api/tenants/:id -> Delete tenant permanently across Firestore, Storage, disk & mirrors (Master Super Admin Only)
    if (method === 'DELETE' && pathname.startsWith('/api/tenants/')) {
      const caller = requireMasterSuperAdmin(req, res);
      if (!caller) return true;

      const id = decodeURIComponent(pathname.replace('/api/tenants/', '').split('?')[0]).trim();

      if (!id || id === 'tenant_nour' || id === 'portal' || id === 'default' || id === 'master') {
        return sendJson(res, 403, {
          success: false,
          error: 'لا يمكن حذف القالب الأساسي للمنصة (جمعية النور للتنمية والتضامن).',
        }, req);
      }

      const cleanId = id.replace(/[^a-zA-Z0-9_\-]/g, '').trim();
      if (!cleanId || cleanId === 'tenant_nour') {
        return sendJson(res, 400, {
          success: false,
          error: 'معرف الجمعية غير صالح.',
        }, req);
      }

      // 1. Collect all known media URLs from local tenant record & isolated local JSON files BEFORE deleting them
      const knownMediaUrls = new Set<string>();
      const collectMediaDeep = (val: any, depth = 0) => {
        if (!val || depth > 5) return;
        if (typeof val === 'string') {
          const s = val.trim();
          if (
            s.startsWith('/api/images/') ||
            s.startsWith('/api/videos/') ||
            s.startsWith('/api/thumbnails/') ||
            s.includes('firebasestorage.googleapis.com/') ||
            s.startsWith(`tenants/${cleanId}/`)
          ) {
            knownMediaUrls.add(s);
          }
          return;
        }
        if (Array.isArray(val)) {
          for (const item of val) collectMediaDeep(item, depth + 1);
          return;
        }
        if (typeof val === 'object') {
          for (const v of Object.values(val)) collectMediaDeep(v, depth + 1);
        }
      };

      const tenantsBeforeDelete = readTenantsFromDisk();
      const targetTenantObj = tenantsBeforeDelete.find((t) => t && t.id === id);
      if (targetTenantObj) {
        collectMediaDeep(targetTenantObj);
      }

      const isolatedFiles = [
        `tenant_records_database_${cleanId}.json`,
        `settings_database_${cleanId}.json`,
        `activities_database_${cleanId}.json`,
        `campaigns_database_${cleanId}.json`,
        `polls_database_${cleanId}.json`,
        `ui_elements_database_${cleanId}.json`,
        `card_settings_database_${cleanId}.json`,
        `visibility_database_${cleanId}.json`,
      ];
      for (const fileName of isolatedFiles) {
        const targetPath = resolveContainedPath(DATA_DIR, fileName);
        if (targetPath && fs.existsSync(targetPath)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
            collectMediaDeep(parsed);
          } catch {}
        }
      }

      // 2. Record permanent tombstone locally + mirrors + Cloud Firestore `settings/deleted_tenants_registry` FIRST
      const registryUpdated = await addDeletedTenantIdOnServer(id);

      // 3. Cascading permanent deletion in Cloud Firestore (all tenant collections + media_files + storage_chunks + tenants/{id})
      //    and Firebase Storage + server disk/mirror media files strictly scoped to `cleanId`
      const cloudCascade = await deleteTenantAllCloudDataFromFirebaseServer(
        id,
        Array.from(knownMediaUrls)
      );

      // 4. Remove tenant from local databases & persistent mirrors
      const filtered = tenantsBeforeDelete.filter((t) => t && t.id !== id);
      writeTenantsToDisk(filtered, false);

      const owners = readOwnersFromDisk();
      const filteredOwners = owners.filter((o) => o && o.tenantId !== id);
      writeOwnersToDisk(filteredOwners);

      // Remove tenant's encrypted auth vault entry so it cannot authenticate or sync again
      deleteTenantVaultCredential(id);

      // Remove tenant's payments from local payments mirror
      try {
        const { reconcilePaymentsFromCloudFirestore, writePaymentsToDisk } = await import('./platformPaymentsApiHandler');
        const allPayments = await reconcilePaymentsFromCloudFirestore(false);
        const remainingPayments = allPayments.filter((p: any) => p && p.tenantId !== id);
        if (remainingPayments.length !== allPayments.length) {
          writePaymentsToDisk(remainingPayments, false);
        }
      } catch {}

      if (fs.existsSync(SUBADMINS_FILE)) {
        try {
          const subData = JSON.parse(fs.readFileSync(SUBADMINS_FILE, 'utf-8'));
          if (subData && Array.isArray(subData.subAdmins)) {
            const nextSubs = subData.subAdmins.filter((s: any) => s && s.tenantId !== id);
            if (nextSubs.length !== subData.subAdmins.length) {
              fs.writeFileSync(
                SUBADMINS_FILE,
                JSON.stringify({ ...subData, subAdmins: nextSubs, lastUpdated: new Date().toISOString() }, null, 2),
                'utf-8'
              );
            }
          }
        } catch {}
      }

      // 5. Delete isolated tenant JSON files from BOTH primary DATA_DIR AND all persistent mirror directories
      const mirrorDirs = getPersistentMirrorDirs();
      for (const fileName of isolatedFiles) {
        const targetPath = resolveContainedPath(DATA_DIR, fileName);
        try {
          if (targetPath && fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
          }
        } catch {}
        for (const baseDir of mirrorDirs) {
          for (const mirrorCandidate of [
            path.join(baseDir, fileName),
            path.join(baseDir, 'vault_data', fileName),
            path.join(baseDir, 'data', fileName),
          ]) {
            try {
              if (fs.existsSync(mirrorCandidate)) {
                fs.unlinkSync(mirrorCandidate);
              }
            } catch {}
          }
        }
      }

      // Force immediate fresh cloud check on next request
      tenantsCloudReconcileLastTs = 0;

      return sendJson(res, 200, {
        success: true,
        deletedId: id,
        cloudDeleted: cloudCascade.tenantDocDeleted,
        registryUpdated,
        deletedDocsCount: cloudCascade.deletedDocsCount,
        deletedStoragePaths: cloudCascade.deletedStoragePaths,
        allStoragePathsFound: cloudCascade.allStoragePathsFound,
        deletedMediaFiles: cloudCascade.deletedMediaFiles,
        tenants: filtered.map((t) => sanitizeTenantForCaller(t, caller)),
        deletedTenantIds: Array.from(explicitlyDeletedTenantIds),
        message: 'تم حذف منصة الجمعية وجميع بياناتها وملفاتها نهائياً من قاعدة البيانات السحابية بنجاح.',
      }, req);
    }

    return sendJson(res, 404, { success: false, error: 'Endpoint not found' }, req);
  } catch (err: any) {
    console.error('[tenantsApiHandler error]', err);
    return sendJson(res, 500, {
      success: false,
      error: 'حدث خطأ في خادم إدارة الجمعيات.',
    }, req);
  }
}
