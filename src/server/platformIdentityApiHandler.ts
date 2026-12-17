import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { PlatformIdentitySettings } from '../types';
import { 
  appendPlatformAuditLog, 
  loadPlatformSubAdminsDatabase, 
  savePlatformSubAdminsDatabase, 
  hashPasswordSync 
} from './platformSubAdminsApiHandler';
import { loadPortalSettingsDatabase, savePortalSettingsDatabase } from './portalSettingsApiHandler';
import {
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  persistFileToCloudFirestore,
  runWithFirebaseAuthContext,
  getActiveFirebaseAuthContext,
} from './firebaseServerStorage';
import {
  signAuthSessionToken,
  hashPasswordScrypt,
  verifyPasswordHashServer,
  sanitizePasswordInput,
} from './authCrypto';
import {
  sendSecureJson,
  requireMasterSuperAdmin,
  resolveVerifiedCaller,
  enforceRateLimit,
  validateSafeUploadedBuffer,
  resolveContainedPath,
} from './securityMiddleware';
import {
  refreshServerEnvIfMissing,
  readAllVaultFileCandidates,
  writeVaultFileWithPersistentMirror,
  getPersistentMirrorDirs,
} from './persistentSecretsVault';
import {
  verifyFirebaseIdToken,
  getBootstrapSuperAdminEmail,
  type VerifiedFirebaseToken,
} from './firebaseTokenVerifier';
import {
  persistMasterAdminHashToCloudVault,
  fetchMasterAdminHashFromCloudVault,
} from './cloudSecretsVault';
import firebaseConfigData from '../../firebase-applet-config.json';

const FIREBASE_AUTH_API_KEY = String(firebaseConfigData.apiKey || '').trim();
const IDENTITY_TOOLKIT_SIGNIN_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';

export interface PlatformIdentityDatabase {
  platformName: string;
  platformLogo: string;
  whatsapp?: string;
  associationsWhatsapp?: string;
  masterPinHash?: string;
  masterPinSalt?: string;
  isPinCustomized?: boolean;
  credentialsUpdatedAt?: string;
  updatedAt: string;
  updatedBy: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILENAME = 'platform_identity_database.json';
const DB_FILE = path.join(DATA_DIR, DB_FILENAME);

const DEFAULT_PLATFORM_NAME = 'SYOMAX منصة العمل الجمعوي';
const DEFAULT_WHATSAPP = '00212718861646';
const DEFAULT_PLATFORM_LOGO_FALLBACK = '/syomax-logo.jpg';

function hashPin(pin: string, salt: string): string {
  return crypto.createHash('sha256').update(`${pin}:${salt}:platform_super_admin_master_secret_v1`).digest('hex');
}

function timingSafeCompareStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeArabicDigits(input: string): string {
  if (!input) return '';
  const arabicEasternDigits: Record<string, string> = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  };
  return input.replace(/[٠-٩۰-۹]/g, (d) => arabicEasternDigits[d] || d);
}

function getConfiguredEnvMasterPassword(): string {
  refreshServerEnvIfMissing(['MASTER_ADMIN_PASSWORD']);
  return String(process.env.MASTER_ADMIN_PASSWORD || '').trim();
}

export function hasConfiguredMasterCredentials(db: PlatformIdentityDatabase): boolean {
  const hasStoredHash = Boolean(db.masterPinHash && db.masterPinSalt);
  const hasEnvPassword = Boolean(getConfiguredEnvMasterPassword());
  return hasStoredHash || hasEnvPassword;
}

export function isMasterPasswordMatch(rawPassword: string, db: PlatformIdentityDatabase): boolean {
  if (!rawPassword) return false;
  const clean = sanitizePasswordInput(rawPassword);
  if (!clean) return false;
  const normalized = normalizeArabicDigits(clean);

  // 1. Authoritative check against stored hash and salt in database (supports scrypt + legacy hashes)
  if (db.masterPinHash && db.masterPinSalt) {
    if (verifyPasswordHashServer(clean, db.masterPinHash, db.masterPinSalt).valid) return true;
    if (normalized !== clean && verifyPasswordHashServer(normalized, db.masterPinHash, db.masterPinSalt).valid) return true;

    if (timingSafeCompareStr(hashPin(clean, db.masterPinSalt), db.masterPinHash)) return true;
    if (normalized !== clean && timingSafeCompareStr(hashPin(normalized, db.masterPinSalt), db.masterPinHash)) return true;

    try {
      if (timingSafeCompareStr(hashPasswordSync(clean, db.masterPinSalt), db.masterPinHash)) return true;
      if (normalized !== clean && timingSafeCompareStr(hashPasswordSync(normalized, db.masterPinSalt), db.masterPinHash)) return true;
    } catch {}

    try {
      const shaClean = crypto.createHash('sha256').update(clean).digest('hex');
      const shaNorm = crypto.createHash('sha256').update(normalized).digest('hex');
      if (timingSafeCompareStr(shaClean, db.masterPinHash) || timingSafeCompareStr(shaNorm, db.masterPinHash)) return true;

      const shaWithSaltClean = crypto.createHash('sha256').update(`${clean}:${db.masterPinSalt}`).digest('hex');
      const shaWithSaltNorm = crypto.createHash('sha256').update(`${normalized}:${db.masterPinSalt}`).digest('hex');
      if (
        timingSafeCompareStr(shaWithSaltClean, db.masterPinHash) ||
        timingSafeCompareStr(shaWithSaltNorm, db.masterPinHash)
      ) {
        return true;
      }
    } catch {}
  }

  // 2. Server environment variable MASTER_ADMIN_PASSWORD check (never overwrites existing stored hash)
  const envMaster = sanitizePasswordInput(getConfiguredEnvMasterPassword());
  if (envMaster) {
    if (
      timingSafeCompareStr(clean, envMaster) ||
      timingSafeCompareStr(normalized, normalizeArabicDigits(envMaster))
    ) {
      return true;
    }
  }

  return false;
}

interface FirebaseSuperAdminPasswordCheckResult {
  matched: boolean;
  verified?: VerifiedFirebaseToken;
  idToken?: string;
  rateLimited?: boolean;
  userDisabled?: boolean;
  serviceUnavailable?: boolean;
}

async function signInFirebaseBootstrapAdminWithPassword(
  email: string,
  candidatePassword: string
): Promise<{
  ok: boolean;
  status: number;
  data: any;
  errorCode: string;
  networkError: boolean;
}> {
  if (!FIREBASE_AUTH_API_KEY) {
    return { ok: false, status: 500, data: null, errorCode: 'MISSING_API_KEY', networkError: true };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${IDENTITY_TOOLKIT_SIGNIN_URL}?key=${encodeURIComponent(FIREBASE_AUTH_API_KEY)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        email,
        password: candidatePassword,
        returnSecureToken: true,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    const rawError = String(data?.error?.message || data?.error?.errors?.[0]?.message || '').trim();
    const errorCode = rawError.split(':')[0].trim().toUpperCase();
    return {
      ok: res.ok,
      status: res.status,
      data,
      errorCode,
      networkError: res.status >= 500,
    };
  } catch {
    return { ok: false, status: 0, data: null, errorCode: 'NETWORK_ERROR', networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Authoritatively verifies the EXISTING Super Admin's Firebase Authentication password
 * (without creating any new account or modifying any Firebase/Firestore data), and
 * cryptographically validates the returned RS256 ID token against Google's SecureToken certs.
 */
async function verifySuperAdminViaFirebaseAuth(
  rawPassword: string
): Promise<FirebaseSuperAdminPasswordCheckResult> {
  const clean = sanitizePasswordInput(rawPassword);
  if (!clean || clean.length < 6) {
    return { matched: false };
  }

  const bootstrapEmail = getBootstrapSuperAdminEmail().trim().toLowerCase();
  if (!bootstrapEmail) {
    return { matched: false };
  }

  const normalized = normalizeArabicDigits(clean);
  const candidates = normalized !== clean ? [clean, normalized] : [clean];

  for (const candidate of candidates) {
    const signInRes = await signInFirebaseBootstrapAdminWithPassword(bootstrapEmail, candidate);
    if (signInRes.ok && signInRes.data?.idToken) {
      try {
        const idToken = String(signInRes.data.idToken).trim();
        const verified = await verifyFirebaseIdToken(idToken);
        if (verified.emailVerified && verified.email.toLowerCase() === bootstrapEmail) {
          return { matched: true, verified, idToken };
        }
      } catch {
        return { matched: false, serviceUnavailable: true };
      }
      return { matched: false };
    }

    if (signInRes.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
      return { matched: false, rateLimited: true };
    }
    if (signInRes.errorCode === 'USER_DISABLED') {
      return { matched: false, userDisabled: true };
    }
    if (signInRes.networkError || signInRes.errorCode === 'MISSING_API_KEY') {
      return { matched: false, serviceUnavailable: true };
    }
    if (signInRes.errorCode === 'OPERATION_NOT_ALLOWED' || signInRes.errorCode === 'EMAIL_NOT_FOUND') {
      // No need to retry second digit variant if email/password is not set for this account
      return { matched: false };
    }
  }

  return { matched: false };
}

/**
 * Automatically recovers the Super Admin's salted scrypt hash+salt from GCP Secret Manager
 * or the Super-Admin-only Encrypted Cloud Vault (`platform_settings/secure_secrets_vault`)
 * whenever local disk credentials are missing or older (e.g., after container restart/redeploy).
 */
export async function hydrateMasterCredentialsFromCloudIfMissing(
  dbOverride?: PlatformIdentityDatabase
): Promise<PlatformIdentityDatabase> {
  const db = dbOverride || loadPlatformIdentityDatabase(true);
  try {
    const cloudResult = await fetchMasterAdminHashFromCloudVault();
    if (cloudResult.found && cloudResult.record) {
      const localCredTs = Date.parse(db.credentialsUpdatedAt || '0') || 0;
      const cloudCredTs =
        Date.parse(cloudResult.record.credentialsUpdatedAt || cloudResult.record.updatedAt || '0') || 0;
      const shouldAdoptCloud =
        !db.masterPinHash || !db.masterPinSalt || (cloudCredTs > 0 && cloudCredTs > localCredTs);

      if (shouldAdoptCloud) {
        db.masterPinHash = cloudResult.record.hash;
        db.masterPinSalt = cloudResult.record.salt;
        db.isPinCustomized = true;
        db.credentialsUpdatedAt =
          cloudResult.record.credentialsUpdatedAt ||
          cloudResult.record.updatedAt ||
          db.credentialsUpdatedAt ||
          new Date().toISOString();
        savePlatformIdentityDatabase(db);
      }
    } else if (db.masterPinHash && db.masterPinSalt) {
      // Best-effort backfill into cloud vault when a verified Super Admin Firebase session is active
      const fbCtx = getActiveFirebaseAuthContext();
      if (fbCtx.verified && fbCtx.emailVerified && fbCtx.verifiedAdminRole === 'master_super_admin') {
        void persistMasterAdminHashToCloudVault({
          hash: db.masterPinHash,
          salt: db.masterPinSalt,
          credentialsUpdatedAt: db.credentialsUpdatedAt || db.updatedAt,
          actorName: fbCtx.name || db.updatedBy || 'Super Admin',
        }).catch(() => {});
      }
    }
  } catch {
    // Non-fatal: continue with local credentials
  }
  return db;
}

let inMemoryIdentityDb: PlatformIdentityDatabase | null = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function normalizeParsedIdentityRecord(parsed: any): PlatformIdentityDatabase {
  const rawName = parsed.platformName || DEFAULT_PLATFORM_NAME;
  const normalizedName =
    rawName === 'منظومة الجنى الرقمية للعمل الجمعوي'
      ? DEFAULT_PLATFORM_NAME
      : String(rawName)
          .replace(/\byoux\b/gi, 'SYOMAX')
          .replace(/\bsyoumax\b/gi, 'SYOMAX')
          .replace(/\bAljana\b/gi, 'SYOMAX');
  return {
    platformName: normalizedName,
    platformLogo: typeof parsed.platformLogo === 'string' ? parsed.platformLogo : '',
    whatsapp: parsed.whatsapp || DEFAULT_WHATSAPP,
    associationsWhatsapp: parsed.associationsWhatsapp || parsed.whatsapp || DEFAULT_WHATSAPP,
    masterPinHash: typeof parsed.masterPinHash === 'string' && parsed.masterPinHash.trim() ? parsed.masterPinHash.trim() : undefined,
    masterPinSalt: typeof parsed.masterPinSalt === 'string' && parsed.masterPinSalt.trim() ? parsed.masterPinSalt.trim() : undefined,
    isPinCustomized: Boolean(parsed.isPinCustomized || (parsed.masterPinHash && parsed.masterPinSalt)),
    credentialsUpdatedAt: parsed.credentialsUpdatedAt,
    updatedAt: parsed.updatedAt || '1970-01-01T00:00:00.000Z',
    updatedBy: parsed.updatedBy || 'Super Admin',
  };
}

function getIdentityTimestampMs(rec?: PlatformIdentityDatabase | null): number {
  if (!rec || !rec.updatedAt) return 0;
  const ts = Date.parse(rec.updatedAt);
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

export function loadPlatformIdentityDatabase(forceFresh = false): PlatformIdentityDatabase {
  if (!forceFresh && inMemoryIdentityDb) {
    return inMemoryIdentityDb;
  }
  ensureDataDir();

  try {
    const candidates = readAllVaultFileCandidates(DB_FILENAME);
    let bestRecord: PlatformIdentityDatabase | null = null;
    let bestSource: 'primary' | 'mirror' | null = null;
    let bestTs = -1;
    let primaryRecord: PlatformIdentityDatabase | null = null;
    let fallbackPinRecord: PlatformIdentityDatabase | null = null;

    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c.content);
        if (!parsed || typeof parsed !== 'object') continue;
        const normalized = normalizeParsedIdentityRecord(parsed);
        if (c.source === 'primary') {
          primaryRecord = normalized;
        }
        if (normalized.masterPinHash && normalized.masterPinSalt) {
          if (
            !fallbackPinRecord ||
            getIdentityTimestampMs(normalized) >= getIdentityTimestampMs(fallbackPinRecord)
          ) {
            fallbackPinRecord = normalized;
          }
        }
        const ts = getIdentityTimestampMs(normalized);
        const isBetter =
          !bestRecord ||
          ts > bestTs ||
          (ts === bestTs && Boolean(normalized.platformLogo) && !bestRecord.platformLogo) ||
          (ts === bestTs && c.source === 'primary' && bestSource !== 'primary');
        if (isBetter) {
          bestTs = ts;
          bestRecord = normalized;
          bestSource = c.source;
        }
      } catch {
        // Skip malformed candidate
      }
    }

    if (bestRecord) {
      // Preserve stored master credentials from mirror if primary was cold-reset, without ever reverting a newer logo
      const pinSource =
        (bestRecord.masterPinHash && bestRecord.masterPinSalt ? bestRecord : null) ||
        (primaryRecord?.masterPinHash && primaryRecord?.masterPinSalt ? primaryRecord : null) ||
        fallbackPinRecord;

      const merged: PlatformIdentityDatabase = {
        ...bestRecord,
        masterPinHash: bestRecord.masterPinHash || pinSource?.masterPinHash,
        masterPinSalt: bestRecord.masterPinSalt || pinSource?.masterPinSalt,
        isPinCustomized: Boolean(
          bestRecord.isPinCustomized ||
            pinSource?.isPinCustomized ||
            ((bestRecord.masterPinHash || pinSource?.masterPinHash) &&
              (bestRecord.masterPinSalt || pinSource?.masterPinSalt))
        ),
        credentialsUpdatedAt: bestRecord.credentialsUpdatedAt || pinSource?.credentialsUpdatedAt,
      };

      inMemoryIdentityDb = merged;
      if (bestSource === 'mirror' && (!primaryRecord || getIdentityTimestampMs(primaryRecord) < bestTs)) {
        // Auto-heal stale local ./data copy from newer intact persistent mirror
        savePlatformIdentityDatabase(merged);
      }
      return inMemoryIdentityDb;
    }
  } catch (err) {
    console.error('[PlatformIdentityDB] Error reading DB:', err);
  }

  const envMaster = getConfiguredEnvMasterPassword();
  const initialCreds = envMaster ? hashPasswordScrypt(normalizeArabicDigits(envMaster)) : null;

  inMemoryIdentityDb = {
    platformName: DEFAULT_PLATFORM_NAME,
    platformLogo: DEFAULT_PLATFORM_LOGO_FALLBACK,
    whatsapp: DEFAULT_WHATSAPP,
    associationsWhatsapp: DEFAULT_WHATSAPP,
    ...(initialCreds
      ? {
          masterPinHash: initialCreds.hash,
          masterPinSalt: initialCreds.salt,
          isPinCustomized: true,
        }
      : { isPinCustomized: false }),
    updatedAt: '1970-01-01T00:00:00.000Z',
    updatedBy: 'System',
  };
  savePlatformIdentityDatabase(inMemoryIdentityDb);
  return inMemoryIdentityDb;
}

export function savePlatformIdentityDatabase(db: PlatformIdentityDatabase): void {
  ensureDataDir();
  try {
    const sanitized = writeJsonFileAtomicSync(DB_FILE, db, 'platform_logo');
    inMemoryIdentityDb = sanitized;
    // Mirror atomically to persistent directories outside the release folder (survives Hostinger redeploys)
    writeVaultFileWithPersistentMirror(DB_FILENAME, JSON.stringify(sanitized, null, 2));
  } catch (err) {
    console.error('[PlatformIdentityDB] Error saving to disk:', err);
    throw new Error('تعذر حفظ بيانات هوية المنصة في قاعدة البيانات الدائمة');
  }
}

function readBody(req: IncomingMessage): Promise<any> {
  return readLargeJsonBody(req, 100 * 1024 * 1024);
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

const IMAGES_DIR = path.join(DATA_DIR, 'images');

export async function syncPlatformIdentityToCloud(db: PlatformIdentityDatabase): Promise<boolean> {
  const nowIso = db.updatedAt || new Date().toISOString();
  return saveDocToFirebaseServer('platform_identity', 'main', {
    platformName: db.platformName,
    platformLogo: db.platformLogo || '',
    whatsapp: db.whatsapp || DEFAULT_WHATSAPP,
    associationsWhatsapp: db.associationsWhatsapp || db.whatsapp || DEFAULT_WHATSAPP,
    hasCustomPin: Boolean(db.isPinCustomized),
    updatedAt: nowIso,
    updatedBy: db.updatedBy || 'Super Admin',
    _updatedAt: nowIso,
  });
}

let lastCloudReconcileAt = 0;
const CLOUD_RECONCILE_TTL_MS = 2000;

async function reconcilePlatformIdentityWithCloud(
  localDb: PlatformIdentityDatabase,
  force = false
): Promise<PlatformIdentityDatabase> {
  const isColdLocal = localDb.updatedAt === '1970-01-01T00:00:00.000Z';
  const now = Date.now();
  if (!force && !isColdLocal && now - lastCloudReconcileAt < CLOUD_RECONCILE_TTL_MS) {
    return localDb;
  }
  lastCloudReconcileAt = now;

  try {
    const cloudDoc = await getDocFromFirebaseServer<any>('platform_identity', 'main');
    if (cloudDoc && typeof cloudDoc === 'object') {
      const cloudTs = new Date(cloudDoc.updatedAt || cloudDoc._updatedAt || 0).getTime();
      const localTs = isColdLocal ? 0 : new Date(localDb.updatedAt || 0).getTime();

      if (isColdLocal || cloudTs > localTs) {
        let changed = false;
        if (typeof cloudDoc.platformLogo === 'string' && cloudDoc.platformLogo !== localDb.platformLogo) {
          localDb.platformLogo = cloudDoc.platformLogo;
          changed = true;
        }
        if (typeof cloudDoc.platformName === 'string' && cloudDoc.platformName.trim() && cloudDoc.platformName !== localDb.platformName) {
          localDb.platformName = cloudDoc.platformName.trim();
          changed = true;
        }
        if (typeof cloudDoc.whatsapp === 'string' && cloudDoc.whatsapp.trim() && cloudDoc.whatsapp !== localDb.whatsapp) {
          localDb.whatsapp = cloudDoc.whatsapp.trim();
          changed = true;
        }
        if (
          typeof cloudDoc.associationsWhatsapp === 'string' &&
          cloudDoc.associationsWhatsapp.trim() &&
          cloudDoc.associationsWhatsapp !== localDb.associationsWhatsapp
        ) {
          localDb.associationsWhatsapp = cloudDoc.associationsWhatsapp.trim();
          changed = true;
        }
        if (changed || isColdLocal) {
          localDb.updatedAt = cloudDoc.updatedAt || cloudDoc._updatedAt || new Date().toISOString();
          localDb.updatedBy = cloudDoc.updatedBy || localDb.updatedBy || 'Super Admin';
          savePlatformIdentityDatabase(localDb);
        }
      }
    }
  } catch (err) {
    console.warn('[PlatformIdentityDB] Cloud reconcile notice:', err);
  }
  return localDb;
}

async function saveBase64Logo(dataUrl: string, uploadedBy = 'Super Admin'): Promise<string> {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return dataUrl;
  }
  try {
    if (!fs.existsSync(IMAGES_DIR)) {
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
    }
    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) return dataUrl;

    const declaredMime = match[1].toLowerCase().trim();
    const buffer = Buffer.from(match[2], 'base64');
    const check = validateSafeUploadedBuffer(buffer, declaredMime, 'platform-logo', { allowVideo: false });
    if (!check.ok || check.kind !== 'image') {
      return dataUrl;
    }

    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const filename = `platform-logo-${hash}${check.ext}`;
    const filePath = resolveContainedPath(IMAGES_DIR, filename);
    if (!filePath) return dataUrl;

    if (!fs.existsSync(filePath)) {
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, filePath);
    }

    for (const mirrorBase of getPersistentMirrorDirs()) {
      try {
        const mirrorImagesDir = path.join(mirrorBase, 'images');
        if (!fs.existsSync(mirrorImagesDir)) {
          fs.mkdirSync(mirrorImagesDir, { recursive: true, mode: 0o700 });
        }
        const mirrorFile = path.join(mirrorImagesDir, filename);
        if (!fs.existsSync(mirrorFile)) {
          const tmpMirror = `${mirrorFile}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmpMirror, buffer);
          fs.renameSync(tmpMirror, mirrorFile);
        }
      } catch {
        // Non-fatal
      }
    }

    const imageUrl = `/api/images/${filename}`;
    await persistFileToCloudFirestore(buffer, {
      filename,
      originalName: filename,
      mimeType: check.mime,
      size: buffer.length,
      url: imageUrl,
      tenantId: 'portal',
      category: 'logos',
      uploadedBy,
      uploadedByUid: 'super_admin',
    });

    return imageUrl;
  } catch (err) {
    console.error('[PlatformIdentityDB] Error saving base64 logo:', err);
    return dataUrl;
  }
}

export async function handlePlatformIdentityApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/platform-identity') && !url.startsWith('/api/platform-admin/')) {
    return false;
  }

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  const db = loadPlatformIdentityDatabase(true);

  // 1. GET /api/platform-identity: Publicly accessible basic info (Name, Logo, WhatsApp, hasCustomPin)
  if (req.method === 'GET' && (url === '/api/platform-identity' || url.startsWith('/api/platform-identity?'))) {
    const reconciled = await reconcilePlatformIdentityWithCloud(db);
    await hydrateMasterCredentialsFromCloudIfMissing(reconciled);
    const needsMasterPasswordSetup = !hasConfiguredMasterCredentials(reconciled);
    const publicSettings: PlatformIdentitySettings & { needsMasterPasswordSetup?: boolean } = {
      platformName: reconciled.platformName,
      platformLogo: reconciled.platformLogo || DEFAULT_PLATFORM_LOGO_FALLBACK,
      whatsapp: reconciled.whatsapp || DEFAULT_WHATSAPP,
      associationsWhatsapp: reconciled.associationsWhatsapp || reconciled.whatsapp || DEFAULT_WHATSAPP,
      hasCustomPin: Boolean(reconciled.isPinCustomized),
      needsMasterPasswordSetup,
      updatedAt: reconciled.updatedAt,
      updatedBy: reconciled.updatedBy,
    };
    sendJson(res, 200, {
      success: true,
      identity: publicSettings,
      needsMasterPasswordSetup,
    }, req);
    return true;
  }

  // 1b. GET /api/platform-admin/verify-session: Authoritative server check of active Master/Sub-Admin Bearer session
  if (
    req.method === 'GET' &&
    (url === '/api/platform-admin/verify-session' || url.startsWith('/api/platform-admin/verify-session?'))
  ) {
    const caller = resolveVerifiedCaller(req);
    if (!caller || (caller.role !== 'master_super_admin' && caller.role !== 'platform_sub_admin')) {
      sendJson(res, 401, {
        success: false,
        valid: false,
        error: 'انتهت صلاحية الجلسة أو الرمز غير صالح، يرجى تسجيل الدخول مجدداً.',
      }, req);
      return true;
    }
    let refreshedToken: string | undefined;
    if (caller.tokenPayload.loginOrigin === 'firebase_verified' && caller.role === 'master_super_admin') {
      refreshedToken = signAuthSessionToken({
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: caller.subjectId || 'super_admin',
        loginOrigin: 'firebase_verified',
      });
    }
    sendJson(res, 200, {
      success: true,
      valid: true,
      role: caller.role === 'master_super_admin' ? 'super_admin' : 'secondary_admin',
      isMaster: caller.role === 'master_super_admin',
      subjectId: caller.subjectId,
      displayName: caller.displayName,
      permissions: caller.platformPermissions,
      ...(refreshedToken ? { authToken: refreshedToken } : {}),
    }, req);
    return true;
  }

  // 1c. POST /api/platform-admin/firebase-login: Verified Google/Firebase Auth login for Bootstrap Super Admin
  if (req.method === 'POST' && url.startsWith('/api/platform-admin/firebase-login')) {
    if (!enforceRateLimit(req, res, 'platform_login', 15, 15 * 60_000)) {
      return true;
    }
    try {
      const body = await readBody(req);
      const idToken = String(body.idToken || '').trim();
      if (!idToken) {
        sendJson(res, 400, { success: false, error: 'رمز مصادقة Google/Firebase مفقود.' }, req);
        return true;
      }

      const verified = await verifyFirebaseIdToken(idToken);
      const bootstrapEmail = getBootstrapSuperAdminEmail().toLowerCase();

      // Verify either Bootstrap Super Admin email OR authoritative Firestore admins/{uid} record
      const isAuthorizedSuperAdmin = await runWithFirebaseAuthContext(idToken, async () => {
        const ctx = getActiveFirebaseAuthContext();
        const allowed =
          Boolean(verified.emailVerified) &&
          (verified.email.toLowerCase() === bootstrapEmail ||
            ctx.verifiedAdminRole === 'master_super_admin');
        if (allowed) {
          await hydrateMasterCredentialsFromCloudIfMissing(db);
        }
        return allowed;
      });

      if (!isAuthorizedSuperAdmin) {
        appendPlatformAuditLog({
          adminId: verified.uid || 'unknown',
          adminName: verified.email || 'محاولة مجهولة',
          adminPhone: '',
          adminRole: 'secondary_admin',
          action: 'محاولة دخول بحساب Google غير مصرح',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'failed',
          details: 'محاولة تسجيل دخول عبر Firebase Auth بحساب غير مخول لصلاحية المشرف العام',
        });
        sendJson(res, 403, {
          success: false,
          verified: false,
          errorCode: 'ACCESS_DENIED',
          error: 'هذا الحساب غير مخول للوصول إلى صلاحيات المشرف العام (Super Admin). يرجى استخدام البريد الإلكتروني المعتمد للمشرف العام.',
        }, req);
        return true;
      }

      appendPlatformAuditLog({
        adminId: 'super-admin',
        adminName: verified.name || 'الأدمين الرئيسي (Super Admin)',
        adminPhone: '',
        adminRole: 'super_admin',
        action: 'تسجيل الدخول إلى الإدارة العامة عبر Google/Firebase',
        actionKey: 'login',
        targetItem: 'لوحة الإدارة العامة للمنصة',
        result: 'success',
        details: 'تسجيل دخول موثق للمشرف العام عبر حساب Google المعتمد (Firebase Auth)',
      });

      const authToken = signAuthSessionToken({
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: 'super_admin',
        loginOrigin: 'firebase_verified',
      });

      sendJson(res, 200, {
        success: true,
        verified: true,
        role: 'super_admin',
        authToken,
        needsMasterPasswordSetup: !hasConfiguredMasterCredentials(db),
        session: {
          isMaster: true,
          role: 'super_admin',
          username: verified.email,
          fullName: verified.name || 'الأدمين الرئيسي (Super Admin)',
          token: authToken,
        },
        message: 'تم تسجيل الدخول إلى الإدارة العامة للمنصة بنجاح عبر حساب المشرف العام المعتمد ✅',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 401, {
        success: false,
        verified: false,
        errorCode: 'FIREBASE_AUTH_FAILED',
        error: err?.message || 'فشل التحقق من هوية حساب Google/Firebase.',
      }, req);
      return true;
    }
  }

  // 1d. POST /api/platform-admin/bootstrap-claim: Strict ONE-TIME setup ONLY when no Super Admin password exists anywhere
  if (req.method === 'POST' && url.startsWith('/api/platform-admin/bootstrap-claim')) {
    if (!enforceRateLimit(req, res, 'platform_bootstrap', 10, 15 * 60_000)) {
      return true;
    }
    try {
      await hydrateMasterCredentialsFromCloudIfMissing(db);

      if (hasConfiguredMasterCredentials(db)) {
        sendJson(res, 403, {
          success: false,
          errorCode: 'ALREADY_CONFIGURED',
          error: 'تم تفعيل كلمة مرور المشرف العام مسبقاً. يرجى تسجيل الدخول بكلمة المرور المعتمدة أو عبر حساب Google للمشرف العام.',
        }, req);
        return true;
      }

      const body = await readBody(req);
      const rawPassword = sanitizePasswordInput(body.password || body.newPin || '');
      const confirmPassword = sanitizePasswordInput(body.confirmPassword || body.confirmPin || '');

      if (!rawPassword || rawPassword.length < 8) {
        sendJson(res, 400, {
          success: false,
          errorCode: 'WEAK_PASSWORD',
          error: 'يجب أن تتكون كلمة مرور المشرف العام من 8 أحرف أو أرقام على الأقل.',
        }, req);
        return true;
      }
      if (rawPassword !== confirmPassword) {
        sendJson(res, 400, {
          success: false,
          errorCode: 'PASSWORD_MISMATCH',
          error: 'تأكيد كلمة المرور غير متطابق.',
        }, req);
        return true;
      }

      const cleanPin = normalizeArabicDigits(rawPassword);
      const { hash: newHash, salt: newSalt } = hashPasswordScrypt(cleanPin);
      const nowIso = new Date().toISOString();

      db.masterPinHash = newHash;
      db.masterPinSalt = newSalt;
      db.isPinCustomized = true;
      db.credentialsUpdatedAt = nowIso;
      db.updatedAt = nowIso;
      db.updatedBy = 'Super Admin';
      savePlatformIdentityDatabase(db);

      await persistMasterAdminHashToCloudVault({
        hash: newHash,
        salt: newSalt,
        credentialsUpdatedAt: nowIso,
        actorName: 'Super Admin',
      }).catch(() => {});

      const authToken = signAuthSessionToken({
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: 'super_admin',
        loginOrigin: 'main_portal_admin',
      });

      appendPlatformAuditLog({
        adminId: 'super-admin',
        adminName: 'الأدمين الرئيسي (Super Admin)',
        adminPhone: '',
        adminRole: 'super_admin',
        action: 'تفعيل وحفظ كلمة مرور المشرف العام في الخزنة الدائمة',
        actionKey: 'platform_identity_edit',
        targetItem: 'لوحة الإدارة العامة للمنصة',
        result: 'success',
        details: 'تم إعداد وحفظ كلمة مرور المشرف العام المشفرة بخوارزمية scrypt في الخزنة الدائمة للخادم',
      });

      sendJson(res, 200, {
        success: true,
        verified: true,
        role: 'super_admin',
        authToken,
        session: {
          isMaster: true,
          role: 'super_admin',
          username: 'Master Super Admin',
          fullName: 'الأدمين الرئيسي (Super Admin)',
          token: authToken,
        },
        message: 'تم تفعيل وحفظ كلمة مرور المشرف العام بشكل دائم وتسجيل الدخول بنجاح ✅',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, {
        success: false,
        errorCode: 'SERVER_ERROR',
        error: err?.message || 'تعذر تفعيل كلمة مرور المشرف العام.',
      }, req);
      return true;
    }
  }

  // 2. POST /api/platform-identity/verify-pin OR /api/platform-admin/unified-login OR /api/platform-identity/unified-login
  if (
    req.method === 'POST' &&
    (url.startsWith('/api/platform-identity/verify-pin') ||
     url.startsWith('/api/platform-admin/unified-login') ||
     url.startsWith('/api/platform-identity/unified-login'))
  ) {
    if (!enforceRateLimit(req, res, 'platform_login', 15, 15 * 60_000)) {
      return true;
    }
    try {
      const body = await readBody(req);
      const inputPassword = sanitizePasswordInput(body.password || body.pin || '');

      if (!inputPassword) {
        sendJson(res, 400, {
          success: false,
          errorCode: 'EMPTY_PASSWORD',
          error: 'يرجى إدخال كلمة المرور أولاً.',
        }, req);
        return true;
      }

      // Auto-hydrate stored Super Admin hash from GCP Secret Manager / Cloud Vault if missing locally
      await hydrateMasterCredentialsFromCloudIfMissing(db);

      // Step A1: Check if password matches Super Admin Master Credential (local/mirror/cloud scrypt or env var)
      const isSuperAdmin = isMasterPasswordMatch(inputPassword, db);

      if (isSuperAdmin) {
        // Transparently upgrade legacy SHA-256 hash to strong scrypt on login (without baking env-only passwords to disk)
        if (db.masterPinHash && !String(db.masterPinHash).startsWith('scrypt$')) {
          const upgraded = hashPasswordScrypt(normalizeArabicDigits(inputPassword));
          db.masterPinHash = upgraded.hash;
          db.masterPinSalt = upgraded.salt;
          db.isPinCustomized = true;
          db.updatedAt = new Date().toISOString();
          savePlatformIdentityDatabase(db);
        }

        if (db.masterPinHash && db.masterPinSalt) {
          void persistMasterAdminHashToCloudVault({
            hash: db.masterPinHash,
            salt: db.masterPinSalt,
            credentialsUpdatedAt: db.credentialsUpdatedAt || db.updatedAt,
            actorName: 'Super Admin',
          }).catch(() => {});
        }

        appendPlatformAuditLog({
          adminId: 'super-admin',
          adminName: 'الأدمين الرئيسي (Super Admin)',
          adminPhone: '',
          adminRole: 'super_admin',
          action: 'تسجيل الدخول إلى الإدارة العامة للمنصة',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'success',
          details: 'تسجيل دخول ناجح للأدمين الرئيسي عبر حقل الدخول الموحد',
        });

        const authToken = signAuthSessionToken({
          role: 'master_super_admin',
          tenantId: '*',
          subjectId: 'super_admin',
          loginOrigin: 'main_portal_admin',
        });

        sendJson(res, 200, {
          success: true,
          verified: true,
          role: 'super_admin',
          authToken,
          session: {
            isMaster: true,
            role: 'super_admin',
            username: 'Master Super Admin',
            fullName: 'الأدمين الرئيسي (Super Admin)',
            token: authToken,
          },
          message: 'تم تسجيل الدخول إلى الإدارة العامة للمنصة بنجاح',
        }, req);
        return true;
      }

      // Step A2: Authoritative Firebase Authentication verification for the EXISTING Super Admin email
      // Works across all browsers/devices/cold containers without creating or modifying any Firebase account
      const firebaseAuthCheck = await verifySuperAdminViaFirebaseAuth(inputPassword);
      if (firebaseAuthCheck.matched && firebaseAuthCheck.verified && firebaseAuthCheck.idToken) {
        // Hydrate any cloud-vault Master PIN hash under this verified Super Admin Firebase token (never overwrites existing hash)
        await runWithFirebaseAuthContext(firebaseAuthCheck.idToken, async () => {
          await hydrateMasterCredentialsFromCloudIfMissing(db);
        }).catch(() => {});

        appendPlatformAuditLog({
          adminId: 'super-admin',
          adminName: firebaseAuthCheck.verified.name || 'الأدمين الرئيسي (Super Admin)',
          adminPhone: '',
          adminRole: 'super_admin',
          action: 'تسجيل الدخول إلى الإدارة العامة للمنصة عبر Firebase Auth',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'success',
          details: 'تسجيل دخول موثق للأدمين الرئيسي عبر التحقق السحابي المباشر في Firebase Authentication',
        });

        const authToken = signAuthSessionToken({
          role: 'master_super_admin',
          tenantId: '*',
          subjectId: 'super_admin',
          loginOrigin: 'firebase_verified',
        });

        sendJson(res, 200, {
          success: true,
          verified: true,
          role: 'super_admin',
          authToken,
          session: {
            isMaster: true,
            role: 'super_admin',
            username: firebaseAuthCheck.verified.email || 'Master Super Admin',
            fullName: firebaseAuthCheck.verified.name || 'الأدمين الرئيسي (Super Admin)',
            token: authToken,
          },
          message: 'تم تسجيل الدخول إلى الإدارة العامة للمنصة بنجاح',
        }, req);
        return true;
      }

      if (firebaseAuthCheck.rateLimited) {
        sendJson(res, 429, {
          success: false,
          verified: false,
          errorCode: 'TOO_MANY_ATTEMPTS',
          error: 'تم تقييد محاولات الدخول مؤقتاً بسبب كثرة المحاولات. يرجى الانتظار بضع دقائق ثم إعادة المحاولة.',
        }, req);
        return true;
      }

      if (firebaseAuthCheck.userDisabled) {
        sendJson(res, 403, {
          success: false,
          verified: false,
          errorCode: 'ACCOUNT_DISABLED',
          error: 'حساب المدير الرئيسي معطّل حالياً في Firebase Authentication. يرجى التحقق من حالة الحساب.',
        }, req);
        return true;
      }

      // Step B: Check if password matches any Secondary Admin in database
      const normInput = normalizeArabicDigits(inputPassword);
      const subDb = loadPlatformSubAdminsDatabase();
      const matchedSubAdmin = subDb.subAdmins.find((admin) => {
        if (!admin.passwordHash) return false;
        if (verifyPasswordHashServer(inputPassword, admin.passwordHash, admin.passwordSalt).valid) return true;
        if (normInput !== inputPassword && verifyPasswordHashServer(normInput, admin.passwordHash, admin.passwordSalt).valid) return true;
        if (admin.passwordSalt) {
          const computedDirect = hashPasswordSync(inputPassword, admin.passwordSalt);
          if (timingSafeCompareStr(computedDirect, admin.passwordHash)) return true;
          const computedNorm = hashPasswordSync(normInput, admin.passwordSalt);
          if (timingSafeCompareStr(computedNorm, admin.passwordHash)) return true;
        }
        return false;
      });

      if (matchedSubAdmin) {
        if (matchedSubAdmin.status === 'inactive') {
          appendPlatformAuditLog({
            adminId: matchedSubAdmin.id,
            adminName: matchedSubAdmin.fullName,
            adminPhone: matchedSubAdmin.phone,
            adminRole: 'secondary_admin',
            action: 'محاولة تسجيل الدخول',
            actionKey: 'login',
            targetItem: 'لوحة الإدارة العامة للمنصة',
            result: 'failed',
            details: 'محاولة دخول مرفوضة لأن الحساب الإداري معطل حالياً من طرف الأدمين الرئيسي',
          });

          sendJson(res, 403, {
            success: false,
            verified: false,
            errorCode: 'ACCOUNT_INACTIVE',
            error: 'حسابك الإداري معطل حالياً من طرف الأدمين الرئيسي. يرجى مراجعة إدارة المنصة.',
          }, req);
          return true;
        }

        // Upgrade legacy SHA-256 hash to scrypt on login
        if (!String(matchedSubAdmin.passwordHash || '').startsWith('scrypt$')) {
          const upgraded = hashPasswordScrypt(inputPassword);
          matchedSubAdmin.passwordHash = upgraded.hash;
          matchedSubAdmin.passwordSalt = upgraded.salt;
        }
        matchedSubAdmin.lastLoginAt = new Date().toISOString();
        delete (matchedSubAdmin as any).plainPassword;
        savePlatformSubAdminsDatabase(subDb);

        appendPlatformAuditLog({
          adminId: matchedSubAdmin.id,
          adminName: matchedSubAdmin.fullName,
          adminPhone: matchedSubAdmin.phone,
          adminRole: 'secondary_admin',
          action: 'تسجيل الدخول إلى الإدارة العامة للمنصة',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'success',
          details: `تسجيل دخول ناجح للأدمن المساعد «${matchedSubAdmin.fullName}» عبر حقل الدخول الموحد`,
        });

        // CRITICAL: Never mint master_super_admin for a secondary admin — always mint scoped platform_sub_admin token!
        const authToken = signAuthSessionToken({
          role: 'platform_sub_admin',
          tenantId: '*',
          subjectId: matchedSubAdmin.id,
          loginOrigin: 'main_portal_admin',
        });

        const subSession = {
          isMaster: false,
          role: 'secondary_admin' as const,
          id: matchedSubAdmin.id,
          fullName: matchedSubAdmin.fullName,
          phone: matchedSubAdmin.phone,
          permissions: matchedSubAdmin.permissions,
          token: authToken,
        };

        sendJson(res, 200, {
          success: true,
          verified: true,
          role: 'secondary_admin',
          authToken,
          session: subSession,
          admin: {
            id: matchedSubAdmin.id,
            fullName: matchedSubAdmin.fullName,
            phone: matchedSubAdmin.phone,
            permissions: matchedSubAdmin.permissions,
          },
          message: `مرحباً بك يا ${matchedSubAdmin.fullName}، تم تسجيل دخول الأدمن المساعد بنجاح`,
        }, req);
        return true;
      }

      const hasServerMasterCreds = hasConfiguredMasterCredentials(db);

      appendPlatformAuditLog({
        adminId: 'unknown',
        adminName: 'محاولة مجهولة',
        adminPhone: '',
        adminRole: 'secondary_admin',
        action: 'محاولة تسجيل دخول فاشلة',
        actionKey: 'login',
        targetItem: 'لوحة الإدارة العامة للمنصة',
        result: 'failed',
        details: !hasServerMasterCreds
          ? 'محاولة دخول فاشلة: لا توجد كلمة مرور محلية محفوظة للمدير الرئيسي على الخادم ولم تتطابق مع حساب Firebase المعتمد'
          : 'محاولة دخول فاشلة بكلمة مرور غير مطابقة لأي حساب إداري',
      });

      if (!hasServerMasterCreds && firebaseAuthCheck.serviceUnavailable) {
        sendJson(res, 503, {
          success: false,
          verified: false,
          errorCode: 'AUTH_SERVICE_UNAVAILABLE',
          needsMasterPasswordSetup: true,
          error: 'تعذر الاتصال بخدمة المصادقة السحابية (Firebase) حالياً، ولا توجد كلمة مرور محلية محفوظة على الخادم. يرجى التحقق من الاتصال والمحاولة مرة أخرى.',
        }, req);
        return true;
      }

      if (!hasServerMasterCreds) {
        sendJson(res, 401, {
          success: false,
          verified: false,
          errorCode: 'MASTER_PASSWORD_NOT_CONFIGURED',
          needsMasterPasswordSetup: true,
          error: 'لم يتم العثور على كلمة مرور محفوظة للمدير الرئيسي على هذا الخادم بعد، ولم تتطابق كلمة المرور مع حساب Firebase المعتمد. يمكنك الدخول بحساب Google المعتمد للمشرف العام أو تفعيل كلمة مرورك المعتمدة لمرة واحدة.',
        }, req);
        return true;
      }

      sendJson(res, 401, {
        success: false,
        verified: false,
        errorCode: 'WRONG_PASSWORD',
        error: 'كلمة المرور غير صحيحة، يرجى التحقق من صحتها والمحاولة مرة أخرى.',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, {
        success: false,
        errorCode: 'SERVER_ERROR',
        error: err?.message || 'حدث خطأ داخلي في خادم المصادقة. يرجى المحاولة مرة أخرى.',
      }, req);
      return true;
    }
  }

  // ================= STRICT MASTER SUPER ADMIN JWT AUTH CHECK FOR MUTATIONS =================
  const masterCaller = requireMasterSuperAdmin(req, res);
  if (!masterCaller) {
    return true;
  }
  const auth = {
    isAuthorized: true,
    adminName: masterCaller.displayName || 'Super Admin',
  };

  // 3. POST /api/platform-identity/update-pin: Update Master Secret PIN
  if (req.method === 'POST' && url.startsWith('/api/platform-identity/update-pin')) {
    try {
      await hydrateMasterCredentialsFromCloudIfMissing(db);
      const body = await readBody(req);
      const currentPin = sanitizePasswordInput(body.currentPin || '');
      const newPin = sanitizePasswordInput(body.newPin || '');
      const confirmPin = sanitizePasswordInput(body.confirmPin || '');

      if (!newPin) {
        sendJson(res, 400, { success: false, error: 'يرجى إدخال الرمز السري الجديد' }, req);
        return true;
      }

      if (newPin.length < 8) {
        sendJson(res, 400, { success: false, error: 'يجب أن تتكون كلمة المرور الرئيسية من 8 أحرف أو أرقام على الأقل.' }, req);
        return true;
      }

      if (newPin !== confirmPin) {
        sendJson(res, 400, { success: false, error: 'تأكيد الرمز السري غير متطابق مع الرمز الجديد' }, req);
        return true;
      }

      if (db.isPinCustomized && db.masterPinHash && db.masterPinSalt) {
        if (!currentPin) {
          sendJson(res, 400, { success: false, error: 'يرجى إدخال الرمز السري الحالي للتحقق الأمني' }, req);
          return true;
        }
        const isCurrentValid = isMasterPasswordMatch(currentPin, db);
        if (!isCurrentValid) {
          sendJson(res, 401, { success: false, error: 'الرمز السري الحالي غير صحيح' }, req);
          return true;
        }
      }

      const cleanNewPin = normalizeArabicDigits(newPin);
      const { hash: newHash, salt: newSalt } = hashPasswordScrypt(cleanNewPin);
      const nowIso = new Date().toISOString();

      db.masterPinHash = newHash;
      db.masterPinSalt = newSalt;
      db.isPinCustomized = true;
      db.credentialsUpdatedAt = nowIso;
      db.updatedAt = nowIso;
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);

      const cloudVaultRes = await persistMasterAdminHashToCloudVault({
        hash: newHash,
        salt: newSalt,
        credentialsUpdatedAt: nowIso,
        actorName: auth.adminName,
      }).catch(() => ({ gcpSaved: false, firestoreVaultSaved: false }));

      // Issue fresh session token after revoking previous tokens via credentialsUpdatedAt
      const refreshedToken = signAuthSessionToken({
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: 'super_admin',
        loginOrigin: 'main_portal_admin',
      });

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: 'تعديل الرمز السري للمنصة',
        actionKey: 'platform_identity_edit',
        targetItem: 'رمز الدخول السري العام للمنصة (Master PIN)',
        result: 'success',
        details: `قام ${auth.adminName} بتحديث كلمة المرور الرئيسية للمنصة وتشفيرها بخوارزمية scrypt بنجاح`,
      });

      sendJson(res, 200, {
        success: true,
        message: 'تم حفظ وتحديث كلمة المرور الرئيسية بنجاح ✅',
        hasCustomPin: true,
        cloudSynced: Boolean(cloudVaultRes.gcpSaved || cloudVaultRes.firestoreVaultSaved),
        authToken: refreshedToken,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'فشل حفظ الرمز السري' }, req);
      return true;
    }
  }

  // 3b. POST /api/platform-identity/reset-pin: Reset Master Secret ONLY to configured environment variable (never hardcoded string)
  if (req.method === 'POST' && url.startsWith('/api/platform-identity/reset-pin')) {
    try {
      const envMaster = sanitizePasswordInput(getConfiguredEnvMasterPassword());
      if (!envMaster) {
        sendJson(res, 400, {
          success: false,
          error: 'لأسباب أمنية، يرجى تعيين كلمة المرور الجديدة عبر نموذج التحديث أو ضبط المتغير البيئي MASTER_ADMIN_PASSWORD على الخادم.',
        }, req);
        return true;
      }

      const { hash: newHash, salt: newSalt } = hashPasswordScrypt(normalizeArabicDigits(envMaster));
      const nowIso = new Date().toISOString();
      db.masterPinHash = newHash;
      db.masterPinSalt = newSalt;
      db.isPinCustomized = true;
      db.credentialsUpdatedAt = nowIso;
      db.updatedAt = nowIso;
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);

      await persistMasterAdminHashToCloudVault({
        hash: newHash,
        salt: newSalt,
        credentialsUpdatedAt: nowIso,
        actorName: auth.adminName,
      }).catch(() => {});

      const refreshedToken = signAuthSessionToken({
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: 'super_admin',
        loginOrigin: 'main_portal_admin',
      });

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: 'استعادة كلمة المرور المعتمدة للمنصة',
        actionKey: 'platform_identity_edit',
        targetItem: 'كلمة المرور الرئيسية للمنصة (Master Password)',
        result: 'success',
        details: `قام ${auth.adminName} بإعادة مزامنة كلمة المرور الرئيسية مع إعدادات الخادم الآمنة`,
      });

      sendJson(res, 200, {
        success: true,
        message: 'تمت استعادة كلمة المرور الرئيسية من إعدادات الخادم بنجاح ✅',
        hasCustomPin: true,
        authToken: refreshedToken,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'فشل استعادة الرمز الافتراضي' }, req);
      return true;
    }
  }

  // 4. POST /api/platform-identity/update-logo: Update Platform Logo
  if (req.method === 'POST' && url.startsWith('/api/platform-identity/update-logo')) {
    try {
      const body = await readBody(req);
      let logo = String(body.logo || '').trim();

      if (logo && (logo.startsWith('data:image/') || logo.startsWith('data:application/'))) {
        logo = await saveBase64Logo(logo, auth.adminName);
        if (logo.startsWith('data:')) {
          sendJson(res, 400, {
            success: false,
            error: 'تعذر حفظ ملف صورة الشعار. يُسمح فقط بملفات الصور الآمنة (PNG أو JPG أو WebP أو GIF).',
          }, req);
          return true;
        }
      }

      const nowIso = new Date().toISOString();
      db.platformLogo = logo;
      db.updatedAt = nowIso;
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);
      lastCloudReconcileAt = Date.now();

      const cloudIdentitySaved = await syncPlatformIdentityToCloud(db);

      let cloudPortalSaved = false;
      try {
        const portalSettings = loadPortalSettingsDatabase(true);
        portalSettings.logoUrl = db.platformLogo;
        portalSettings.texts.platformLogoUrl = db.platformLogo;
        portalSettings.lastUpdated = nowIso;
        portalSettings.updatedBy = auth.adminName;
        savePortalSettingsDatabase(portalSettings);
        cloudPortalSaved = await saveDocToFirebaseServer('portal_settings', 'main', {
          ...portalSettings,
          _updatedAt: nowIso,
        });
      } catch (syncErr) {
        console.warn('[PlatformIdentityDB] Could not sync logo to portal settings:', syncErr);
      }

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: logo ? 'تحديث شعار المنصة' : 'إزالة شعار المنصة',
        actionKey: 'platform_identity_edit',
        targetItem: 'شعار المنصة العام',
        result: 'success',
        details: logo ? `تم رفع وحفظ شعار جديد للمنصة بنجاح (${logo})` : 'تمت إزالة شعار المنصة والعودة للرمز الافتراضي',
      });

      const cloudPersisted = Boolean(cloudIdentitySaved && cloudPortalSaved);

      sendJson(res, 200, {
        success: true,
        logo: db.platformLogo,
        updatedAt: nowIso,
        cloudSynced: cloudPersisted,
        cloudPersisted,
        message: logo
          ? cloudPersisted
            ? 'تم حفظ وتحديث شعار المنصة بنجاح في قاعدة البيانات السحابية ✅'
            : 'تم حفظ شعار المنصة في الخادم الدائم (بانتظار ربط حساب Firebase للمزامنة السحابية)'
          : 'تمت إزالة شعار المنصة والعودة للشعار الافتراضي بنجاح ✅',
      }, req);
      return true;
    } catch (err: any) {
      console.error('[PlatformIdentityDB] Update logo error:', err);
      sendJson(res, 500, { success: false, error: err.message || 'فشل حفظ الشعار' }, req);
      return true;
    }
  }

  // 5. POST /api/platform-identity/update-name: Update Platform Name
  if (req.method === 'POST' && url.startsWith('/api/platform-identity/update-name')) {
    try {
      const body = await readBody(req);
      const newName = String(body.name || '').trim();

      if (!newName || newName.length < 2) {
        sendJson(res, 400, { success: false, error: 'يرجى إدخال اسم صحيح للمنصة (حرفين على الأقل)' }, req);
        return true;
      }

      const nowIso = new Date().toISOString();
      db.platformName = newName;
      db.updatedAt = nowIso;
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);
      lastCloudReconcileAt = Date.now();
      const cloudIdentitySaved = await syncPlatformIdentityToCloud(db);

      let cloudPortalSaved = true;
      try {
        const portalSettings = loadPortalSettingsDatabase(true);
        portalSettings.texts.headerBrandName = newName;
        portalSettings.texts.footerBrandName = `${newName} - Smart Multi-Association Platform`;
        portalSettings.lastUpdated = nowIso;
        portalSettings.updatedBy = auth.adminName;
        savePortalSettingsDatabase(portalSettings);
        cloudPortalSaved = await saveDocToFirebaseServer('portal_settings', 'main', {
          ...portalSettings,
          _updatedAt: nowIso,
        });
      } catch (syncErr) {
        cloudPortalSaved = false;
        console.warn('[PlatformIdentityDB] Could not sync to portal settings:', syncErr);
      }

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: 'تعديل اسم المنصة',
        actionKey: 'platform_identity_edit',
        targetItem: `اسم المنصة: ${newName}`,
        result: 'success',
        details: `قام ${auth.adminName} بتحديث اسم المنصة إلى «${newName}» وحفظه في قاعدة البيانات`,
      });

      const cloudPersisted = Boolean(cloudIdentitySaved && cloudPortalSaved);

      sendJson(res, 200, {
        success: true,
        platformName: db.platformName,
        updatedAt: nowIso,
        cloudSynced: cloudPersisted,
        cloudPersisted,
        message: cloudPersisted
          ? 'تم حفظ تعديل اسم المنصة بنجاح في قاعدة البيانات السحابية ✅'
          : 'تم حفظ تعديل اسم المنصة في الخادم الدائم (بانتظار ربط حساب Firebase للمزامنة السحابية)',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'فشل حفظ اسم المنصة' }, req);
      return true;
    }
  }

  // 6. POST /api/platform-identity/update-whatsapp: Update WhatsApp Phone (Super Admin only)
  if (req.method === 'POST' && url.startsWith('/api/platform-identity/update-whatsapp')) {
    try {
      const body = await readBody(req);
      const rawWhatsapp = String(body.whatsapp || '').trim();
      const cleaned = rawWhatsapp.replace(/[\s\-\(\)\.]/g, '');
      const digitsOnly = cleaned.replace(/^\+|^00/, '');
      if (!cleaned || !/^\+?[0-9]{7,18}$/.test(cleaned) || !/^[0-9]{7,18}$/.test(digitsOnly)) {
        sendJson(res, 400, {
          success: false,
          error: 'يرجى إدخال رقم واتساب دولي صحيح (أرقام فقط مع الرمز الدولي، مثال: 00212718861646 أو +212718861646)',
        }, req);
        return true;
      }

      db.whatsapp = cleaned;
      if (body.associationsWhatsapp) {
        const cleanedAssoc = String(body.associationsWhatsapp).trim().replace(/[\s\-\(\)\.]/g, '');
        const digitsAssoc = cleanedAssoc.replace(/^\+|^00/, '');
        if (/^\+?[0-9]{7,18}$/.test(cleanedAssoc) && /^[0-9]{7,18}$/.test(digitsAssoc)) {
          db.associationsWhatsapp = cleanedAssoc;
        }
      }
      db.updatedAt = new Date().toISOString();
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);
      lastCloudReconcileAt = Date.now();
      const cloudPersisted = await syncPlatformIdentityToCloud(db);

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: 'تعديل رقم واتساب الإدارة',
        actionKey: 'platform_identity_edit',
        targetItem: `رقم واتساب: ${cleaned}`,
        result: 'success',
        details: `قام ${auth.adminName} بتحديث رقم واتساب التواصل للإدارة العامة إلى «${cleaned}» وحفظه في قاعدة البيانات بشكل دائم`,
      });

      sendJson(res, 200, {
        success: true,
        whatsapp: db.whatsapp,
        associationsWhatsapp: db.associationsWhatsapp,
        updatedAt: db.updatedAt,
        cloudSynced: cloudPersisted,
        cloudPersisted,
        message: cloudPersisted
          ? 'تم حفظ وتحديث رقم واتساب إدارة المنصة بنجاح في قاعدة البيانات السحابية ✅'
          : 'تم حفظ رقم واتساب إدارة المنصة في الخادم الدائم (بانتظار ربط حساب Firebase للمزامنة السحابية)',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'فشل حفظ رقم واتساب' }, req);
      return true;
    }
  }

  // 7. POST /api/platform-identity/update-associations-whatsapp: Update Associations WhatsApp Phone (Super Admin only)
  if (
    req.method === 'POST' &&
    (url.startsWith('/api/platform-identity/update-associations-whatsapp') ||
      url.startsWith('/api/platform-identity/update-associations-phone'))
  ) {
    try {
      const body = await readBody(req);
      const rawWhatsapp = String(body.associationsWhatsapp || body.whatsapp || '').trim();
      const cleaned = rawWhatsapp.replace(/[\s\-\(\)\.]/g, '');
      const digitsOnly = cleaned.replace(/^\+|^00/, '');
      if (!cleaned || !/^\+?[0-9]{7,18}$/.test(cleaned) || !/^[0-9]{7,18}$/.test(digitsOnly)) {
        sendJson(res, 400, {
          success: false,
          error: 'يرجى إدخال رقم واتساب دولي صحيح للجمعيات (أرقام فقط مع الرمز الدولي، مثال: 00212718861646 أو +212718861646)',
        }, req);
        return true;
      }

      db.associationsWhatsapp = cleaned;
      db.updatedAt = new Date().toISOString();
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);
      lastCloudReconcileAt = Date.now();
      const cloudPersisted = await syncPlatformIdentityToCloud(db);

      appendPlatformAuditLog({
        adminId: 'super_admin',
        adminName: auth.adminName,
        adminRole: 'super_admin',
        action: 'تعديل رقم واتساب الجمعيات',
        actionKey: 'platform_identity_edit',
        targetItem: `رقم واتساب الجمعيات: ${cleaned}`,
        result: 'success',
        details: `قام ${auth.adminName} بتحديث «رقم واتساب الجمعيات » المعتمد في لوحات التحكم لزر «تواصل مع الإدارة» إلى «${cleaned}» وحفظه في قاعدة البيانات بشكل دائم`,
      });

      sendJson(res, 200, {
        success: true,
        associationsWhatsapp: db.associationsWhatsapp,
        whatsapp: db.whatsapp,
        updatedAt: db.updatedAt,
        cloudSynced: cloudPersisted,
        cloudPersisted,
        message: cloudPersisted
          ? 'تم حفظ وتحديث رقم واتساب الجمعيات بنجاح في قاعدة البيانات السحابية ✅'
          : 'تم حفظ رقم واتساب الجمعيات في الخادم الدائم (بانتظار ربط حساب Firebase للمزامنة السحابية)',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'فشل حفظ رقم واتساب الجمعيات' }, req);
      return true;
    }
  }

  sendJson(res, 404, { success: false, error: 'المسار المطلوب غير متوفر' }, req);
  return true;
}
