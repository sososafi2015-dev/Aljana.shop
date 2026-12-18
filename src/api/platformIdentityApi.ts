import { useState, useEffect } from 'react';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import {
  db,
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  signInWithGoogleForSuperAdmin,
  signInSuperAdminWithEmailPassword,
  sendSuperAdminPasswordReset,
  resendSuperAdminEmailVerification,
  resetDirectBucketRestriction,
  uploadToFirebaseStorage,
  getFirebaseIdTokenHeader,
  getFreshDocSnap,
} from '../firebase';
import { dedupeInFlight, registerCacheResetter } from '../utils/cacheSyncManager';
import {
  syncPortalLogoLocally,
  getPortalSettings,
  savePortalSettings,
  DEFAULT_DONATIONS_COVER_IMAGE,
} from '../portalSettingsStorage';
import type { PlatformIdentitySettings, MasterAdminSession } from '../types';
import { setMasterAuthToken, getMasterAuthToken, clearMasterAuthToken } from '../authSessionClient';
import {
  beginMutationSequence,
  isIncomingSnapshotStale,
  isLatestMutationSequence,
  isPermanentMediaUrl,
  parseTimestampMs,
  recordLocalMutationTimestamp,
  safeDeleteOldStorageFileIfReplaced,
  verifyMediaUrlAccessible,
} from '../utils/mediaPersistenceGuard';

export const PLATFORM_IDENTITY_STORAGE_KEY = 'smart_platform_identity_v1';
export const PLATFORM_IDENTITY_EVENT = 'platform-identity-changed';
export const DEFAULT_PLATFORM_LOGO_URL = '/syomax-logo.jpg';

export const DEFAULT_PLATFORM_IDENTITY: PlatformIdentitySettings = {
  platformName: 'SYOMAX منصة العمل الجمعوي',
  platformLogo: DEFAULT_PLATFORM_LOGO_URL,
  whatsapp: '00212718861646',
  associationsWhatsapp: '00212718861646',
  hasCustomPin: false,
  needsMasterPasswordSetup: false,
  updatedAt: '1970-01-01T00:00:00.000Z',
  updatedBy: 'System',
};

function toIsoTimestamp(val: any): string {
  if (!val) return '1970-01-01T00:00:00.000Z';
  if (typeof val === 'string') return val.trim() || '1970-01-01T00:00:00.000Z';
  if (typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {}
  }
  if (typeof val?.seconds === 'number') {
    return new Date(val.seconds * 1000).toISOString();
  }
  return '1970-01-01T00:00:00.000Z';
}

async function persistPlatformIdentityDocToFirestore(params: {
  platformName: string;
  platformLogo: string;
  whatsapp: string;
  associationsWhatsapp: string;
  hasCustomPin: boolean;
  updatedAtIso: string;
  updatedBy: string;
}): Promise<boolean> {
  if (!auth.currentUser || !auth.currentUser.emailVerified) {
    return false;
  }
  try {
    const idRef = doc(db, 'platform_identity', 'main');
    const existingSnap = await getDoc(idRef).catch(() => null);
    const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;

    await setDoc(idRef, {
      id: 'main',
      platformName: params.platformName.slice(0, 200),
      platformLogo: (params.platformLogo || '').slice(0, 2048),
      logo: (params.platformLogo || '').slice(0, 2048),
      whatsapp: (params.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp || '').slice(0, 40),
      whatsappNumber: (params.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp || '').slice(0, 40),
      associationsWhatsapp: (
        params.associationsWhatsapp ||
        params.whatsapp ||
        DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp ||
        ''
      ).slice(0, 40),
      hasCustomPin: Boolean(params.hasCustomPin),
      updatedBy: (params.updatedBy || 'Super Admin').slice(0, 160),
      _updatedAt: params.updatedAtIso,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    console.warn('[PlatformIdentityApi] Firestore platform_identity write notice:', err);
    return false;
  }
}

function normalizeBrandName(name?: string): string {
  if (!name) return DEFAULT_PLATFORM_IDENTITY.platformName;
  if (name === 'منظومة الجنى الرقمية للعمل الجمعوي' || name.includes('جمعية الشيف')) {
    return DEFAULT_PLATFORM_IDENTITY.platformName;
  }
  return name
    .replace(/جمعية\s*الشيف/gi, 'SYOMAX')
    .replace(/\b(?:Association\s+)?El\s*Chayef(?:\s+Association)?\b/gi, 'SYOMAX')
    .replace(/\bAl-?Shaif(?:\s+Association)?\b/gi, 'SYOMAX')
    .replace(/\byoux\b/gi, 'SYOMAX')
    .replace(/\bsyoumax\b/gi, 'SYOMAX')
    .replace(/\bAljana\b/gi, 'SYOMAX');
}

let inMemoryIdentity: PlatformIdentitySettings | null = null;

registerCacheResetter(() => {
  inMemoryIdentity = null;
});

function safeSetLocalStorage(settings: PlatformIdentitySettings) {
  try {
    localStorage.setItem(PLATFORM_IDENTITY_STORAGE_KEY, JSON.stringify(settings));
  } catch (err) {
    console.warn('[PlatformIdentityApi] localStorage quota or write error:', err);
  }
}

export function getCachedPlatformIdentity(): PlatformIdentitySettings {
  if (inMemoryIdentity) {
    return inMemoryIdentity;
  }
  try {
    const raw = localStorage.getItem(PLATFORM_IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.platformName) {
        inMemoryIdentity = {
          platformName: normalizeBrandName(parsed.platformName),
          platformLogo: parsed.platformLogo || '',
          whatsapp: parsed.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp,
          associationsWhatsapp: parsed.associationsWhatsapp || parsed.whatsapp || DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp,
          hasCustomPin: Boolean(parsed.hasCustomPin),
          needsMasterPasswordSetup: Boolean(parsed.needsMasterPasswordSetup),
          updatedAt: parsed.updatedAt || '1970-01-01T00:00:00.000Z',
          updatedBy: parsed.updatedBy,
        };
        return inMemoryIdentity;
      }
    }
  } catch (err) {
    console.warn('[PlatformIdentityApi] Failed reading from localStorage:', err);
  }
  inMemoryIdentity = { ...DEFAULT_PLATFORM_IDENTITY };
  return inMemoryIdentity;
}

function updateDocumentTitle(name: string) {
  if (typeof document !== 'undefined' && name) {
    document.title = `${name} • المنظومة الرقمية الشاملة لإدارة وتطوير العمل الجمعوي`;
  }
}

function updateDocumentFavicon(logoUrl?: string) {
  if (typeof document === 'undefined' || !logoUrl) return;
  try {
    let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = logoUrl;
  } catch {}
}

/**
 * Synchronizes the platform logo locally across all mounted components using `usePlatformIdentity`
 */
export function syncPlatformIdentityLogoLocally(logoUrl: string, updatedAt?: string): void {
  const current = getCachedPlatformIdentity();
  const next: PlatformIdentitySettings = {
    ...current,
    platformLogo: logoUrl,
    updatedAt: updatedAt || new Date().toISOString(),
  };
  inMemoryIdentity = next;
  safeSetLocalStorage(next);
  if (logoUrl) {
    updateDocumentFavicon(logoUrl);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: next }));
  }
}

/**
 * Applies a live Cloud Firestore snapshot update to platform identity cache & UI without write-back loops
 */
export function applyRealtimePlatformIdentity(incoming: Partial<PlatformIdentitySettings> & { _updatedAt?: string }): void {
  if (!incoming || typeof incoming !== 'object') return;
  const current = getCachedPlatformIdentity();
  const incomingTs = incoming._updatedAt || incoming.updatedAt;
  if (isIncomingSnapshotStale('platform_identity', incomingTs, current.updatedAt)) {
    return;
  }
  const next: PlatformIdentitySettings = {
    platformName: normalizeBrandName(incoming.platformName || current.platformName),
    platformLogo: incoming.platformLogo !== undefined ? (incoming.platformLogo || '') : (current.platformLogo || ''),
    whatsapp: incoming.whatsapp || current.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp,
    associationsWhatsapp:
      incoming.associationsWhatsapp ||
      incoming.whatsapp ||
      current.associationsWhatsapp ||
      DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp,
    hasCustomPin: incoming.hasCustomPin !== undefined ? Boolean(incoming.hasCustomPin) : current.hasCustomPin,
    // Preserve server-authoritative needsMasterPasswordSetup (never wiped by Firestore metadata snapshots)
    needsMasterPasswordSetup:
      incoming.needsMasterPasswordSetup !== undefined
        ? Boolean(incoming.needsMasterPasswordSetup)
        : Boolean(current.needsMasterPasswordSetup),
    updatedAt: toIsoTimestamp(incomingTs) || current.updatedAt || new Date().toISOString(),
    updatedBy: incoming.updatedBy || current.updatedBy,
  };
  inMemoryIdentity = next;
  safeSetLocalStorage(next);
  updateDocumentTitle(next.platformName);
  if (next.platformLogo) {
    updateDocumentFavicon(next.platformLogo);
    syncPortalLogoLocally(next.platformLogo, next.updatedAt);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: next }));
  }
}

/**
 * Fetches fresh identity settings from backend database AND Cloud Firestore (`platform_identity/main`),
 * reconciling by timestamp so the latest saved logo & identity always win across reloads & sessions.
 */
export async function fetchPlatformIdentity(): Promise<PlatformIdentitySettings> {
  return dedupeInFlight('platform_identity', async () => {
    let backendIdentity: PlatformIdentitySettings | null = null;
    let firestoreIdentity: PlatformIdentitySettings | null = null;

    await Promise.all([
      // 1. Fetch from backend persistent API
      (async () => {
        try {
          const res = await fetch(`/api/platform-identity?_t=${Date.now()}`, {
            method: 'GET',
            headers: {
              'Accept': 'application/json',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
            },
            cache: 'no-store',
          });
          if (res.ok) {
            const data = await res.json();
            if (data && data.success && data.identity) {
              backendIdentity = {
                platformName: normalizeBrandName(data.identity.platformName),
                platformLogo: data.identity.platformLogo || DEFAULT_PLATFORM_LOGO_URL,
                whatsapp: data.identity.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp,
                associationsWhatsapp:
                  data.identity.associationsWhatsapp ||
                  data.identity.whatsapp ||
                  DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp,
                hasCustomPin: Boolean(data.identity.hasCustomPin),
                needsMasterPasswordSetup: Boolean(
                  data.needsMasterPasswordSetup ?? data.identity.needsMasterPasswordSetup
                ),
                updatedAt: toIsoTimestamp(data.identity.updatedAt),
                updatedBy: data.identity.updatedBy,
              };
            }
          }
        } catch (err) {
          console.warn('[PlatformIdentityApi] Failed to fetch identity from backend:', err);
        }
      })(),
      // 2. Fetch directly from Cloud Firestore server (`platform_identity/main`)
      (async () => {
        try {
          const snap = await getFreshDocSnap(doc(db, 'platform_identity', 'main'));
          if (snap.exists()) {
            const fsData = snap.data() as any;
            if (fsData && typeof fsData === 'object') {
              firestoreIdentity = {
                platformName: normalizeBrandName(fsData.platformName),
                platformLogo:
                  typeof fsData.platformLogo === 'string' && fsData.platformLogo.trim()
                    ? fsData.platformLogo.trim()
                    : typeof fsData.logo === 'string' && fsData.logo.trim()
                    ? fsData.logo.trim()
                    : DEFAULT_PLATFORM_LOGO_URL,
                whatsapp: fsData.whatsapp || fsData.whatsappNumber || DEFAULT_PLATFORM_IDENTITY.whatsapp,
                associationsWhatsapp:
                  fsData.associationsWhatsapp ||
                  fsData.whatsapp ||
                  fsData.whatsappNumber ||
                  DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp,
                hasCustomPin: Boolean(fsData.hasCustomPin),
                updatedAt: toIsoTimestamp(fsData._updatedAt || fsData.updatedAt),
                updatedBy: fsData.updatedBy || 'Super Admin',
              };
            }
          }
        } catch (fsErr) {
          console.warn('[PlatformIdentityApi] Firestore fetch identity notice:', fsErr);
        }
      })(),
    ]);

    // 3. Reconcile backend vs Cloud Firestore strictly by timestamp (Firebase wins on >=)
    let fresh: PlatformIdentitySettings | null = null;
    if (backendIdentity && firestoreIdentity) {
      const backendTs = parseTimestampMs(backendIdentity.updatedAt);
      const fsTs = parseTimestampMs(firestoreIdentity.updatedAt);

      if (fsTs > 0 && fsTs >= backendTs) {
        fresh = {
          ...backendIdentity,
          ...firestoreIdentity,
          hasCustomPin: backendIdentity.hasCustomPin || firestoreIdentity.hasCustomPin,
          needsMasterPasswordSetup: backendIdentity.needsMasterPasswordSetup,
        };
      } else {
        fresh = backendIdentity;
      }
    } else if (firestoreIdentity) {
      fresh = firestoreIdentity;
    } else if (backendIdentity) {
      fresh = backendIdentity;
    }

    if (fresh) {
      if (!fresh.platformLogo) {
        fresh.platformLogo = DEFAULT_PLATFORM_LOGO_URL;
      }
      const currentCached = getCachedPlatformIdentity();
      if (isIncomingSnapshotStale('platform_identity', fresh.updatedAt, currentCached.updatedAt)) {
        if (
          backendIdentity &&
          currentCached.needsMasterPasswordSetup !== backendIdentity.needsMasterPasswordSetup
        ) {
          const syncedFlag: PlatformIdentitySettings = {
            ...currentCached,
            needsMasterPasswordSetup: Boolean(backendIdentity.needsMasterPasswordSetup),
          };
          inMemoryIdentity = syncedFlag;
          safeSetLocalStorage(syncedFlag);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: syncedFlag }));
          }
          return syncedFlag;
        }
        return currentCached;
      }
      const hasDifferences =
        currentCached.platformName !== fresh.platformName ||
        currentCached.platformLogo !== fresh.platformLogo ||
        currentCached.whatsapp !== fresh.whatsapp ||
        currentCached.associationsWhatsapp !== fresh.associationsWhatsapp ||
        currentCached.hasCustomPin !== fresh.hasCustomPin ||
        currentCached.needsMasterPasswordSetup !== fresh.needsMasterPasswordSetup;

      inMemoryIdentity = fresh;
      safeSetLocalStorage(fresh);
      updateDocumentTitle(fresh.platformName);
      if (fresh.platformLogo) {
        updateDocumentFavicon(fresh.platformLogo);
      }

      if (hasDifferences && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: fresh }));
      }
      return fresh;
    }

    return getCachedPlatformIdentity();
  });
}

export interface UnifiedLoginResult {
  success: boolean;
  verified?: boolean;
  role?: 'super_admin' | 'secondary_admin';
  session?: MasterAdminSession;
  admin?: any;
  superAdminUid?: string;
  superAdminEmail?: string;
  firebaseLinked?: boolean;
  emailNotVerified?: boolean;
  message?: string;
  error?: string;
  errorCode?: string;
  httpStatus?: number;
  needsMasterPasswordSetup?: boolean;
}

const CLIENT_INVISIBLE_UNICODE_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export function sanitizeClientPassword(input: string): string {
  if (!input) return '';
  return String(input).replace(CLIENT_INVISIBLE_UNICODE_REGEX, '').trim();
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

/**
 * Unified Login for Master Platform Admin & Secondary Admins using a single password input.
 * Automatically identifies user role (Super Admin vs. Secondary Admin) via authoritative server verification.
 */
export async function apiUnifiedMasterAdminLogin(password: string): Promise<UnifiedLoginResult> {
  const trimmed = sanitizeClientPassword(password);
  const normalized = normalizeArabicDigits(trimmed);
  if (!trimmed) {
    return {
      success: false,
      errorCode: 'EMPTY_PASSWORD',
      error: 'يرجى إدخال كلمة المرور أولاً.',
    };
  }

  try {
    const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
    const res = await fetch('/api/platform-admin/unified-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...firebaseHeaders,
      },
      body: JSON.stringify({ password: trimmed, normalizedPassword: normalized, pin: normalized }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      if (res.status >= 500 || !data) {
        return {
          success: false,
          httpStatus: res.status,
          errorCode: data?.errorCode || 'SERVER_ERROR',
          needsMasterPasswordSetup: Boolean(data?.needsMasterPasswordSetup),
          error:
            data?.error ||
            'حدث خلل مؤقت في خادم المصادقة. يرجى المحاولة مرة أخرى بعد قليل.',
        };
      }
      if (res.status === 429) {
        return {
          success: false,
          httpStatus: 429,
          errorCode: data?.errorCode || 'TOO_MANY_ATTEMPTS',
          error:
            data?.error ||
            'تم تجاوز الحد المسموح به من محاولات الدخول. يرجى الانتظار قليلاً ثم المحاولة مجدداً.',
        };
      }
      if (res.status === 403) {
        return {
          success: false,
          httpStatus: 403,
          errorCode: data?.errorCode || 'ACCESS_DENIED',
          error: data?.error || 'غير مصرح بالوصول إلى لوحة الإدارة العامة بهذا الحساب.',
        };
      }
      return {
        success: false,
        httpStatus: res.status,
        errorCode: data?.errorCode || 'WRONG_PASSWORD',
        needsMasterPasswordSetup: Boolean(data?.needsMasterPasswordSetup),
        error: data?.error || 'كلمة المرور غير صحيحة، يرجى التأكد من صحتها والمحاولة مرة أخرى.',
      };
    }

    const authToken = data.authToken || data.session?.token;
    if (authToken) {
      setMasterAuthToken(authToken);
    }

    // When Super Admin logs in with the unified password method, also establish browser Firebase Auth
    // on the exact SAME Super Admin account (non-blocking) so direct Firebase Storage & Firestore work immediately.
    if (data.role === 'super_admin') {
      resetDirectBucketRestriction();
      if (!auth.currentUser) {
        const targetEmail = String(data.superAdminEmail || data.session?.email || BOOTSTRAP_ADMIN_EMAIL).trim();
        signInSuperAdminWithEmailPassword(targetEmail, trimmed)
          .then(() => {
            ensurePlatformAssetsInFirebaseStorage(data.session).catch(() => {});
          })
          .catch(() => {});
      } else {
        ensurePlatformAssetsInFirebaseStorage(data.session).catch(() => {});
      }
    }

    return {
      success: true,
      verified: true,
      role: data.role,
      session: data.session,
      admin: data.admin,
      superAdminUid: data.superAdminUid,
      superAdminEmail: data.superAdminEmail,
      firebaseLinked: Boolean(data.firebaseLinked),
      message: data.message,
    };
  } catch {
    return {
      success: false,
      errorCode: 'NETWORK_ERROR',
      error: 'تعذر الاتصال بخادم المصادقة. يرجى التحقق من الاتصال بالإنترنت والمحاولة مرة أخرى.',
    };
  }
}

/**
 * Verifies whether the locally stored Master/Sub-Admin JWT session is still valid on the server.
 */
export async function apiVerifyMasterAdminSession(): Promise<{
  valid: boolean;
  role?: 'super_admin' | 'secondary_admin';
  isMaster?: boolean;
}> {
  const token = getMasterAuthToken();
  const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  if (!token && !Object.keys(firebaseHeaders).length) {
    return { valid: false };
  }
  try {
    const res = await fetch(`/api/platform-admin/verify-session?_t=${Date.now()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...firebaseHeaders,
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        clearMasterAuthToken();
        return { valid: false };
      }
      // On transient 5xx server hiccup keep current session instead of falsely kicking out the admin
      return { valid: true };
    }
    const data = await res.json().catch(() => null);
    if (!data) {
      return { valid: true };
    }
    if (data?.valid && data?.authToken) {
      setMasterAuthToken(data.authToken);
    }
    return {
      valid: Boolean(data?.valid && data?.success),
      role: data?.role,
      isMaster: Boolean(data?.isMaster),
    };
  } catch {
    // On transient network error keep current session rather than forcefully logging out
    return { valid: true };
  }
}

/**
 * Verified Google/Firebase Auth login for the Super Admin account.
 * Simultaneously establishes Firebase Auth (for direct Firebase Storage & Firestore writes)
 * and a signed backend Master Super Admin JWT session.
 */
export async function apiFirebaseSuperAdminLogin(): Promise<UnifiedLoginResult> {
  try {
    const { idToken } = await signInWithGoogleForSuperAdmin();
    const res = await fetch('/api/platform-admin/firebase-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ idToken }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || 'تعذر التحقق من صلاحية المشرف العام عبر حساب Google.',
      };
    }

    const authToken = data.authToken || data.session?.token;
    if (authToken) {
      setMasterAuthToken(authToken);
    }

    // Trigger silent background sync of logo & donations cover into Firebase Storage + Firestore
    ensurePlatformAssetsInFirebaseStorage(data.session).catch(() => {});

    return {
      success: true,
      verified: true,
      role: 'super_admin',
      session: data.session,
      message: data.message,
    };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return {
        success: false,
        error: 'تم إلغاء نافذة تسجيل الدخول عبر Google.',
      };
    }
    if (code === 'auth/popup-blocked') {
      return {
        success: false,
        error: 'قام المتصفح بحظر النافذة المنبثقة. يرجى السماح بالنوافذ المنبثقة والمحاولة مرة أخرى.',
      };
    }
    return {
      success: false,
      error: err?.message || 'تعذر تسجيل الدخول عبر حساب Google المعتمد.',
    };
  }
}

/**
 * Super Admin Email + Password login backed by Firebase Authentication.
 * Authenticates in Firebase Auth (establishing browser Firestore & Firebase Storage access on the fixed UID),
 * verifies Super Admin authorization on the server, and issues a signed Master Super Admin JWT session.
 */
export async function apiEmailPasswordMasterAdminLogin(
  email: string,
  password: string
): Promise<UnifiedLoginResult> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPassword = sanitizeClientPassword(password);

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      success: false,
      errorCode: 'INVALID_EMAIL',
      error: 'يرجى إدخال بريد إلكتروني صحيح.',
    };
  }
  if (!cleanPassword) {
    return {
      success: false,
      errorCode: 'EMPTY_PASSWORD',
      error: 'يرجى إدخال كلمة المرور أولاً.',
    };
  }

  let clientIdToken = '';
  let signedInBrowser = false;

  try {
    const fbRes = await signInSuperAdminWithEmailPassword(cleanEmail, cleanPassword);
    clientIdToken = fbRes.idToken;
    signedInBrowser = true;

    if (!fbRes.user.emailVerified) {
      return {
        success: false,
        errorCode: 'EMAIL_NOT_VERIFIED',
        emailNotVerified: true,
        error:
          'حساب المشرف العام يحتاج إلى تفعيل البريد الإلكتروني أولاً. يرجى تأكيد البريد الإلكتروني عبر الرابط المرسل ثم إعادة المحاولة.',
      };
    }
  } catch (fbErr: any) {
    const code = String(fbErr?.code || '');
    if (code === 'auth/too-many-requests') {
      return {
        success: false,
        errorCode: 'TOO_MANY_ATTEMPTS',
        error: 'تم تقييد محاولات الدخول مؤقتاً بسبب كثرة المحاولات. يرجى الانتظار قليلاً ثم المحاولة مجدداً.',
      };
    }
    if (code === 'auth/user-disabled') {
      return {
        success: false,
        errorCode: 'ACCOUNT_DISABLED',
        error: 'حساب المشرف العام معطّل حالياً في Firebase Authentication.',
      };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        success: false,
        errorCode: 'EMAIL_PASSWORD_DISABLED',
        error:
          'طريقة الدخول بالبريد الإلكتروني وكلمة المرور غير مفعّلة بعد في Firebase Console (Authentication → Sign-in method → Email/Password).',
      };
    }
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found' ||
      code === 'auth/invalid-email'
    ) {
      return {
        success: false,
        errorCode: 'WRONG_CREDENTIALS',
        error:
          'البريد الإلكتروني أو كلمة المرور غير صحيحة. تأكد من بيانات حساب المشرف العام أو استخدم استعادة كلمة المرور.',
      };
    }
    // For transient browser network errors, allow server verification fallback below
  }

  try {
    const res = await fetch('/api/platform-admin/email-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(clientIdToken ? { 'x-firebase-id-token': clientIdToken } : {}),
      },
      body: JSON.stringify({
        email: cleanEmail,
        password: cleanPassword,
        idToken: clientIdToken || undefined,
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      if (signedInBrowser && (res.status === 403 || data?.errorCode === 'ACCESS_DENIED')) {
        await signOut(auth).catch(() => {});
      }
      return {
        success: false,
        httpStatus: res.status,
        errorCode: data?.errorCode || 'AUTH_FAILED',
        emailNotVerified: data?.errorCode === 'EMAIL_NOT_VERIFIED',
        error:
          data?.error ||
          'تعذر التحقق من صلاحية المشرف العام بهذا البريد الإلكتروني وكلمة المرور.',
      };
    }

    const authToken = data.authToken || data.session?.token;
    if (authToken) {
      setMasterAuthToken(authToken);
    }

    resetDirectBucketRestriction();
    ensurePlatformAssetsInFirebaseStorage(data.session).catch(() => {});

    return {
      success: true,
      verified: true,
      role: 'super_admin',
      session: data.session,
      superAdminUid: data.superAdminUid,
      superAdminEmail: data.superAdminEmail,
      firebaseLinked: Boolean(data.firebaseLinked ?? true),
      message: data.message,
    };
  } catch {
    return {
      success: false,
      errorCode: 'NETWORK_ERROR',
      error: 'تعذر الاتصال بخادم المصادقة. يرجى التحقق من الاتصال بالإنترنت والمحاولة مرة أخرى.',
    };
  }
}

/**
 * Triggers Firebase Authentication password reset email for the Super Admin account.
 */
export async function apiSendSuperAdminPasswordReset(
  email: string
): Promise<{ success: boolean; message?: string; error?: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      success: false,
      error: 'يرجى إدخال البريد الإلكتروني المعتمد للمشرف العام أولاً.',
    };
  }
  try {
    await sendSuperAdminPasswordReset(cleanEmail);
    return {
      success: true,
      message:
        'تم إرسال رابط استعادة كلمة المرور إلى البريد الإلكتروني بنجاح. يرجى فحص صندوق الوارد (أو الرسائل غير المرغوب فيها).',
    };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/too-many-requests') {
      return {
        success: false,
        error: 'تم إرسال عدة طلبات مؤخراً. يرجى الانتظار بضع دقائق ثم المحاولة مجدداً.',
      };
    }
    if (code === 'auth/invalid-email') {
      return {
        success: false,
        error: 'صيغة البريد الإلكتروني غير صحيحة.',
      };
    }
    return {
      success: false,
      error:
        err?.message ||
        'تعذر إرسال رابط استعادة كلمة المرور حالياً. تأكد من تفعيل Email/Password في Firebase Authentication.',
    };
  }
}

/**
 * Re-sends Firebase email verification link for the currently signed-in Super Admin.
 */
export async function apiResendSuperAdminEmailVerification(): Promise<{
  success: boolean;
  message?: string;
  error?: string;
}> {
  try {
    await resendSuperAdminEmailVerification();
    return {
      success: true,
      message: 'تم إرسال رابط تفعيل البريد الإلكتروني بنجاح. افتح الرابط ثم أعد تسجيل الدخول.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'تعذر إرسال رابط التفعيل حالياً. يرجى المحاولة بعد قليل.',
    };
  }
}

/**
 * One-time secure Super Admin password activation (ONLY allowed when the server has no stored hash
 * and no MASTER_ADMIN_PASSWORD env var; permanently locked with 403 once configured).
 */
export async function apiBootstrapClaimSuperAdmin(
  password: string,
  confirmPassword: string
): Promise<UnifiedLoginResult> {
  try {
    const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
    const res = await fetch('/api/platform-admin/bootstrap-claim', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...firebaseHeaders,
      },
      body: JSON.stringify({
        password: sanitizeClientPassword(password),
        confirmPassword: sanitizeClientPassword(confirmPassword),
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return {
        success: false,
        httpStatus: res.status,
        errorCode: data?.errorCode || 'BOOTSTRAP_FAILED',
        error: data?.error || 'تعذر تفعيل كلمة مرور المشرف العام.',
      };
    }
    const authToken = data.authToken || data.session?.token;
    if (authToken) {
      setMasterAuthToken(authToken);
    }
    await fetchPlatformIdentity();
    return {
      success: true,
      verified: true,
      role: 'super_admin',
      session: data.session,
      message: data.message,
    };
  } catch {
    return {
      success: false,
      errorCode: 'NETWORK_ERROR',
      error: 'تعذر الاتصال بالخادم لتفعيل كلمة المرور.',
    };
  }
}

/**
 * Resets Master PIN to server-configured MASTER_ADMIN_PASSWORD (Super Admin only)
 */
export async function resetPlatformSecretPin(
  session?: MasterAdminSession | null
): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/platform-identity/reset-pin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل استعادة كلمة المرور المعتمدة' };
    }
    if (data.authToken) {
      setMasterAuthToken(data.authToken);
    }
    await fetchPlatformIdentity();
    return { success: true, message: data.message || 'تمت استعادة كلمة المرور الرئيسية بنجاح ✅' };
  } catch (err: any) {
    return { success: false, error: err.message || 'حدث خطأ في الاتصال بالخادم' };
  }
}

/**
 * Verifies Master PIN securely on backend (wraps unified login)
 */
export async function verifyMasterSuperAdminPin(pin: string): Promise<{ success: boolean; verified?: boolean; role?: string; session?: MasterAdminSession; error?: string }> {
  const res = await apiUnifiedMasterAdminLogin(pin);
  if (res.success) {
    return { success: true, verified: true, role: res.role, session: res.session };
  }
  return { success: false, error: res.error || 'كلمة المرور غير صحيحة، يرجى المحاولة مرة أخرى.' };
}

function getAdminAuthHeaders(_session?: MasterAdminSession | null): Record<string, string> {
  const token = getMasterAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function getAdminAuthHeadersWithFirebase(session?: MasterAdminSession | null): Promise<Record<string, string>> {
  const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  return {
    ...getAdminAuthHeaders(session),
    ...firebaseHeaders,
  };
}

/**
 * Updates Master PIN securely (Super Admin only) and refreshes active Bearer token immediately
 */
export async function updatePlatformSecretPin(
  params: { currentPin?: string; newPin: string; confirmPin: string },
  session?: MasterAdminSession | null
): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/platform-identity/update-pin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل تحديث الرمز السري' };
    }
    if (data.authToken) {
      setMasterAuthToken(data.authToken);
    }
    // Re-fetch to update state
    await fetchPlatformIdentity();
    return { success: true, message: data.message || 'تم حفظ وتحديث الرمز السري بنجاح ✅' };
  } catch (err: any) {
    console.error('[PlatformIdentityApi] updatePlatformSecretPin error:', err);
    return { success: false, error: err.message || 'حدث خطأ في الاتصال بالخادم' };
  }
}

/**
 * Updates Platform Logo permanently in Backend Database + Cloud Firestore (`platform_identity/main` & `portal_settings/main`)
 * and broadcasts immediately to all pages of the platform (Super Admin only).
 */
export async function updatePlatformLogo(
  logo: string,
  session?: MasterAdminSession | null
): Promise<{ success: boolean; logo?: string; cloudPersisted?: boolean; message?: string; error?: string }> {
  const mutationSeq = beginMutationSequence('platform_identity_logo');
  const previousLogo = getCachedPlatformIdentity().platformLogo || '';
  try {
    const res = await fetch('/api/platform-identity/update-logo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
      body: JSON.stringify({ logo }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل حفظ وتحديث الشعار في الخادم' };
    }

    const savedLogo = typeof data.logo === 'string' ? data.logo : logo;
    if (savedLogo && !isPermanentMediaUrl(savedLogo)) {
      return { success: false, error: 'تعذر تحويل الشعار إلى رابط دائم محفوظ.' };
    }
    if (savedLogo) {
      const reachable = await verifyMediaUrlAccessible(savedLogo).catch(() => true);
      if (!reachable) {
        return { success: false, error: 'تم الرفع لكن تعذر التحقق من الوصول إلى ملف الشعار الجديد.' };
      }
    }

    const updatedAt = data.updatedAt || new Date().toISOString();
    const updatedBy = session?.fullName || session?.username || 'Super Admin';
    const current = getCachedPlatformIdentity();

    const updatedIdentity: PlatformIdentitySettings = {
      ...current,
      platformLogo: savedLogo,
      updatedAt,
      updatedBy,
    };

    // Guard against concurrent saves overwriting a newer update
    if (!isLatestMutationSequence('platform_identity_logo', mutationSeq)) {
      return { success: true, logo: getCachedPlatformIdentity().platformLogo };
    }

    recordLocalMutationTimestamp('platform_identity', updatedAt);
    recordLocalMutationTimestamp('portal_settings', updatedAt);

    // Double-persist authoritatively from client SDK to Cloud Firestore (`platform_identity/main` & `portal_settings/main`)
    // adhering strictly to hardened firestore.rules (`isValidPlatformIdentity` & `isValidPortalSetting`)
    let clientCloudSynced = false;
    try {
      const idOk = await persistPlatformIdentityDocToFirestore({
        platformName: updatedIdentity.platformName,
        platformLogo: savedLogo,
        whatsapp: updatedIdentity.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp || '',
        associationsWhatsapp:
          updatedIdentity.associationsWhatsapp ||
          updatedIdentity.whatsapp ||
          DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp ||
          '',
        hasCustomPin: Boolean(updatedIdentity.hasCustomPin),
        updatedAtIso: updatedAt,
        updatedBy,
      });

      let portalOk = idOk;
      if (auth.currentUser && auth.currentUser.emailVerified) {
        const portalRef = doc(db, 'portal_settings', 'main');
        const portalSnap = await getDoc(portalRef).catch(() => null);
        const existingPortal = portalSnap?.exists() ? (portalSnap.data() as any) : {};
        await setDoc(portalRef, {
          id: 'main',
          visibility: existingPortal.visibility || getPortalSettings().visibility,
          texts: {
            ...(existingPortal.texts || getPortalSettings().texts),
            platformLogoUrl: savedLogo,
          },
          theme: existingPortal.theme || getPortalSettings().theme,
          watchVideosColors: existingPortal.watchVideosColors || getPortalSettings().watchVideosColors,
          logoUrl: savedLogo,
          lastUpdated: updatedAt,
          updatedBy,
          _updatedAt: updatedAt,
          createdAt: existingPortal.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        portalOk = true;
      }
      clientCloudSynced = Boolean(idOk && portalOk);
    } catch (fsErr) {
      console.warn('[PlatformIdentityApi] Client Firestore mirror notice (server already persisted):', fsErr);
    }

    // Update runtime memory, localStorage, favicon, and broadcast unconditionally to ALL platform pages
    inMemoryIdentity = updatedIdentity;
    safeSetLocalStorage(updatedIdentity);
    if (savedLogo) {
      updateDocumentFavicon(savedLogo);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: updatedIdentity }));
    }

    // Immediately sync portal settings cache & broadcast PORTAL_SETTINGS_EVENT so MainPlatformPortal updates right away
    syncPortalLogoLocally(savedLogo, updatedAt);

    // Safely delete the old Firebase Storage logo ONLY AFTER the new logo is saved and verified accessible
    if (previousLogo && savedLogo && previousLogo !== savedLogo) {
      safeDeleteOldStorageFileIfReplaced(previousLogo, savedLogo).catch(() => {});
    }

    const cloudPersisted = Boolean(data.cloudPersisted || data.cloudSynced || clientCloudSynced);

    return {
      success: true,
      logo: savedLogo,
      cloudPersisted,
      message: cloudPersisted
        ? 'تم حفظ وتحديث شعار المنصة بنجاح في Firebase وتطبيقه على جميع الصفحات ✅'
        : data.message || 'تم حفظ شعار المنصة في الخادم الدائم (قم بربط حساب Firebase للمزامنة السحابية الكاملة)',
    };
  } catch (err: any) {
    console.error('[PlatformIdentityApi] updatePlatformLogo error:', err);
    return { success: false, error: err.message || 'حدث خطأ في الاتصال أثناء حفظ الشعار' };
  }
}

/**
 * Updates Platform Name (Super Admin only)
 */
export async function updatePlatformName(
  name: string,
  session?: MasterAdminSession | null
): Promise<{ success: boolean; platformName?: string; cloudPersisted?: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/platform-identity/update-name', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل حفظ وتحديث اسم المنصة' };
    }
    const updatedAt = data.updatedAt || new Date().toISOString();
    const updatedBy = session?.fullName || session?.username || 'Super Admin';
    const current = getCachedPlatformIdentity();
    const savedName = normalizeBrandName(data.platformName || name);
    recordLocalMutationTimestamp('platform_identity', updatedAt);
    recordLocalMutationTimestamp('portal_settings', updatedAt);

    const clientFsOk = await persistPlatformIdentityDocToFirestore({
      platformName: savedName,
      platformLogo: current.platformLogo || DEFAULT_PLATFORM_LOGO_URL,
      whatsapp: current.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp || '',
      associationsWhatsapp: current.associationsWhatsapp || current.whatsapp || DEFAULT_PLATFORM_IDENTITY.associationsWhatsapp || '',
      hasCustomPin: Boolean(current.hasCustomPin),
      updatedAtIso: updatedAt,
      updatedBy,
    });

    const nextIdentity: PlatformIdentitySettings = {
      ...current,
      platformName: savedName,
      updatedAt,
      updatedBy,
    };
    inMemoryIdentity = nextIdentity;
    safeSetLocalStorage(nextIdentity);
    updateDocumentTitle(savedName);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: nextIdentity }));
    }

    const cloudPersisted = Boolean(data.cloudPersisted || data.cloudSynced || clientFsOk);
    return {
      success: true,
      platformName: savedName,
      cloudPersisted,
      message: cloudPersisted
        ? 'تم حفظ تعديل اسم المنصة بنجاح في Firebase ✅'
        : data.message || 'تم حفظ اسم المنصة في الخادم الدائم ✅',
    };
  } catch (err: any) {
    console.error('[PlatformIdentityApi] updatePlatformName error:', err);
    return { success: false, error: err.message || 'حدث خطأ أثناء حفظ اسم المنصة' };
  }
}

/**
 * Updates Platform WhatsApp number (Super Admin only)
 */
export async function updatePlatformWhatsapp(
  whatsapp: string,
  session?: MasterAdminSession | null
): Promise<{ success: boolean; whatsapp?: string; cloudPersisted?: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/platform-identity/update-whatsapp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
      body: JSON.stringify({ whatsapp }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل حفظ وتحديث رقم واتساب' };
    }
    const updatedAt = data.updatedAt || new Date().toISOString();
    const updatedBy = session?.fullName || session?.username || 'Super Admin';
    const current = getCachedPlatformIdentity();
    const savedWhatsapp = data.whatsapp || whatsapp;
    recordLocalMutationTimestamp('platform_identity', updatedAt);

    const clientFsOk = await persistPlatformIdentityDocToFirestore({
      platformName: current.platformName,
      platformLogo: current.platformLogo || DEFAULT_PLATFORM_LOGO_URL,
      whatsapp: savedWhatsapp,
      associationsWhatsapp: data.associationsWhatsapp || current.associationsWhatsapp || savedWhatsapp,
      hasCustomPin: Boolean(current.hasCustomPin),
      updatedAtIso: updatedAt,
      updatedBy,
    });

    const nextIdentity: PlatformIdentitySettings = {
      ...current,
      whatsapp: savedWhatsapp,
      associationsWhatsapp: data.associationsWhatsapp || current.associationsWhatsapp,
      updatedAt,
      updatedBy,
    };
    inMemoryIdentity = nextIdentity;
    safeSetLocalStorage(nextIdentity);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: nextIdentity }));
    }

    const cloudPersisted = Boolean(data.cloudPersisted || data.cloudSynced || clientFsOk);
    return {
      success: true,
      whatsapp: savedWhatsapp,
      cloudPersisted,
      message: cloudPersisted
        ? 'تم حفظ وتحديث رقم واتساب إدارة المنصة بنجاح في Firebase ✅'
        : data.message || 'تم حفظ وتحديث رقم واتساب إدارة المنصة بنجاح ✅',
    };
  } catch (err: any) {
    console.error('[PlatformIdentityApi] updatePlatformWhatsapp error:', err);
    return { success: false, error: err.message || 'حدث خطأ أثناء حفظ رقم واتساب' };
  }
}

/**
 * Updates Associations WhatsApp number for control panel contact button (Super Admin only)
 */
export async function updatePlatformAssociationsWhatsapp(
  associationsWhatsapp: string,
  session?: MasterAdminSession | null
): Promise<{ success: boolean; associationsWhatsapp?: string; cloudPersisted?: boolean; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/platform-identity/update-associations-whatsapp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(await getAdminAuthHeadersWithFirebase(session)),
      },
      body: JSON.stringify({ associationsWhatsapp }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || 'فشل حفظ وتحديث رقم واتساب الجمعيات' };
    }
    const updatedAt = data.updatedAt || new Date().toISOString();
    const updatedBy = session?.fullName || session?.username || 'Super Admin';
    const current = getCachedPlatformIdentity();
    const savedAssocWhatsapp = data.associationsWhatsapp || associationsWhatsapp;
    recordLocalMutationTimestamp('platform_identity', updatedAt);

    const clientFsOk = await persistPlatformIdentityDocToFirestore({
      platformName: current.platformName,
      platformLogo: current.platformLogo || DEFAULT_PLATFORM_LOGO_URL,
      whatsapp: data.whatsapp || current.whatsapp || DEFAULT_PLATFORM_IDENTITY.whatsapp || '',
      associationsWhatsapp: savedAssocWhatsapp,
      hasCustomPin: Boolean(current.hasCustomPin),
      updatedAtIso: updatedAt,
      updatedBy,
    });

    const nextIdentity: PlatformIdentitySettings = {
      ...current,
      whatsapp: data.whatsapp || current.whatsapp,
      associationsWhatsapp: savedAssocWhatsapp,
      updatedAt,
      updatedBy,
    };
    inMemoryIdentity = nextIdentity;
    safeSetLocalStorage(nextIdentity);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PLATFORM_IDENTITY_EVENT, { detail: nextIdentity }));
    }

    const cloudPersisted = Boolean(data.cloudPersisted || data.cloudSynced || clientFsOk);
    return {
      success: true,
      associationsWhatsapp: savedAssocWhatsapp,
      cloudPersisted,
      message: cloudPersisted
        ? 'تم حفظ وتحديث رقم واتساب الجمعيات بنجاح في Firebase ✅'
        : data.message || 'تم حفظ وتحديث رقم واتساب الجمعيات بنجاح ✅',
    };
  } catch (err: any) {
    console.error('[PlatformIdentityApi] updatePlatformAssociationsWhatsapp error:', err);
    return { success: false, error: err.message || 'حدث خطأ أثناء حفظ رقم واتساب الجمعيات' };
  }
}

let assetsMigrationRunning = false;

/**
 * Ensures both the Platform Logo and the Donations Section Cover Image are permanently stored
 * in Firebase Storage (`platform/logos/...` & `platform/covers/...`) and their permanent
 * `https://firebasestorage.googleapis.com/...` URLs are linked in Cloud Firestore.
 * Safe and idempotent: runs automatically once the Super Admin is authenticated in Firebase Auth.
 */
export async function ensurePlatformAssetsInFirebaseStorage(
  session?: MasterAdminSession | null
): Promise<{ logoSynced: boolean; coverSynced: boolean }> {
  if (assetsMigrationRunning) return { logoSynced: false, coverSynced: false };
  if (
    !auth.currentUser ||
    !auth.currentUser.emailVerified ||
    auth.currentUser.email?.toLowerCase() !== BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
  ) {
    return { logoSynced: false, coverSynced: false };
  }

  assetsMigrationRunning = true;
  let logoSynced = false;
  let coverSynced = false;

  try {
    const identity = await fetchPlatformIdentity();
    const currentLogo = (identity.platformLogo || '').trim();
    const isLogoInFirebaseStorage = currentLogo.startsWith('https://firebasestorage.googleapis.com/');

    // ONLY migrate the exact currently configured logo; NEVER fall back to DEFAULT_PLATFORM_LOGO_URL
    // when a custom logo exists (prevents accidental rollback to the default SYOMAX logo).
    if (!isLogoInFirebaseStorage && currentLogo && !currentLogo.startsWith('data:')) {
      try {
        const resp = await fetch(currentLogo, { cache: 'no-store' });
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob && blob.size >= 100 && blob.type.startsWith('image/')) {
            const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
            const versionedName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_syomax-logo.${ext}`;
            const cloudLogoUrl = await uploadToFirebaseStorage(blob, `platform/logos/${versionedName}`, {
              tenantId: 'portal',
              category: 'logos',
              fileName: versionedName,
              contentType: blob.type,
              maxSizeMB: 20,
            });
            if (cloudLogoUrl && cloudLogoUrl.startsWith('https://firebasestorage.googleapis.com/')) {
              await updatePlatformLogo(cloudLogoUrl, session);
              logoSynced = true;
            }
          }
        }
      } catch {
        // Keep existing configured logo intact — never overwrite with defaults
      }
    }

    const portal = getPortalSettings();
    const currentCover = (portal.texts?.donationsSectionCoverImage || '').trim();
    const isCoverInFirebaseStorage = currentCover.startsWith('https://firebasestorage.googleapis.com/');

    // ONLY migrate the exact currently configured cover; NEVER revert to DEFAULT_DONATIONS_COVER_IMAGE
    if (!isCoverInFirebaseStorage && currentCover && !currentCover.startsWith('data:')) {
      try {
        const resp = await fetch(currentCover, { cache: 'no-store' });
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob && blob.size >= 100 && blob.type.startsWith('image/')) {
            const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
            const versionedName = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_syomax-donations-cover.${ext}`;
            const cloudCoverUrl = await uploadToFirebaseStorage(blob, `platform/covers/${versionedName}`, {
              tenantId: 'portal',
              category: 'covers',
              fileName: versionedName,
              contentType: blob.type,
              maxSizeMB: 20,
            });
            if (cloudCoverUrl && cloudCoverUrl.startsWith('https://firebasestorage.googleapis.com/')) {
              const latestPortal = getPortalSettings();
              await savePortalSettings({
                ...latestPortal,
                texts: {
                  ...latestPortal.texts,
                  donationsSectionCoverImage: cloudCoverUrl,
                },
              });
              coverSynced = true;
            }
          }
        }
      } catch {
        // Keep existing configured cover intact — never overwrite with defaults
      }
    }
  } catch (err) {
    console.warn('[PlatformIdentityApi] Auto Firebase Storage sync notice:', err);
  } finally {
    assetsMigrationRunning = false;
  }

  return { logoSynced, coverSynced };
}

/**
 * Custom React Hook for live synchronization of platform identity across components
 */
export function usePlatformIdentity() {
  const [identity, setIdentity] = useState<PlatformIdentitySettings>(getCachedPlatformIdentity);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    // Fetch initial fresh data
    fetchPlatformIdentity().then((fresh) => {
      if (isMounted) {
        setIdentity(fresh);
        setIsLoading(false);
      }
    });

    const handleUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<PlatformIdentitySettings>;
      if (customEvent.detail) {
        setIdentity(customEvent.detail);
      } else {
        setIdentity(getCachedPlatformIdentity());
      }
    };

    window.addEventListener(PLATFORM_IDENTITY_EVENT, handleUpdate);
    return () => {
      isMounted = false;
      window.removeEventListener(PLATFORM_IDENTITY_EVENT, handleUpdate);
    };
  }, []);

  return { identity, isLoading, refetch: fetchPlatformIdentity };
}
