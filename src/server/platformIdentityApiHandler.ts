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
} from './firebaseServerStorage';
import {
  signAuthSessionToken,
  hashPasswordScrypt,
  verifyPasswordHashServer,
} from './authCrypto';
import {
  sendSecureJson,
  requireMasterSuperAdmin,
  enforceRateLimit,
  validateSafeUploadedBuffer,
  resolveContainedPath,
} from './securityMiddleware';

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
const DB_FILE = path.join(DATA_DIR, 'platform_identity_database.json');

const DEFAULT_PLATFORM_NAME = 'SYOMAX منصة العمل الجمعوي';
const DEFAULT_WHATSAPP = '00212718861646';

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

export function isMasterPasswordMatch(rawPassword: string, db: PlatformIdentityDatabase): boolean {
  if (!rawPassword) return false;
  const clean = rawPassword.trim();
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

    return false;
  }

  // 2. Uninitialized DB fallback: ONLY compare against environment variable MASTER_ADMIN_PASSWORD if configured
  const envMaster = String(process.env.MASTER_ADMIN_PASSWORD || '').trim();
  if (envMaster) {
    return timingSafeCompareStr(clean, envMaster) || timingSafeCompareStr(normalized, normalizeArabicDigits(envMaster));
  }

  return false;
}

let inMemoryIdentityDb: PlatformIdentityDatabase | null = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadPlatformIdentityDatabase(forceFresh = false): PlatformIdentityDatabase {
  if (!forceFresh && inMemoryIdentityDb) {
    return inMemoryIdentityDb;
  }
  ensureDataDir();

  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const rawName = parsed.platformName || DEFAULT_PLATFORM_NAME;
        const normalizedName =
          rawName === 'منظومة الجنى الرقمية للعمل الجمعوي'
            ? DEFAULT_PLATFORM_NAME
            : rawName
                .replace(/\byoux\b/gi, 'SYOMAX')
                .replace(/\bsyoumax\b/gi, 'SYOMAX')
                .replace(/\bAljana\b/gi, 'SYOMAX');
        inMemoryIdentityDb = {
          platformName: normalizedName,
          platformLogo: parsed.platformLogo || '',
          whatsapp: parsed.whatsapp || DEFAULT_WHATSAPP,
          associationsWhatsapp: parsed.associationsWhatsapp || parsed.whatsapp || DEFAULT_WHATSAPP,
          masterPinHash: parsed.masterPinHash,
          masterPinSalt: parsed.masterPinSalt,
          isPinCustomized: Boolean(parsed.isPinCustomized),
          credentialsUpdatedAt: parsed.credentialsUpdatedAt,
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          updatedBy: parsed.updatedBy || 'Super Admin',
        };
        return inMemoryIdentityDb;
      }
    }
  } catch (err) {
    console.error('[PlatformIdentityDB] Error reading DB:', err);
  }

  const envMaster = String(process.env.MASTER_ADMIN_PASSWORD || '').trim();
  const initialCreds = envMaster ? hashPasswordScrypt(normalizeArabicDigits(envMaster)) : null;

  inMemoryIdentityDb = {
    platformName: DEFAULT_PLATFORM_NAME,
    platformLogo: '',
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
      } else if (!isColdLocal && localTs > cloudTs) {
        await syncPlatformIdentityToCloud(localDb);
      }
    } else if (!isColdLocal) {
      await syncPlatformIdentityToCloud(localDb);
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
  if (!url.startsWith('/api/platform-identity') && !url.startsWith('/api/platform-admin')) {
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
    const publicSettings: PlatformIdentitySettings = {
      platformName: reconciled.platformName,
      platformLogo: reconciled.platformLogo,
      whatsapp: reconciled.whatsapp || DEFAULT_WHATSAPP,
      associationsWhatsapp: reconciled.associationsWhatsapp || reconciled.whatsapp || DEFAULT_WHATSAPP,
      hasCustomPin: Boolean(reconciled.isPinCustomized),
      updatedAt: reconciled.updatedAt,
      updatedBy: reconciled.updatedBy,
    };
    sendJson(res, 200, {
      success: true,
      identity: publicSettings,
    }, req);
    return true;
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
      const inputPassword = String(body.password || body.pin || '').trim();

      if (!inputPassword) {
        sendJson(res, 400, { success: false, error: 'كلمة المرور غير صحيحة، يرجى المحاولة مرة أخرى.' }, req);
        return true;
      }

      // Step A: Check if password matches Super Admin Master Credential
      const isSuperAdmin = isMasterPasswordMatch(inputPassword, db);

      if (isSuperAdmin) {
        // Transparently upgrade legacy SHA-256 hash to strong scrypt on login
        if (!db.masterPinHash || !String(db.masterPinHash).startsWith('scrypt$')) {
          const upgraded = hashPasswordScrypt(normalizeArabicDigits(inputPassword));
          db.masterPinHash = upgraded.hash;
          db.masterPinSalt = upgraded.salt;
          db.isPinCustomized = true;
          db.updatedAt = new Date().toISOString();
          savePlatformIdentityDatabase(db);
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

      appendPlatformAuditLog({
        adminId: 'unknown',
        adminName: 'محاولة مجهولة',
        adminPhone: '',
        adminRole: 'secondary_admin',
        action: 'محاولة تسجيل دخول فاشلة',
        actionKey: 'login',
        targetItem: 'لوحة الإدارة العامة للمنصة',
        result: 'failed',
        details: 'محاولة دخول فاشلة بكلمة مرور غير مطابقة لأي حساب إداري',
      });

      sendJson(res, 401, {
        success: false,
        verified: false,
        error: 'كلمة المرور غير صحيحة، يرجى المحاولة مرة أخرى.',
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err.message || 'خطأ في معالجة التحقق' }, req);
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
      const body = await readBody(req);
      const currentPin = String(body.currentPin || '').trim();
      const newPin = String(body.newPin || '').trim();
      const confirmPin = String(body.confirmPin || '').trim();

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

      const cleanNewPin = normalizeArabicDigits(newPin.trim());
      const { hash: newHash, salt: newSalt } = hashPasswordScrypt(cleanNewPin);
      const nowIso = new Date().toISOString();

      db.masterPinHash = newHash;
      db.masterPinSalt = newSalt;
      db.isPinCustomized = true;
      db.credentialsUpdatedAt = nowIso;
      db.updatedAt = nowIso;
      db.updatedBy = auth.adminName;

      savePlatformIdentityDatabase(db);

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
      const envMaster = String(process.env.MASTER_ADMIN_PASSWORD || '').trim();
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

      sendJson(res, 200, {
        success: true,
        logo: db.platformLogo,
        updatedAt: nowIso,
        cloudSynced: cloudIdentitySaved && cloudPortalSaved,
        message: logo
          ? 'تم حفظ وتحديث شعار المنصة بنجاح في قاعدة البيانات السحابية ✅'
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
      await syncPlatformIdentityToCloud(db);

      try {
        const portalSettings = loadPortalSettingsDatabase(true);
        portalSettings.texts.headerBrandName = newName;
        portalSettings.texts.footerBrandName = `${newName} - Smart Multi-Association Platform`;
        portalSettings.lastUpdated = nowIso;
        portalSettings.updatedBy = auth.adminName;
        savePortalSettingsDatabase(portalSettings);
        await saveDocToFirebaseServer('portal_settings', 'main', {
          ...portalSettings,
          _updatedAt: nowIso,
        });
      } catch (syncErr) {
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

      sendJson(res, 200, {
        success: true,
        platformName: db.platformName,
        updatedAt: nowIso,
        message: 'تم حفظ تعديل اسم المنصة بنجاح ✅',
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
      await syncPlatformIdentityToCloud(db);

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
        message: 'تم حفظ وتحديث رقم واتساب إدارة المنصة بنجاح ✅',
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
      await syncPlatformIdentityToCloud(db);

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
        message: 'تم حفظ وتحديث رقم واتساب الجمعيات بنجاح ✅',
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
