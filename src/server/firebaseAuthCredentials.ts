import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import firebaseConfigData from '../../firebase-applet-config.json';
import { hashPasswordScrypt, verifyPasswordHashServer } from './authCrypto';
import {
  encryptVaultSecret,
  decryptVaultSecret,
  writeVaultFileWithPersistentMirror,
  readVaultFileWithFallback,
} from './persistentSecretsVault';

const VAULT_FILENAME = 'tenant_auth_vault.json';
const FIREBASE_AUTH_API_KEY = String(firebaseConfigData.apiKey || '').trim();
const IDENTITY_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN_URL = 'https://securetoken.googleapis.com/v1/token';
const AUTH_FETCH_TIMEOUT_MS = 12_000;

export interface TenantAuthVaultEntry {
  tenantId: string;
  firebaseAuthEmail: string;
  firebaseAuthUid: string;
  firebaseAuthVersion: number;
  encryptedRefreshToken?: string;
  passwordHash: string;
  passwordSalt: string;
  credentialsUpdatedAt: string;
  updatedAt: string;
}

interface TenantAuthVaultFile {
  version: number;
  updatedAt: string;
  tenants: Record<string, TenantAuthVaultEntry>;
}

export interface SetTenantPasswordParams {
  tenantId: string;
  newPassword: string;
  currentPassword?: string;
  displayName?: string;
  knownAuthEmail?: string;
  knownAuthVersion?: number;
}

export interface SetTenantPasswordResult {
  success: boolean;
  error?: string;
  errorCode?: string;
  firebaseAuthSynced?: boolean;
  firebaseAuthUid?: string;
  firebaseAuthEmail?: string;
  firebaseAuthVersion?: number;
  passwordHash?: string;
  passwordSalt?: string;
  credentialsUpdatedAt?: string;
  /** Server-internal signed Firebase ID token for the active tenant Firebase Auth account (NEVER return over HTTP) */
  idToken?: string;
  /** Server-internal signed Firebase ID token for the previous UID when rotating accounts (authorizes Firestore update) */
  previousIdToken?: string;
  previousUid?: string;
}

export interface VerifyTenantPasswordResult {
  valid: boolean;
  source?: 'firebase_auth' | 'vault_scrypt_offline_fallback' | 'legacy_hash' | 'legacy_settings_pin' | 'legacy_client_firebase_auth';
  needsUpgrade?: boolean;
  needsFirebaseEnrollment?: boolean;
  firebaseAuthUid?: string;
  firebaseAuthEmail?: string;
  firebaseAuthVersion?: number;
  /** Server-internal signed Firebase ID token from signInWithPassword (NEVER return over HTTP) */
  idToken?: string;
  errorCode?: string;
  error?: string;
}

let inMemoryVaultCache: TenantAuthVaultFile | null = null;

function getSafeTenantSlug(tenantId: string): string {
  const cleaned = String(tenantId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[-_]+|[-_]+$/g, '');
  return cleaned || 'tenant_default';
}

export function buildTenantAuthEmail(tenantId: string, version = 1): string {
  const slug = getSafeTenantSlug(tenantId);
  const safeVer = Number.isFinite(version) && version > 1 ? Math.floor(version) : 1;
  return safeVer === 1
    ? `admin.${slug}@auth.syomax.app`
    : `admin.${slug}.v${safeVer}@auth.syomax.app`;
}

function parseVersionFromAuthEmail(email?: string): number {
  if (!email) return 1;
  const match = String(email).trim().toLowerCase().match(/\.v(\d+)@auth\.syomax\.app$/);
  if (match && match[1]) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
  }
  return 1;
}

function loadVaultFromDisk(): TenantAuthVaultFile {
  if (inMemoryVaultCache) {
    return inMemoryVaultCache;
  }

  const empty: TenantAuthVaultFile = {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    tenants: {},
  };

  try {
    const raw = readVaultFileWithFallback(VAULT_FILENAME);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.tenants && typeof parsed.tenants === 'object') {
        inMemoryVaultCache = {
          version: Number(parsed.version) || 1,
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
          tenants: parsed.tenants,
        };
        return inMemoryVaultCache;
      }
    }
  } catch (err) {
    console.warn('[FirebaseAuthCredentials] Failed reading tenant_auth_vault.json:', err);
  }

  // Also check local ./data path directly if readVaultFileWithFallback didn't find anything
  try {
    const localPath = path.join(process.cwd(), 'data', VAULT_FILENAME);
    if (fs.existsSync(localPath)) {
      const raw = fs.readFileSync(localPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.tenants && typeof parsed.tenants === 'object') {
        inMemoryVaultCache = {
          version: Number(parsed.version) || 1,
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
          tenants: parsed.tenants,
        };
        return inMemoryVaultCache;
      }
    }
  } catch {}

  inMemoryVaultCache = empty;
  return empty;
}

function saveVaultToDisk(vault: TenantAuthVaultFile): void {
  vault.updatedAt = new Date().toISOString();
  inMemoryVaultCache = vault;
  const serialized = JSON.stringify(vault, null, 2);
  writeVaultFileWithPersistentMirror(VAULT_FILENAME, serialized);
}

export function getTenantVaultCredential(tenantId: string): TenantAuthVaultEntry | null {
  const cleanId = String(tenantId || '').trim();
  if (!cleanId) return null;
  const vault = loadVaultFromDisk();
  const entry = vault.tenants[cleanId];
  return entry && typeof entry === 'object' ? { ...entry } : null;
}

interface CachedTenantIdToken {
  idToken: string;
  uid: string;
  expiresAtMs: number;
}

const TENANT_ID_TOKEN_TTL_MS = 45 * 60 * 1000; // 45 minutes (Firebase ID tokens expire at 60m)
const tenantIdTokenCache = new Map<string, CachedTenantIdToken>();

export function invalidateTenantFirebaseTokenCache(tenantId?: string): void {
  if (!tenantId) {
    tenantIdTokenCache.clear();
    return;
  }
  const cleanId = String(tenantId).trim();
  if (cleanId) {
    tenantIdTokenCache.delete(cleanId);
  }
}

export function clearTenantVaultCacheForTests(): void {
  inMemoryVaultCache = null;
  tenantIdTokenCache.clear();
}

export function upsertTenantVaultEntry(entry: TenantAuthVaultEntry): void {
  const cleanId = String(entry.tenantId || '').trim();
  if (!cleanId) return;
  const vault = loadVaultFromDisk();
  vault.tenants[cleanId] = {
    tenantId: cleanId,
    firebaseAuthEmail: String(entry.firebaseAuthEmail || '').trim().toLowerCase(),
    firebaseAuthUid: String(entry.firebaseAuthUid || '').trim(),
    firebaseAuthVersion: Number(entry.firebaseAuthVersion) || 1,
    ...(entry.encryptedRefreshToken ? { encryptedRefreshToken: entry.encryptedRefreshToken } : {}),
    passwordHash: String(entry.passwordHash || '').trim(),
    passwordSalt: String(entry.passwordSalt || '').trim(),
    credentialsUpdatedAt: String(entry.credentialsUpdatedAt || new Date().toISOString()),
    updatedAt: String(entry.updatedAt || new Date().toISOString()),
  };
  saveVaultToDisk(vault);
  tenantIdTokenCache.delete(cleanId);
}

export function deleteTenantVaultCredential(tenantId: string): boolean {
  const cleanId = String(tenantId || '').trim();
  if (!cleanId || cleanId === 'tenant_nour') return false;
  const vault = loadVaultFromDisk();
  const existed = Boolean(vault.tenants[cleanId]);
  if (existed) {
    delete vault.tenants[cleanId];
    saveVaultToDisk(vault);
  }
  tenantIdTokenCache.delete(cleanId);
  return existed;
}

interface FirebaseAuthRestResult {
  ok: boolean;
  status: number;
  data: any;
  errorCode: string;
  networkError?: boolean;
}

async function callFirebaseAuthRest(
  url: string,
  payload: Record<string, any> | URLSearchParams,
  contentType: 'application/json' | 'application/x-www-form-urlencoded' = 'application/json'
): Promise<FirebaseAuthRestResult> {
  if (!FIREBASE_AUTH_API_KEY) {
    return {
      ok: false,
      status: 500,
      data: null,
      errorCode: 'MISSING_API_KEY',
      networkError: true,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(`${url}?key=${encodeURIComponent(FIREBASE_AUTH_API_KEY)}`, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'Accept': 'application/json',
      },
      body: contentType === 'application/json' ? JSON.stringify(payload) : (payload as URLSearchParams).toString(),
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
    return {
      ok: false,
      status: 0,
      data: null,
      errorCode: 'NETWORK_ERROR',
      networkError: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function firebaseSignInWithPassword(email: string, password: string): Promise<FirebaseAuthRestResult> {
  return callFirebaseAuthRest(`${IDENTITY_TOOLKIT_BASE}/accounts:signInWithPassword`, {
    email,
    password,
    returnSecureToken: true,
  });
}

async function firebaseSignUpWithPassword(email: string, password: string): Promise<FirebaseAuthRestResult> {
  return callFirebaseAuthRest(`${IDENTITY_TOOLKIT_BASE}/accounts:signUp`, {
    email,
    password,
    returnSecureToken: true,
  });
}

async function firebaseExchangeRefreshToken(refreshToken: string): Promise<FirebaseAuthRestResult> {
  const params = new URLSearchParams();
  params.set('grant_type', 'refresh_token');
  params.set('refresh_token', refreshToken);
  return callFirebaseAuthRest(SECURE_TOKEN_URL, params, 'application/x-www-form-urlencoded');
}

async function firebaseUpdatePassword(
  idToken: string,
  newPassword: string,
  displayName?: string
): Promise<FirebaseAuthRestResult> {
  return callFirebaseAuthRest(`${IDENTITY_TOOLKIT_BASE}/accounts:update`, {
    idToken,
    password: newPassword,
    ...(displayName ? { displayName: String(displayName).slice(0, 120) } : {}),
    returnSecureToken: true,
  });
}

/**
 * Exchanges the tenant's encrypted vault refresh token for a fresh signed Firebase ID token
 * so the server can commit non-secret tenant metadata/username updates to Cloud Firestore
 * under the tenant's own bound Firebase Auth UID.
 */
export async function getTenantFirebaseOverrideAuth(
  tenantId: string,
  forceRefresh = false
): Promise<{ idToken: string; uid: string; allowUnverifiedTenantOwner: true } | undefined> {
  const cleanId = String(tenantId || '').trim();
  if (!cleanId) return undefined;

  const vaultEntry = getTenantVaultCredential(cleanId);
  if (!vaultEntry?.encryptedRefreshToken || !vaultEntry?.firebaseAuthUid) {
    tenantIdTokenCache.delete(cleanId);
    return undefined;
  }

  const nowMs = Date.now();
  if (!forceRefresh) {
    const cached = tenantIdTokenCache.get(cleanId);
    if (
      cached &&
      cached.uid === vaultEntry.firebaseAuthUid &&
      cached.expiresAtMs > nowMs &&
      cached.idToken
    ) {
      return {
        idToken: cached.idToken,
        uid: cached.uid,
        allowUnverifiedTenantOwner: true,
      };
    }
  }

  const decryptedRefresh = decryptVaultSecret(vaultEntry.encryptedRefreshToken);
  if (!decryptedRefresh) return undefined;
  const refreshRes = await firebaseExchangeRefreshToken(decryptedRefresh);
  const idToken = String(refreshRes.data?.id_token || '').trim();
  const uid = String(refreshRes.data?.user_id || vaultEntry.firebaseAuthUid || '').trim();
  if (!refreshRes.ok || !idToken || !uid) {
    tenantIdTokenCache.delete(cleanId);
    return undefined;
  }

  const rotatedRefresh = String(refreshRes.data?.refresh_token || '').trim();
  if (rotatedRefresh && rotatedRefresh !== decryptedRefresh) {
    try {
      const encryptedRotated = encryptVaultSecret(rotatedRefresh);
      if (encryptedRotated) {
        const vault = loadVaultFromDisk();
        if (vault.tenants[cleanId]) {
          vault.tenants[cleanId] = {
            ...vault.tenants[cleanId],
            firebaseAuthUid: uid,
            encryptedRefreshToken: encryptedRotated,
            updatedAt: new Date().toISOString(),
          };
          saveVaultToDisk(vault);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const expiresInSec = Number(refreshRes.data?.expires_in || 3600);
  const ttlMs = Math.max(60_000, Math.min(TENANT_ID_TOKEN_TTL_MS, (expiresInSec - 300) * 1000));
  tenantIdTokenCache.set(cleanId, {
    idToken,
    uid,
    expiresAtMs: nowMs + ttlMs,
  });

  return {
    idToken,
    uid,
    allowUnverifiedTenantOwner: true,
  };
}

function buildLegacyClientSyntheticEmail(username?: string): string {
  const rawUser = String(username || '').trim().toLowerCase().replace(/^@+/, '');
  if (!rawUser) return '';
  if (rawUser.includes('@')) return rawUser;
  const safeHandle = rawUser.replace(/[^a-z0-9._-]/g, (ch) => `u${ch.charCodeAt(0).toString(16)}`);
  return safeHandle ? `${safeHandle}@users.aljana.org` : '';
}

function mapFirebaseErrorToArabic(errorCode: string): string {
  switch (errorCode) {
    case 'WEAK_PASSWORD':
      return 'كلمة المرور ضعيفة جداً؛ يجب أن تتكون من 6 أحرف أو أرقام على الأقل.';
    case 'OPERATION_NOT_ALLOWED':
      return 'تسجيل الدخول بالبريد وكلمة المرور غير مفعّل في مشروع Firebase Authentication.';
    case 'MISSING_API_KEY':
      return 'إعدادات الربط مع Firebase Authentication غير مكتملة على الخادم. يرجى مراجعة الإدارة التقنية.';
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
      return 'تم حظر المحاولات مؤقتاً بسبب كثرة المحاولات المتكررة. يرجى الانتظار بضع دقائق ثم إعادة المحاولة.';
    case 'USER_DISABLED':
      return 'تم تعطيل حساب المصادقة الخاص بهذه الجمعية في Firebase Authentication.';
    case 'NETWORK_ERROR':
      return 'تعذر الاتصال بخدمة المصادقة السحابية (Firebase Authentication) حالياً. يرجى المحاولة مرة أخرى بعد قليل.';
    default:
      return 'تعذر إتمام عملية المصادقة عبر Firebase Authentication. يرجى المحاولة مرة أخرى.';
  }
}

/**
 * Authoritatively sets or updates an association admin's password in Firebase Authentication,
 * verifies the new password immediately via signInWithPassword, and persists ONLY strong
 * scrypt hash + encrypted refresh token (NEVER plaintext) in the server-side persistent vault.
 */
export async function setOrUpdateTenantFirebasePassword(
  params: SetTenantPasswordParams
): Promise<SetTenantPasswordResult> {
  const tenantId = String(params.tenantId || '').trim();
  const newPassword = String(params.newPassword || '').trim();
  const currentPassword = String(params.currentPassword || '').trim();
  const displayName = String(params.displayName || '').trim();

  if (!tenantId || tenantId === 'portal' || tenantId === '*') {
    return {
      success: false,
      errorCode: 'INVALID_TENANT',
      error: 'معرف الجمعية غير صالح لتحديث كلمة المرور.',
    };
  }

  if (!newPassword || newPassword.length < 6) {
    return {
      success: false,
      errorCode: 'WEAK_PASSWORD',
      error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل لتوافق معايير Firebase Authentication.',
    };
  }

  if (newPassword.length > 128) {
    return {
      success: false,
      errorCode: 'PASSWORD_TOO_LONG',
      error: 'كلمة المرور طويلة جداً (الحد الأقصى 128 حرفاً).',
    };
  }

  const existingVault = getTenantVaultCredential(tenantId);
  const existingEmail = String(
    existingVault?.firebaseAuthEmail || params.knownAuthEmail || ''
  )
    .trim()
    .toLowerCase();
  const currentVersion = Math.max(
    existingVault?.firebaseAuthVersion || 0,
    params.knownAuthVersion || 0,
    existingEmail ? parseVersionFromAuthEmail(existingEmail) : 0
  );

  let finalAuthEmail = '';
  let finalAuthUid = '';
  let finalVersion = currentVersion > 0 ? currentVersion : 1;
  let freshRefreshToken = '';
  let previousIdToken = '';
  let previousUid = String(existingVault?.firebaseAuthUid || '').trim();
  let lastErrorCode = '';

  // Strategy 1: Update existing Firebase Auth user in-place using currentPassword or encrypted refreshToken
  if (existingEmail) {
    let activeIdToken = '';

    if (currentPassword) {
      const signInRes = await firebaseSignInWithPassword(existingEmail, currentPassword);
      if (signInRes.ok && signInRes.data?.idToken) {
        activeIdToken = String(signInRes.data.idToken);
        if (signInRes.data?.localId) previousUid = String(signInRes.data.localId);
      } else {
        lastErrorCode = signInRes.errorCode || lastErrorCode;
      }
    }

    if (!activeIdToken && existingVault?.encryptedRefreshToken) {
      const decryptedRefresh = decryptVaultSecret(existingVault.encryptedRefreshToken);
      if (decryptedRefresh) {
        const refreshRes = await firebaseExchangeRefreshToken(decryptedRefresh);
        if (refreshRes.ok && refreshRes.data?.id_token) {
          activeIdToken = String(refreshRes.data.id_token);
          if (refreshRes.data?.user_id) previousUid = String(refreshRes.data.user_id);
        } else {
          lastErrorCode = refreshRes.errorCode || lastErrorCode;
        }
      }
    }

    if (activeIdToken) {
      previousIdToken = activeIdToken;
      const updateRes = await firebaseUpdatePassword(activeIdToken, newPassword, displayName);
      if (updateRes.ok && updateRes.data?.localId) {
        finalAuthEmail = existingEmail;
        finalAuthUid = String(updateRes.data.localId);
        finalVersion = parseVersionFromAuthEmail(existingEmail);
        freshRefreshToken = String(updateRes.data.refreshToken || '');
      } else {
        lastErrorCode = updateRes.errorCode || lastErrorCode;
        if (updateRes.errorCode === 'WEAK_PASSWORD' || updateRes.errorCode === 'OPERATION_NOT_ALLOWED') {
          return {
            success: false,
            errorCode: updateRes.errorCode,
            error: mapFirebaseErrorToArabic(updateRes.errorCode),
          };
        }
      }
    }
  }

  // Strategy 2: First-time enrollment OR clean versioned Firebase Auth account rotation
  // (Handles initial setup, Super Admin force-reset without old password, or CREDENTIAL_TOO_OLD_LOGIN_AGAIN)
  if (!finalAuthUid) {
    const startVersion = existingEmail ? Math.max(currentVersion + 1, 2) : Math.max(currentVersion, 1);
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidateVersion = startVersion + attempt;
      const candidateEmail = buildTenantAuthEmail(tenantId, candidateVersion);

      const signUpRes = await firebaseSignUpWithPassword(candidateEmail, newPassword);
      if (signUpRes.ok && signUpRes.data?.localId) {
        finalAuthEmail = candidateEmail;
        finalAuthUid = String(signUpRes.data.localId);
        finalVersion = candidateVersion;
        freshRefreshToken = String(signUpRes.data.refreshToken || '');

        // Optional: attach displayName on newly created Firebase Auth profile (best-effort)
        if (displayName && signUpRes.data?.idToken) {
          await callFirebaseAuthRest(`${IDENTITY_TOOLKIT_BASE}/accounts:update`, {
            idToken: String(signUpRes.data.idToken),
            displayName: displayName.slice(0, 120),
            returnSecureToken: false,
          }).catch(() => {});
        }
        break;
      }

      lastErrorCode = signUpRes.errorCode || lastErrorCode;
      if (signUpRes.errorCode === 'EMAIL_EXISTS') {
        // Check if this exact email already happens to have newPassword (idempotent re-save)
        const checkExisting = await firebaseSignInWithPassword(candidateEmail, newPassword);
        if (checkExisting.ok && checkExisting.data?.localId) {
          finalAuthEmail = candidateEmail;
          finalAuthUid = String(checkExisting.data.localId);
          finalVersion = candidateVersion;
          freshRefreshToken = String(checkExisting.data.refreshToken || '');
          break;
        }
        // Otherwise bump version and create a fresh isolated Firebase Auth identity for this tenant
        continue;
      }

      // Non-recoverable Firebase Auth error (weak password, network outage, disabled provider)
      return {
        success: false,
        errorCode: signUpRes.errorCode || 'FIREBASE_AUTH_ERROR',
        error: mapFirebaseErrorToArabic(signUpRes.errorCode),
      };
    }
  }

  if (!finalAuthUid || !finalAuthEmail) {
    return {
      success: false,
      errorCode: lastErrorCode || 'FIREBASE_AUTH_SYNC_FAILED',
      error: mapFirebaseErrorToArabic(lastErrorCode),
    };
  }

  // Mandatory Read-Back Verification: confirm Firebase Authentication accepts the new password right now
  const verifyRes = await firebaseSignInWithPassword(finalAuthEmail, newPassword);
  if (!verifyRes.ok || !verifyRes.data?.localId) {
    return {
      success: false,
      errorCode: verifyRes.errorCode || 'VERIFY_FAILED',
      error: 'تعذر التحقق من تفعيل كلمة المرور الجديدة داخل Firebase Authentication. يرجى المحاولة مرة أخرى.',
    };
  }

  finalAuthUid = String(verifyRes.data.localId);
  const verifiedIdToken = String(verifyRes.data?.idToken || '').trim();
  if (verifyRes.data?.refreshToken) {
    freshRefreshToken = String(verifyRes.data.refreshToken);
  }

  // Compute strong scrypt hash (NEVER store plaintext anywhere)
  const { hash: passwordHash, salt: passwordSalt } = hashPasswordScrypt(newPassword);
  const nowIso = new Date().toISOString();
  const encryptedRefreshToken = freshRefreshToken ? encryptVaultSecret(freshRefreshToken) : undefined;

  upsertTenantVaultEntry({
    tenantId,
    firebaseAuthEmail: finalAuthEmail,
    firebaseAuthUid: finalAuthUid,
    firebaseAuthVersion: finalVersion,
    ...(encryptedRefreshToken ? { encryptedRefreshToken } : {}),
    passwordHash,
    passwordSalt,
    credentialsUpdatedAt: nowIso,
    updatedAt: nowIso,
  });

  return {
    success: true,
    firebaseAuthSynced: true,
    firebaseAuthUid: finalAuthUid,
    firebaseAuthEmail: finalAuthEmail,
    firebaseAuthVersion: finalVersion,
    passwordHash,
    passwordSalt,
    credentialsUpdatedAt: nowIso,
    ...(verifiedIdToken ? { idToken: verifiedIdToken } : {}),
    ...(previousIdToken && previousUid && previousUid !== finalAuthUid
      ? { previousIdToken, previousUid }
      : {}),
  };
}

/**
 * Authoritatively verifies an association admin's password during login.
 *
 * Security invariants:
 * 1. When a tenant is bound to Firebase Authentication (via vault or tenant.firebaseAuthEmail),
 *    Firebase Authentication is the SINGLE authoritative verifier. Any password rejected by
 *    Firebase Auth is STRICTLY rejected (old/revoked disk hashes are NEVER accepted).
 * 2. Only on genuine network outage to Google Identity Toolkit does it fall back to the
 *    lockstep scrypt hash inside the encrypted vault.
 * 3. For legacy tenants not yet enrolled in Firebase Auth, verifies their authoritative scrypt/legacy
 *    hash and marks `needsFirebaseEnrollment: true` so the caller enrolls them seamlessly.
 */
export async function verifyTenantPasswordWithFirebaseAuth(params: {
  tenantId: string;
  password: string;
  owner?: any;
  tenant?: any;
  username?: string;
}): Promise<VerifyTenantPasswordResult> {
  const tenantId = String(params.tenantId || '').trim();
  const cleanPass = String(params.password || '').trim();
  if (!tenantId || !cleanPass) {
    return { valid: false };
  }

  const vaultEntry = getTenantVaultCredential(tenantId);
  const tenantAuthEmail = String(params.tenant?.firebaseAuthEmail || '').trim().toLowerCase();
  const vaultAuthEmail = String(vaultEntry?.firebaseAuthEmail || '').trim().toLowerCase();

  // Select the newest Firebase Auth email bound to this tenant
  let activeAuthEmail = vaultAuthEmail || tenantAuthEmail;
  if (vaultAuthEmail && tenantAuthEmail && vaultAuthEmail !== tenantAuthEmail) {
    const vaultVer = Math.max(vaultEntry?.firebaseAuthVersion || 1, parseVersionFromAuthEmail(vaultAuthEmail));
    const tenantVer = Math.max(Number(params.tenant?.firebaseAuthVersion) || 1, parseVersionFromAuthEmail(tenantAuthEmail));
    const vaultTs = new Date(vaultEntry?.credentialsUpdatedAt || vaultEntry?.updatedAt || 0).getTime();
    const tenantTs = new Date(params.tenant?.credentialsUpdatedAt || params.tenant?.updatedAt || 0).getTime();
    if (tenantVer > vaultVer || (tenantVer === vaultVer && tenantTs > vaultTs)) {
      activeAuthEmail = tenantAuthEmail;
    }
  }

  const recordVerifiedFirebaseSession = (
    email: string,
    signInData: any
  ): VerifyTenantPasswordResult => {
    const uid = String(signInData.localId);
    const idToken = String(signInData.idToken || '').trim();
    const version = parseVersionFromAuthEmail(email);
    const nowIso = new Date().toISOString();

    // Refresh encrypted vault entry in lockstep (encrypted refreshToken + scrypt hash, never plaintext)
    try {
      const shouldRefreshHash =
        !vaultEntry?.passwordHash ||
        !verifyPasswordHashServer(cleanPass, vaultEntry.passwordHash, vaultEntry.passwordSalt).valid;
      const hashPair = shouldRefreshHash
        ? hashPasswordScrypt(cleanPass)
        : { hash: vaultEntry!.passwordHash, salt: vaultEntry!.passwordSalt };
      const encryptedRefresh = signInData?.refreshToken
        ? encryptVaultSecret(String(signInData.refreshToken))
        : vaultEntry?.encryptedRefreshToken;

      upsertTenantVaultEntry({
        tenantId,
        firebaseAuthEmail: email,
        firebaseAuthUid: uid,
        firebaseAuthVersion: version,
        ...(encryptedRefresh ? { encryptedRefreshToken: encryptedRefresh } : {}),
        passwordHash: hashPair.hash,
        passwordSalt: hashPair.salt,
        credentialsUpdatedAt: vaultEntry?.credentialsUpdatedAt || params.tenant?.credentialsUpdatedAt || nowIso,
        updatedAt: nowIso,
      });
    } catch {}

    return {
      valid: true,
      source: 'firebase_auth',
      needsUpgrade: false,
      needsFirebaseEnrollment: false,
      firebaseAuthUid: uid,
      firebaseAuthEmail: email,
      firebaseAuthVersion: version,
      ...(idToken ? { idToken } : {}),
    };
  };

  // Case A: Tenant is bound to Firebase Authentication -> Firebase Auth is authoritative
  if (activeAuthEmail) {
    const fbSignIn = await firebaseSignInWithPassword(activeAuthEmail, cleanPass);
    if (fbSignIn.ok && fbSignIn.data?.localId) {
      return recordVerifiedFirebaseSession(activeAuthEmail, fbSignIn.data);
    }

    // Strict rejection on invalid credentials — NEVER fall back to stale/old hashes!
    if (!fbSignIn.networkError) {
      if (fbSignIn.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
        return {
          valid: false,
          errorCode: 'TOO_MANY_ATTEMPTS_TRY_LATER',
          error: mapFirebaseErrorToArabic('TOO_MANY_ATTEMPTS_TRY_LATER'),
        };
      }
      if (fbSignIn.errorCode === 'USER_DISABLED') {
        return {
          valid: false,
          errorCode: 'USER_DISABLED',
          error: mapFirebaseErrorToArabic('USER_DISABLED'),
        };
      }
      if (fbSignIn.errorCode === 'OPERATION_NOT_ALLOWED') {
        return {
          valid: false,
          errorCode: 'AUTH_CONFIG_ERROR',
          error: mapFirebaseErrorToArabic('OPERATION_NOT_ALLOWED'),
        };
      }
      return { valid: false, errorCode: 'WRONG_PASSWORD' };
    }

    if (fbSignIn.errorCode === 'MISSING_API_KEY') {
      return {
        valid: false,
        errorCode: 'AUTH_CONFIG_ERROR',
        error: mapFirebaseErrorToArabic('MISSING_API_KEY'),
      };
    }

    // Genuine network outage to Google Identity Toolkit: verify against latest lockstep vault scrypt hash only
    if (vaultEntry?.passwordHash) {
      const offlineCheck = verifyPasswordHashServer(cleanPass, vaultEntry.passwordHash, vaultEntry.passwordSalt);
      if (offlineCheck.valid) {
        return {
          valid: true,
          source: 'vault_scrypt_offline_fallback',
          needsUpgrade: false,
          needsFirebaseEnrollment: false,
          firebaseAuthUid: vaultEntry.firebaseAuthUid,
          firebaseAuthEmail: activeAuthEmail,
          firebaseAuthVersion: vaultEntry.firebaseAuthVersion,
        };
      }
    }
    return {
      valid: false,
      errorCode: 'AUTH_SERVICE_UNAVAILABLE',
      error: mapFirebaseErrorToArabic('NETWORK_ERROR'),
    };
  }

  // Case B: Tenant has NO recorded firebaseAuthEmail in Firestore/vault yet.
  // First check deterministic v1 Firebase Auth identity (`admin.<slug>@auth.syomax.app`) in case
  // the account was already enrolled in Firebase Auth on another server instance or before Firestore sync.
  let sawAuthServiceError: VerifyTenantPasswordResult | null = null;
  if (cleanPass.length >= 6) {
    const deterministicV1 = buildTenantAuthEmail(tenantId, 1);
    const v1SignIn = await firebaseSignInWithPassword(deterministicV1, cleanPass);
    if (v1SignIn.ok && v1SignIn.data?.localId) {
      return recordVerifiedFirebaseSession(deterministicV1, v1SignIn.data);
    }
    if (v1SignIn.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
      return {
        valid: false,
        errorCode: 'TOO_MANY_ATTEMPTS_TRY_LATER',
        error: mapFirebaseErrorToArabic('TOO_MANY_ATTEMPTS_TRY_LATER'),
      };
    }
    if (v1SignIn.errorCode === 'USER_DISABLED') {
      return {
        valid: false,
        errorCode: 'USER_DISABLED',
        error: mapFirebaseErrorToArabic('USER_DISABLED'),
      };
    }
    if (v1SignIn.errorCode === 'OPERATION_NOT_ALLOWED' || v1SignIn.errorCode === 'MISSING_API_KEY') {
      sawAuthServiceError = {
        valid: false,
        errorCode: 'AUTH_CONFIG_ERROR',
        error: mapFirebaseErrorToArabic(v1SignIn.errorCode),
      };
    } else if (v1SignIn.networkError) {
      sawAuthServiceError = {
        valid: false,
        errorCode: 'AUTH_SERVICE_UNAVAILABLE',
        error: mapFirebaseErrorToArabic('NETWORK_ERROR'),
      };
    }
  }

  // Check vault scrypt hash -> tenant hash -> owner hash (strict single authoritative source)
  let effectiveHash = '';
  let effectiveSalt = '';

  if (vaultEntry?.passwordHash) {
    effectiveHash = vaultEntry.passwordHash;
    effectiveSalt = vaultEntry.passwordSalt || '';
  } else if (params.tenant?.passwordHash && String(params.tenant.passwordHash).trim()) {
    effectiveHash = String(params.tenant.passwordHash).trim();
    effectiveSalt = String(params.tenant.passwordSalt || params.owner?.passwordSalt || '').trim();
  } else if (params.tenant?.ownerPasswordHash && String(params.tenant.ownerPasswordHash).trim()) {
    effectiveHash = String(params.tenant.ownerPasswordHash).trim();
    effectiveSalt = String(params.tenant.ownerPasswordSalt || params.owner?.passwordSalt || '').trim();
  } else if (params.owner?.passwordHash && String(params.owner.passwordHash).trim()) {
    effectiveHash = String(params.owner.passwordHash).trim();
    effectiveSalt = String(params.owner.passwordSalt || '').trim();
  }

  if (effectiveHash) {
    const check = verifyPasswordHashServer(cleanPass, effectiveHash, effectiveSalt);
    if (check.valid) {
      return {
        valid: true,
        source: 'legacy_hash',
        needsUpgrade: check.needsUpgrade,
        needsFirebaseEnrollment: cleanPass.length >= 6,
      };
    }
    return { valid: false, errorCode: 'WRONG_PASSWORD' };
  }

  // Legacy unhashed migration fallback ONLY when zero hashes exist anywhere
  if (params.owner?.plainPassword && cleanPass === String(params.owner.plainPassword).trim()) {
    return {
      valid: true,
      source: 'legacy_hash',
      needsUpgrade: true,
      needsFirebaseEnrollment: cleanPass.length >= 6,
    };
  }
  if (params.tenant?.plainPassword && cleanPass === String(params.tenant.plainPassword).trim()) {
    return {
      valid: true,
      source: 'legacy_hash',
      needsUpgrade: true,
      needsFirebaseEnrollment: cleanPass.length >= 6,
    };
  }

  // Legacy client-created Firebase Auth fallback (`<username>@users.aljana.org`) ONLY when
  // zero hashes and zero canonical `@auth.syomax.app` bindings exist on this tenant.
  const lookupUsername = String(
    params.username || params.tenant?.ownerUsername || params.owner?.username || ''
  ).trim();
  if (cleanPass.length >= 6 && lookupUsername && !sawAuthServiceError) {
    const legacyClientEmail = buildLegacyClientSyntheticEmail(lookupUsername);
    if (legacyClientEmail) {
      const legacySignIn = await firebaseSignInWithPassword(legacyClientEmail, cleanPass);
      if (legacySignIn.ok && legacySignIn.data?.localId) {
        return {
          valid: true,
          source: 'legacy_client_firebase_auth',
          needsUpgrade: true,
          needsFirebaseEnrollment: true,
        };
      }
      if (legacySignIn.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER') {
        return {
          valid: false,
          errorCode: 'TOO_MANY_ATTEMPTS_TRY_LATER',
          error: mapFirebaseErrorToArabic('TOO_MANY_ATTEMPTS_TRY_LATER'),
        };
      }
    }
  }

  if (sawAuthServiceError) {
    return sawAuthServiceError;
  }

  return { valid: false, errorCode: 'WRONG_PASSWORD' };
}

// ============================================================================
// Super Admin Fixed-UID Firebase Auth Vault (Encrypted Refresh Token Only)
// Never stores plaintext passwords; enables uninterrupted Cloud Firestore sync
// for verified Super Admin sessions across restarts and Hostinger redeploys.
// ============================================================================
const SUPER_ADMIN_VAULT_FILENAME = 'super_admin_auth_vault.json';

export interface SuperAdminAuthVaultBinding {
  version: number;
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
  encryptedRefreshToken?: string;
  providers?: string[];
  linkedAt: string;
  updatedAt: string;
}

let inMemorySuperAdminVault: SuperAdminAuthVaultBinding | null | undefined = undefined;
let cachedSuperAdminIdToken: { idToken: string; uid: string; email: string; expiresAtMs: number } | null = null;

function loadSuperAdminVaultFromDisk(): SuperAdminAuthVaultBinding | null {
  if (inMemorySuperAdminVault !== undefined) {
    return inMemorySuperAdminVault;
  }
  try {
    const raw = readVaultFileWithFallback(SUPER_ADMIN_VAULT_FILENAME);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.uid === 'string' && parsed.uid.trim()) {
        inMemorySuperAdminVault = {
          version: Number(parsed.version) || 1,
          uid: parsed.uid.trim(),
          email: String(parsed.email || '').trim().toLowerCase(),
          emailVerified: Boolean(parsed.emailVerified),
          displayName: typeof parsed.displayName === 'string' ? parsed.displayName.trim() : undefined,
          encryptedRefreshToken:
            typeof parsed.encryptedRefreshToken === 'string' && parsed.encryptedRefreshToken.trim()
              ? parsed.encryptedRefreshToken.trim()
              : undefined,
          providers: Array.isArray(parsed.providers) ? parsed.providers.filter((p: any) => typeof p === 'string') : [],
          linkedAt: String(parsed.linkedAt || parsed.updatedAt || new Date().toISOString()),
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        };
        return inMemorySuperAdminVault;
      }
    }
  } catch (err) {
    console.warn('[FirebaseAuthCredentials] Failed reading super_admin_auth_vault.json:', err);
  }
  inMemorySuperAdminVault = null;
  return null;
}

export function getSuperAdminVaultBinding(): SuperAdminAuthVaultBinding | null {
  const existing = loadSuperAdminVaultFromDisk();
  return existing ? { ...existing } : null;
}

export function invalidateSuperAdminFirebaseTokenCache(): void {
  cachedSuperAdminIdToken = null;
}

export function saveSuperAdminFirebaseVaultBinding(params: {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
  refreshToken?: string;
  provider?: string;
}): SuperAdminAuthVaultBinding | null {
  const cleanUid = String(params.uid || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (!cleanUid || !cleanEmail) return null;

  const existing = loadSuperAdminVaultFromDisk();
  const nowIso = new Date().toISOString();
  const encryptedRefresh =
    params.refreshToken && String(params.refreshToken).trim()
      ? encryptVaultSecret(String(params.refreshToken).trim())
      : existing?.uid === cleanUid
      ? existing.encryptedRefreshToken
      : undefined;

  const providersSet = new Set<string>(Array.isArray(existing?.providers) ? existing!.providers : []);
  if (params.provider && String(params.provider).trim()) {
    providersSet.add(String(params.provider).trim());
  }

  const next: SuperAdminAuthVaultBinding = {
    version: 1,
    uid: cleanUid,
    email: cleanEmail,
    emailVerified: Boolean(params.emailVerified),
    displayName: params.displayName?.trim() || existing?.displayName || 'Super Admin',
    ...(encryptedRefresh ? { encryptedRefreshToken: encryptedRefresh } : {}),
    providers: Array.from(providersSet),
    linkedAt: existing?.uid === cleanUid && existing.linkedAt ? existing.linkedAt : nowIso,
    updatedAt: nowIso,
  };

  inMemorySuperAdminVault = next;
  cachedSuperAdminIdToken = null;
  try {
    writeVaultFileWithPersistentMirror(SUPER_ADMIN_VAULT_FILENAME, JSON.stringify(next, null, 2));
  } catch (err) {
    console.warn('[FirebaseAuthCredentials] Failed saving super_admin_auth_vault.json:', err);
  }
  return { ...next };
}

/**
 * Exchanges the Super Admin's encrypted vault refresh token for a fresh signed Firebase ID token
 * so verified Super Admin API mutations ALWAYS commit to Cloud Firestore even when logged in
 * via unified password or after a server/Hostinger container restart.
 */
export async function getSuperAdminFirebaseOverrideAuth(
  forceRefresh = false
): Promise<{ idToken: string; uid: string; email: string; isSuperAdminOverride: true } | undefined> {
  const binding = loadSuperAdminVaultFromDisk();
  if (!binding?.encryptedRefreshToken || !binding.uid || !binding.emailVerified) {
    return undefined;
  }

  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cachedSuperAdminIdToken &&
    cachedSuperAdminIdToken.uid === binding.uid &&
    cachedSuperAdminIdToken.expiresAtMs > nowMs &&
    cachedSuperAdminIdToken.idToken
  ) {
    return {
      idToken: cachedSuperAdminIdToken.idToken,
      uid: cachedSuperAdminIdToken.uid,
      email: cachedSuperAdminIdToken.email,
      isSuperAdminOverride: true,
    };
  }

  const decryptedRefresh = decryptVaultSecret(binding.encryptedRefreshToken);
  if (!decryptedRefresh) return undefined;

  const refreshRes = await firebaseExchangeRefreshToken(decryptedRefresh);
  const idToken = String(refreshRes.data?.id_token || '').trim();
  const uid = String(refreshRes.data?.user_id || binding.uid || '').trim();
  if (!refreshRes.ok || !idToken || !uid) {
    cachedSuperAdminIdToken = null;
    return undefined;
  }

  const rotatedRefresh = String(refreshRes.data?.refresh_token || '').trim();
  if (rotatedRefresh && rotatedRefresh !== decryptedRefresh) {
    saveSuperAdminFirebaseVaultBinding({
      uid,
      email: binding.email,
      emailVerified: binding.emailVerified,
      displayName: binding.displayName,
      refreshToken: rotatedRefresh,
    });
  }

  const expiresInSec = Number(refreshRes.data?.expires_in || 3600);
  const ttlMs = Math.max(60_000, Math.min(TENANT_ID_TOKEN_TTL_MS, (expiresInSec - 300) * 1000));
  cachedSuperAdminIdToken = {
    idToken,
    uid,
    email: binding.email,
    expiresAtMs: nowMs + ttlMs,
  };

  return {
    idToken,
    uid,
    email: binding.email,
    isSuperAdminOverride: true,
  };
}

/**
 * Signs in the Super Admin via Firebase Auth REST API (`accounts:signInWithPassword`)
 * and returns the ID token + refresh token so the server can cryptographically verify
 * the session and persist the encrypted refresh token in the Super Admin vault.
 */
export async function signInSuperAdminEmailPasswordRest(
  email: string,
  password: string
): Promise<{
  ok: boolean;
  idToken?: string;
  refreshToken?: string;
  uid?: string;
  email?: string;
  displayName?: string;
  errorCode?: string;
  error?: string;
  networkError?: boolean;
}> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanPass) {
    return { ok: false, errorCode: 'MISSING_CREDENTIALS', error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور.' };
  }

  const res = await firebaseSignInWithPassword(cleanEmail, cleanPass);
  if (res.ok && res.data?.idToken && res.data?.localId) {
    return {
      ok: true,
      idToken: String(res.data.idToken).trim(),
      refreshToken: String(res.data.refreshToken || '').trim() || undefined,
      uid: String(res.data.localId).trim(),
      email: String(res.data.email || cleanEmail).trim().toLowerCase(),
      displayName: typeof res.data.displayName === 'string' ? res.data.displayName.trim() : undefined,
    };
  }

  return {
    ok: false,
    errorCode: res.errorCode || 'INVALID_CREDENTIALS',
    error: mapFirebaseErrorToArabic(res.errorCode),
    networkError: res.networkError,
  };
}

// ============================================================================
// Tenant-Scoped Firebase Authentication for Members & Secondary Admins
// Ensures permanent cross-device & cold-server authentication backed directly
// by Google Firebase Authentication, strictly isolated per Association ID.
// ============================================================================

export type ScopedAccountKind = 'member' | 'sub_admin';

function buildSafeFirebasePassword(rawPassword: string, tenantId: string): string {
  const clean = String(rawPassword || '').trim();
  if (clean.length >= 6) return clean;
  // Firebase Auth requires >= 6 chars; deterministically pad short legacy 4-5 char PINs scoped to tenantId
  const tenantTag = crypto.createHash('sha256').update(String(tenantId || '')).digest('hex').slice(0, 6);
  return `sx_${tenantTag}_${clean}`;
}

export function buildScopedAccountAuthEmail(
  kind: ScopedAccountKind,
  tenantId: string,
  accountId: string,
  version = 1
): string {
  const prefix = kind === 'sub_admin' ? 'subadmin' : 'member';
  const safeTenant = getSafeTenantSlug(tenantId).slice(0, 22);
  const safeAcc = String(accountId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 22);
  const digest = crypto
    .createHash('sha256')
    .update(`${prefix}:${tenantId}:${accountId}`)
    .digest('hex')
    .slice(0, 8);
  const safeVer = Number.isFinite(version) && version > 1 ? Math.floor(version) : 1;
  const verSuffix = safeVer > 1 ? `.v${safeVer}` : '';
  return `${prefix}.${safeTenant}.${safeAcc || 'u'}.${digest}${verSuffix}@auth.syomax.app`;
}

export async function enrollOrUpdateScopedFirebaseAccount(params: {
  kind: ScopedAccountKind;
  tenantId: string;
  accountId: string;
  newPassword: string;
  currentPassword?: string;
  displayName?: string;
  knownAuthEmail?: string;
  knownAuthVersion?: number;
}): Promise<{
  success: boolean;
  firebaseAuthEmail?: string;
  firebaseAuthUid?: string;
  firebaseAuthVersion?: number;
  passwordHash: string;
  passwordSalt: string;
  credentialsUpdatedAt: string;
  idToken?: string;
  errorCode?: string;
}> {
  const cleanTenant = String(params.tenantId || '').trim();
  const cleanAccId = String(params.accountId || '').trim();
  const rawPass = String(params.newPassword || '').trim();
  const nowIso = new Date().toISOString();
  const { hash: passwordHash, salt: passwordSalt } = hashPasswordScrypt(rawPass);

  if (!cleanTenant || !cleanAccId || !rawPass) {
    return {
      success: false,
      passwordHash,
      passwordSalt,
      credentialsUpdatedAt: nowIso,
      errorCode: 'INVALID_PARAMS',
    };
  }

  const fbPass = buildSafeFirebasePassword(rawPass, cleanTenant);
  const existingEmail = String(params.knownAuthEmail || '').trim().toLowerCase();
  const currentVersion = Math.max(
    Number(params.knownAuthVersion) || 0,
    existingEmail ? parseVersionFromAuthEmail(existingEmail) : 0
  );

  // Strategy 1: If we have existingEmail + currentPassword, update password in-place
  if (existingEmail && params.currentPassword) {
    const oldFbPass = buildSafeFirebasePassword(params.currentPassword, cleanTenant);
    const signInRes = await firebaseSignInWithPassword(existingEmail, oldFbPass);
    if (signInRes.ok && signInRes.data?.idToken) {
      const updRes = await firebaseUpdatePassword(
        String(signInRes.data.idToken),
        fbPass,
        params.displayName
      );
      if (updRes.ok && updRes.data?.localId) {
        return {
          success: true,
          firebaseAuthEmail: existingEmail,
          firebaseAuthUid: String(updRes.data.localId),
          firebaseAuthVersion: currentVersion || 1,
          passwordHash,
          passwordSalt,
          credentialsUpdatedAt: nowIso,
          idToken: String(updRes.data.idToken || '').trim() || undefined,
        };
      }
    }
  }

  // Strategy 2: Sign up or idempotently verify deterministic tenant-scoped Firebase Auth identity
  const startVersion = existingEmail ? Math.max(currentVersion + 1, 2) : Math.max(currentVersion, 1);
  let lastErrorCode = '';

  for (let attempt = 0; attempt < 6; attempt++) {
    const candidateVersion = startVersion + attempt;
    const candidateEmail = buildScopedAccountAuthEmail(params.kind, cleanTenant, cleanAccId, candidateVersion);

    const signUpRes = await firebaseSignUpWithPassword(candidateEmail, fbPass);
    if (signUpRes.ok && signUpRes.data?.localId) {
      if (params.displayName && signUpRes.data?.idToken) {
        await callFirebaseAuthRest(`${IDENTITY_TOOLKIT_BASE}/accounts:update`, {
          idToken: String(signUpRes.data.idToken),
          displayName: String(params.displayName).slice(0, 120),
          returnSecureToken: false,
        }).catch(() => {});
      }
      return {
        success: true,
        firebaseAuthEmail: candidateEmail,
        firebaseAuthUid: String(signUpRes.data.localId),
        firebaseAuthVersion: candidateVersion,
        passwordHash,
        passwordSalt,
        credentialsUpdatedAt: nowIso,
        idToken: String(signUpRes.data.idToken || '').trim() || undefined,
      };
    }

    lastErrorCode = signUpRes.errorCode || lastErrorCode;
    if (signUpRes.errorCode === 'EMAIL_EXISTS') {
      const checkRes = await firebaseSignInWithPassword(candidateEmail, fbPass);
      if (checkRes.ok && checkRes.data?.localId) {
        return {
          success: true,
          firebaseAuthEmail: candidateEmail,
          firebaseAuthUid: String(checkRes.data.localId),
          firebaseAuthVersion: candidateVersion,
          passwordHash,
          passwordSalt,
          credentialsUpdatedAt: nowIso,
          idToken: String(checkRes.data.idToken || '').trim() || undefined,
        };
      }
      continue;
    }

    break;
  }

  return {
    success: false,
    passwordHash,
    passwordSalt,
    credentialsUpdatedAt: nowIso,
    errorCode: lastErrorCode || 'FIREBASE_AUTH_ENROLL_FAILED',
  };
}

export async function verifyScopedFirebaseAccountPassword(params: {
  kind: ScopedAccountKind;
  tenantId: string;
  accountId: string;
  password: string;
  knownAuthEmail?: string;
  knownAuthVersion?: number;
}): Promise<{
  valid: boolean;
  firebaseAuthEmail?: string;
  firebaseAuthUid?: string;
  idToken?: string;
  errorCode?: string;
}> {
  const cleanTenant = String(params.tenantId || '').trim();
  const cleanAccId = String(params.accountId || '').trim();
  const rawPass = String(params.password || '').trim();
  if (!cleanTenant || !cleanAccId || !rawPass) {
    return { valid: false, errorCode: 'MISSING_CREDENTIALS' };
  }

  const fbPass = buildSafeFirebasePassword(rawPass, cleanTenant);
  const candidateEmails: string[] = [];
  if (params.knownAuthEmail && String(params.knownAuthEmail).trim()) {
    candidateEmails.push(String(params.knownAuthEmail).trim().toLowerCase());
  }
  const deterministicEmail = buildScopedAccountAuthEmail(
    params.kind,
    cleanTenant,
    cleanAccId,
    Number(params.knownAuthVersion) || 1
  );
  if (!candidateEmails.includes(deterministicEmail)) {
    candidateEmails.push(deterministicEmail);
  }

  let lastErrorCode = '';
  for (const email of candidateEmails) {
    const res = await firebaseSignInWithPassword(email, fbPass);
    if (res.ok && res.data?.localId) {
      return {
        valid: true,
        firebaseAuthEmail: email,
        firebaseAuthUid: String(res.data.localId),
        idToken: String(res.data.idToken || '').trim() || undefined,
      };
    }
    lastErrorCode = res.errorCode || lastErrorCode;
    if (res.errorCode === 'TOO_MANY_ATTEMPTS_TRY_LATER' || res.errorCode === 'USER_DISABLED') {
      return { valid: false, errorCode: res.errorCode };
    }
  }

  return { valid: false, errorCode: lastErrorCode || 'INVALID_LOGIN_CREDENTIALS' };
}


