import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { AssociationSettings } from '../types';
import { initialSettings } from '../initialData';
import {
  DATA_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadBase64ToDisk,
  offloadEmbeddedMediaDeep,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  listCollectionFromFirebaseServer,
  awaitPendingOffloadBackups,
  hasTenantCloudWriteCapability,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
} from './firebaseServerStorage';
import {
  normalizeLoginUsername,
  sanitizePasswordInput,
  validateSettingsAdminUsername,
  hashPasswordScrypt,
} from './authCrypto';
import { normalizeAssociationDomains } from '../utils/associationDomains';
import { getCurrencyForCountry, resolveAssociationCurrency } from '../utils/currencyEngine';
import { getDefaultLanguageForCountry, isSupportedLanguage } from '../utils/languageEngine';
import {
  sendSecureJson,
  resolveVerifiedCaller,
  requireTenantAdmin,
  enforceRateLimit,
} from './securityMiddleware';
import { signAuthSessionToken } from './authCrypto';
import {
  setOrUpdateTenantFirebasePassword,
  verifyTenantPasswordWithFirebaseAuth,
  getTenantVaultCredential,
  getTenantFirebaseOverrideAuth,
} from './firebaseAuthCredentials';
import {
  singleflight,
  shouldAllowForceReconcile,
  bumpTenantProjectionVersion,
  sendCachedPublicJson,
} from './concurrencyEngine';

const settingsCloudReconcileCache = new Map<string, number>();
const SETTINGS_RECONCILE_TTL_MS = 5 * 60_000;
const COLD_SEED_EPOCH = '1970-01-01T00:00:00.000Z';

export interface SettingsDatabase {
  settings: AssociationSettings;
  lastUpdated: string;
}

const TENANTS_DB_FILE = path.join(DATA_DIR, 'tenants_database.json');
const OWNERS_DB_FILE = path.join(DATA_DIR, 'owners_database.json');

function normalizeUsernameKey(raw?: string | null): string {
  return normalizeLoginUsername(raw);
}

function getTenantSettingsFile(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'settings_database.json');
  }
  return path.join(DATA_DIR, `settings_database_${clean}.json`);
}

function getTenantRecordFromDisk(tenantId: string): any | null {
  try {
    if (fs.existsSync(TENANTS_DB_FILE)) {
      const parsed = readJsonFileSync<any[]>(TENANTS_DB_FILE, () => []);
      if (Array.isArray(parsed)) {
        return parsed.find((t) => t && t.id === tenantId) || null;
      }
    }
  } catch {}
  return null;
}

function getOwnerUsernameFromDisk(tenantId: string, tenantRecord?: any): string {
  const fromTenant = String(tenantRecord?.ownerUsername || '').trim();
  if (fromTenant) return fromTenant;
  try {
    if (fs.existsSync(OWNERS_DB_FILE)) {
      const owners = readJsonFileSync<any[]>(OWNERS_DB_FILE, () => []);
      if (Array.isArray(owners)) {
        const matched = owners.find(
          (o) =>
            o &&
            (o.tenantId === tenantId ||
              (tenantRecord?.ownerId && o.id === tenantRecord.ownerId))
        );
        if (matched?.username && String(matched.username).trim()) {
          return String(matched.username).trim();
        }
      }
    }
  } catch {}
  if (tenantId === 'tenant_nour') return 'nour2024';
  if (tenantId === 'tenant_amal') return 'amal2024';
  if (tenantId === 'tenant_atlas_khenifra') return 'atlas2024';
  if (tenantId === 'tenant_al_istithmar') return 'istithmar24';
  return '';
}

function syncOwnerCredentialsOnDisk(
  tenantId: string,
  updates: {
    username?: string;
    passwordHash?: string;
    passwordSalt?: string;
    fullName?: string;
    phone?: string;
  },
  nowIso: string,
  credentialsChanged: boolean = false
): void {
  const cleanUsername = typeof updates.username === 'string' ? updates.username.trim() : '';
  const hasPasswordUpdate = Boolean(updates.passwordHash && updates.passwordSalt);
  if (!cleanUsername && !hasPasswordUpdate) return;
  const shouldBumpRevocationTimestamp = Boolean(credentialsChanged || hasPasswordUpdate);
  try {
    const owners = fs.existsSync(OWNERS_DB_FILE)
      ? readJsonFileSync<any[]>(OWNERS_DB_FILE, () => [])
      : [];
    const safeOwners = Array.isArray(owners) ? owners : [];
    const tenantRec = getTenantRecordFromDisk(tenantId);
    const ownerIdx = safeOwners.findIndex(
      (o) =>
        o &&
        (o.tenantId === tenantId ||
          (tenantRec?.ownerId && o.id === tenantRec.ownerId))
    );
    if (ownerIdx >= 0) {
      const updatedOwner: Record<string, any> = {
        ...safeOwners[ownerIdx],
        ...(cleanUsername ? { username: cleanUsername } : {}),
        ...(hasPasswordUpdate
          ? {
              passwordHash: updates.passwordHash,
              passwordSalt: updates.passwordSalt,
              hasCustomPassword: true,
              recoveredAccount: false,
            }
          : {}),
        ...(shouldBumpRevocationTimestamp ? { credentialsUpdatedAt: nowIso } : {}),
        updatedAt: nowIso,
      };
      delete updatedOwner.plainPassword;
      safeOwners[ownerIdx] = updatedOwner;
      writeJsonFileAtomicSync(OWNERS_DB_FILE, safeOwners, 'owner');
    } else if (tenantRec || cleanUsername || hasPasswordUpdate) {
      const newOwner: Record<string, any> = {
        id: tenantRec?.ownerId || `owner_${tenantId}`,
        ...(cleanUsername ? { username: cleanUsername } : {}),
        fullName: updates.fullName || tenantRec?.ownerName || 'مدير الجمعية',
        phone: updates.phone || tenantRec?.ownerPhone || '',
        passwordHash: updates.passwordHash || tenantRec?.passwordHash || '',
        passwordSalt: updates.passwordSalt || tenantRec?.passwordSalt || '',
        hasCustomPassword: Boolean(hasPasswordUpdate || tenantRec?.passwordHash || cleanUsername),
        tenantId,
        status: 'active',
        ...(shouldBumpRevocationTimestamp ? { credentialsUpdatedAt: nowIso } : {}),
        createdAt: tenantRec?.createdAt || nowIso,
        updatedAt: nowIso,
      };
      safeOwners.unshift(newOwner);
      writeJsonFileAtomicSync(OWNERS_DB_FILE, safeOwners, 'owner');
    }
  } catch (err) {
    console.warn('[SettingsDB] Could not sync owner credentials on disk:', err);
  }
}

function sanitizePublicSettingsResponse(settings: AssociationSettings, hasHashedCredential: boolean): AssociationSettings {
  if (!settings) return settings;
  if (hasHashedCredential) {
    return {
      ...settings,
      adminPin: '',
    };
  }
  return settings;
}

function buildDefaultTenantSettings(tenantId: string, tenantRecord?: any): AssociationSettings {
  const resolvedOwnerUsername = getOwnerUsernameFromDisk(tenantId, tenantRecord);
  if (tenantId === 'tenant_nour') {
    return {
      ...initialSettings,
      defaultLanguage: 'ar',
      isAutoLanguage: true,
      isAutoCurrency: true,
      adminUsername: resolvedOwnerUsername || initialSettings.adminUsername || 'nour2024',
    };
  }
  const assocName =
    tenantRecord?.name && tenantRecord.name !== 'جمعية الشايف'
      ? tenantRecord.name
      : 'منصة الجمعية';
  const assocNameFr =
    tenantRecord?.nameFr && !tenantRecord.nameFr.includes('Chayef')
      ? tenantRecord.nameFr
      : `Association ${assocName}`;
  const assocNameEn =
    tenantRecord?.nameEn && !tenantRecord.nameEn.includes('Chayef')
      ? tenantRecord.nameEn
      : assocNameFr;
  const city = tenantRecord?.city || 'المغرب';
  const countryName = tenantRecord?.country || 'المغرب';
  const autoCurrency = getCurrencyForCountry(countryName);
  const autoLanguage = isSupportedLanguage(tenantRecord?.defaultLanguage)
    ? tenantRecord.defaultLanguage
    : getDefaultLanguageForCountry(countryName);

  return {
    ...initialSettings,
    name: assocName,
    nameFr: assocNameFr,
    nameEn: assocNameEn,
    country: countryName,
    city,
    currency: autoCurrency.shortAr,
    currencyFr: autoCurrency.shortFr,
    currencyEn: autoCurrency.code,
    currencyCode: autoCurrency.code,
    defaultLanguage: autoLanguage,
    isAutoLanguage: tenantRecord?.isAutoLanguage ?? true,
    isAutoCurrency: tenantRecord?.isAutoCurrency ?? true,
    tagline:
      tenantRecord?.tagline ||
      `الشفافية والتكافل والتنمية المجتمعية المستدامة - ${city}`,
    taglineFr: `Transparence, Solidarité et Développement Durable - ${city}`,
    taglineEn: `Transparency, Solidarity and Sustainable Community Development - ${city}`,
    description: `جمعية تنموية واجتماعية غير ربحية تهدف إلى خدمة الصالح العام وتنمية المبادرات التضامنية بمدينة ${city}.`,
    descriptionFr: `Association à but non lucratif œuvrant pour l'intérêt général et le développement solidaire à ${city}.`,
    descriptionEn: `Non-profit association dedicated to public benefit and community solidarity in ${city}.`,
    address: `${city} - ${countryName}`,
    addressFr: `${city} - ${countryName}`,
    addressEn: `${city} - ${countryName}`,
    phone: tenantRecord?.phone || tenantRecord?.ownerPhone || initialSettings.phone,
    whatsapp: tenantRecord?.whatsapp || tenantRecord?.ownerPhone || initialSettings.whatsapp || '0661000001',
    logoUrl: tenantRecord?.logoUrl || initialSettings.logoUrl,
    bannerImageUrl: tenantRecord?.bannerImageUrl || initialSettings.bannerImageUrl,
    heroTitle: `معًا لخدمة وتنمية المجتمع مع ${assocName}`,
    heroTitleFr: `Ensemble pour le développement solidaire avec ${assocNameFr}`,
    heroTitleEn: `Together for community development with ${assocNameEn}`,
    heroSubtitle: `منصة رقمية شفافة تتيح لكل منخرط ومتبرع الاطلاع اللحظي على المداخيل، المصاريف، والأنشطة الميدانية الخاصة بـ ${assocName}.`,
    heroBadgeText: '',
    heroBadgeTextFr: '',
    heroBadgeTextEn: '',
    aboutText: `تأسست ${assocName} لتكون نموذجًا للعمل الجمعوي المؤسساتي القائم على الشفافية المالية الكاملة وتوثيق الأنشطة الميدانية.`,
    ribBank:
      (tenantRecord?.ribBank && String(tenantRecord.ribBank).trim()) ||
      (tenantRecord?.rib && String(tenantRecord.rib).trim()) ||
      initialSettings.ribBank,
    ibanBank:
      (tenantRecord?.ibanBank && String(tenantRecord.ibanBank).trim()) ||
      (tenantRecord?.iban && String(tenantRecord.iban).trim()) ||
      initialSettings.ibanBank ||
      '',
    bankName:
      (tenantRecord?.bankName && String(tenantRecord.bankName).trim()) ||
      initialSettings.bankName,
    enablePublicDonations:
      tenantRecord?.enablePublicDonations !== undefined
        ? tenantRecord.enablePublicDonations
        : true,
    adminPin: tenantRecord?.passwordHash ? '' : initialSettings.adminPin,
    adminUsername: resolvedOwnerUsername,
    associationDomains: normalizeAssociationDomains(tenantRecord?.associationDomains),
  } as unknown as AssociationSettings;
}

function ensureBankDefaults(
  settings: AssociationSettings,
  fallbackSource?: Partial<AssociationSettings> | null,
  tenantRecord?: any
): AssociationSettings {
  const ribBank =
    (settings?.ribBank && String(settings.ribBank).trim()) ||
    (fallbackSource?.ribBank && String(fallbackSource.ribBank).trim()) ||
    (tenantRecord?.ribBank && String(tenantRecord.ribBank).trim()) ||
    (tenantRecord?.rib && String(tenantRecord.rib).trim()) ||
    initialSettings.ribBank;
  const ibanBank =
    settings?.ibanBank !== undefined
      ? String(settings.ibanBank ?? '').trim()
      : (settings as any)?.iban !== undefined
        ? String((settings as any).iban ?? '').trim()
        : (fallbackSource?.ibanBank !== undefined
            ? String(fallbackSource.ibanBank ?? '').trim()
            : (tenantRecord?.ibanBank && String(tenantRecord.ibanBank).trim()) ||
              (tenantRecord?.iban && String(tenantRecord.iban).trim()) ||
              initialSettings.ibanBank ||
              '');
  const bankName =
    (settings?.bankName && String(settings.bankName).trim()) ||
    (fallbackSource?.bankName && String(fallbackSource.bankName).trim()) ||
    (tenantRecord?.bankName && String(tenantRecord.bankName).trim()) ||
    initialSettings.bankName;
  const effectiveCountry = settings?.country || tenantRecord?.country || fallbackSource?.country || 'المغرب';
  const countryAutoCurr = getCurrencyForCountry(effectiveCountry);
  const countryAutoLang = getDefaultLanguageForCountry(effectiveCountry);
  const rawIsAutoCurr = settings?.isAutoCurrency ?? tenantRecord?.isAutoCurrency ?? fallbackSource?.isAutoCurrency;
  const resolvedCurr =
    rawIsAutoCurr === true
      ? countryAutoCurr
      : resolveAssociationCurrency(
          {
            ...settings,
            country: effectiveCountry,
          },
          tenantRecord || effectiveCountry
        );
  const isAutoCurrency =
    rawIsAutoCurr !== undefined ? rawIsAutoCurr : resolvedCurr.code === countryAutoCurr.code;

  const rawIsAutoLang = settings?.isAutoLanguage ?? tenantRecord?.isAutoLanguage ?? fallbackSource?.isAutoLanguage;
  const candidateLang = isSupportedLanguage(settings?.defaultLanguage)
    ? settings.defaultLanguage
    : isSupportedLanguage(tenantRecord?.defaultLanguage)
      ? tenantRecord.defaultLanguage
      : isSupportedLanguage(fallbackSource?.defaultLanguage)
        ? fallbackSource.defaultLanguage
        : undefined;
  let resolvedDefaultLanguage = countryAutoLang;
  if (rawIsAutoLang === false && candidateLang) {
    resolvedDefaultLanguage = candidateLang;
  } else if (rawIsAutoLang === true) {
    resolvedDefaultLanguage = countryAutoLang;
  } else if (candidateLang && !(candidateLang === 'ar' && countryAutoLang !== 'ar')) {
    resolvedDefaultLanguage = candidateLang;
  }
  const isAutoLanguage =
    rawIsAutoLang !== undefined ? rawIsAutoLang : resolvedDefaultLanguage === countryAutoLang;

  return {
    ...settings,
    country: effectiveCountry,
    city: settings?.city || tenantRecord?.city || fallbackSource?.city,
    currency: resolvedCurr.shortAr,
    currencyFr: resolvedCurr.shortFr,
    currencyEn: resolvedCurr.code,
    currencyCode: resolvedCurr.code,
    defaultLanguage: resolvedDefaultLanguage,
    isAutoLanguage,
    isAutoCurrency,
    ribBank,
    ibanBank,
    bankName,
    ...(settings?.enablePublicDonations !== undefined
      ? { enablePublicDonations: Boolean(settings.enablePublicDonations) }
      : tenantRecord?.enablePublicDonations !== undefined
        ? { enablePublicDonations: Boolean(tenantRecord.enablePublicDonations) }
        : fallbackSource?.enablePublicDonations !== undefined
          ? { enablePublicDonations: Boolean(fallbackSource.enablePublicDonations) }
          : {}),
    associationDomains: normalizeAssociationDomains(
      settings?.associationDomains ?? fallbackSource?.associationDomains ?? tenantRecord?.associationDomains
    ),
  };
}

function sanitizeSettingsMedia(settings: AssociationSettings): AssociationSettings {
  if (!settings || typeof settings !== 'object') return settings;
  const clone: AssociationSettings = offloadEmbeddedMediaDeep({ ...settings }, 'branding');
  delete (clone as Record<string, any>).showAdminLoginButton;
  delete (clone as Record<string, any>).enableTripleClickLogoLogin;
  if (typeof clone.logoUrl === 'string' && clone.logoUrl.startsWith('data:')) {
    clone.logoUrl = offloadBase64ToDisk(clone.logoUrl, 'branding_logo');
  }
  if (typeof clone.bannerImageUrl === 'string' && clone.bannerImageUrl.startsWith('data:')) {
    clone.bannerImageUrl = offloadBase64ToDisk(clone.bannerImageUrl, 'branding_banner');
  }
  return clone;
}

export function loadSettingsDatabase(tenantId?: string | null): SettingsDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantSettingsFile(cleanTenant);
  const tenantRecord = getTenantRecordFromDisk(cleanTenant);
  const baseDefaults = buildDefaultTenantSettings(cleanTenant, tenantRecord);
  const authoritativeDiskUsername = getOwnerUsernameFromDisk(cleanTenant, tenantRecord);

  if (fs.existsSync(dbFile)) {
    const parsed = readJsonFileSync<any>(dbFile, () => null);
    if (parsed && parsed.settings && typeof parsed.settings === 'object') {
      const merged: AssociationSettings = ensureBankDefaults(
        sanitizeSettingsMedia({
          ...baseDefaults,
          ...parsed.settings,
          adminUsername:
            (typeof parsed.settings.adminUsername === 'string' && parsed.settings.adminUsername.trim()) ||
            authoritativeDiskUsername ||
            baseDefaults.adminUsername ||
            '',
        }),
        baseDefaults,
        tenantRecord
      );

      if (
        cleanTenant !== 'tenant_nour' &&
        (merged.name === 'جمعية الشايف' || merged.name === 'جمعية النور للتنمية والتضامن') &&
        tenantRecord?.name &&
        tenantRecord.name !== 'جمعية الشايف'
      ) {
        merged.name = tenantRecord.name;
        merged.nameFr = tenantRecord.nameFr || `Association ${tenantRecord.name}`;
        merged.nameEn = tenantRecord.nameEn || merged.nameFr;
      }

      return {
        settings: merged,
        lastUpdated: parsed.lastUpdated || COLD_SEED_EPOCH,
      };
    }
  }

  // Cold start / missing disk file: never overwrite Cloud Firestore with defaults!
  const defaultDb: SettingsDatabase = {
    settings: baseDefaults,
    lastUpdated: COLD_SEED_EPOCH,
  };

  if (cleanTenant === 'tenant_nour' || tenantRecord) {
    saveSettingsDatabase(defaultDb, cleanTenant, false);
  }
  return defaultDb;
}

export function saveSettingsDatabase(
  db: SettingsDatabase,
  tenantId?: string | null,
  syncFirestore = true
): void {
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantSettingsFile(cleanTenant);
  const tenantRecord = cleanTenant !== 'tenant_nour' ? getTenantRecordFromDisk(cleanTenant) : null;
  const sanitizedSettings = ensureBankDefaults(sanitizeSettingsMedia(db.settings), null, tenantRecord);
  const nowIso = db.lastUpdated || new Date().toISOString();

  const cleanDb: SettingsDatabase = {
    settings: sanitizedSettings,
    lastUpdated: nowIso,
  };

  writeJsonFileAtomicSync(dbFile, cleanDb, 'branding');
  bumpTenantProjectionVersion(cleanTenant);
  if (nowIso !== COLD_SEED_EPOCH) {
    settingsCloudReconcileCache.set(cleanTenant, Date.now());
  }

  // Mirror association settings permanently to Cloud Firestore (`settings/{cleanTenant}`)
  if (syncFirestore) {
    saveDocToFirebaseServer('settings', cleanTenant, {
      ...sanitizedSettings,
      tenantId: cleanTenant,
      lastUpdated: nowIso,
      _updatedAt: nowIso,
    }).catch(() => {});
  }

  // Synchronize association branding, identity, bank info, whatsapp & adminUsername back into tenants_database.json, owners_database.json & Firestore `tenants/{cleanTenant}`
  try {
    const cleanAdminUsername = typeof sanitizedSettings.adminUsername === 'string'
      ? sanitizedSettings.adminUsername.trim()
      : '';
    if (fs.existsSync(TENANTS_DB_FILE)) {
      const tenants = readJsonFileSync<any[]>(TENANTS_DB_FILE, () => []);
      if (Array.isArray(tenants)) {
        const idx = tenants.findIndex((t) => t && t.id === cleanTenant);
        if (idx >= 0) {
          const s = sanitizedSettings;
          const updatedTenantRecord = {
            ...tenants[idx],
            ...(s.name && (cleanTenant === 'tenant_nour' || s.name !== 'جمعية الشايف') ? { name: s.name } : {}),
            ...(s.nameFr ? { nameFr: s.nameFr } : {}),
            ...(s.nameEn ? { nameEn: s.nameEn } : {}),
            ...(s.logoUrl ? { logoUrl: s.logoUrl } : {}),
            ...(s.bannerImageUrl ? { bannerImageUrl: s.bannerImageUrl } : {}),
            ...(s.tagline ? { tagline: s.tagline } : {}),
            ...(s.country ? { country: s.country } : {}),
            ...(s.currencyCode ? { currency: s.currencyCode } : {}),
            ...(s.defaultLanguage ? { defaultLanguage: s.defaultLanguage } : {}),
            ...(s.isAutoLanguage !== undefined ? { isAutoLanguage: s.isAutoLanguage } : {}),
            ...(s.isAutoCurrency !== undefined ? { isAutoCurrency: s.isAutoCurrency } : {}),
            ...(s.whatsapp ? { whatsapp: s.whatsapp } : {}),
            ...(s.phone ? { phone: s.phone } : {}),
            ...(s.ribBank ? { rib: s.ribBank, ribBank: s.ribBank } : {}),
            ...(s.ibanBank !== undefined ? { iban: s.ibanBank, ibanBank: s.ibanBank } : {}),
            ...(s.bankName ? { bankName: s.bankName } : {}),
            ...(s.enablePublicDonations !== undefined ? { enablePublicDonations: s.enablePublicDonations } : {}),
            ...(cleanAdminUsername ? { ownerUsername: cleanAdminUsername } : {}),
            updatedAt: nowIso,
          };
          tenants[idx] = updatedTenantRecord;
          writeJsonFileAtomicSync(TENANTS_DB_FILE, tenants, 'tenant');

          if (syncFirestore) {
            saveDocToFirebaseServer('tenants', cleanTenant, {
              ...updatedTenantRecord,
              _updatedAt: nowIso,
            }).catch(() => {});
          }
        }
      }
    }
    if (cleanAdminUsername) {
      syncOwnerCredentialsOnDisk(cleanTenant, { username: cleanAdminUsername }, nowIso);
    }
  } catch (syncErr) {
    console.warn('[SettingsDB] Could not sync tenant record:', syncErr);
  }
}

async function reconcileSettingsFromCloudFirestore(
  tenantId: string,
  force = false
): Promise<SettingsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localDb = loadSettingsDatabase(cleanTenant);
  const isColdLocal = localDb.lastUpdated === COLD_SEED_EPOCH;
  if (isFirestoreReadQuotaCoolingDown()) {
    return localDb;
  }
  if (hasPendingCloudSyncForCollection('settings', cleanTenant) && !isColdLocal) {
    return localDb;
  }
  const lastCheck = settingsCloudReconcileCache.get(cleanTenant) || 0;
  if (!force && !isColdLocal && Date.now() - lastCheck < SETTINGS_RECONCILE_TTL_MS) {
    return localDb;
  }

  return singleflight(`reconcile:settings:${cleanTenant}`, async () => {
    const freshLocal = loadSettingsDatabase(cleanTenant);
    const freshIsCold = freshLocal.lastUpdated === COLD_SEED_EPOCH;
    if (isFirestoreReadQuotaCoolingDown()) {
      return freshLocal;
    }
    const prevCheck = settingsCloudReconcileCache.get(cleanTenant) || 0;
    if (!force && !freshIsCold && Date.now() - prevCheck < SETTINGS_RECONCILE_TTL_MS) {
      return freshLocal;
    }
    settingsCloudReconcileCache.set(cleanTenant, Date.now());

    try {
      const [cloudDoc, cloudTenantDoc] = await Promise.all([
        getDocFromFirebaseServer<any>('settings', cleanTenant),
        getDocFromFirebaseServer<any>('tenants', cleanTenant),
      ]);
    const cloudTenantUsername =
      typeof cloudTenantDoc?.ownerUsername === 'string' && cloudTenantDoc.ownerUsername.trim()
        ? cloudTenantDoc.ownerUsername.trim()
        : '';

    if (cloudDoc && typeof cloudDoc === 'object') {
      const cloudTs = new Date(cloudDoc._updatedAt || cloudDoc.lastUpdated || 0).getTime();
      const localTs = isColdLocal ? 0 : new Date(localDb.lastUpdated || 0).getTime();
      const cloudSettingsUsername =
        typeof cloudDoc.adminUsername === 'string' && cloudDoc.adminUsername.trim()
          ? cloudDoc.adminUsername.trim()
          : '';
      const resolvedUsername =
        cloudTenantUsername ||
        cloudSettingsUsername ||
        (typeof localDb.settings.adminUsername === 'string' ? localDb.settings.adminUsername.trim() : '') ||
        getOwnerUsernameFromDisk(cleanTenant, cloudTenantDoc);

      const cloudTenantTs = new Date(
        cloudTenantDoc?._updatedAt || cloudTenantDoc?.updatedAt || 0
      ).getTime();
      const resolvedCloudPublicDonations =
        cloudTenantDoc?.enablePublicDonations !== undefined &&
        (cloudDoc.enablePublicDonations === undefined || cloudTenantTs > cloudTs)
          ? Boolean(cloudTenantDoc.enablePublicDonations)
          : cloudDoc.enablePublicDonations !== undefined
            ? Boolean(cloudDoc.enablePublicDonations)
            : undefined;
      const publicDonationsChanged =
        resolvedCloudPublicDonations !== undefined &&
        localDb.settings.enablePublicDonations !== resolvedCloudPublicDonations;

      if (
        isColdLocal ||
        cloudTs > localTs ||
        publicDonationsChanged ||
        (resolvedUsername && localDb.settings.adminUsername !== resolvedUsername)
      ) {
        const { _updatedAt, lastUpdated, tenantId: _tid, ...cloudSettingsFields } = cloudDoc;
        const baseForMerge = isColdLocal || cloudTs > localTs
          ? { ...localDb.settings, ...cloudSettingsFields }
          : { ...localDb.settings };
        const mergedSettings = ensureBankDefaults(
          sanitizeSettingsMedia({
            ...baseForMerge,
            ...(resolvedCloudPublicDonations !== undefined
              ? { enablePublicDonations: resolvedCloudPublicDonations }
              : {}),
            ...(resolvedUsername ? { adminUsername: resolvedUsername } : {}),
            ...(cloudTenantDoc?.passwordHash ? { adminPin: '' } : {}),
          }),
          localDb.settings,
          cloudTenantDoc
        );
        const reconciledDb: SettingsDatabase = {
          settings: mergedSettings,
          lastUpdated: (isColdLocal || cloudTs > localTs)
            ? (cloudDoc._updatedAt || cloudDoc.lastUpdated || new Date().toISOString())
            : localDb.lastUpdated,
        };
        saveSettingsDatabase(reconciledDb, cleanTenant, false);
        return reconciledDb;
      }
    } else if (
      (cloudTenantUsername && localDb.settings.adminUsername !== cloudTenantUsername) ||
      (cloudTenantDoc?.enablePublicDonations !== undefined &&
        localDb.settings.enablePublicDonations !== Boolean(cloudTenantDoc.enablePublicDonations))
    ) {
      localDb.settings = {
        ...localDb.settings,
        ...(cloudTenantUsername ? { adminUsername: cloudTenantUsername } : {}),
        ...(cloudTenantDoc?.enablePublicDonations !== undefined
          ? { enablePublicDonations: Boolean(cloudTenantDoc.enablePublicDonations) }
          : {}),
        ...(cloudTenantDoc?.passwordHash ? { adminPin: '' } : {}),
      };
      saveSettingsDatabase(localDb, cleanTenant, false);
      return localDb;
    }
    } catch {}
    return freshLocal;
  });
}

export function initializeTenantSettings(tenantRecord: any): SettingsDatabase {
  const cleanTenant = normalizeTenantId(tenantRecord?.id);
  const initial = buildDefaultTenantSettings(cleanTenant, tenantRecord);
  const db: SettingsDatabase = {
    settings: initial,
    lastUpdated: new Date().toISOString(),
  };
  saveSettingsDatabase(db, cleanTenant);
  return db;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

export async function handleSettingsApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/settings')) {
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

  const cleanPath = url.split('?')[0];

  const forceCloud = parsedUrl.searchParams.get('force') === 'true';

  // 1. GET /api/settings
  if (req.method === 'GET' && cleanPath === '/api/settings') {
    const caller = resolveVerifiedCaller(req);
    const isVerifiedTenantAdminOrMaster = Boolean(
      caller &&
      (caller.role === 'master_super_admin' ||
        caller.role === 'platform_sub_admin' ||
        ((caller.role === 'admin' || caller.role === 'sub_admin') && caller.tenantId === tenantId))
    );
    const effectiveForce = shouldAllowForceReconcile(
      `settings:${tenantId}`,
      forceCloud,
      isVerifiedTenantAdminOrMaster,
      15_000
    );
    const db = await reconcileSettingsFromCloudFirestore(tenantId, effectiveForce);
    const localTenant = getTenantRecordFromDisk(tenantId);
    const cloudTenant =
      isVerifiedTenantAdminOrMaster && effectiveForce
        ? await getDocFromFirebaseServer<any>('tenants', tenantId).catch(() => null)
        : null;

    const authoritativeUsername = isVerifiedTenantAdminOrMaster
      ? (typeof cloudTenant?.ownerUsername === 'string' && cloudTenant.ownerUsername.trim()) ||
        (typeof db.settings.adminUsername === 'string' && db.settings.adminUsername.trim()) ||
        getOwnerUsernameFromDisk(tenantId, localTenant)
      : '';

    if (!isVerifiedTenantAdminOrMaster) {
      const cacheKey = `settings:pub:${tenantId}:${db.lastUpdated || '0'}`;
      return sendCachedPublicJson(
        req,
        res,
        cacheKey,
        () => ({
          success: true,
          tenantId,
          settings: sanitizePublicSettingsResponse(
            {
              ...db.settings,
              adminPin: '',
              adminUsername: '',
            },
            true
          ),
          lastUpdated: db.lastUpdated,
        }),
        20_000
      );
    }

    const publicSettings = sanitizePublicSettingsResponse(
      {
        ...db.settings,
        adminPin: '',
        adminUsername: authoritativeUsername,
      },
      true
    );
    sendJson(res, 200, {
      success: true,
      tenantId,
      settings: publicSettings,
      lastUpdated: db.lastUpdated,
    }, req);
    return true;
  }

  // 1b. POST /api/settings/change-password -> Dedicated, Firebase-Auth-backed password update for an association
  if (req.method === 'POST' && cleanPath === '/api/settings/change-password') {
    if (!enforceRateLimit(req, res, 'settings_change_password', 12, 15 * 60_000)) return true;
    try {
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);

      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'settings',
        action: 'canEdit',
      });
      if (!caller) return true;

      const canModifyOwnerCredentials =
        caller.role === 'master_super_admin' ||
        (caller.role === 'platform_sub_admin' && Boolean(caller.platformPermissions?.associations_manage)) ||
        (caller.role === 'admin' && caller.tenantId === targetTenant);

      if (!canModifyOwnerCredentials) {
        sendJson(res, 403, {
          success: false,
          error: 'ممنوع: تغيير كلمة مرور مالك الجمعية مقتصر على المدير الرئيسي للجمعية أو الإدارة العامة للمنصة.',
        }, req);
        return true;
      }

      const newPassword = sanitizePasswordInput(body.newPassword);
      const confirmPassword =
        typeof body.confirmPassword === 'string' ? sanitizePasswordInput(body.confirmPassword) : undefined;
      const currentPassword =
        typeof body.currentPassword === 'string' ? sanitizePasswordInput(body.currentPassword) : '';

      if (!newPassword || newPassword.length < 6) {
        sendJson(res, 400, {
          success: false,
          error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.',
        }, req);
        return true;
      }

      if (newPassword.length > 128) {
        sendJson(res, 400, {
          success: false,
          error: 'كلمة المرور طويلة جداً (الحد الأقصى 128 حرفاً).',
        }, req);
        return true;
      }

      if (confirmPassword !== undefined && confirmPassword !== newPassword) {
        sendJson(res, 400, {
          success: false,
          error: 'كلمتا المرور غير متطابقتين، يرجى التأكد وإعادة المحاولة',
        }, req);
        return true;
      }

      const [targetDb, cloudTenantCurrent] = await Promise.all([
        reconcileSettingsFromCloudFirestore(targetTenant, false),
        getDocFromFirebaseServer<any>('tenants', targetTenant).catch(() => null),
      ]);
      const localTenantRecord = getTenantRecordFromDisk(targetTenant);
      const currentTenantRecord: Record<string, any> = {
        ...(localTenantRecord || {}),
        ...(cloudTenantCurrent || {}),
      };

      // If currentPassword was explicitly supplied, verify it authoritatively first
      if (currentPassword) {
        const owners = fs.existsSync(OWNERS_DB_FILE)
          ? readJsonFileSync<any[]>(OWNERS_DB_FILE, () => [])
          : [];
        const linkedOwner = Array.isArray(owners)
          ? owners.find((o) => o && (o.tenantId === targetTenant || (currentTenantRecord.ownerId && o.id === currentTenantRecord.ownerId)))
          : undefined;
        const currCheck = await verifyTenantPasswordWithFirebaseAuth({
          tenantId: targetTenant,
          password: currentPassword,
          owner: linkedOwner,
          tenant: currentTenantRecord,
        });
        if (!currCheck.valid) {
          sendJson(res, 401, {
            success: false,
            error: currCheck.error || 'كلمة المرور الحالية غير صحيحة. يرجى التحقق وإعادة المحاولة.',
          }, req);
          return true;
        }
      }

      // 1. Update password authoritatively in Firebase Authentication & verify immediately
      const fbUpdate = await setOrUpdateTenantFirebasePassword({
        tenantId: targetTenant,
        newPassword,
        currentPassword: currentPassword || undefined,
        displayName: currentTenantRecord.name || targetDb.settings?.name || targetTenant,
        knownAuthEmail: currentTenantRecord.firebaseAuthEmail,
        knownAuthVersion: Number(currentTenantRecord.firebaseAuthVersion) || undefined,
      });

      if (!fbUpdate.success || !fbUpdate.passwordHash || !fbUpdate.passwordSalt) {
        sendJson(res, fbUpdate.errorCode === 'WEAK_PASSWORD' ? 400 : 502, {
          success: false,
          error: fbUpdate.error || 'تعذر حفظ وتفعيل كلمة المرور الجديدة في نظام المصادقة (Firebase Authentication).',
        }, req);
        return true;
      }

      const nowIso = fbUpdate.credentialsUpdatedAt || new Date().toISOString();

      // 2. Purge any legacy plaintext adminPin from settings file on disk
      if (targetDb.settings.adminPin) {
        targetDb.settings = { ...targetDb.settings, adminPin: '' };
        targetDb.lastUpdated = nowIso;
        writeJsonFileAtomicSync(getTenantSettingsFile(targetTenant), targetDb, 'branding');
      }

      // 3. Synchronize local tenants_database.json & owners_database.json (ONLY hashes + non-secret auth binding)
      const updatedTenantRecord: Record<string, any> = {
        ...currentTenantRecord,
        id: targetTenant,
        passwordHash: fbUpdate.passwordHash,
        passwordSalt: fbUpdate.passwordSalt,
        hasCustomPassword: true,
        firebaseAuthEmail: fbUpdate.firebaseAuthEmail,
        firebaseAuthUid: fbUpdate.firebaseAuthUid,
        firebaseAuthVersion: fbUpdate.firebaseAuthVersion,
        credentialsUpdatedAt: nowIso,
        updatedAt: nowIso,
        _updatedAt: nowIso,
      };
      delete updatedTenantRecord.plainPassword;
      delete updatedTenantRecord.password;
      delete updatedTenantRecord.ownerPasswordHash;
      delete updatedTenantRecord.ownerPasswordSalt;

      try {
        const allTenantsDisk = fs.existsSync(TENANTS_DB_FILE)
          ? readJsonFileSync<any[]>(TENANTS_DB_FILE, () => [])
          : [];
        const safeTenants = Array.isArray(allTenantsDisk) ? allTenantsDisk : [];
        const idx = safeTenants.findIndex((t) => t && t.id === targetTenant);
        if (idx >= 0) {
          safeTenants[idx] = { ...safeTenants[idx], ...updatedTenantRecord };
          writeJsonFileAtomicSync(TENANTS_DB_FILE, safeTenants, 'tenant');
        }
      } catch (diskTenantErr) {
        console.warn('[SettingsDB] Could not update local tenants_database.json on password change:', diskTenantErr);
      }

      syncOwnerCredentialsOnDisk(
        targetTenant,
        {
          passwordHash: fbUpdate.passwordHash,
          passwordSalt: fbUpdate.passwordSalt,
        },
        nowIso
      );

      // 4. Persist non-secret Firebase Auth binding directly to Cloud Firestore
      //    (uses verified Google Admin context if present, or tenant's own bound Firebase Auth ID token)
      const cpWriteToken = fbUpdate.previousIdToken || fbUpdate.idToken;
      const cpWriteUid = fbUpdate.previousIdToken ? fbUpdate.previousUid : fbUpdate.firebaseAuthUid;
      const cpOverrideAuth =
        cpWriteToken && cpWriteUid
          ? { idToken: cpWriteToken, uid: cpWriteUid, allowUnverifiedTenantOwner: true as const }
          : undefined;
      const tenantCloudSynced = await saveDocToFirebaseServer(
        'tenants',
        targetTenant,
        updatedTenantRecord,
        cpOverrideAuth
      ).catch(() => false);

      const refreshedAuthToken =
        caller.role === 'admin'
          ? signAuthSessionToken({
              role: 'admin',
              tenantId: targetTenant,
              subjectId: caller.subjectId,
              loginOrigin: 'association_admin',
            })
          : undefined;

      sendJson(res, 200, {
        success: true,
        tenantId: targetTenant,
        passwordUpdated: true,
        credentialsUpdated: true,
        firebaseAuthSynced: true,
        cloudSynced: Boolean(tenantCloudSynced),
        credentialsUpdatedAt: nowIso,
        ...(refreshedAuthToken ? { authToken: refreshedAuthToken } : {}),
        message: 'تم تحديث كلمة المرور وتفعيلها بنجاح في نظام المصادقة (Firebase Authentication). يمكنك الآن تسجيل الدخول بها فوراً.',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, {
        success: false,
        error: err?.message || 'حدث خطأ غير متوقع أثناء تحديث كلمة المرور.',
      }, req);
      return true;
    }
  }

  // 2. POST /api/settings/sync or PUT /api/settings or POST /api/settings
  if (
    (req.method === 'POST' && cleanPath === '/api/settings/sync') ||
    (req.method === 'PUT' && cleanPath === '/api/settings') ||
    (req.method === 'POST' && cleanPath === '/api/settings')
  ) {
    try {
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);

      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'settings',
        action: 'canEdit',
      });
      if (!caller) return true;

      const [targetDb, cloudTenantCurrent, allCloudTenants] = await Promise.all([
        reconcileSettingsFromCloudFirestore(targetTenant, false),
        getDocFromFirebaseServer<any>('tenants', targetTenant).catch(() => null),
        listCollectionFromFirebaseServer<any>('tenants').catch(() => []),
      ]);

      const incomingSettings = body.settings || body;
      if (!incomingSettings || typeof incomingSettings !== 'object') {
        sendJson(res, 400, { success: false, error: 'Invalid settings object' }, req);
        return true;
      }

      const diskTenantCurrent = getTenantRecordFromDisk(targetTenant);
      const currentTenantRecord: Record<string, any> = {
        ...(diskTenantCurrent || {}),
        ...(cloudTenantCurrent || {}),
        id: targetTenant,
      };
      if (!currentTenantRecord.passwordHash && diskTenantCurrent?.passwordHash) {
        currentTenantRecord.passwordHash = diskTenantCurrent.passwordHash;
        currentTenantRecord.passwordSalt = diskTenantCurrent.passwordSalt || '';
      }

      const currentAuthUsername =
        (typeof currentTenantRecord.ownerUsername === 'string' && currentTenantRecord.ownerUsername.trim()) ||
        (typeof targetDb.settings.adminUsername === 'string' && targetDb.settings.adminUsername.trim()) ||
        getOwnerUsernameFromDisk(targetTenant, currentTenantRecord);

      const canModifyOwnerCredentials =
        caller.role === 'master_super_admin' ||
        caller.role === 'admin' ||
        caller.role === 'platform_sub_admin';

      // 1. Validate & check Cloud-wide uniqueness for adminUsername when provided
      let finalAdminUsername = currentAuthUsername;
      let usernameChanged = false;
      if (typeof incomingSettings.adminUsername === 'string') {
        const rawIncomingUsername = incomingSettings.adminUsername.trim();
        if (rawIncomingUsername && normalizeUsernameKey(rawIncomingUsername) !== normalizeUsernameKey(currentAuthUsername)) {
          if (!canModifyOwnerCredentials) {
            sendJson(res, 403, {
              success: false,
              error: 'ممنوع: تعديل اسم المستخدم الرئيسي مقتصر على مالك الجمعية أو الإدارة العامة.',
            }, req);
            return true;
          }
          const formatCheck = validateSettingsAdminUsername(rawIncomingUsername);
          if (!formatCheck.valid) {
            sendJson(res, 400, {
              success: false,
              error: formatCheck.error || 'صيغة اسم المستخدم غير صالحة.',
            }, req);
            return true;
          }

          const normIncoming = normalizeUsernameKey(formatCheck.clean);
          const localTenantsList = fs.existsSync(TENANTS_DB_FILE)
            ? readJsonFileSync<any[]>(TENANTS_DB_FILE, () => [])
            : [];
          const combinedTenants = [...(Array.isArray(allCloudTenants) ? allCloudTenants : []), ...(Array.isArray(localTenantsList) ? localTenantsList : [])];

          const conflictingTenant = combinedTenants.find(
            (t) =>
              t &&
              t.id &&
              t.id !== targetTenant &&
              t.ownerUsername &&
              normalizeUsernameKey(t.ownerUsername) === normIncoming
          );
          if (conflictingTenant) {
            sendJson(res, 409, {
              success: false,
              error: 'اسم المستخدم هذا مستخدم بالفعل لدى جمعية أخرى. يرجى اختيار اسم مستخدم مختلف.',
            }, req);
            return true;
          }

          finalAdminUsername = formatCheck.clean;
          usernameChanged = true;
        } else if (rawIncomingUsername) {
          finalAdminUsername = rawIncomingUsername;
        }
      }

      // 2. Detect explicit password/PIN update and bind authoritatively to Firebase Authentication
      const prevStoredPin = String(targetDb.settings.adminPin || '').trim();
      const rawIncomingPin =
        typeof incomingSettings.newAdminPassword === 'string' && incomingSettings.newAdminPassword.trim()
          ? incomingSettings.newAdminPassword.trim()
          : typeof incomingSettings.adminPin === 'string'
          ? incomingSettings.adminPin.trim()
          : '';
      const isMaskedPlaceholder = /^[•*]+$/.test(rawIncomingPin);
      const isPasswordChanged = Boolean(
        rawIncomingPin &&
        !isMaskedPlaceholder &&
        rawIncomingPin !== prevStoredPin
      );

      const existingVault = getTenantVaultCredential(targetTenant);
      let nextPasswordHash = String(existingVault?.passwordHash || currentTenantRecord.passwordHash || '').trim();
      let nextPasswordSalt = String(existingVault?.passwordSalt || currentTenantRecord.passwordSalt || '').trim();
      let nextFirebaseAuthEmail = String(existingVault?.firebaseAuthEmail || currentTenantRecord.firebaseAuthEmail || '').trim();
      let nextFirebaseAuthUid = String(existingVault?.firebaseAuthUid || currentTenantRecord.firebaseAuthUid || '').trim();
      let nextFirebaseAuthVersion = Number(existingVault?.firebaseAuthVersion || currentTenantRecord.firebaseAuthVersion || 0) || undefined;
      let firebaseAuthSynced = false;
      let passwordCredentialsUpdatedAt = '';
      let settingsOverrideAuth: { idToken: string; uid: string; allowUnverifiedTenantOwner: true } | undefined;

      if (isPasswordChanged) {
        if (!canModifyOwnerCredentials) {
          sendJson(res, 403, {
            success: false,
            error: 'ممنوع: تغيير كلمة مرور مالك الجمعية مقتصر على المدير الرئيسي للجمعية.',
          }, req);
          return true;
        }
        if (rawIncomingPin.length < 6) {
          sendJson(res, 400, {
            success: false,
            error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل لتفعيلها في Firebase Authentication.',
          }, req);
          return true;
        }
        if (
          typeof incomingSettings.confirmAdminPassword === 'string' &&
          incomingSettings.confirmAdminPassword.trim() !== rawIncomingPin
        ) {
          sendJson(res, 400, {
            success: false,
            error: 'كلمتا المرور غير متطابقتين، يرجى التأكد وإعادة المحاولة',
          }, req);
          return true;
        }
        const fbUpdate = await setOrUpdateTenantFirebasePassword({
          tenantId: targetTenant,
          newPassword: rawIncomingPin,
          displayName: String(incomingSettings.name || currentTenantRecord.name || targetDb.settings?.name || targetTenant),
          knownAuthEmail: nextFirebaseAuthEmail || undefined,
          knownAuthVersion: nextFirebaseAuthVersion,
        });
        if (!fbUpdate.success || !fbUpdate.passwordHash || !fbUpdate.passwordSalt) {
          sendJson(res, fbUpdate.errorCode === 'WEAK_PASSWORD' ? 400 : 502, {
            success: false,
            error: fbUpdate.error || 'تعذر تحديث كلمة المرور في نظام المصادقة (Firebase Authentication). يرجى المحاولة مرة أخرى.',
          }, req);
          return true;
        }
        nextPasswordHash = fbUpdate.passwordHash;
        nextPasswordSalt = fbUpdate.passwordSalt;
        nextFirebaseAuthEmail = fbUpdate.firebaseAuthEmail || nextFirebaseAuthEmail;
        nextFirebaseAuthUid = fbUpdate.firebaseAuthUid || nextFirebaseAuthUid;
        nextFirebaseAuthVersion = fbUpdate.firebaseAuthVersion || nextFirebaseAuthVersion;
        passwordCredentialsUpdatedAt = fbUpdate.credentialsUpdatedAt || '';
        firebaseAuthSynced = true;
        const sWriteToken = fbUpdate.previousIdToken || fbUpdate.idToken;
        const sWriteUid = fbUpdate.previousIdToken ? fbUpdate.previousUid : fbUpdate.firebaseAuthUid;
        if (sWriteToken && sWriteUid) {
          settingsOverrideAuth = {
            idToken: sWriteToken,
            uid: sWriteUid,
            allowUnverifiedTenantOwner: true,
          };
        }
      } else {
        settingsOverrideAuth = await getTenantFirebaseOverrideAuth(targetTenant).catch(() => undefined);
      }

      const nowIso = passwordCredentialsUpdatedAt || new Date().toISOString();
      const hasAnyHashedPassword = Boolean(nextPasswordHash);

      const incomingBankRib =
        typeof (incomingSettings as any).ribBank === 'string' &&
        (incomingSettings as any).ribBank.trim() &&
        (incomingSettings as any).ribBank.trim() !== String(targetDb.settings.ribBank || '').trim()
          ? (incomingSettings as any).ribBank.trim()
          : typeof (incomingSettings as any).rib === 'string' && (incomingSettings as any).rib.trim()
          ? (incomingSettings as any).rib.trim()
          : undefined;
      const incomingBankIban =
        typeof (incomingSettings as any).ibanBank === 'string'
          ? (incomingSettings as any).ibanBank.trim()
          : typeof (incomingSettings as any).iban === 'string'
            ? (incomingSettings as any).iban.trim()
            : undefined;
      const sanitizedIncoming = ensureBankDefaults(
        sanitizeSettingsMedia({
          ...targetDb.settings,
          ...incomingSettings,
          ...(incomingBankRib ? { ribBank: incomingBankRib, rib: incomingBankRib } : {}),
          ...(incomingBankIban !== undefined ? { ibanBank: incomingBankIban } : {}),
          adminPin: '',
          ...(finalAdminUsername ? { adminUsername: finalAdminUsername } : {}),
        }),
        targetDb.settings
      );
      delete (sanitizedIncoming as any).newAdminPassword;
      delete (sanitizedIncoming as any).confirmAdminPassword;

      targetDb.settings = sanitizedIncoming;
      targetDb.lastUpdated = nowIso;

      writeJsonFileAtomicSync(getTenantSettingsFile(targetTenant), targetDb, 'branding');
      settingsCloudReconcileCache.set(targetTenant, Date.now());

      const s = sanitizedIncoming;
      const updatedTenantRecord: Record<string, any> = {
        ...currentTenantRecord,
        id: targetTenant,
        ...(s.name && (targetTenant === 'tenant_nour' || s.name !== 'جمعية الشايف') ? { name: s.name } : {}),
        ...(s.nameFr ? { nameFr: s.nameFr } : {}),
        ...(s.nameEn ? { nameEn: s.nameEn } : {}),
        ...(s.logoUrl ? { logoUrl: s.logoUrl } : {}),
        ...(s.bannerImageUrl ? { bannerImageUrl: s.bannerImageUrl } : {}),
        ...(s.tagline ? { tagline: s.tagline } : {}),
        ...(s.country ? { country: s.country } : {}),
        ...(s.currencyCode ? { currency: s.currencyCode } : {}),
        ...(s.defaultLanguage ? { defaultLanguage: s.defaultLanguage } : {}),
        ...(s.isAutoLanguage !== undefined ? { isAutoLanguage: s.isAutoLanguage } : {}),
        ...(s.isAutoCurrency !== undefined ? { isAutoCurrency: s.isAutoCurrency } : {}),
        ...(s.whatsapp ? { whatsapp: s.whatsapp } : {}),
        ...(s.phone ? { phone: s.phone } : {}),
        ...(s.ribBank ? { rib: s.ribBank, ribBank: s.ribBank } : {}),
        ...(s.ibanBank !== undefined ? { iban: s.ibanBank, ibanBank: s.ibanBank } : {}),
        ...(s.bankName ? { bankName: s.bankName } : {}),
        ...(s.enablePublicDonations !== undefined ? { enablePublicDonations: s.enablePublicDonations } : {}),
        associationDomains: normalizeAssociationDomains(s.associationDomains),
        ...(finalAdminUsername ? { ownerUsername: finalAdminUsername } : {}),
        ...(nextPasswordHash
          ? {
              passwordHash: nextPasswordHash,
              passwordSalt: nextPasswordSalt,
              hasCustomPassword: true,
            }
          : {}),
        ...(nextFirebaseAuthEmail ? { firebaseAuthEmail: nextFirebaseAuthEmail } : {}),
        ...(nextFirebaseAuthUid ? { firebaseAuthUid: nextFirebaseAuthUid } : {}),
        ...(nextFirebaseAuthVersion ? { firebaseAuthVersion: nextFirebaseAuthVersion } : {}),
        ...(usernameChanged || isPasswordChanged ? { credentialsUpdatedAt: nowIso } : {}),
        updatedAt: nowIso,
        _updatedAt: nowIso,
      };
      delete updatedTenantRecord.plainPassword;
      delete updatedTenantRecord.password;
      delete updatedTenantRecord.ownerPasswordHash;
      delete updatedTenantRecord.ownerPasswordSalt;

      try {
        const allTenantsDisk = fs.existsSync(TENANTS_DB_FILE)
          ? readJsonFileSync<any[]>(TENANTS_DB_FILE, () => [])
          : [];
        const safeTenants = Array.isArray(allTenantsDisk) ? allTenantsDisk : [];
        const idx = safeTenants.findIndex((t) => t && t.id === targetTenant);
        if (idx >= 0) {
          safeTenants[idx] = { ...safeTenants[idx], ...updatedTenantRecord };
          writeJsonFileAtomicSync(TENANTS_DB_FILE, safeTenants, 'tenant');
        }
      } catch (diskTenantErr) {
        console.warn('[SettingsDB] Could not update local tenants_database.json:', diskTenantErr);
      }

      if (usernameChanged || isPasswordChanged) {
        syncOwnerCredentialsOnDisk(
          targetTenant,
          {
            ...(usernameChanged ? { username: finalAdminUsername } : {}),
            ...(isPasswordChanged ? { passwordHash: nextPasswordHash, passwordSalt: nextPasswordSalt } : {}),
          },
          nowIso,
          true
        );
      }

      const [, settingsSavedOk, tenantSavedOk] = await Promise.all([
        awaitPendingOffloadBackups(),
        saveDocToFirebaseServer(
          'settings',
          targetTenant,
          {
            ...targetDb.settings,
            tenantId: targetTenant,
            lastUpdated: nowIso,
            _updatedAt: nowIso,
          },
          settingsOverrideAuth
        ).catch(() => false),
        saveDocToFirebaseServer(
          'tenants',
          targetTenant,
          updatedTenantRecord,
          settingsOverrideAuth
        ).catch(() => false),
      ]);

      const cloudPersisted = Boolean(settingsSavedOk && tenantSavedOk);
      if (!settingsSavedOk && (hasTenantCloudWriteCapability(targetTenant) || Boolean(settingsOverrideAuth))) {
        sendJson(
          res,
          502,
          {
            success: false,
            cloudSynced: false,
            cloudPersisted: false,
            error: 'تعذر حفظ إعدادات الجمعية في قاعدة البيانات السحابية (Firebase Firestore). يرجى التحقق من الاتصال والمحاولة مرة أخرى.',
          },
          req
        );
        return true;
      }

      const refreshedAuthToken =
        (usernameChanged || isPasswordChanged) && caller.role === 'admin'
          ? signAuthSessionToken({
              role: 'admin',
              tenantId: targetTenant,
              subjectId: caller.subjectId,
              loginOrigin: 'association_admin',
            })
          : undefined;

      sendJson(res, 200, {
        success: true,
        tenantId: targetTenant,
        settings: sanitizePublicSettingsResponse(targetDb.settings, hasAnyHashedPassword || true),
        credentialsUpdated: usernameChanged || isPasswordChanged,
        usernameUpdated: usernameChanged,
        passwordUpdated: isPasswordChanged,
        firebaseAuthSynced,
        ...(refreshedAuthToken ? { authToken: refreshedAuthToken } : {}),
        cloudSynced: Boolean(cloudPersisted || settingsSavedOk || firebaseAuthSynced),
        cloudPersisted: Boolean(cloudPersisted || settingsSavedOk || firebaseAuthSynced),
        lastUpdated: targetDb.lastUpdated,
        ...(isPasswordChanged
          ? { message: 'تم حفظ الإعدادات وتحديث كلمة المرور بنجاح في نظام المصادقة (Firebase Authentication).' }
          : {}),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'Failed to sync settings' }, req);
      return true;
    }
  }

  return false;
}
