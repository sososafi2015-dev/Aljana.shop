import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import {
  IMAGES_DIR,
  VIDEOS_DIR,
  THUMBNAILS_DIR,
  ensureStorageDirectories,
  registerOffloadCloudBackupHook,
} from './storageEngine';
import { resolveContainedPath } from './securityMiddleware';
import { getPersistentMirrorDirs } from './persistentSecretsVault';
import {
  verifyFirebaseIdToken,
  getBootstrapSuperAdminEmail,
  type VerifiedFirebaseToken,
} from './firebaseTokenVerifier';
import firebaseConfigData from '../../firebase-applet-config.json';

export interface CloudMediaMetadata {
  filename: string;
  originalName?: string;
  mimeType: string;
  size: number;
  url: string;
  storagePath?: string;
  tenantId?: string;
  category?: string;
  recordId?: string;
  thumbnailUrl?: string;
  duration?: number;
  resolution?: string;
  uploadedBy?: string;
  uploadedByUid?: string;
}

export interface FirebaseRequestAuthContext {
  firebaseIdToken?: string;
  uid?: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  /** True ONLY after full RS256 cryptographic signature and claims verification against Google SecureToken certs */
  verified?: boolean;
  /** Authoritative admin role resolved strictly from verified bootstrap admin email or Firestore admins/users documents */
  verifiedAdminRole?: 'master_super_admin' | 'admin';
  verifiedTenantId?: string;
}

const firebaseAuthAls = new AsyncLocalStorage<FirebaseRequestAuthContext>();

const PROJECT_ID = String(firebaseConfigData.projectId || '').trim();
const DATABASE_ID = String(firebaseConfigData.firestoreDatabaseId || '(default)').trim();
const STORAGE_BUCKET = String(firebaseConfigData.storageBucket || '').trim();

const FIRESTORE_DOC_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
  PROJECT_ID
)}/databases/${encodeURIComponent(DATABASE_ID)}/documents`;

const FIRESTORE_DB_ROOT = `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;

// 500 KB raw bytes => ~667 KB base64 (safely below 950 KB chunk rule limit and 1 MiB Firestore doc limit)
const CLOUD_CHUNK_RAW_BYTES = 500 * 1024;
const MAX_CLOUD_CHUNKS = 200; // Up to ~100 MB per file in Firestore chunks
const MAX_CLOUD_FILE_BYTES = CLOUD_CHUNK_RAW_BYTES * MAX_CLOUD_CHUNKS;

const PUBLIC_MEDIA_CATEGORIES = new Set([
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
]);

const PRIVATE_MEDIA_CATEGORIES = new Set([
  'activity_proof',
  'receipts',
  'receipt',
  'payment_proof',
  'payment_proofs',
  'legal_documents',
  'legal_docs',
  'documents',
  'subscriptions',
  'donations',
  'donation_proof',
  'contributions',
  'contribution_proof',
  'platform_support',
  'setup_service',
  'ad_payment_proof',
]);

function normalizeServerMediaCategory(rawCategory?: string, filename?: string): string {
  const clean = String(rawCategory || 'images')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 64);
  const lowerFile = String(filename || '').toLowerCase();

  // Keep private proof/receipt/document files strictly private
  if (
    PRIVATE_MEDIA_CATEGORIES.has(clean) ||
    clean.includes('proof') ||
    clean.includes('receipt') ||
    clean.includes('legal') ||
    clean.includes('document') ||
    clean.includes('payment') ||
    lowerFile.startsWith('activity_proof') ||
    lowerFile.startsWith('receipt') ||
    lowerFile.startsWith('proof_') ||
    lowerFile.startsWith('payment_')
  ) {
    return clean || 'documents';
  }

  if (PUBLIC_MEDIA_CATEGORIES.has(clean)) {
    return clean;
  }

  // Map server offload prefixes (from storageEngine/handlers) to canonical public categories
  if (clean.includes('logo') || clean.startsWith('branding_logo')) return 'logos';
  if (clean.includes('banner') || clean.includes('hero') || clean.startsWith('branding_banner')) return 'banners';
  if (clean.includes('cover') || clean.includes('donations_cover')) return 'covers';
  if (clean.includes('thumb')) return 'thumbnails';
  if (clean.includes('stamp') || clean.includes('signature') || clean.startsWith('card')) return 'cards';
  if (clean.startsWith('activity')) return 'activities';
  if (clean.startsWith('campaign')) return 'campaigns';
  if (clean.startsWith('board')) return 'board';
  if (clean.startsWith('member') || clean.includes('avatar')) return 'avatars';
  if (clean.startsWith('tutorial')) return 'tutorials';
  if (clean.startsWith('video')) return 'videos';
  if (clean.startsWith('portal')) return 'covers';
  if (clean.startsWith('branding')) return 'branding';
  if (clean === 'img' || clean === 'media' || clean.startsWith('record_')) return 'images';

  return clean || 'images';
}

const SECRET_FIELD_KEYS = new Set([
  'passwordHash',
  'passwordSalt',
  'plainPassword',
  'password',
  'adminPin',
  'clientSecret',
  'apiKey',
  'apiSecret',
  'hostingerPassword',
  'isAdmin',
]);

const pendingOffloadBackups = new Set<Promise<void>>();

const PLATFORM_ADMIN_ONLY_COLLECTIONS = new Set([
  'platform_settings',
  'platform_payment_settings',
  'platform_support_settings',
  'platform_identity',
  'portal_settings',
  'platform_setup_service',
  'platform_ad_promotion',
  'platform_ad_promotion_logs',
  'platform_domains',
  'domain_audit_logs',
  'tutorials',
  'ad_campaigns',
]);

// Circuit breaker when Firestore free-tier daily write quota (HTTP 429 RESOURCE_EXHAUSTED) is hit
const FIRESTORE_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
let firestoreWriteQuotaExhaustedUntilMs = 0;
let lastQuotaWarningLoggedAtMs = 0;

export function isFirestoreWriteQuotaCoolingDown(): boolean {
  return Date.now() < firestoreWriteQuotaExhaustedUntilMs;
}

function summarizeFirestoreRestError(rawText: string): {
  code?: number;
  status?: string;
  message: string;
  isQuotaExceeded: boolean;
} {
  const cleanRaw = String(rawText || '').trim();
  try {
    const parsed = JSON.parse(cleanRaw);
    const errObj = parsed?.error || parsed;
    const code = typeof errObj?.code === 'number' ? errObj.code : undefined;
    const status = typeof errObj?.status === 'string' ? errObj.status : undefined;
    const message = String(errObj?.message || cleanRaw || 'Unknown Firestore error')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
    const isQuotaExceeded =
      code === 429 ||
      status === 'RESOURCE_EXHAUSTED' ||
      /quota\s+(limit\s+)?exceeded/i.test(message);
    return { code, status, message, isQuotaExceeded };
  } catch {
    const collapsed = cleanRaw.replace(/\s+/g, ' ').trim().slice(0, 260);
    const isQuotaExceeded = /RESOURCE_EXHAUSTED|quota\s+(limit\s+)?exceeded/i.test(collapsed);
    return { message: collapsed || 'Unknown Firestore error', isQuotaExceeded };
  }
}

export function isPublicMediaCategory(category?: string, filename?: string): boolean {
  const cleanCat = String(category || 'images').trim().toLowerCase();
  const cleanFile = String(filename || '').trim().toLowerCase();
  if (cleanFile.startsWith('activity_proof-')) return false;
  if (PRIVATE_MEDIA_CATEGORIES.has(cleanCat)) return false;
  return PUBLIC_MEDIA_CATEGORIES.has(cleanCat);
}

interface CachedVerifiedFirebaseEntry {
  verified: VerifiedFirebaseToken;
  expiresAtMs: number;
}

interface CachedFirebaseAdminRoleEntry {
  role?: 'master_super_admin' | 'admin';
  tenantId?: string;
  expiresAtMs: number;
}

const verifiedFirebaseTokenCache = new Map<string, CachedVerifiedFirebaseEntry>();
const verifiedFirebaseRoleCache = new Map<string, CachedFirebaseAdminRoleEntry>();
const MAX_FIREBASE_AUTH_CACHE_ENTRIES = 500;

function pruneCacheIfNeeded<T extends { expiresAtMs: number }>(map: Map<string, T>, nowMs: number): void {
  if (map.size < MAX_FIREBASE_AUTH_CACHE_ENTRIES) return;
  for (const [k, v] of map.entries()) {
    if (v.expiresAtMs <= nowMs) {
      map.delete(k);
    }
  }
  if (map.size >= MAX_FIREBASE_AUTH_CACHE_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

async function fetchFirestoreDocWithToken(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<Record<string, any> | null> {
  if (!PROJECT_ID || !idToken || !docId) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const url = `${FIRESTORE_DOC_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as { fields?: Record<string, any> };
    return raw && raw.fields && typeof raw.fields === 'object' ? raw.fields : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveVerifiedFirebaseAdminRole(
  verified: VerifiedFirebaseToken,
  idToken: string
): Promise<{ role?: 'master_super_admin' | 'admin'; tenantId?: string }> {
  if (!verified.emailVerified || !verified.uid) {
    return {};
  }

  const bootstrapEmail = getBootstrapSuperAdminEmail().trim().toLowerCase();
  if (verified.email && verified.email.trim().toLowerCase() === bootstrapEmail) {
    return { role: 'master_super_admin', tenantId: '*' };
  }

  const nowMs = Date.now();
  const cachedRole = verifiedFirebaseRoleCache.get(verified.uid);
  if (cachedRole && cachedRole.expiresAtMs > nowMs) {
    return { role: cachedRole.role, tenantId: cachedRole.tenantId };
  }

  let resolved: { role?: 'master_super_admin' | 'admin'; tenantId?: string } = {};

  // 1. Check authoritative Firestore admins/{uid} document (only writable by bootstrap admin per firestore.rules)
  const adminDocFields = await fetchFirestoreDocWithToken('admins', verified.uid, idToken);
  if (adminDocFields) {
    resolved = { role: 'master_super_admin', tenantId: '*' };
  } else {
    // 2. Check authoritative Firestore users/{uid} document (role & tenantId immutable to non-admins per firestore.rules)
    const userDocFields = await fetchFirestoreDocWithToken('users', verified.uid, idToken);
    const fsRole = String(userDocFields?.role?.stringValue || '').trim();
    const fsTenantId = String(userDocFields?.tenantId?.stringValue || '').trim();
    if (fsRole === 'tenant_admin' && fsTenantId && fsTenantId !== 'portal' && fsTenantId !== '*') {
      resolved = { role: 'admin', tenantId: fsTenantId };
    }
  }

  pruneCacheIfNeeded(verifiedFirebaseRoleCache, nowMs);
  verifiedFirebaseRoleCache.set(verified.uid, {
    ...resolved,
    expiresAtMs: nowMs + 60_000,
  });

  return resolved;
}

/**
 * Wraps an HTTP API handler execution in an AsyncLocalStorage context containing
 * the caller's cryptographically verified Firebase ID Token (from `X-Firebase-Id-Token`)
 * so server-side RBAC and Cloud Firestore REST persistence execute strictly with a verified identity.
 */
export async function runWithFirebaseAuthContext<T>(
  rawFirebaseIdToken: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const trimmed = String(rawFirebaseIdToken || '').trim();
  if (!trimmed || trimmed.length < 40) {
    return firebaseAuthAls.run({}, fn);
  }

  const nowMs = Date.now();
  const tokenHash = crypto.createHash('sha256').update(trimmed).digest('hex');
  let verified: VerifiedFirebaseToken | null = null;

  const cached = verifiedFirebaseTokenCache.get(tokenHash);
  if (cached && cached.expiresAtMs > nowMs) {
    verified = cached.verified;
  } else {
    try {
      verified = await verifyFirebaseIdToken(trimmed);
      pruneCacheIfNeeded(verifiedFirebaseTokenCache, nowMs);
      verifiedFirebaseTokenCache.set(tokenHash, {
        verified,
        expiresAtMs: nowMs + 120_000,
      });
    } catch {
      // Invalid, forged, or expired Firebase ID token — never trust unverified claims
      verified = null;
    }
  }

  if (!verified) {
    return firebaseAuthAls.run({}, fn);
  }

  const roleInfo = await resolveVerifiedFirebaseAdminRole(verified, trimmed);

  return firebaseAuthAls.run(
    {
      firebaseIdToken: trimmed,
      uid: verified.uid,
      email: verified.email,
      emailVerified: verified.emailVerified,
      name: verified.name,
      verified: true,
      verifiedAdminRole: roleInfo.role,
      verifiedTenantId: roleInfo.tenantId,
    },
    fn
  );
}

export function getActiveFirebaseAuthContext(): FirebaseRequestAuthContext {
  return firebaseAuthAls.getStore() || {};
}

function sanitizeFileId(raw: string): string {
  const base = path.basename(String(raw || '').trim());
  const cleaned = base.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return cleaned.slice(0, 160);
}

function sanitizeTenantId(raw?: string): string {
  const cleaned = String(raw || 'tenant_nour')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned || cleaned === 'portal') return 'tenant_nour';
  return cleaned.slice(0, 128);
}

function stripSecretsDeep(val: any): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => stripSecretsDeep(item));
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (SECRET_FIELD_KEYS.has(k) || v === undefined) continue;
      out[k] = stripSecretsDeep(v);
    }
    return out;
  }
  return val;
}

// ============================================================================
// Firestore REST Value Encoding / Decoding
// ============================================================================
function toFirestoreValue(val: any): Record<string, any> {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((v) => v !== undefined).map((v) => toFirestoreValue(v)),
      },
    };
  }
  if (typeof val === 'object') {
    if (val.__firestoreTimestamp && typeof val.__firestoreTimestamp === 'string') {
      return { timestampValue: val.__firestoreTimestamp };
    }
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v === undefined || SECRET_FIELD_KEYS.has(k)) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((v: any) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function fromFirestoreDocument(docObj: any): Record<string, any> | null {
  if (!docObj || typeof docObj !== 'object' || !docObj.fields) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(docObj.fields)) {
    out[k] = fromFirestoreValue(v);
  }
  if (typeof docObj.name === 'string' && !out.id) {
    const parts = docObj.name.split('/');
    out.id = parts[parts.length - 1];
  }
  return out;
}

function buildRestHeaders(useAuth = true): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (useAuth) {
    const ctx = getActiveFirebaseAuthContext();
    if (ctx.firebaseIdToken) {
      headers.Authorization = `Bearer ${ctx.firebaseIdToken}`;
    }
  }
  return headers;
}

async function fetchRawFirestoreDoc(
  collectionName: string,
  docId: string
): Promise<{ exists: boolean; raw?: any; data?: Record<string, any> }> {
  if (!PROJECT_ID || !docId) return { exists: false };
  const url = `${FIRESTORE_DOC_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: buildRestHeaders(true),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) {
      return { exists: false };
    }
    if (!res.ok) {
      // If token failed on a public read, retry without Authorization header
      const ctx = getActiveFirebaseAuthContext();
      if (ctx.firebaseIdToken && (res.status === 401 || res.status === 403)) {
        const pubRes = await fetch(url, {
          method: 'GET',
          headers: buildRestHeaders(false),
          signal: AbortSignal.timeout(10000),
        });
        if (pubRes.ok) {
          const raw = await pubRes.json();
          return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
        }
      }
      return { exists: false };
    }
    const raw = await res.json();
    return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
  } catch {
    return { exists: false };
  }
}

export interface FirestoreOverrideAuth {
  idToken: string;
  uid: string;
  allowUnverifiedTenantOwner?: boolean;
}

async function commitFirestoreWrites(
  writes: any[],
  allowSignedInMedia = false,
  overrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  if (!PROJECT_ID || writes.length === 0) return false;
  if (isFirestoreWriteQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  const effectiveToken = overrideAuth?.idToken || ctx.firebaseIdToken;
  const effectiveUid = overrideAuth?.uid || ctx.uid;
  const isAuthorized =
    Boolean(effectiveToken && effectiveUid) &&
    (Boolean(overrideAuth?.allowUnverifiedTenantOwner) ||
      allowSignedInMedia ||
      Boolean(ctx.emailVerified));

  if (!isAuthorized || !effectiveToken) {
    return false;
  }
  const url = `${FIRESTORE_DOC_BASE}:commit`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${effectiveToken}`,
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ writes }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const summary = summarizeFirestoreRestError(errText);
      const now = Date.now();
      if (res.status === 429 || summary.isQuotaExceeded) {
        firestoreWriteQuotaExhaustedUntilMs = now + FIRESTORE_QUOTA_COOLDOWN_MS;
        if (now - lastQuotaWarningLoggedAtMs > FIRESTORE_QUOTA_COOLDOWN_MS) {
          lastQuotaWarningLoggedAtMs = now;
          console.warn(
            `[FirebaseServerStorage] Firestore daily write quota reached (HTTP ${res.status} ${summary.status || 'RESOURCE_EXHAUSTED'}); pausing cloud writes for 5m while local persistent storage remains active.`
          );
        }
      } else {
        console.warn(
          `[FirebaseServerStorage] Firestore commit rejected (HTTP ${res.status} ${summary.status || ''}): ${summary.message}`
        );
      }
      return false;
    }
    firestoreWriteQuotaExhaustedUntilMs = 0;
    return true;
  } catch (err: any) {
    const msg = String(err?.message || err || 'Network error').replace(/\s+/g, ' ').slice(0, 200);
    console.warn(`[FirebaseServerStorage] Firestore commit failed: ${msg}`);
    return false;
  }
}

function buildUpsertWrite(params: {
  collectionName: string;
  docId: string;
  fieldsObj: Record<string, any>;
  existingRaw?: any;
  preserveCreatedAt?: boolean;
}): Record<string, any> {
  const { collectionName, docId, fieldsObj, existingRaw, preserveCreatedAt = true } = params;
  const cleanFields = stripSecretsDeep(fieldsObj);
  delete cleanFields.createdAt;
  delete cleanFields.updatedAt;

  const firestoreFields: Record<string, any> = {};
  for (const [k, v] of Object.entries(cleanFields)) {
    if (v === undefined) continue;
    firestoreFields[k] = toFirestoreValue(v);
  }

  const updateTransforms: any[] = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];

  const existingCreatedAtField = existingRaw?.fields?.createdAt;
  if (preserveCreatedAt && existingCreatedAtField) {
    firestoreFields.createdAt = existingCreatedAtField;
  } else {
    updateTransforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
  }

  return {
    update: {
      name: `${FIRESTORE_DB_ROOT}/${collectionName}/${docId}`,
      fields: firestoreFields,
    },
    updateTransforms,
  };
}

// ============================================================================
// Permanent Cloud Media Persistence (media_files + storage_chunks)
// ============================================================================
export async function persistFileToCloudFirestore(
  buffer: Buffer,
  meta: CloudMediaMetadata
): Promise<boolean> {
  try {
    if (!buffer || buffer.length === 0 || buffer.length > MAX_CLOUD_FILE_BYTES) {
      return false;
    }
    if (isFirestoreWriteQuotaCoolingDown()) {
      return false;
    }
    const ctx = getActiveFirebaseAuthContext();
    if (!ctx.firebaseIdToken || !ctx.uid) {
      // No Firebase Auth token on this request; browser client SDK will persist chunks if signed in
      return false;
    }

    const fileId = sanitizeFileId(meta.filename);
    if (!fileId) return false;

    const tenantId = sanitizeTenantId(meta.tenantId);
    const category = normalizeServerMediaCategory(meta.category, fileId);
    const isPublic = isPublicMediaCategory(category, fileId);
    const totalChunks = Math.max(1, Math.ceil(buffer.length / CLOUD_CHUNK_RAW_BYTES));
    if (totalChunks > MAX_CLOUD_CHUNKS) {
      return false;
    }

    // Deduplicate: skip re-writing identical media chunks already stored in Firestore
    const existingMetaCheck = await fetchRawFirestoreDoc('media_files', fileId);
    if (
      existingMetaCheck.exists &&
      existingMetaCheck.data &&
      Number(existingMetaCheck.data.size) === buffer.length &&
      Number(existingMetaCheck.data.totalChunks) === totalChunks
    ) {
      return true;
    }

    // Write chunks in batches of 4 (~2.7 MB per HTTP commit)
    const CHUNKS_PER_BATCH = 4;
    for (let batchStart = 0; batchStart < totalChunks; batchStart += CHUNKS_PER_BATCH) {
      const writes: any[] = [];
      const batchEnd = Math.min(totalChunks, batchStart + CHUNKS_PER_BATCH);

      for (let i = batchStart; i < batchEnd; i++) {
        const start = i * CLOUD_CHUNK_RAW_BYTES;
        const end = Math.min(start + CLOUD_CHUNK_RAW_BYTES, buffer.length);
        const chunkDataB64 = buffer.subarray(start, end).toString('base64');
        const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);

        const existingChunk = await fetchRawFirestoreDoc('storage_chunks', chunkId);
        writes.push(
          buildUpsertWrite({
            collectionName: 'storage_chunks',
            docId: chunkId,
            existingRaw: existingChunk.raw,
            fieldsObj: {
              id: chunkId,
              fileId,
              tenantId,
              uploadedByUid: ctx.uid,
              isPublic,
              chunkIndex: i,
              totalChunks,
              data: chunkDataB64,
            },
          })
        );
      }

      const batchOk = await commitFirestoreWrites(writes, true);
      if (!batchOk) {
        return false;
      }
    }

    // Commit the authoritative media_files metadata document
    const existingMeta = await fetchRawFirestoreDoc('media_files', fileId);
    const mediaPayload: Record<string, any> = {
      id: fileId,
      fileName: fileId.slice(0, 255),
      originalName: String(meta.originalName || fileId).slice(0, 255),
      storagePath: String(meta.storagePath || `tenants/${tenantId}/${category}/${fileId}`).slice(0, 512),
      bucket: STORAGE_BUCKET,
      tenantId,
      category,
      contentType: String(meta.mimeType || 'application/octet-stream').slice(0, 128),
      size: buffer.length,
      url: String(meta.url || '').slice(0, 2048),
      totalChunks,
      isPublic,
      storageBackend: 'firestore_chunks',
      uploadedAt: new Date().toISOString(),
      uploadedBy: String(meta.uploadedBy || ctx.email || 'admin').slice(0, 254),
      uploadedByUid: ctx.uid,
    };
    if (meta.recordId) mediaPayload.recordId = String(meta.recordId).slice(0, 160);
    if (meta.thumbnailUrl) mediaPayload.thumbnailUrl = String(meta.thumbnailUrl).slice(0, 2048);
    if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration >= 0) {
      mediaPayload.duration = meta.duration;
    }
    if (meta.resolution) mediaPayload.resolution = String(meta.resolution).slice(0, 64);

    const metaWrite = buildUpsertWrite({
      collectionName: 'media_files',
      docId: fileId,
      existingRaw: existingMeta.raw,
      fieldsObj: mediaPayload,
    });

    const metaOk = await commitFirestoreWrites([metaWrite], true);
    if (metaOk) {
      console.log(`[FirebaseServerStorage] Persisted ${fileId} (${buffer.length} bytes, ${totalChunks} chunks, public=${isPublic}) to Cloud Firestore.`);
    }
    return metaOk;
  } catch (err) {
    console.warn('[FirebaseServerStorage] persistFileToCloudFirestore error:', err);
    return false;
  }
}

function writeBufferAtomically(destPath: string, buffer: Buffer): void {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, destPath);
}

/**
 * Restores a media file from local disk, persistent mirrors, or permanently from Cloud Firestore
 * (`media_files` + `storage_chunks`). Automatically re-caches restored files to local disk
 * so all subsequent reads are served instantaneously.
 */
export async function restoreFileFromCloudFirestore(
  filename: string,
  targetDir = IMAGES_DIR
): Promise<Buffer | null> {
  try {
    ensureStorageDirectories();
    const safeFilename = path.basename(filename);
    const filePath = resolveContainedPath(targetDir, safeFilename);
    if (!filePath) return null;

    // 1. Fast path: file already exists on local disk
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && stat.size > 0) {
        return fs.readFileSync(filePath);
      }
    }

    // 2. Check persistent mirror directories (both legacy `<subFolder>` and `vault_media/<subFolder>`)
    const subFolder =
      targetDir === VIDEOS_DIR
        ? 'videos'
        : targetDir === THUMBNAILS_DIR
        ? 'thumbnails'
        : 'images';
    for (const baseDir of getPersistentMirrorDirs()) {
      for (const mirrorPath of [
        path.join(baseDir, 'vault_media', subFolder, safeFilename),
        path.join(baseDir, subFolder, safeFilename),
      ]) {
        try {
          if (fs.existsSync(mirrorPath)) {
            const buf = fs.readFileSync(mirrorPath);
            if (buf.length > 0) {
              writeBufferAtomically(filePath, buf);
              return buf;
            }
          }
        } catch {}
      }
    }

    // 3. Authoritative cloud recovery from Cloud Firestore (`media_files` + `storage_chunks`)
    const fileId = sanitizeFileId(safeFilename);
    if (!fileId) return null;

    const metaLookup = await fetchRawFirestoreDoc('media_files', fileId);
    if (!metaLookup.exists || !metaLookup.data) {
      return null;
    }

    const meta = metaLookup.data;
    const totalChunks = Number(meta.totalChunks || 0);

    if (totalChunks > 0 && totalChunks <= MAX_CLOUD_CHUNKS) {
      const chunkBuffers: Buffer[] = [];
      for (let i = 0; i < totalChunks; i++) {
        const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);
        const chunkRes = await fetchRawFirestoreDoc('storage_chunks', chunkId);
        if (!chunkRes.exists || !chunkRes.data || typeof chunkRes.data.data !== 'string') {
          console.warn(`[FirebaseServerStorage] Missing chunk ${i}/${totalChunks} for ${fileId}`);
          return null;
        }
        chunkBuffers.push(Buffer.from(chunkRes.data.data, 'base64'));
      }

      const assembled = Buffer.concat(chunkBuffers);
      if (assembled.length > 0) {
        writeBufferAtomically(filePath, assembled);
        console.log(`[FirebaseServerStorage] Restored ${fileId} (${assembled.length} bytes) from Cloud Firestore.`);
        return assembled;
      }
    }

    // 4. If backed by a Firebase Storage HTTPS download URL, safely hydrate into local cache
    const remoteUrl = typeof meta.url === 'string' ? meta.url.trim() : '';
    if (
      remoteUrl.startsWith(`https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET}/`) ||
      remoteUrl.startsWith('https://firebasestorage.googleapis.com/v0/b/gen-lang-client-0919287105.firebasestorage.app/')
    ) {
      try {
        const resp = await fetch(remoteUrl, { signal: AbortSignal.timeout(20000) });
        if (resp.ok) {
          const arrBuf = await resp.arrayBuffer();
          const buf = Buffer.from(arrBuf);
          if (buf.length > 0 && buf.length <= MAX_CLOUD_FILE_BYTES) {
            writeBufferAtomically(filePath, buf);
            return buf;
          }
        }
      } catch {}
    }

    return null;
  } catch (err) {
    console.warn('[FirebaseServerStorage] restoreFileFromCloudFirestore error:', err);
    return null;
  }
}

/**
 * Permanently removes a deleted media file from persistent vault mirrors AND Cloud Firestore
 * (`media_files/{fileId}` + all `storage_chunks/{fileId}_chunk_{i}`) so deleted images/videos
 * never resurrect after container restarts or cache recovery.
 */
export async function deleteMediaFileFromCloudFirestore(
  filename: string,
  subFolders: Array<'images' | 'videos' | 'thumbnails'> = ['images', 'videos', 'thumbnails']
): Promise<{ cloudDeleted: boolean; mirrorDeleted: boolean }> {
  let mirrorDeleted = false;
  let cloudDeleted = false;

  try {
    const safeFilename = path.basename(String(filename || '').trim());
    if (!safeFilename || safeFilename.includes('..')) {
      return { cloudDeleted: false, mirrorDeleted: false };
    }

    // 1. Clean up persistent mirror copies so vault recovery never resurrects deleted files
    for (const baseDir of getPersistentMirrorDirs()) {
      for (const sub of subFolders) {
        for (const mirrorPath of [
          path.join(baseDir, 'vault_media', sub, safeFilename),
          path.join(baseDir, sub, safeFilename),
        ]) {
          try {
            if (fs.existsSync(mirrorPath)) {
              fs.unlinkSync(mirrorPath);
              mirrorDeleted = true;
            }
          } catch {
            // Non-fatal
          }
        }
      }
    }

    // 2. Delete Cloud Firestore media_files metadata and all associated storage_chunks
    const fileId = sanitizeFileId(safeFilename);
    if (!fileId) return { cloudDeleted: false, mirrorDeleted };

    const ctx = getActiveFirebaseAuthContext();
    if (!ctx.firebaseIdToken || !ctx.uid || isFirestoreWriteQuotaCoolingDown()) {
      return { cloudDeleted: false, mirrorDeleted };
    }

    const metaLookup = await fetchRawFirestoreDoc('media_files', fileId);
    const totalChunks = Math.min(
      MAX_CLOUD_CHUNKS,
      Math.max(0, Number(metaLookup.data?.totalChunks || 0))
    );

    const deleteWrites: Array<{ delete: string }> = [];
    for (let i = 0; i < totalChunks; i++) {
      const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);
      deleteWrites.push({
        delete: `${FIRESTORE_DB_ROOT}/storage_chunks/${chunkId}`,
      });
    }
    if (metaLookup.exists) {
      deleteWrites.push({
        delete: `${FIRESTORE_DB_ROOT}/media_files/${fileId}`,
      });
    }

    if (deleteWrites.length === 0) {
      return { cloudDeleted: true, mirrorDeleted };
    }

    const BATCH_SIZE = 20;
    let allOk = true;
    for (let i = 0; i < deleteWrites.length; i += BATCH_SIZE) {
      const batch = deleteWrites.slice(i, i + BATCH_SIZE);
      const ok = await commitFirestoreWrites(batch, true);
      if (!ok) allOk = false;
    }
    cloudDeleted = allOk;
    if (cloudDeleted) {
      console.log(`[FirebaseServerStorage] Deleted ${fileId} (${totalChunks} chunks) from Cloud Firestore.`);
    }
  } catch (err) {
    console.warn('[FirebaseServerStorage] deleteMediaFileFromCloudFirestore error:', err);
  }

  return { cloudDeleted, mirrorDeleted };
}

export function syncLocalMediaToCloudInBackground(): void {
  // Cloud sync happens deterministically during authenticated uploads using the caller's Firebase ID token.
}

/**
 * Exposes whether the active HTTP request carries a verified Firebase Auth ID token
 * capable of committing documents to Cloud Firestore.
 */
export function getFirebaseAuthStatusForCurrentRequest(): {
  hasToken: boolean;
  emailVerified: boolean;
  uid?: string;
} {
  const ctx = getActiveFirebaseAuthContext();
  return {
    hasToken: Boolean(ctx.firebaseIdToken && ctx.uid),
    emailVerified: Boolean(ctx.firebaseIdToken && ctx.uid && ctx.emailVerified),
    uid: ctx.uid,
  };
}

function deriveTenantIdFromSettingsDocId(docId: string): string {
  const knownSuffixes = [
    '_visibility',
    '_member_card',
    '_registration_fields',
    '_records_meta',
    '_polls_meta',
    '_activities_meta',
    '_campaigns_meta',
  ];
  for (const suffix of knownSuffixes) {
    if (docId.endsWith(suffix)) {
      const stripped = docId.slice(0, -suffix.length);
      if (stripped) return sanitizeTenantId(stripped);
    }
  }
  if (docId.startsWith('tenant_')) {
    return sanitizeTenantId(docId);
  }
  return sanitizeTenantId(docId || 'tenant_nour');
}

// ============================================================================
// Firestore Document & Collection Helpers for Server API Handlers
// ============================================================================
export async function getDocFromFirebaseServer<T = any>(
  collectionName: string,
  docId: string
): Promise<T | null> {
  const res = await fetchRawFirestoreDoc(collectionName, docId);
  return res.exists && res.data ? (res.data as T) : null;
}

export async function saveDocToFirebaseServer(
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  overrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  if (isFirestoreWriteQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  const canUseOverride =
    Boolean(overrideAuth?.idToken && overrideAuth?.uid && overrideAuth?.allowUnverifiedTenantOwner) &&
    (collectionName === 'tenants' || collectionName === 'settings');
  const hasVerifiedCtx = Boolean(ctx.firebaseIdToken && ctx.uid && ctx.emailVerified);

  if (!hasVerifiedCtx && !canUseOverride) {
    return false;
  }
  if (PLATFORM_ADMIN_ONLY_COLLECTIONS.has(collectionName) && ctx.verifiedAdminRole !== 'master_super_admin') {
    return false;
  }

  // Prefer verified Bootstrap/Super Admin context when present; otherwise use tenant's own Firebase Auth ID token
  const activeOverride = hasVerifiedCtx ? undefined : overrideAuth;
  const effectiveUid = activeOverride?.uid || ctx.uid || '';

  const existing = await fetchRawFirestoreDoc(collectionName, docId);
  let payload: Record<string, any> = {
    ...stripSecretsDeep(data),
    id: data.id || docId,
  };

  // When updating an existing tenant document via the tenant owner's own Firebase Auth UID token,
  // preserve every non-allowlisted field from existing.data identically so Firestore's
  // affectedKeys().hasOnly(...) security gate passes cleanly without touching privileged fields.
  if (collectionName === 'tenants' && existing.exists && existing.data && activeOverride) {
    const TENANT_OWNER_ALLOWED_KEYS = new Set([
      'name', 'nameFr', 'nameEn', 'description', 'tagline', 'logoUrl', 'coverUrl', 'bannerImageUrl',
      'city', 'country', 'phone', 'whatsapp', 'email', 'website', 'primaryColor',
      'rib', 'ribBank', 'bankName', 'currency', 'defaultLanguage', 'isAutoLanguage',
      'isAutoCurrency', 'enablePublicDonations', 'associationDomains',
      'ownerUsername', 'firebaseAuthEmail', 'firebaseAuthUid', 'firebaseAuthVersion',
      'credentialsUpdatedAt', 'hasCustomPassword', '_updatedAt',
    ]);
    const mergedSafe: Record<string, any> = { ...stripSecretsDeep(existing.data) };
    const incomingClean = stripSecretsDeep(data);
    for (const key of TENANT_OWNER_ALLOWED_KEYS) {
      if (incomingClean[key] !== undefined) {
        mergedSafe[key] = incomingClean[key];
      }
    }
    mergedSafe.id = existing.data.id || docId;
    payload = mergedSafe;
  } else if (collectionName === 'tenants' && !existing.exists && activeOverride?.uid && !payload.ownerUid) {
    payload.ownerUid = activeOverride.uid;
  }
  if (collectionName === 'settings' && !payload.tenantId) {
    payload.tenantId = deriveTenantIdFromSettingsDocId(docId);
  }
  if (collectionName === 'ui_elements') {
    if (!payload.tenantId) payload.tenantId = sanitizeTenantId(docId);
    if (!payload.ownerUid) payload.ownerUid = existing.data?.ownerUid || effectiveUid;
  }
  if (collectionName === 'ad_campaigns' && payload.isActive === undefined) {
    payload.isActive = payload.enabled !== false;
  }
  if (collectionName === 'tutorials') {
    if (typeof payload.title !== 'string') payload.title = '';
    if (typeof payload.videoUrl !== 'string') payload.videoUrl = '';
    if (typeof payload.order !== 'number') payload.order = Number(payload.order) || 0;
  }
  if (
    (collectionName === 'activities' ||
      collectionName === 'campaigns' ||
      collectionName === 'tenant_payments' ||
      collectionName === 'setup_service_requests' ||
      collectionName === 'ad_campaign_requests') &&
    !payload.ownerUid
  ) {
    payload.ownerUid = existing.data?.ownerUid || effectiveUid;
  }
  if (collectionName === 'platform_support_donations' && !payload.donorUid) {
    payload.donorUid = existing.data?.donorUid || effectiveUid;
  }
  const write = buildUpsertWrite({
    collectionName,
    docId,
    fieldsObj: payload,
    existingRaw: existing.raw,
  });
  return commitFirestoreWrites([write], false, activeOverride);
}

export async function listCollectionFromFirebaseServer<T = any>(
  collectionName: string
): Promise<T[]> {
  if (!PROJECT_ID) return [];
  const results: T[] = [];
  let pageToken = '';
  let restListFailed = false;
  try {
    for (let page = 0; page < 10; page++) {
      const url = `${FIRESTORE_DOC_BASE}/${encodeURIComponent(collectionName)}?pageSize=200${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const res = await fetch(url, {
        method: 'GET',
        headers: buildRestHeaders(true),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        if (page === 0) restListFailed = true;
        break;
      }
      const json = await res.json();
      const docs = Array.isArray(json.documents) ? json.documents : [];
      for (const d of docs) {
        const parsed = fromFirestoreDocument(d);
        if (parsed) results.push(parsed as T);
      }
      if (!json.nextPageToken) break;
      pageToken = String(json.nextPageToken);
    }
  } catch {
    restListFailed = true;
  }

  // Fallback to Firestore structuredQuery (:runQuery), which succeeds reliably on named databases
  // where REST GET collection list returns 403 even when allow list is permitted.
  if (restListFailed && results.length === 0) {
    try {
      const queryUrl = `${FIRESTORE_DOC_BASE}:runQuery`;
      const qRes = await fetch(queryUrl, {
        method: 'POST',
        headers: buildRestHeaders(true),
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: collectionName }],
            limit: 500,
          },
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (qRes.ok) {
        const rows = await qRes.json();
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (row?.document) {
              const parsed = fromFirestoreDocument(row.document);
              if (parsed) results.push(parsed as T);
            }
          }
        }
      }
    } catch {
      // Non-fatal fallback to disk/vault
    }
  }

  return results;
}

export async function deleteDocFromFirebaseServer(
  collectionName: string,
  docId: string
): Promise<boolean> {
  if (isFirestoreWriteQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified) {
    return false;
  }
  if (PLATFORM_ADMIN_ONLY_COLLECTIONS.has(collectionName) && ctx.verifiedAdminRole !== 'master_super_admin') {
    return false;
  }
  return commitFirestoreWrites([
    {
      delete: `${FIRESTORE_DB_ROOT}/${collectionName}/${docId}`,
    },
  ]);
}

export async function saveSingleTenantDocToFirebaseServer(
  collectionName: string,
  tenantId: string,
  item: Record<string, any>,
  timestamp?: string,
  _merge: boolean = true
): Promise<boolean> {
  if (isFirestoreWriteQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified || !item?.id) {
    return false;
  }
  const cleanTenant = sanitizeTenantId(tenantId);
  const docId = `${cleanTenant}_${item.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const safeItem = stripSecretsDeep(item);
  if (collectionName === 'activities') {
    delete safeItem.proofDocumentUrl;
    delete safeItem.proofAttachment;
  }
  const existing = await fetchRawFirestoreDoc(collectionName, docId);
  const payload: Record<string, any> = {
    ...safeItem,
    id: String(item.id),
    tenantId: cleanTenant,
    ownerUid: existing.data?.ownerUid || ctx.uid,
    _updatedAt: timestamp || new Date().toISOString(),
  };
  if (collectionName === 'activities') {
    if (payload.isActive === undefined) payload.isActive = true;
    if (typeof payload.title !== 'string') payload.title = '';
    if (typeof payload.date !== 'string') payload.date = new Date().toISOString().slice(0, 10);
  }
  if (collectionName === 'campaigns') {
    if (typeof payload.title !== 'string') payload.title = '';
    payload.targetAmount = Number(payload.targetAmount) || 0;
    payload.collectedAmount = Number(payload.collectedAmount) || 0;
    if (!['active', 'completed', 'paused'].includes(payload.status)) {
      payload.status = 'active';
    }
  }
  if (collectionName === 'campaign_contributions') {
    payload.donorUid = existing.data?.donorUid || ctx.uid;
    if (typeof payload.campaignId !== 'string') payload.campaignId = String(safeItem.campaignId || '');
    payload.amount = Math.max(1, Number(payload.amount) || 1);
    if (typeof payload.status !== 'string') payload.status = 'confirmed';
  }
  if (collectionName === 'polls') {
    if (typeof payload.question !== 'string') payload.question = String(payload.title || '');
    if (!Array.isArray(payload.options)) payload.options = ['for', 'against'];
    if (typeof payload.status !== 'string') payload.status = 'active';
  }
  if (collectionName === 'operations') {
    payload.amount = Math.max(0, Number(payload.amount) || 0);
    if (typeof payload.type !== 'string') payload.type = 'income';
  }
  if (collectionName === 'contributions') {
    payload.amount = Math.max(0, Number(payload.amount) || 0);
    if (typeof payload.status !== 'string') payload.status = 'completed';
  }
  if (collectionName === 'members') {
    if (typeof payload.fullName !== 'string') payload.fullName = '';
    if (typeof payload.status !== 'string') payload.status = 'active';
  }
  if (collectionName === 'board_members') {
    if (typeof payload.fullName !== 'string') payload.fullName = '';
    if (typeof payload.position !== 'string') payload.position = String(payload.role || '');
  }
  if (collectionName === 'sub_admins') {
    if (typeof payload.fullName !== 'string') payload.fullName = String(payload.name || '');
    if (!payload.permissions || typeof payload.permissions !== 'object') payload.permissions = {};
  }
  const write = buildUpsertWrite({
    collectionName,
    docId,
    fieldsObj: payload,
    existingRaw: existing.raw,
  });
  return commitFirestoreWrites([write]);
}

/**
 * Syncs tenant items to Cloud Firestore safely:
 * - Upserts provided items with server timestamps & preserved ownerUid/createdAt
 * - ONLY deletes IDs explicitly listed in `removedItemIds` (NEVER blind-deletes existing records!)
 * Returns true if all requested Firestore operations succeeded.
 */
export async function syncTenantCollectionToFirebaseServer(
  collectionName: string,
  tenantId: string,
  items: any[],
  removedItemIds: string[] = [],
  _options?: { reconcileDeletions?: boolean }
): Promise<boolean> {
  if (isFirestoreWriteQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified) {
    return false;
  }
  const cleanTenant = sanitizeTenantId(tenantId);
  const nowIso = new Date().toISOString();
  const removedSet = new Set((removedItemIds || []).filter(Boolean));
  let allSucceeded = true;

  for (const item of items || []) {
    if (!item || !item.id || removedSet.has(String(item.id))) continue;
    const ok = await saveSingleTenantDocToFirebaseServer(collectionName, cleanTenant, item, nowIso, true).catch(() => false);
    if (!ok) allSucceeded = false;
  }

  for (const remId of removedSet) {
    const docId = `${cleanTenant}_${remId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const ok = await deleteDocFromFirebaseServer(collectionName, docId).catch(() => false);
    if (!ok) allSucceeded = false;
  }

  return allSucceeded;
}

export async function fetchTenantCollectionFromFirebaseServer<T = any>(
  collectionName: string,
  tenantId: string
): Promise<T[]> {
  if (!PROJECT_ID) return [];
  const cleanTenant = sanitizeTenantId(tenantId);
  const url = `${FIRESTORE_DOC_BASE}:runQuery`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: buildRestHeaders(true),
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collectionName }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'tenantId' },
              op: 'EQUAL',
              value: { stringValue: cleanTenant },
            },
          },
          limit: 500,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    const out: T[] = [];
    for (const row of rows) {
      if (row && row.document) {
        const parsed = fromFirestoreDocument(row.document);
        if (parsed) out.push(parsed as T);
      }
    }
    return out;
  } catch {
    return [];
  }
}

// Automatically queue Cloud Firestore backup whenever `offloadBase64ToDisk` offloads an embedded image
registerOffloadCloudBackupHook((info) => {
  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid) {
    return;
  }
  const task = persistFileToCloudFirestore(info.buffer, {
    filename: info.filename,
    originalName: info.filename,
    mimeType: info.mimeType,
    size: info.buffer.length,
    url: info.url,
    category: info.category || 'images',
    uploadedBy: ctx.email || 'admin',
    uploadedByUid: ctx.uid,
  })
    .then(() => {})
    .catch(() => {});

  pendingOffloadBackups.add(task);
  task.finally(() => {
    pendingOffloadBackups.delete(task);
  });
});

export async function awaitPendingOffloadBackups(): Promise<void> {
  if (pendingOffloadBackups.size === 0) return;
  await Promise.allSettled(Array.from(pendingOffloadBackups));
}
