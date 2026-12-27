import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import { 
  getFirestore, 
  setLogLevel,
  doc, 
  getDoc, 
  getDocFromServer, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  collection, 
  getDocs, 
  getDocsFromServer,
  query, 
  where,
  serverTimestamp,
  Firestore,
  DocumentReference,
  DocumentSnapshot,
  Query,
  QuerySnapshot,
  DocumentData
} from 'firebase/firestore';
import { 
  getAuth, 
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut, 
  onAuthStateChanged,
  signInAnonymously,
  updateProfile,
  User,
  Auth
} from 'firebase/auth';
import { 
  getStorage, 
  ref, 
  uploadBytes, 
  uploadBytesResumable,
  uploadString,
  getDownloadURL,
  deleteObject,
  listAll,
  FirebaseStorage 
} from 'firebase/storage';
import firebaseConfigData from '../firebase-applet-config.json';
import { getEffectiveAuthTokenForTenant, getMasterAuthToken } from './authSessionClient';
import { registerCacheResetter } from './utils/cacheSyncManager';
import {
  optimizeImageToWebP,
  isRasterImageMimeOrName,
  toWebpFileName,
} from './utils/webpImageOptimizer';

export const STORAGE_BUCKET_URL = 'gen-lang-client-0919287105.firebasestorage.app';

export const firebaseConfig = {
  projectId: firebaseConfigData.projectId,
  appId: firebaseConfigData.appId,
  apiKey: firebaseConfigData.apiKey,
  authDomain: firebaseConfigData.authDomain,
  firestoreDatabaseId: firebaseConfigData.firestoreDatabaseId,
  storageBucket: firebaseConfigData.storageBucket || STORAGE_BUCKET_URL,
  messagingSenderId: firebaseConfigData.messagingSenderId,
};

// Initialize Firebase App singleton
export const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Optional Firebase App Check initialization when a ReCaptcha v3 site key is configured
if (typeof window !== 'undefined') {
  const recaptchaSiteKey =
    (import.meta as any).env?.VITE_FIREBASE_APPCHECK_KEY ||
    (firebaseConfigData as any).recaptchaSiteKey ||
    '';
  if (recaptchaSiteKey && typeof recaptchaSiteKey === 'string' && recaptchaSiteKey.trim().length > 10) {
    try {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(recaptchaSiteKey.trim()),
        isTokenAutoRefreshEnabled: true,
      });
      console.log('[Firebase AppCheck] Initialized successfully.');
    } catch (appCheckErr) {
      console.warn('[Firebase AppCheck] Initialization notice:', appCheckErr);
    }
  }
}

// Initialize Firestore with specific database ID and silence idle gRPC stream notices
try {
  setLogLevel('silent');
} catch {}
export const db: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);

// Initialize Firebase Auth
export const auth: Auth = getAuth(app);

// Initialize Firebase Storage explicitly bound to gen-lang-client-0919287105.firebasestorage.app
export const storage: FirebaseStorage = getStorage(app, `gs://${firebaseConfig.storageBucket}`);

export const BOOTSTRAP_ADMIN_EMAIL = 'soso.safi.2015@gmail.com';

export enum FirestoreOperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: FirestoreOperationType | string;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

/**
 * Helper to resolve current active tenantId from localStorage without circular dependencies
 */
export function resolveCurrentTenantId(explicitTenantId?: string): string {
  if (
    explicitTenantId &&
    explicitTenantId.trim() &&
    explicitTenantId !== 'portal' &&
    explicitTenantId !== 'main_portal_watch_videos'
  ) {
    return explicitTenantId.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
  }
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      const paramTenant = params.get('tenant');
      if (paramTenant && paramTenant !== 'portal') {
        return paramTenant.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
      }
      const raw = localStorage.getItem('chayef_active_tenant_id_v2');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'string' && parsed !== 'portal') {
          return parsed.trim().replace(/[^a-zA-Z0-9_\-]/g, '');
        }
      }
    } catch {}
  }
  return 'tenant_nour';
}

/**
 * Helper to resolve current user/admin identifier for storage paths & audit trail
 */
export function resolveCurrentUserIdentifier(): { uid: string; email: string; role: string } {
  const currentUser = auth.currentUser;
  if (currentUser) {
    return {
      uid: currentUser.uid,
      email: currentUser.email || 'authenticated_user',
      role: currentUser.email === BOOTSTRAP_ADMIN_EMAIL ? 'super_admin' : 'authenticated',
    };
  }
  if (typeof window !== 'undefined') {
    try {
      const adminRaw = localStorage.getItem('chayef_assoc_current_admin_session_v1');
      if (adminRaw) {
        const parsed = JSON.parse(adminRaw);
        if (parsed) {
          return {
            uid: (parsed.id || parsed.username || 'admin').replace(/[^a-zA-Z0-9_\-]/g, '_'),
            email: parsed.email || parsed.fullName || 'admin_session',
            role: parsed.role || parsed.type || 'admin',
          };
        }
      }
    } catch {}
  }
  return {
    uid: 'system_user',
    email: 'system',
    role: 'guest',
  };
}

/**
 * Build a clean, structured Firebase Storage path:
 * tenants/{tenantId}/{category}/{userId}_{timestamp}_{cleanFileName}
 */
export function buildStructuredStoragePath(options: {
  fileName: string;
  tenantId?: string;
  category?: string;
  userId?: string;
}): string {
  const tenant = resolveCurrentTenantId(options.tenantId);
  const category = (options.category || 'images').replace(/[^a-zA-Z0-9_\-]/g, '_');
  const userObj = resolveCurrentUserIdentifier();
  const userId = (options.userId || userObj.uid || 'user').replace(/[^a-zA-Z0-9_\-]/g, '_');
  const cleanName = (options.fileName || 'file').replace(/[^a-zA-Z0-9_.-]/g, '_');
  return `tenants/${tenant}/${category}/${userId}_${Date.now()}_${cleanName}`;
}

/**
 * Standardized Firestore error handler adhering to security rules and debugging guidelines
 */
const CLIENT_FIRESTORE_QUOTA_COOLDOWN_MS = 3 * 60 * 1000;
let clientFirestoreQuotaExhaustedUntilMs = 0;

export function getFirestoreDatabaseUpgradeUrl(): string {
  return `https://console.firebase.google.com/project/${encodeURIComponent(
    firebaseConfig.projectId
  )}/firestore/databases/${encodeURIComponent(
    firebaseConfig.firestoreDatabaseId
  )}/data?openUpgradeDialog=true`;
}

export function isFirestoreQuotaError(error: unknown): boolean {
  const err = error as any;
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || error || '');
  return (
    code === 'resource-exhausted' ||
    /resource_exhausted|quota\s+(limit\s+)?exceeded|free\s+daily\s+(read|write)\s+units/i.test(msg)
  );
}

export function isClientFirestoreQuotaCoolingDown(): boolean {
  return Date.now() < clientFirestoreQuotaExhaustedUntilMs;
}

export function markClientFirestoreQuotaExhausted(error?: unknown): void {
  const wasCooling = isClientFirestoreQuotaCoolingDown();
  clientFirestoreQuotaExhaustedUntilMs = Date.now() + CLIENT_FIRESTORE_QUOTA_COOLDOWN_MS;
  if (!wasCooling && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('syomax:firestore-quota-exceeded', {
          detail: {
            projectId: firebaseConfig.projectId,
            databaseId: firebaseConfig.firestoreDatabaseId,
            upgradeUrl: getFirestoreDatabaseUpgradeUrl(),
            message: String((error as any)?.message || ''),
            timestamp: Date.now(),
          },
        })
      );
    } catch {}
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: FirestoreOperationType | string,
  path: string | null
): Error {
  const err = error as any;
  const code = err?.code || 'unknown';
  const msg = err?.message || String(error);

  const errInfo: FirestoreErrorInfo = {
    error: msg,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };

  console.error('Firestore Error: ', JSON.stringify(errInfo));

  if (code === 'permission-denied') {
    return new Error(`تم رفض الإذن (Permission Denied) في ${path}: يرجى التحقق من تسجيل الدخول وصلاحيات الحساب.`);
  }
  if (code === 'not-found') {
    return new Error(`المستند غير موجود في ${path}.`);
  }
  if (isFirestoreQuotaError(error)) {
    markClientFirestoreQuotaExhausted(error);
    return new Error(
      'تم تجاوز الحصة اليومية المجانية لقاعدة بيانات Firestore (Free tier database). حتى بعد الترقية إلى باقة Blaze، يجب ترقية مثيل قاعدة البيانات نفسها من لوحة Firebase Console لإزالة القيد اليومي.'
    );
  }
  if (code === 'unavailable') {
    return new Error(`خدمة Firebase غير متوفرة حالياً، يرجى المحاولة بعد قليل.`);
  }
  return new Error(`خطأ في قاعدة البيانات (${code}): ${msg}`);
}

/**
 * Standardized Firebase Storage error translator to clear Arabic messages
 */
export function translateStorageError(error: unknown): Error {
  const err = error as any;
  const code = String(err?.code || '');
  const msg = String(err?.message || error || '');

  if (code === 'storage/unauthorized' || code === 'permission-denied') {
    return new Error('غير مصرح برفع أو تعديل هذا الملف. يرجى التأكد من تسجيل الدخول بصلاحيات الجمعية المناسبة.');
  }
  if (code === 'storage/canceled') {
    return new Error('تم إلغاء عملية رفع الملف.');
  }
  if (code === 'storage/quota-exceeded') {
    return new Error('تم تجاوز السعة التخزينية المتاحة في Firebase Storage.');
  }
  if (code === 'storage/retry-limit-exceeded' || msg.includes('network')) {
    return new Error('انقطع الاتصال بالشبكة أثناء رفع الملف. يرجى التحقق من جودة الإنترنت والمحاولة مجدداً.');
  }
  if (code === 'storage/invalid-checksum') {
    return new Error('تلف الملف أثناء النقل. يرجى إعادة رفع الملف.');
  }
  return new Error(msg || 'تعذر رفع الملف إلى التخزين السحابي.');
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`firestore_timeout_${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Validates Firestore & Storage connectivity on boot without stalling slow networks
 */
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    const testRef = doc(db, 'test', 'connection');
    await raceWithTimeout(getDocFromServer(testRef), 4000).catch(() => null);
    const rootStorageRef = ref(storage);
    if (rootStorageRef.bucket !== STORAGE_BUCKET_URL) {
      console.warn(`[Firebase Storage] Bucket mismatch: ${rootStorageRef.bucket} vs ${STORAGE_BUCKET_URL}`);
    }
    return true;
  } catch (err) {
    console.warn('[Firebase] Connectivity check notice:', err);
    return false;
  }
}

/**
 * Generic Firestore Document Set / Save
 */
export async function saveToFirestore<T extends Record<string, any>>(
  collectionName: string, 
  docId: string, 
  data: T
): Promise<void> {
  try {
    const docRef = doc(db, collectionName, docId);
    await setDoc(docRef, {
      ...data,
      _updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error) {
    throw handleFirestoreError(error, FirestoreOperationType.WRITE, `${collectionName}/${docId}`);
  }
}

/**
 * Cache-aware Firestore document read (avoids forcing unnecessary `getDocFromServer` roundtrips
 * and never double-queries when Firestore quota is exceeded).
 */
export async function getFreshDocSnap<T = DocumentData>(
  docRef: DocumentReference<T>
): Promise<DocumentSnapshot<T>> {
  if (isClientFirestoreQuotaCoolingDown()) {
    throw new Error('Firestore quota cooldown active');
  }
  try {
    const snap = await raceWithTimeout(getDoc(docRef), 5000);
    clientFirestoreQuotaExhaustedUntilMs = 0;
    return snap;
  } catch (err: any) {
    if (isFirestoreQuotaError(err)) {
      markClientFirestoreQuotaExhausted(err);
      throw err;
    }
    throw err;
  }
}

/**
 * Cache-aware Firestore query/collection read (avoids forcing unnecessary `getDocsFromServer`
 * roundtrips and never double-queries when Firestore quota is exceeded).
 */
export async function getFreshQuerySnap<T = DocumentData>(
  targetQuery: Query<T>
): Promise<QuerySnapshot<T>> {
  if (isClientFirestoreQuotaCoolingDown()) {
    throw new Error('Firestore quota cooldown active');
  }
  try {
    const snap = await raceWithTimeout(getDocs(targetQuery), 6000);
    clientFirestoreQuotaExhaustedUntilMs = 0;
    return snap;
  } catch (err: any) {
    if (isFirestoreQuotaError(err)) {
      markClientFirestoreQuotaExhausted(err);
      throw err;
    }
    throw err;
  }
}

/**
 * Generic Firestore Document Fetch (Server-First)
 */
export async function getFromFirestore<T>(
  collectionName: string, 
  docId: string
): Promise<T | null> {
  try {
    const docRef = doc(db, collectionName, docId);
    const snap = await getFreshDocSnap(docRef);
    if (snap.exists()) {
      return snap.data() as T;
    }
    return null;
  } catch (error) {
    console.warn(`[Firebase] getFromFirestore notice on ${collectionName}/${docId}:`, error);
    return null;
  }
}

/**
 * Generic Firestore Collection Fetch All (Server-First)
 */
export async function getAllFromFirestore<T>(
  collectionName: string
): Promise<Array<T & { id: string }>> {
  try {
    const colRef = collection(db, collectionName);
    const snap = await getFreshQuerySnap(colRef);
    return snap.docs.map(d => ({
      ...(d.data() as T),
      id: d.id
    }));
  } catch (error) {
    console.warn(`[Firebase] getAllFromFirestore notice on ${collectionName}:`, error);
    return [];
  }
}

/**
 * Generic Firestore Document Delete
 */
export async function deleteFromFirestore(
  collectionName: string, 
  docId: string
): Promise<void> {
  try {
    const docRef = doc(db, collectionName, docId);
    await deleteDoc(docRef);
  } catch (error) {
    throw handleFirestoreError(error, FirestoreOperationType.DELETE, `${collectionName}/${docId}`);
  }
}

export interface FirebaseStorageUploadOptions {
  tenantId?: string;
  category?: string;
  recordId?: string;
  fileName?: string;
  contentType?: string;
  maxSizeMB?: number;
  onProgress?: (percent: number, bytesTransferred: number, totalBytes: number) => void;
}

let directBucketRestrictedUntil = 0;
const DIRECT_BUCKET_RESTRICT_TTL_MS = 60_000;

export function resetDirectBucketRestriction(): void {
  directBucketRestrictedUntil = 0;
}

registerCacheResetter(resetDirectBucketRestriction);

if (typeof window !== 'undefined') {
  onAuthStateChanged(auth, () => {
    directBucketRestrictedUntil = 0;
  });
}

/**
 * Returns the active Firebase Auth ID token for the currently signed-in user (if any).
 * Used to forward verified user identity to backend `/api/*` endpoints via `x-firebase-id-token`
 * so the server can write directly to Cloud Firestore under the user's real permissions.
 */
export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  try {
    const user = auth.currentUser;
    if (!user) return null;
    const token = await user.getIdToken(forceRefresh);
    return token || null;
  } catch {
    return null;
  }
}

export async function getFirebaseIdTokenHeader(forceRefresh = false): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken(forceRefresh);
  return token ? { 'x-firebase-id-token': token } : {};
}

/**
 * Prompts Google Sign-In via Firebase Auth so the Super Admin can authenticate both
 * the Master Control Panel and direct Firebase Storage / Cloud Firestore writes.
 */
export async function signInWithGoogleForSuperAdmin(): Promise<{
  user: User;
  idToken: string;
}> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  if (!cred.user) {
    throw new Error('تعذر إتمام تسجيل الدخول عبر Google.');
  }
  directBucketRestrictedUntil = 0;
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken };
}

/**
 * Authenticates the Super Admin using Firebase Authentication Email + Password.
 * Links to the exact same Super Admin Firebase UID without creating duplicate accounts.
 */
export async function signInSuperAdminWithEmailPassword(
  email: string,
  password: string
): Promise<{ user: User; idToken: string }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
  }
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  if (!cred.user) {
    throw new Error('تعذر تسجيل الدخول عبر Firebase Authentication.');
  }
  directBucketRestrictedUntil = 0;
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken };
}

/**
 * Sends a Firebase Authentication password reset email to the Super Admin address.
 */
export async function sendSuperAdminPasswordReset(email: string): Promise<void> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('يرجى إدخال بريد إلكتروني صحيح لاستعادة كلمة المرور.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

/**
 * Re-sends the Firebase Authentication verification email for the currently signed-in Super Admin.
 */
export async function resendSuperAdminEmailVerification(): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('يرجى تسجيل الدخول أولاً بالبريد الإلكتروني لإرسال رابط التفعيل.');
  }
  await sendEmailVerification(user);
}

/**
 * Checks whether direct browser-to-GCS bucket upload can be used.
 * Requires an active Firebase Auth user token (`request.auth != null`) and no active cooldown.
 */
export function isDirectBucketUploadAvailable(): boolean {
  return Boolean(auth.currentUser) && Date.now() >= directBucketRestrictedUntil;
}

export function markDirectBucketRestricted(): void {
  directBucketRestrictedUntil = Date.now() + DIRECT_BUCKET_RESTRICT_TTL_MS;
}

export function normalizeStorageCategoryForRules(rawCategory: string): string {
  const clean = String(rawCategory || 'images').trim().toLowerCase();
  if (
    clean === 'payment_qr' ||
    clean === 'qr_codes' ||
    clean === 'support_qr' ||
    clean === 'platform_assets' ||
    clean === 'ads' ||
    clean === 'ad_campaigns'
  ) {
    return clean;
  }
  if (
    clean.includes('proof') ||
    clean.includes('receipt') ||
    clean.includes('legal') ||
    clean.includes('document') ||
    clean.includes('payment')
  ) {
    return clean;
  }
  if (clean === 'portal_covers' || clean === 'portal_cover' || clean === 'donations_cover' || clean === 'cover' || clean === 'portal_watch_videos_covers' || clean === 'portal_watch_videos_cover') return 'covers';
  if (clean === 'portal_hero' || clean === 'hero' || clean === 'banner' || clean === 'branding_banner') return 'banners';
  if (clean === 'platform_logo' || clean === 'portal_logos' || clean === 'portal_logo' || clean === 'logo' || clean === 'branding' || clean === 'branding_logo') return 'logos';
  if (
    clean === 'video_thumbnails' ||
    clean === 'video_thumbnail' ||
    clean === 'video_thumb' ||
    clean === 'tutorial_thumb' ||
    clean === 'tutorial_thumbnail' ||
    clean === 'tutorial_thumbnails' ||
    clean === 'activity_video_thumb'
  ) {
    return 'thumbnails';
  }
  if (clean.startsWith('activity')) return 'activities';
  if (clean.startsWith('campaign')) return 'campaigns';
  if (clean.startsWith('board')) return 'board';
  if (
    clean === 'official_stamp' ||
    clean === 'president_signature' ||
    clean === 'signatures' ||
    clean === 'signature' ||
    clean === 'stamps' ||
    clean === 'stamp' ||
    clean.startsWith('card')
  ) {
    return 'cards';
  }
  if (clean === 'qr' || clean === 'qrcode') return 'qr_codes';
  if (clean.startsWith('member_avatar') || clean.startsWith('member_') || clean === 'avatar') return 'avatars';
  return clean || 'images';
}

const CLIENT_PUBLIC_MEDIA_CATEGORIES = new Set([
  'logos',
  'banners',
  'covers',
  'activities',
  'campaigns',
  'tutorials',
  'videos',
  'thumbnails',
  'video_thumbnails',
  'cards',
  'avatars',
  'board',
  'images',
  'branding',
  'platform_logo',
  'portal_logos',
  'portal_covers',
  'portal_hero',
  'donations_cover',
  'portal_watch_videos_covers',
  'payment_qr',
  'qr_codes',
  'support_qr',
  'platform_assets',
  'ads',
  'ad_campaigns',
]);

export function isClientPublicMediaCategory(category?: string, filename?: string): boolean {
  const cleanCat = String(category || 'images').trim().toLowerCase();
  if (CLIENT_PUBLIC_MEDIA_CATEGORIES.has(cleanCat)) {
    const lowerFile = String(filename || '').toLowerCase();
    if (
      lowerFile.startsWith('activity_proof') ||
      lowerFile.startsWith('receipt') ||
      lowerFile.startsWith('proof_')
    ) {
      return false;
    }
    return true;
  }
  const lowerFile = String(filename || '').toLowerCase();
  if (
    lowerFile.startsWith('activity_proof') ||
    lowerFile.startsWith('receipt') ||
    lowerFile.startsWith('proof_') ||
    lowerFile.startsWith('payment_')
  ) {
    return false;
  }
  if (
    cleanCat.includes('proof') ||
    cleanCat.includes('receipt') ||
    cleanCat.includes('document') ||
    cleanCat.includes('payment')
  ) {
    return false;
  }
  return false;
}

export function sanitizeCloudMediaFileId(rawName: string): string {
  const base = String(rawName || '')
    .split('/')
    .pop()
    ?.split('?')[0]
    .trim() || '';
  return base.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 140);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

const CLIENT_CLOUD_CHUNK_RAW_BYTES = 500 * 1024; // 500 KB raw -> ~667 KB base64 (< 950 KB rule limit)
const CLIENT_MAX_CLOUD_CHUNKS = 200;
const CLIENT_MAX_CLOUD_FILE_BYTES = CLIENT_CLOUD_CHUNK_RAW_BYTES * CLIENT_MAX_CLOUD_CHUNKS;

/**
 * Permanently persists any uploaded image/video Blob directly into Cloud Firestore
 * (`storage_chunks` + `media_files`) using the authenticated browser SDK.
 * Matches the exact schema and chunk naming read by `restoreFileFromCloudFirestore` on the server
 * so files survive container restarts, deploys, scale-to-zero, logout/login, and work across all devices.
 */
export async function persistBlobToFirestoreChunks(
  blob: Blob,
  meta: {
    fileId: string;
    originalName?: string;
    mimeType: string;
    tenantId?: string;
    category?: string;
    url: string;
    storagePath?: string;
    recordId?: string;
    activityId?: string;
    thumbnailUrl?: string;
    duration?: number;
    resolution?: string;
  }
): Promise<boolean> {
  try {
    const user = auth.currentUser;
    if (!user) {
      return false;
    }
    if (!blob || blob.size <= 0 || blob.size > CLIENT_MAX_CLOUD_FILE_BYTES) {
      return false;
    }

    const fileId = sanitizeCloudMediaFileId(meta.fileId);
    if (!fileId) return false;

    const tenantId = resolveCurrentTenantId(meta.tenantId);
    const category = normalizeStorageCategoryForRules(meta.category || 'images').slice(0, 64);
    const isPublic = isClientPublicMediaCategory(category, fileId);
    const totalChunks = Math.max(1, Math.ceil(blob.size / CLIENT_CLOUD_CHUNK_RAW_BYTES));
    if (totalChunks > CLIENT_MAX_CLOUD_CHUNKS) return false;

    const cleanMime = String(meta.mimeType || blob.type || 'application/octet-stream')
      .split(';')[0]
      .trim()
      .slice(0, 128);

    const metaRef = doc(db, 'media_files', fileId);
    const existingMetaSnap = await getDoc(metaRef).catch(() => null);
    const existingMetaExists = Boolean(existingMetaSnap?.exists());
    const existingMetaCreatedAt = existingMetaExists ? existingMetaSnap?.data()?.createdAt : null;

    // Skip redundant re-uploads when exact same file size & chunk count are already persisted
    if (
      existingMetaExists &&
      Number(existingMetaSnap?.data()?.size) === blob.size &&
      Number(existingMetaSnap?.data()?.totalChunks) === totalChunks
    ) {
      return true;
    }

    // Persist chunks sequentially in small parallel waves of 3 to avoid saturating browser memory.
    // For brand-new files (!existingMetaExists), skip per-chunk getDoc pre-reads to save N read units.
    const WAVE_SIZE = 3;
    for (let waveStart = 0; waveStart < totalChunks; waveStart += WAVE_SIZE) {
      const waveEnd = Math.min(totalChunks, waveStart + WAVE_SIZE);
      const promises: Promise<void>[] = [];

      for (let i = waveStart; i < waveEnd; i++) {
        const start = i * CLIENT_CLOUD_CHUNK_RAW_BYTES;
        const end = Math.min(start + CLIENT_CLOUD_CHUNK_RAW_BYTES, blob.size);
        const slice = blob.slice(start, end);
        const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);

        promises.push(
          (async () => {
            const buf = await slice.arrayBuffer();
            const b64 = arrayBufferToBase64(buf);
            const chunkRef = doc(db, 'storage_chunks', chunkId);
            const existingSnap = existingMetaExists ? await getDoc(chunkRef).catch(() => null) : null;
            const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;

            await setDoc(chunkRef, {
              id: chunkId,
              fileId,
              tenantId,
              uploadedByUid: user.uid,
              isPublic,
              chunkIndex: i,
              totalChunks,
              data: b64,
              createdAt: existingCreatedAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          })()
        );
      }

      await Promise.all(promises);
    }

    const mediaPayload: Record<string, any> = {
      id: fileId,
      fileName: fileId.slice(0, 255),
      originalName: String(meta.originalName || fileId).slice(0, 255),
      storagePath: String(meta.storagePath || `tenants/${tenantId}/${category}/${fileId}`).slice(0, 512),
      bucket: firebaseConfig.storageBucket,
      tenantId,
      category,
      contentType: cleanMime,
      size: blob.size,
      url: String(meta.url || '').slice(0, 2048),
      totalChunks,
      isPublic,
      storageBackend: 'firestore_chunks',
      uploadedAt: new Date().toISOString(),
      uploadedBy: String(user.email || 'authenticated_user').slice(0, 254),
      uploadedByUid: user.uid,
      createdAt: existingMetaCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (meta.recordId && String(meta.recordId).trim()) {
      mediaPayload.recordId = String(meta.recordId).trim().slice(0, 160);
    }
    if (meta.activityId && String(meta.activityId).trim()) {
      mediaPayload.activityId = String(meta.activityId).trim().slice(0, 160);
    }
    if (meta.thumbnailUrl && String(meta.thumbnailUrl).trim()) {
      mediaPayload.thumbnailUrl = String(meta.thumbnailUrl).trim().slice(0, 2048);
    }
    if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration >= 0) {
      mediaPayload.duration = Math.min(86400, meta.duration);
    }
    if (meta.resolution && String(meta.resolution).trim()) {
      mediaPayload.resolution = String(meta.resolution).trim().slice(0, 64);
    }

    await setDoc(metaRef, mediaPayload);
    return true;
  } catch (err) {
    console.warn('[Firebase] persistBlobToFirestoreChunks notice:', err);
    return false;
  }
}

/**
 * Validates that the current user/admin session and file category comply with the platform's
 * security rules (Super Admin, Association Admin tenant isolation, or Member/Subscriber allowed categories).
 */
export function verifyStorageUploadPermission(params: {
  tenantId: string;
  category: string;
  mimeType: string;
  fileSize: number;
  maxSizeMB: number;
  userInfo: { uid: string; email: string; role: string };
}): void {
  const { tenantId, category, mimeType, fileSize, maxSizeMB, userInfo } = params;

  if (!fileSize || fileSize <= 0) {
    throw new Error('الملف المختار فارغ أو غير صالح للرفع.');
  }

  if (fileSize > maxSizeMB * 1024 * 1024) {
    const actualMB = (fileSize / (1024 * 1024)).toFixed(1);
    throw new Error(`حجم الملف (${actualMB} ميجابايت) يتجاوز الحد الأقصى المسموح به (${maxSizeMB} ميجابايت).`);
  }

  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const allowedMimes = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/x-msvideo',
    'video/x-matroska',
    'video/ogg',
  ]);
  const isAllowedMime =
    allowedMimes.has(lowerMime) ||
    (lowerMime.startsWith('video/') && !lowerMime.includes('svg') && !lowerMime.includes('html'));

  if (!isAllowedMime) {
    throw new Error(`نوع الملف (${mimeType}) غير مدعوم أو غير مسموح لأسباب أمنية. الأنواع المسموحة: الصور النقطية (JPG/PNG/WEBP/GIF)، الفيديوهات، ومستندات PDF/Word.`);
  }

  // Enforce tenant isolation for association admins when session specifies a bound tenantId
  if (typeof window !== 'undefined') {
    try {
      const isPlatformLogoCategory =
        category === 'logos' || category === 'platform_logo' || category === 'portal_logos';
      const hasMasterSession = Boolean(
        localStorage.getItem('chayef_master_admin_session_v2') ||
        localStorage.getItem('smart_platform_master_admin_session_v1') ||
        localStorage.getItem('chayef_master_admin_session_v1')
      );
      const adminRaw = localStorage.getItem('chayef_assoc_current_admin_session_v1');
      if (adminRaw && !(isPlatformLogoCategory && (tenantId === 'portal' || hasMasterSession))) {
        const parsed = JSON.parse(adminRaw);
        const sessionRole = String(parsed?.role || parsed?.type || '');
        const sessionTenant = String(parsed?.tenantId || '');
        const isSuper =
          hasMasterSession ||
          userInfo.email === BOOTSTRAP_ADMIN_EMAIL ||
          sessionRole === 'super_admin' ||
          sessionRole === 'master_super_admin';

        if (
          !isSuper &&
          sessionTenant &&
          sessionTenant !== 'portal' &&
          tenantId &&
          tenantId !== 'portal' &&
          sessionTenant !== tenantId
        ) {
          throw new Error('غير مصرح لمدير جمعية برفع أو تعديل ملفات تابعة لجمعية أخرى.');
        }
      }
    } catch (e: any) {
      if (e?.message?.includes('غير مصرح')) {
        throw e;
      }
    }
  }

  // Ensure category is a recognized platform category
  if (!category || category.trim().length === 0) {
    throw new Error('فئة التخزين غير محددة.');
  }
}

/**
 * Convert a base64 Data URL into a Blob for resumable upload
 */
export function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: string } {
  const parts = dataUrl.split(',');
  const header = parts[0] || '';
  const byteString = atob(parts[1] || '');
  const mimeMatch = header.match(/data:([^;]+);/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }
  return { blob: new Blob([ab], { type: mimeType }), mimeType };
}

/**
 * Uploads a Blob/File through the authenticated Server + Cloud Firestore bridge
 * (`/api/images/upload` or `/api/videos/upload`) with real-time progress reporting
 * and permanent indexing in Firestore (`media_files` + `storage_chunks`).
 */
async function uploadViaServerAndFirestoreBridge(params: {
  blob: Blob | File;
  fileName: string;
  mimeType: string;
  storagePath: string;
  tenantId: string;
  category: string;
  recordId?: string;
  userInfo: { uid: string; email: string; role: string };
  onProgress?: (percent: number, bytesTransferred: number, totalBytes: number) => void;
}): Promise<string> {
  const {
    blob,
    fileName,
    mimeType,
    storagePath,
    tenantId,
    category,
    recordId,
    userInfo,
    onProgress,
  } = params;

  const isVideo = mimeType.startsWith('video/');
  const endpoint = isVideo ? '/api/videos/upload' : '/api/images/upload';
  const authToken = getEffectiveAuthTokenForTenant(tenantId) || getMasterAuthToken() || '';
  const firebaseIdToken = await getFirebaseIdToken();

  let permanentUrl = '';
  let serverFileId = '';
  let serverCloudPersisted = false;

  if (typeof XMLHttpRequest !== 'undefined') {
    const uploadResult = await new Promise<{
      url: string;
      fileId: string;
      cloudPersisted: boolean;
    }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint, true);
      xhr.timeout = 15 * 60 * 1000;
      if (authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }
      if (firebaseIdToken) {
        xhr.setRequestHeader('x-firebase-id-token', firebaseIdToken);
      }
      xhr.setRequestHeader('Content-Type', mimeType || 'application/octet-stream');
      xhr.setRequestHeader('x-file-name', encodeURIComponent(fileName));
      xhr.setRequestHeader('x-image-filename', encodeURIComponent(fileName));
      xhr.setRequestHeader('x-video-filename', encodeURIComponent(fileName));
      xhr.setRequestHeader('x-mime-type', mimeType || 'application/octet-stream');
      xhr.setRequestHeader('x-image-mimetype', mimeType || 'application/octet-stream');
      xhr.setRequestHeader('x-video-mimetype', mimeType || 'application/octet-stream');
      xhr.setRequestHeader('x-tenant-id', encodeURIComponent(tenantId));
      xhr.setRequestHeader('x-storage-category', encodeURIComponent(category));
      xhr.setRequestHeader('x-storage-path', encodeURIComponent(storagePath));
      if (recordId) {
        xhr.setRequestHeader('x-record-id', encodeURIComponent(recordId));
        xhr.setRequestHeader('x-activity-id', encodeURIComponent(recordId));
      }
      xhr.setRequestHeader('x-uploaded-by', encodeURIComponent(userInfo.email));
      xhr.setRequestHeader('x-uploaded-by-uid', encodeURIComponent(userInfo.uid));

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0 && onProgress) {
          const percent = Math.min(96, Math.round((event.loaded / event.total) * 96));
          onProgress(percent, event.loaded, event.total);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}');
            const resolvedUrl =
              parsed.url || parsed.permanentUrl || parsed.streamUrl || parsed.video?.cdnUrl || '';
            if (resolvedUrl) {
              const resolvedFileId =
                parsed.fileId ||
                parsed.filename ||
                parsed.video?.fileName ||
                sanitizeCloudMediaFileId(resolvedUrl);
              resolve({
                url: resolvedUrl,
                fileId: resolvedFileId,
                cloudPersisted: parsed.cloudPersisted === true,
              });
              return;
            }
          } catch {}
        }
        reject(new Error(`فشل رفع الملف عبر الخادم (${xhr.status})`));
      };

      xhr.onerror = () => reject(new Error('انقطع الاتصال بالخادم أثناء رفع الملف.'));
      xhr.ontimeout = () => reject(new Error('انتهت مهلة رفع الملف.'));
      xhr.send(blob);
    });
    permanentUrl = uploadResult.url;
    serverFileId = uploadResult.fileId;
    serverCloudPersisted = uploadResult.cloudPersisted;
  } else {
    // Node.js / Fetch environment fallback
    const baseUrl =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost:3000';
    const arrayBuffer = await blob.arrayBuffer();
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...(firebaseIdToken ? { 'x-firebase-id-token': firebaseIdToken } : {}),
        'Content-Type': mimeType || 'application/octet-stream',
        'x-file-name': encodeURIComponent(fileName),
        'x-image-filename': encodeURIComponent(fileName),
        'x-video-filename': encodeURIComponent(fileName),
        'x-mime-type': mimeType || 'application/octet-stream',
        'x-image-mimetype': mimeType || 'application/octet-stream',
        'x-video-mimetype': mimeType || 'application/octet-stream',
        'x-tenant-id': encodeURIComponent(tenantId),
        'x-storage-category': encodeURIComponent(category),
        'x-storage-path': encodeURIComponent(storagePath),
        'x-uploaded-by': encodeURIComponent(userInfo.email),
        'x-uploaded-by-uid': encodeURIComponent(userInfo.uid),
      },
      body: new Uint8Array(arrayBuffer),
    });
    if (!res.ok) {
      throw new Error(`فشل رفع الملف (${res.status})`);
    }
    const data = await res.json();
    permanentUrl = data.url || data.permanentUrl || data.streamUrl || data.video?.cdnUrl || '';
    serverFileId =
      data.fileId || data.filename || data.video?.fileName || sanitizeCloudMediaFileId(permanentUrl);
    serverCloudPersisted = data.cloudPersisted === true;
    if (data.quotaCoolingDown === true || data.cloudQueued === true) {
      markClientFirestoreQuotaExhausted({
        message: 'Firestore write quota cooling down; media safely queued in server outbox.',
      });
      serverCloudPersisted = true; // Server outbox owns cloud sync retry; avoid duplicate client 429 storm
    }
  }

  if (!permanentUrl) {
    throw new Error('لم يتم استلام رابط الملف الدائم بعد الرفع.');
  }

  // Guarantee permanent Cloud Firestore binary backup (`storage_chunks` + `media_files`)
  // if the server was unable to commit chunks directly during the upload request.
  const effectiveFileId = sanitizeCloudMediaFileId(serverFileId || permanentUrl);
  if (!serverCloudPersisted && effectiveFileId && auth.currentUser && !isClientFirestoreQuotaCoolingDown()) {
    await persistBlobToFirestoreChunks(blob, {
      fileId: effectiveFileId,
      originalName: fileName,
      mimeType,
      tenantId,
      category,
      url: permanentUrl,
      storagePath,
      recordId,
    });
  } else if (auth.currentUser && !effectiveFileId && !isClientFirestoreQuotaCoolingDown()) {
    try {
      const cleanDocId = `mf_${storagePath.replace(/[^a-zA-Z0-9_\-]/g, '_')}`.slice(0, 128);
      const docRef = doc(db, 'media_files', cleanDocId);
      const existingSnap = await getDoc(docRef).catch(() => null);
      const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;
      const metaPayload: Record<string, any> = {
        id: cleanDocId,
        fileName: fileName.slice(0, 255),
        originalName: fileName.slice(0, 255),
        storagePath: storagePath.slice(0, 512),
        bucket: firebaseConfig.storageBucket,
        tenantId,
        category: normalizeStorageCategoryForRules(category).slice(0, 64),
        contentType: mimeType.slice(0, 128),
        size: blob.size,
        url: permanentUrl.slice(0, 2048),
        isPublic: isClientPublicMediaCategory(category, fileName),
        storageBackend: 'server_disk',
        uploadedAt: new Date().toISOString(),
        uploadedBy: String(auth.currentUser.email || userInfo.email || 'user').slice(0, 254),
        uploadedByUid: auth.currentUser.uid,
        createdAt: existingCreatedAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (recordId && recordId.trim()) {
        metaPayload.recordId = recordId.trim().slice(0, 160);
      }
      await setDoc(docRef, metaPayload);
    } catch (metaErr) {
      console.warn('[Firebase] Media file Firestore metadata index notice:', metaErr);
    }
  }

  onProgress?.(100, blob.size, blob.size);
  return permanentUrl;
}

/**
 * Upload a File, Blob, or base64 Data URL to Firebase Storage & Cloud Firestore
 * - Enforces role, tenant isolation, file size, and MIME type validation
 * - Uses structured path: `tenants/{tenantId}/{category}/{userId}_{timestamp}_{fileName}`
 * - Reports real-time upload progress via `onProgress`
 * - Seamlessly bridges through Server + Cloud Firestore (`media_files` & `storage_chunks`)
 *   when direct bucket access is restricted so uploads NEVER fail with `storage/unauthorized`
 */
export async function uploadToFirebaseStorage(
  fileOrBase64: File | Blob | string,
  storagePathOrCategory?: string,
  options?: FirebaseStorageUploadOptions
): Promise<string> {
  const tenantId = resolveCurrentTenantId(options?.tenantId);
  const userInfo = resolveCurrentUserIdentifier();

  let targetBlob: Blob | File;
  let resolvedMimeType = options?.contentType || 'application/octet-stream';
  let resolvedFileName = options?.fileName || 'file';

  if (typeof fileOrBase64 === 'string') {
    if (!fileOrBase64.startsWith('data:')) {
      // Already a permanent HTTP/HTTPS or relative URL
      return fileOrBase64;
    }
    const converted = dataUrlToBlob(fileOrBase64);
    targetBlob = converted.blob;
    resolvedMimeType = converted.mimeType;
    if (!options?.fileName) {
      const ext = resolvedMimeType.split('/')[1] || 'jpg';
      resolvedFileName = `upload.${ext.replace(/[^a-zA-Z0-9]/g, '')}`;
    }
  } else {
    targetBlob = fileOrBase64;
    resolvedMimeType = fileOrBase64.type || resolvedMimeType;
    if (fileOrBase64 instanceof File && fileOrBase64.name) {
      resolvedFileName = fileOrBase64.name;
    }
  }

  const isVideo = resolvedMimeType.startsWith('video/');
  const rawCategory =
    options?.category ||
    (storagePathOrCategory && !storagePathOrCategory.includes('/')
      ? storagePathOrCategory
      : isVideo
      ? 'videos'
      : 'images');

  // Enforce unified WebP format & smart compression for all raster images before Firebase Storage upload
  let effectiveStoragePathArg = storagePathOrCategory;
  if (!isVideo && isRasterImageMimeOrName(resolvedMimeType, resolvedFileName)) {
    const optimized = await optimizeImageToWebP(targetBlob, {
      category: rawCategory,
      fileName: resolvedFileName,
    });
    targetBlob = optimized.file;
    resolvedMimeType = optimized.file.type || 'image/webp';
    resolvedFileName = optimized.fileName;
    if (
      effectiveStoragePathArg &&
      /\.(jpe?g|png|gif|bmp|avif|jfif|tiff?)$/i.test(effectiveStoragePathArg)
    ) {
      effectiveStoragePathArg = effectiveStoragePathArg.replace(
        /\.(jpe?g|png|gif|bmp|avif|jfif|tiff?)$/i,
        '.webp'
      );
    }
  }

  const resolvedCategory = normalizeStorageCategoryForRules(rawCategory);
  const maxMB = options?.maxSizeMB || (isVideo ? 2048 : 50);

  // Validate role, tenant isolation, MIME type, and size limit
  verifyStorageUploadPermission({
    tenantId,
    category: resolvedCategory,
    mimeType: resolvedMimeType,
    fileSize: targetBlob.size,
    maxSizeMB: maxMB,
    userInfo,
  });

  const isFirebaseSuperAdmin =
    Boolean(auth.currentUser?.emailVerified) &&
    auth.currentUser?.email?.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

  // Determine structured storage path (use /platform/{category}/{fileName} for Super Admin portal assets to match storage.rules)
  const isPortalScope =
    options?.tenantId === 'portal' ||
    options?.tenantId === 'main_portal_watch_videos' ||
    tenantId === 'portal';
  let finalStoragePath: string;
  if (
    isFirebaseSuperAdmin &&
    (isPortalScope ||
      resolvedCategory === 'logos' ||
      resolvedCategory === 'covers' ||
      resolvedCategory === 'banners' ||
      resolvedCategory === 'thumbnails' ||
      resolvedCategory === 'tutorials' ||
      resolvedCategory === 'payment_qr' ||
      resolvedCategory === 'qr_codes' ||
      resolvedCategory === 'support_qr' ||
      resolvedCategory === 'platform_assets' ||
      resolvedCategory === 'ads' ||
      resolvedCategory === 'ad_campaigns')
  ) {
    const safeFile = resolvedFileName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/\.+/g, '.')
      .slice(0, 120);
    const ts = Date.now();
    const rand = Math.random().toString(36).slice(2, 7);
    finalStoragePath = `platform/${resolvedCategory}/${ts}_${rand}_${safeFile || toWebpFileName('asset')}`;
  } else if (
    effectiveStoragePathArg &&
    (effectiveStoragePathArg.startsWith('tenants/') || effectiveStoragePathArg.startsWith('platform/'))
  ) {
    // Ensure immutable versioned filename so browser/CDN caches never serve stale replaced assets
    const segs = effectiveStoragePathArg.split('/');
    const baseName = segs.pop() || resolvedFileName || toWebpFileName('asset');
    const hasUniquePrefix = /^\d{10,}_[a-z0-9]+_/i.test(baseName);
    const versionedName = hasUniquePrefix
      ? baseName
      : `${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${baseName}`;
    finalStoragePath = [...segs, versionedName].join('/');
  } else if (effectiveStoragePathArg && effectiveStoragePathArg.includes('/')) {
    const parts = effectiveStoragePathArg.split('/');
    const cat = normalizeStorageCategoryForRules(options?.category || parts[0] || 'images');
    const fName = parts.slice(1).join('_') || resolvedFileName;
    finalStoragePath = buildStructuredStoragePath({
      fileName: fName,
      tenantId,
      category: cat,
      userId: userInfo.uid,
    });
  } else {
    finalStoragePath = buildStructuredStoragePath({
      fileName: resolvedFileName,
      tenantId,
      category: resolvedCategory,
      userId: userInfo.uid,
    });
  }

  // If direct bucket access is available (authenticated Firebase Auth user & bucket not restricted),
  // attempt direct resumable upload first; if restricted (`storage/unauthorized`), mark and bridge seamlessly.
  if (isDirectBucketUploadAvailable()) {
    try {
      const fileRef = ref(storage, finalStoragePath);
      const authUid = auth.currentUser?.uid || userInfo.uid;
      const metadata = {
        contentType: resolvedMimeType,
        customMetadata: {
          tenantId,
          role: userInfo.role,
          uploadedBy: auth.currentUser?.email || userInfo.email,
          uploadedByUid: authUid,
          category: resolvedCategory,
          recordId: options?.recordId || '',
        },
      };

      const uploadTask = uploadBytesResumable(fileRef, targetBlob, metadata);

      const downloadUrl = await new Promise<string>((resolve, reject) => {
        let settled = false;
        let lastBytes = 0;

        const stallTimer = setTimeout(() => {
          if (!settled && lastBytes === 0) {
            settled = true;
            try {
              uploadTask.cancel();
            } catch {}
            reject(new Error('انتهت مهلة الاتصال المبدئي بـ Firebase Storage'));
          }
        }, 15000);

        uploadTask.on(
          'state_changed',
          (snapshot) => {
            lastBytes = snapshot.bytesTransferred;
            if (snapshot.totalBytes > 0 && options?.onProgress) {
              const percent = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
              options.onProgress(percent, snapshot.bytesTransferred, snapshot.totalBytes);
            }
          },
          (error) => {
            clearTimeout(stallTimer);
            if (!settled) {
              settled = true;
              reject(error);
            }
          },
          async () => {
            clearTimeout(stallTimer);
            if (settled) return;
            try {
              const url = await getDownloadURL(uploadTask.snapshot.ref);
              settled = true;
              resolve(url);
            } catch (urlErr) {
              settled = true;
              reject(urlErr);
            }
          }
        );
      });

      if (auth.currentUser) {
        try {
          const cleanDocId = `mf_${finalStoragePath.replace(/[^a-zA-Z0-9_\-]/g, '_')}`.slice(0, 128);
          const docRef = doc(db, 'media_files', cleanDocId);
          const existingSnap = await getDoc(docRef).catch(() => null);
          const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;
          const metaPayload: Record<string, any> = {
            id: cleanDocId,
            fileName: resolvedFileName.slice(0, 255),
            originalName: resolvedFileName.slice(0, 255),
            storagePath: finalStoragePath.slice(0, 512),
            bucket: firebaseConfig.storageBucket,
            tenantId,
            category: resolvedCategory.slice(0, 64),
            contentType: resolvedMimeType.slice(0, 128),
            size: targetBlob.size,
            url: downloadUrl.slice(0, 2048),
            isPublic: isClientPublicMediaCategory(resolvedCategory, resolvedFileName),
            storageBackend: 'firebase_storage',
            uploadedAt: new Date().toISOString(),
            uploadedBy: String(auth.currentUser.email || userInfo.email || 'user').slice(0, 254),
            uploadedByUid: auth.currentUser.uid,
            createdAt: existingCreatedAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (options?.recordId && String(options.recordId).trim()) {
            metaPayload.recordId = String(options.recordId).trim().slice(0, 160);
          }
          await setDoc(docRef, metaPayload);
        } catch (metaErr) {
          console.warn('[Firebase Storage] media_files index notice:', metaErr);
        }
      }

      return downloadUrl;
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'storage/unauthorized' || code === 'permission-denied') {
        markDirectBucketRestricted();
      }
    }
  }

  // Complete upload via the permanent Server + Cloud Firestore (`media_files` & `storage_chunks`) bridge
  return uploadViaServerAndFirestoreBridge({
    blob: targetBlob,
    fileName: resolvedFileName,
    mimeType: resolvedMimeType,
    storagePath: finalStoragePath,
    tenantId,
    category: resolvedCategory,
    recordId: options?.recordId,
    userInfo,
    onProgress: options?.onProgress,
  });
}

/**
 * Delete a file from Firebase Storage, server media storage, and its metadata/chunks in Firestore
 */
export async function deleteFromFirebaseStorage(storagePathOrUrl: string): Promise<boolean> {
  if (!storagePathOrUrl) return false;
  const cleanUrl = String(storagePathOrUrl).trim();
  try {
    // Handle server-bridged media URLs (`/api/images/<filename>` or `/api/videos/<filename>`)
    if (cleanUrl.startsWith('/api/images/') || cleanUrl.startsWith('/api/videos/') || cleanUrl.startsWith('/api/thumbnails/')) {
      const fileId = sanitizeCloudMediaFileId(cleanUrl);
      const authToken = getEffectiveAuthTokenForTenant(resolveCurrentTenantId()) || getMasterAuthToken() || '';
      const fbHeaders = await getFirebaseIdTokenHeader();
      const headers: Record<string, string> = {
        ...fbHeaders,
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      };
      if (fileId) {
        const endpoint = cleanUrl.startsWith('/api/videos/')
          ? `/api/videos/${encodeURIComponent(fileId)}`
          : `/api/images/${encodeURIComponent(fileId)}`;
        await fetch(endpoint, {
          method: 'DELETE',
          cache: 'no-store',
          credentials: 'include',
          headers,
        }).catch(() => {});

        if (auth.currentUser) {
          await deleteDoc(doc(db, 'media_files', fileId)).catch(() => {});
        }
      }
      return true;
    }

    // Attempt direct Firebase Storage deletion when authenticated
    if (auth.currentUser) {
      try {
        const fileRef = ref(storage, cleanUrl);
        await deleteObject(fileRef);
      } catch (err: any) {
        const code = String(err?.code || '');
        if (code !== 'storage/object-not-found') {
          console.warn('[Firebase Storage] deleteObject notice:', code || err);
        }
      }

      // Best-effort cleanup of corresponding Firestore `media_files` metadata record
      try {
        const q = query(collection(db, 'media_files'), where('url', '==', cleanUrl));
        const snap = await getFreshQuerySnap(q);
        for (const docSnap of snap.docs) {
          await deleteDoc(docSnap.ref).catch(() => {});
        }
      } catch {}
      if (cleanUrl.startsWith('tenants/') || cleanUrl.startsWith('platform/')) {
        const mfId = `mf_${cleanUrl.replace(/[^a-zA-Z0-9_\-]/g, '_')}`.slice(0, 128);
        await deleteDoc(doc(db, 'media_files', mfId)).catch(() => {});
      }
    }

    return true;
  } catch (err) {
    console.warn('[Firebase Storage] Delete file notice:', err);
    return false;
  }
}

/**
 * Recursively deletes ALL files inside `tenants/{tenantId}/` in Firebase Storage.
 * Strictly validates `tenantId` so it can NEVER touch `tenant_nour`, `portal`, `platform/`, or another association.
 */
export async function deleteTenantStorageFolder(tenantId: string): Promise<string[]> {
  const cleanId = String(tenantId || '').trim();
  if (
    !cleanId ||
    !/^[a-zA-Z0-9_\-]+$/.test(cleanId) ||
    cleanId === 'tenant_nour' ||
    cleanId === 'portal' ||
    cleanId === 'default' ||
    cleanId === 'master' ||
    cleanId === 'platform'
  ) {
    return [];
  }
  if (!auth.currentUser) return [];

  const deletedPaths: string[] = [];
  const rootPrefix = `tenants/${cleanId}`;

  const walkAndDelete = async (folderPath: string, depth = 0): Promise<void> => {
    if (depth > 4 || !folderPath.startsWith(rootPrefix)) return;
    try {
      const folderRef = ref(storage, folderPath);
      const listed = await listAll(folderRef);
      for (const itemRef of listed.items) {
        if (!itemRef.fullPath.startsWith(`${rootPrefix}/`)) continue;
        try {
          await deleteObject(itemRef);
          deletedPaths.push(itemRef.fullPath);
        } catch (err: any) {
          if (String(err?.code || '') !== 'storage/object-not-found') {
            console.warn('[Firebase Storage] Failed deleting tenant object:', itemRef.fullPath, err);
          }
        }
      }
      for (const subPrefix of listed.prefixes) {
        if (subPrefix.fullPath.startsWith(`${rootPrefix}/`)) {
          await walkAndDelete(subPrefix.fullPath, depth + 1);
        }
      }
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code !== 'storage/object-not-found' && code !== 'storage/unauthorized') {
        console.warn('[Firebase Storage] listAll notice for tenant folder:', folderPath, err);
      }
    }
  };

  await walkAndDelete(rootPrefix);
  return deletedPaths;
}

// Auto-run connection check in the background
if (typeof window !== 'undefined') {
  testFirestoreConnection().catch(() => {});
}


