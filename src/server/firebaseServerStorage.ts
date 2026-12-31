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
import {
  getTenantFirebaseOverrideAuth,
  getTenantVaultCredential,
  invalidateTenantFirebaseTokenCache,
  getSuperAdminFirebaseOverrideAuth,
  getSuperAdminVaultBinding,
  invalidateSuperAdminFirebaseTokenCache,
} from './firebaseAuthCredentials';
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
  /** Set ONLY after server-side RBAC verification (`requireTenantAdmin` / verified login) for tenant-scoped Firestore persistence */
  authorizedTenantId?: string;
  /** Set ONLY after server-side RBAC verification (`requireMasterSuperAdmin` / `requirePlatformAdmin`) for platform-scoped Firestore persistence */
  authorizedSuperAdmin?: boolean;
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
  'payment_qr',
  'qr_codes',
  'support_qr',
  'platform_assets',
  'ads',
  'ad_campaigns',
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

  if (PUBLIC_MEDIA_CATEGORIES.has(clean)) {
    return clean;
  }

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
    (lowerFile.startsWith('payment_') && !lowerFile.startsWith('payment_qr'))
  ) {
    return clean || 'documents';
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
  'platform_commissions',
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

// Circuit breakers when Firestore daily quota (HTTP 429 RESOURCE_EXHAUSTED) is hit
const FIRESTORE_QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
let firestoreWriteQuotaExhaustedUntilMs = 0;
let firestoreReadQuotaExhaustedUntilMs = 0;
let lastQuotaWarningLoggedAtMs = 0;
let lastReadQuotaWarningLoggedAtMs = 0;
let lastQuotaErrorMessage = '';

// Short negative cache (60s) so repeated 404 image requests don't hammer Firestore media_files
const MISSING_MEDIA_CACHE_TTL_MS = 60_000;
const missingMediaFileCache = new Map<string, number>();

// ============================================================================
// Diff-Only Content-Hash Cache & Durable Persistent Cloud-Sync Outbox
// ============================================================================
// Prevents redundant Firestore reads/writes when documents have not changed, and
// durably queues any mutation blocked by HTTP 429 quota cooldown or transient
// network outages so edits NEVER disappear on reload and auto-sync once Firestore
// accepts writes again.
const MAX_SYNCED_HASH_ENTRIES = 8000;
const lastSyncedDocHashMap = new Map<string, string>();

const VOLATILE_HASH_KEYS = new Set([
  '_updatedAt',
  'updatedAt',
  'createdAt',
  'lastSyncedAt',
  'ownerUid',
  'donorUid',
  'actorUid',
  '__v',
]);

function canonicalizeForHash(value: any): any {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForHash(item));
  }
  const sorted: Record<string, any> = {};
  const keys = Object.keys(value).sort();
  for (const k of keys) {
    if (VOLATILE_HASH_KEYS.has(k)) continue;
    const v = value[k];
    if (v === undefined) continue;
    sorted[k] = canonicalizeForHash(v);
  }
  return sorted;
}

export function computeNormalizedDocHash(data: Record<string, any>): string {
  const safe = stripSecretsDeep(data || {});
  const canonical = JSON.stringify(canonicalizeForHash(safe));
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

function docCacheKey(collectionName: string, docId: string): string {
  return `${collectionName}/${docId}`;
}

function rememberSyncedDocHash(collectionName: string, docId: string, hash: string): void {
  const key = docCacheKey(collectionName, docId);
  if (pendingCloudOutboxMap.has(key)) return;
  if (lastSyncedDocHashMap.size >= MAX_SYNCED_HASH_ENTRIES && !lastSyncedDocHashMap.has(key)) {
    const firstKey = lastSyncedDocHashMap.keys().next().value;
    if (firstKey !== undefined) lastSyncedDocHashMap.delete(firstKey);
  }
  lastSyncedDocHashMap.set(key, hash);
}

export interface PendingCloudSyncEntry {
  key: string;
  kind: 'upsert_doc' | 'upsert_tenant_item' | 'delete_doc' | 'media_upload';
  collectionName: string;
  docId: string;
  tenantId?: string;
  data?: Record<string, any>;
  mediaMeta?: CloudMediaMetadata;
  queuedAt: string;
  attempts: number;
  lastError?: string;
}

const OUTBOX_FILENAME = 'pending_firestore_sync_queue.json';
const MAX_OUTBOX_ENTRIES = 2500;
let pendingOutboxLoaded = false;
const pendingCloudOutboxMap = new Map<string, PendingCloudSyncEntry>();
let outboxFlushInFlight: Promise<number> | null = null;
let lastOutboxFlushAttemptMs = 0;

function getPrimaryOutboxPath(): string {
  return path.join(process.cwd(), 'data', OUTBOX_FILENAME);
}

function loadPendingOutboxIfNeeded(): void {
  if (pendingOutboxLoaded) return;
  pendingOutboxLoaded = true;
  const candidatePaths = [
    getPrimaryOutboxPath(),
    ...getPersistentMirrorDirs().map((dir) => path.join(dir, OUTBOX_FILENAME)),
  ];
  for (const p of candidatePaths) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, 'utf8');
      if (!raw.trim()) continue;
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
      for (const entry of list) {
        if (entry && typeof entry.key === 'string' && entry.kind && entry.collectionName && entry.docId) {
          pendingCloudOutboxMap.set(entry.key, entry);
        }
      }
      if (pendingCloudOutboxMap.size > 0) {
        break;
      }
    } catch {
      // Try next mirror candidate
    }
  }
}

function persistPendingOutboxToDisk(): void {
  try {
    const entries = Array.from(pendingCloudOutboxMap.values());
    const payload = JSON.stringify({ updatedAt: new Date().toISOString(), entries }, null, 2);
    const primaryPath = getPrimaryOutboxPath();
    const primaryDir = path.dirname(primaryPath);
    if (!fs.existsSync(primaryDir)) {
      fs.mkdirSync(primaryDir, { recursive: true });
    }
    const tmpPath = `${primaryPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, primaryPath);

    for (const mirrorDir of getPersistentMirrorDirs()) {
      try {
        if (!fs.existsSync(mirrorDir)) fs.mkdirSync(mirrorDir, { recursive: true });
        const mirrorPath = path.join(mirrorDir, OUTBOX_FILENAME);
        const mirrorTmp = `${mirrorPath}.tmp.${process.pid}`;
        fs.writeFileSync(mirrorTmp, payload, 'utf8');
        fs.renameSync(mirrorTmp, mirrorPath);
      } catch {
        // Non-fatal mirror write failure
      }
    }
  } catch (err) {
    console.warn('[FirebaseServerStorage] Failed to persist cloud sync outbox:', err);
  }
}

function enqueuePendingCloudSync(entry: Omit<PendingCloudSyncEntry, 'queuedAt' | 'attempts'>): void {
  loadPendingOutboxIfNeeded();
  const prev = pendingCloudOutboxMap.get(entry.key);
  if (!prev && pendingCloudOutboxMap.size >= MAX_OUTBOX_ENTRIES) {
    const oldestKey = pendingCloudOutboxMap.keys().next().value;
    if (oldestKey !== undefined) pendingCloudOutboxMap.delete(oldestKey);
  }
  const safeData = entry.data ? stripSecretsDeep(entry.data) : undefined;
  pendingCloudOutboxMap.set(entry.key, {
    ...entry,
    data: safeData,
    queuedAt: new Date().toISOString(),
    attempts: (prev?.attempts || 0) + 1,
    lastError: lastQuotaErrorMessage || entry.lastError || 'queued_for_cloud_sync',
  });
  lastSyncedDocHashMap.delete(entry.key);
  persistPendingOutboxToDisk();
}

function clearPendingCloudSync(key: string): void {
  loadPendingOutboxIfNeeded();
  if (pendingCloudOutboxMap.delete(key)) {
    persistPendingOutboxToDisk();
  }
}

export function getPendingCloudSyncCount(): number {
  loadPendingOutboxIfNeeded();
  return pendingCloudOutboxMap.size;
}

export function hasPendingCloudSyncForDoc(collectionName: string, docId: string): boolean {
  loadPendingOutboxIfNeeded();
  return pendingCloudOutboxMap.has(docCacheKey(collectionName, docId));
}

export function hasPendingCloudSyncForCollection(collectionName: string, tenantId?: string): boolean {
  loadPendingOutboxIfNeeded();
  if (pendingCloudOutboxMap.size === 0) return false;
  const cleanTenant = tenantId ? sanitizeTenantId(tenantId) : undefined;
  for (const entry of pendingCloudOutboxMap.values()) {
    if (entry.collectionName !== collectionName) continue;
    if (!cleanTenant) return true;
    if (entry.tenantId === cleanTenant || entry.docId.startsWith(`${cleanTenant}_`) || entry.docId === cleanTenant) {
      return true;
    }
  }
  return false;
}

export function getPendingCloudSyncIdsForCollection(collectionName: string, tenantId?: string): string[] {
  loadPendingOutboxIfNeeded();
  if (pendingCloudOutboxMap.size === 0) return [];
  const cleanTenant = tenantId ? sanitizeTenantId(tenantId) : undefined;
  const prefix = cleanTenant ? `${cleanTenant}_` : '';
  const ids = new Set<string>();
  for (const entry of pendingCloudOutboxMap.values()) {
    if (entry.collectionName !== collectionName) continue;
    if (cleanTenant) {
      const matchesTenant =
        entry.tenantId === cleanTenant ||
        entry.docId.startsWith(prefix) ||
        entry.docId === cleanTenant;
      if (!matchesTenant) continue;
    }
    const rawId =
      (entry.data && typeof entry.data.id === 'string' && entry.data.id.trim()) ||
      (prefix && entry.docId.startsWith(prefix) ? entry.docId.slice(prefix.length) : entry.docId);
    if (rawId) ids.add(rawId);
  }
  return Array.from(ids);
}

function scheduleBackgroundOutboxFlushIfReady(): void {
  loadPendingOutboxIfNeeded();
  if (pendingCloudOutboxMap.size === 0) return;
  if (outboxFlushInFlight) return;
  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) return;
  const now = Date.now();
  if (now - lastOutboxFlushAttemptMs < 60_000) return;
  lastOutboxFlushAttemptMs = now;
  void flushPendingCloudSyncOutbox(15).catch(() => {});
}

export function isFirestoreWriteQuotaCoolingDown(): boolean {
  return Date.now() < firestoreWriteQuotaExhaustedUntilMs;
}

export function isFirestoreReadQuotaCoolingDown(): boolean {
  return Date.now() < firestoreReadQuotaExhaustedUntilMs;
}

export function getFirestoreQuotaDiagnostics(): {
  projectId: string;
  databaseId: string;
  readQuotaCoolingDown: boolean;
  writeQuotaCoolingDown: boolean;
  readCooldownRemainingSec: number;
  writeCooldownRemainingSec: number;
  pendingOutboxCount: number;
  lastQuotaError: string;
  upgradeDatabaseUrl: string;
} {
  const now = Date.now();
  return {
    projectId: PROJECT_ID,
    databaseId: DATABASE_ID,
    readQuotaCoolingDown: now < firestoreReadQuotaExhaustedUntilMs,
    writeQuotaCoolingDown: now < firestoreWriteQuotaExhaustedUntilMs,
    readCooldownRemainingSec: Math.max(0, Math.ceil((firestoreReadQuotaExhaustedUntilMs - now) / 1000)),
    writeCooldownRemainingSec: Math.max(0, Math.ceil((firestoreWriteQuotaExhaustedUntilMs - now) / 1000)),
    pendingOutboxCount: getPendingCloudSyncCount(),
    lastQuotaError: lastQuotaErrorMessage,
    upgradeDatabaseUrl: `https://console.firebase.google.com/project/${encodeURIComponent(
      PROJECT_ID
    )}/firestore/databases/${encodeURIComponent(DATABASE_ID)}/data?openUpgradeDialog=true`,
  };
}

function markFirestoreReadQuotaExhausted(statusCode: number, summary: { status?: string; message: string }): void {
  const now = Date.now();
  firestoreReadQuotaExhaustedUntilMs = now + FIRESTORE_QUOTA_COOLDOWN_MS;
  lastQuotaErrorMessage = summary.message || `HTTP ${statusCode} RESOURCE_EXHAUSTED`;
  if (now - lastReadQuotaWarningLoggedAtMs > FIRESTORE_QUOTA_COOLDOWN_MS) {
    lastReadQuotaWarningLoggedAtMs = now;
    console.warn(
      `[FirebaseServerStorage] Firestore daily read quota reached (HTTP ${statusCode} ${summary.status || 'RESOURCE_EXHAUSTED'}); pausing cloud reads for 5m while local cache serves traffic. Details: ${summary.message}`
    );
  }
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

/**
 * Marks the current HTTP request's AsyncLocalStorage context as RBAC-authorized
 * to perform tenant-scoped Cloud Firestore reads/writes for `tenantId`.
 * MUST ONLY be called AFTER server-side authentication & RBAC verification succeeds.
 */
export function authorizeTenantCloudContextForCurrentRequest(tenantId: string): void {
  const store = firebaseAuthAls.getStore();
  const cleanTenant = String(tenantId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (store && cleanTenant && cleanTenant !== 'portal' && cleanTenant !== '*') {
    store.authorizedTenantId = cleanTenant.slice(0, 128);
  }
}

/**
 * Marks the current HTTP request's AsyncLocalStorage context as RBAC-authorized
 * to perform platform-wide Super Admin Cloud Firestore reads/writes using the
 * encrypted Super Admin Firebase Auth vault binding when no live Firebase ID token
 * is attached to the request (e.g., password-only login or server-side sync).
 * MUST ONLY be called AFTER server-side authentication & RBAC verification succeeds.
 */
export function authorizeSuperAdminCloudContextForCurrentRequest(): void {
  const store = firebaseAuthAls.getStore();
  if (store) {
    store.authorizedSuperAdmin = true;
  }
}

export function hasTenantCloudWriteCapability(tenantId?: string): boolean {
  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
    return false;
  }
  const ctx = getActiveFirebaseAuthContext();
  if (ctx.verified && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin' && ctx.firebaseIdToken) {
    return true;
  }
  if (ctx.authorizedSuperAdmin && Boolean(getSuperAdminVaultBinding()?.encryptedRefreshToken)) {
    return true;
  }
  const cleanTenant = sanitizeTenantId(tenantId || ctx.authorizedTenantId);
  if (ctx.verified && ctx.firebaseIdToken && ctx.uid && (ctx.emailVerified || ctx.authorizedTenantId === cleanTenant)) {
    return true;
  }
  if (ctx.authorizedTenantId !== cleanTenant) {
    return false;
  }
  const vaultEntry = getTenantVaultCredential(cleanTenant);
  return Boolean(vaultEntry?.encryptedRefreshToken && vaultEntry?.firebaseAuthUid);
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

const TENANT_SCOPED_COLLECTIONS = new Set([
  'tenants',
  'settings',
  'activities',
  'campaigns',
  'campaign_contributions',
  'polls',
  'operations',
  'contributions',
  'members',
  'board_members',
  'sub_admins',
  'audit_logs',
  'ui_elements',
  'tenant_payments',
  'setup_service_requests',
  'ad_campaign_requests',
  'media_files',
  'storage_chunks',
]);

async function resolveEffectiveFirestoreAuth(params: {
  collectionName: string;
  tenantId?: string;
  overrideAuth?: FirestoreOverrideAuth;
  allowSignedInMedia?: boolean;
  forceRefreshTenantToken?: boolean;
}): Promise<{
  idToken: string;
  uid: string;
  isTenantOverride: boolean;
  isSuperAdminOverride?: boolean;
  tenantId?: string;
} | null> {
  const { collectionName, overrideAuth, allowSignedInMedia = false, forceRefreshTenantToken = false } = params;
  const ctx = getActiveFirebaseAuthContext();

  // Platform-admin-only collections NEVER fall back to tenant vault credentials
  if (PLATFORM_ADMIN_ONLY_COLLECTIONS.has(collectionName)) {
    if (
      ctx.firebaseIdToken &&
      ctx.uid &&
      ctx.emailVerified &&
      ctx.verifiedAdminRole === 'master_super_admin'
    ) {
      return { idToken: ctx.firebaseIdToken, uid: ctx.uid, isTenantOverride: false };
    }
    if (overrideAuth?.idToken && overrideAuth?.uid && overrideAuth.isSuperAdminOverride) {
      return {
        idToken: overrideAuth.idToken,
        uid: overrideAuth.uid,
        isTenantOverride: false,
        isSuperAdminOverride: true,
      };
    }
    if (ctx.authorizedSuperAdmin) {
      const saAuth = await getSuperAdminFirebaseOverrideAuth(forceRefreshTenantToken).catch(() => undefined);
      if (saAuth?.idToken && saAuth?.uid) {
        return {
          idToken: saAuth.idToken,
          uid: saAuth.uid,
          isTenantOverride: false,
          isSuperAdminOverride: true,
        };
      }
    }
    return null;
  }

  // 1. Explicit override token (e.g. password rotation using previousUid token or explicit Super Admin override)
  if (overrideAuth?.idToken && overrideAuth?.uid) {
    return {
      idToken: overrideAuth.idToken,
      uid: overrideAuth.uid,
      isTenantOverride: Boolean(overrideAuth.allowUnverifiedTenantOwner),
      isSuperAdminOverride: Boolean(overrideAuth.isSuperAdminOverride),
      tenantId: params.tenantId ? sanitizeTenantId(params.tenantId) : ctx.authorizedTenantId,
    };
  }

  // 2. Verified Bootstrap / Super Admin Google or Email/Password token always has full access
  if (
    ctx.firebaseIdToken &&
    ctx.uid &&
    ctx.emailVerified &&
    ctx.verifiedAdminRole === 'master_super_admin'
  ) {
    return { idToken: ctx.firebaseIdToken, uid: ctx.uid, isTenantOverride: false };
  }

  // 2b. RBAC-authorized Super Admin using encrypted Firebase Auth vault binding
  if (ctx.authorizedSuperAdmin) {
    const saAuth = await getSuperAdminFirebaseOverrideAuth(forceRefreshTenantToken).catch(() => undefined);
    if (saAuth?.idToken && saAuth?.uid) {
      return {
        idToken: saAuth.idToken,
        uid: saAuth.uid,
        isTenantOverride: false,
        isSuperAdminOverride: true,
        tenantId: params.tenantId ? sanitizeTenantId(params.tenantId) : ctx.authorizedTenantId,
      };
    }
  }

  // 3. Tenant-scoped collections: resolve bound association Firebase Auth token for the RBAC-authorized tenant
  if (TENANT_SCOPED_COLLECTIONS.has(collectionName)) {
    const candidateTenant = params.tenantId
      ? sanitizeTenantId(params.tenantId)
      : ctx.authorizedTenantId
      ? sanitizeTenantId(ctx.authorizedTenantId)
      : '';
    // Prevent cross-tenant escalation when an authorizedTenantId is pinned on the request
    const tenantAllowed =
      Boolean(candidateTenant) &&
      (!ctx.authorizedTenantId || ctx.authorizedTenantId === candidateTenant);
    if (tenantAllowed) {
      const vaultOverride = await getTenantFirebaseOverrideAuth(
        candidateTenant,
        forceRefreshTenantToken
      ).catch(() => undefined);
      if (vaultOverride?.idToken && vaultOverride?.uid) {
        return {
          idToken: vaultOverride.idToken,
          uid: vaultOverride.uid,
          isTenantOverride: true,
          tenantId: candidateTenant,
        };
      }
    }
  }

  // 4. Fallback to verified Firebase user on request (verified tenant_admin in /users, bound tenant owner token, or signed-in media)
  if (ctx.verified && ctx.firebaseIdToken && ctx.uid) {
    if (ctx.emailVerified || allowSignedInMedia) {
      return { idToken: ctx.firebaseIdToken, uid: ctx.uid, isTenantOverride: false };
    }
    if (TENANT_SCOPED_COLLECTIONS.has(collectionName)) {
      const candidateTenant = params.tenantId
        ? sanitizeTenantId(params.tenantId)
        : ctx.authorizedTenantId
        ? sanitizeTenantId(ctx.authorizedTenantId)
        : '';
      if (candidateTenant && ctx.authorizedTenantId === candidateTenant) {
        return {
          idToken: ctx.firebaseIdToken,
          uid: ctx.uid,
          isTenantOverride: true,
          tenantId: candidateTenant,
        };
      }
    }
  }

  return null;
}

async function fetchRawFirestoreDoc(
  collectionName: string,
  docId: string,
  overrideAuth?: FirestoreOverrideAuth,
  tenantIdHint?: string
): Promise<{ exists: boolean; raw?: any; data?: Record<string, any>; quotaExhausted?: boolean; forbidden?: boolean }> {
  if (!PROJECT_ID || !docId) return { exists: false };
  if (isFirestoreReadQuotaCoolingDown()) {
    return { exists: false, quotaExhausted: true };
  }
  const url = `${FIRESTORE_DOC_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  const buildHeadersWithToken = (token?: string): Record<string, string> => {
    const h: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  };
  try {
    const ctx = getActiveFirebaseAuthContext();
    const initialToken = overrideAuth?.idToken || ctx.firebaseIdToken;
    const res = await fetch(url, {
      method: 'GET',
      headers: buildHeadersWithToken(initialToken),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 429) {
      const errText = await res.text().catch(() => '');
      markFirestoreReadQuotaExhausted(res.status, summarizeFirestoreRestError(errText));
      return { exists: false, quotaExhausted: true };
    }
    if (res.status === 404) {
      firestoreReadQuotaExhaustedUntilMs = 0;
      return { exists: false };
    }
    if (res.ok) {
      firestoreReadQuotaExhaustedUntilMs = 0;
      const raw = await res.json();
      return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
    }

    if (res.status === 401 || res.status === 403) {
      // Retry with Super Admin vault binding if this request is RBAC-authorized as Super Admin
      // or explicitly reading with a Super Admin override token (e.g., server-side vault recovery)
      if (ctx.authorizedSuperAdmin || overrideAuth?.isSuperAdminOverride) {
        const forceRefresh = Boolean(res.status === 401 && overrideAuth?.isSuperAdminOverride);
        if (forceRefresh) {
          invalidateSuperAdminFirebaseTokenCache();
        }
        const saAuth = await getSuperAdminFirebaseOverrideAuth(forceRefresh).catch(() => undefined);
        if (saAuth?.idToken && saAuth.idToken !== initialToken) {
          const saRes = await fetch(url, {
            method: 'GET',
            headers: buildHeadersWithToken(saAuth.idToken),
            signal: AbortSignal.timeout(10000),
          });
          if (saRes.status === 429) {
            const errText = await saRes.text().catch(() => '');
            markFirestoreReadQuotaExhausted(saRes.status, summarizeFirestoreRestError(errText));
            return { exists: false, quotaExhausted: true };
          }
          if (saRes.status === 404) return { exists: false };
          if (saRes.ok) {
            firestoreReadQuotaExhaustedUntilMs = 0;
            const raw = await saRes.json();
            return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
          }
        }
      }

      // Retry with bound tenant override auth for private tenant docs (ui_elements, members, private media)
      const effectiveTenant = tenantIdHint || ctx.authorizedTenantId;
      if (effectiveTenant && TENANT_SCOPED_COLLECTIONS.has(collectionName)) {
        const tenantAuth = await getTenantFirebaseOverrideAuth(effectiveTenant).catch(() => undefined);
        if (tenantAuth?.idToken && tenantAuth.idToken !== initialToken) {
          const tenantRes = await fetch(url, {
            method: 'GET',
            headers: buildHeadersWithToken(tenantAuth.idToken),
            signal: AbortSignal.timeout(10000),
          });
          if (tenantRes.status === 429) {
            const errText = await tenantRes.text().catch(() => '');
            markFirestoreReadQuotaExhausted(tenantRes.status, summarizeFirestoreRestError(errText));
            return { exists: false, quotaExhausted: true };
          }
          if (tenantRes.status === 404) return { exists: false };
          if (tenantRes.ok) {
            firestoreReadQuotaExhaustedUntilMs = 0;
            const raw = await tenantRes.json();
            return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
          }
        }
      }

      // If an invalid/unrelated user token failed on a public read, retry without Authorization header
      if (initialToken) {
        const pubRes = await fetch(url, {
          method: 'GET',
          headers: buildRestHeaders(false),
          signal: AbortSignal.timeout(10000),
        });
        if (pubRes.status === 429) {
          const errText = await pubRes.text().catch(() => '');
          markFirestoreReadQuotaExhausted(pubRes.status, summarizeFirestoreRestError(errText));
          return { exists: false, quotaExhausted: true };
        }
        if (pubRes.status === 404) {
          return { exists: false };
        }
        if (pubRes.ok) {
          firestoreReadQuotaExhaustedUntilMs = 0;
          const raw = await pubRes.json();
          return { exists: true, raw, data: fromFirestoreDocument(raw) || undefined };
        }
      }
      return { exists: false, forbidden: true };
    }
    return { exists: false };
  } catch {
    return { exists: false };
  }
}

export interface FirestoreOverrideAuth {
  idToken: string;
  uid: string;
  allowUnverifiedTenantOwner?: boolean;
  isSuperAdminOverride?: boolean;
}

function toFirestoreOverrideAuth(resolvedAuth: {
  idToken: string;
  uid: string;
  isTenantOverride: boolean;
  isSuperAdminOverride?: boolean;
}): FirestoreOverrideAuth | undefined {
  if (resolvedAuth.isSuperAdminOverride) {
    return {
      idToken: resolvedAuth.idToken,
      uid: resolvedAuth.uid,
      isSuperAdminOverride: true,
    };
  }
  if (resolvedAuth.isTenantOverride) {
    return {
      idToken: resolvedAuth.idToken,
      uid: resolvedAuth.uid,
      allowUnverifiedTenantOwner: true,
    };
  }
  return undefined;
}

async function commitFirestoreWrites(
  writes: any[],
  allowSignedInMedia = false,
  overrideAuth?: FirestoreOverrideAuth,
  retryTenantId?: string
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
    (Boolean(overrideAuth?.isSuperAdminOverride) ||
      Boolean(overrideAuth?.allowUnverifiedTenantOwner) ||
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
      // If cached Super Admin ID token expired (HTTP 401), force-refresh once and retry
      if (res.status === 401 && overrideAuth?.isSuperAdminOverride) {
        invalidateSuperAdminFirebaseTokenCache();
        const freshSa = await getSuperAdminFirebaseOverrideAuth(true).catch(() => undefined);
        if (freshSa?.idToken && freshSa.idToken !== effectiveToken) {
          const retryRes = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: `Bearer ${freshSa.idToken}`,
            },
            body: JSON.stringify({ writes }),
            signal: AbortSignal.timeout(30000),
          });
          if (retryRes.ok) {
            firestoreWriteQuotaExhaustedUntilMs = 0;
            return true;
          }
        }
      }
      // If cached tenant ID token expired (HTTP 401), force-refresh once and retry
      if (res.status === 401 && retryTenantId && overrideAuth?.allowUnverifiedTenantOwner) {
        invalidateTenantFirebaseTokenCache(retryTenantId);
        const freshAuth = await getTenantFirebaseOverrideAuth(retryTenantId, true).catch(() => undefined);
        if (freshAuth?.idToken && freshAuth.idToken !== effectiveToken) {
          const retryRes = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: `Bearer ${freshAuth.idToken}`,
            },
            body: JSON.stringify({ writes }),
            signal: AbortSignal.timeout(30000),
          });
          if (retryRes.ok) {
            firestoreWriteQuotaExhaustedUntilMs = 0;
            return true;
          }
        }
      }
      const errText = await res.text().catch(() => '');
      const summary = summarizeFirestoreRestError(errText);
      const now = Date.now();
      if (res.status === 429 || summary.isQuotaExceeded) {
        firestoreWriteQuotaExhaustedUntilMs = now + FIRESTORE_QUOTA_COOLDOWN_MS;
        lastQuotaErrorMessage = summary.message || `HTTP ${res.status} RESOURCE_EXHAUSTED`;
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
  meta: CloudMediaMetadata,
  explicitOverrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  try {
    if (!buffer || buffer.length === 0 || buffer.length > MAX_CLOUD_FILE_BYTES) {
      return false;
    }
    const ctx = getActiveFirebaseAuthContext();
    const tenantId = sanitizeTenantId(meta.tenantId || ctx.authorizedTenantId);
    const fileId = sanitizeFileId(meta.filename);
    if (!fileId) return false;
    const mediaOutboxKey = `media:${fileId}`;

    if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
      enqueuePendingCloudSync({
        key: mediaOutboxKey,
        kind: 'media_upload',
        collectionName: 'media_files',
        docId: fileId,
        tenantId,
        mediaMeta: { ...meta, tenantId, filename: fileId },
      });
      return false;
    }

    let mediaOverride: FirestoreOverrideAuth | undefined;
    let effectiveUid = '';
    if (explicitOverrideAuth?.idToken && explicitOverrideAuth?.uid) {
      mediaOverride = explicitOverrideAuth;
      effectiveUid = explicitOverrideAuth.uid;
    } else {
      const resolvedAuth = await resolveEffectiveFirestoreAuth({
        collectionName: 'media_files',
        tenantId,
        allowSignedInMedia: true,
      });
      if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
        // No Firebase Auth token or bound tenant vault credential available on this request
        return false;
      }
      mediaOverride = {
        idToken: resolvedAuth.idToken,
        uid: resolvedAuth.uid,
        allowUnverifiedTenantOwner: true,
        isSuperAdminOverride: resolvedAuth.isSuperAdminOverride,
      };
      effectiveUid = resolvedAuth.uid;
    }

    const category = normalizeServerMediaCategory(meta.category, fileId);
    const isPublic = isPublicMediaCategory(category, fileId);
    const totalChunks = Math.max(1, Math.ceil(buffer.length / CLOUD_CHUNK_RAW_BYTES));
    if (totalChunks > MAX_CLOUD_CHUNKS) {
      return false;
    }

    // Deduplicate: skip re-writing identical media chunks already stored in Firestore
    const existingMetaCheck = await fetchRawFirestoreDoc('media_files', fileId, mediaOverride, tenantId);
    if (existingMetaCheck.quotaExhausted) {
      enqueuePendingCloudSync({
        key: mediaOutboxKey,
        kind: 'media_upload',
        collectionName: 'media_files',
        docId: fileId,
        tenantId,
        mediaMeta: { ...meta, tenantId, filename: fileId },
      });
      return false;
    }
    if (
      existingMetaCheck.exists &&
      existingMetaCheck.data &&
      Number(existingMetaCheck.data.size) === buffer.length &&
      Number(existingMetaCheck.data.totalChunks) === totalChunks
    ) {
      missingMediaFileCache.delete(fileId);
      clearPendingCloudSync(mediaOutboxKey);
      return true;
    }

    // Write chunks in batches of 4 (~2.7 MB per HTTP commit)
    // For brand-new files (!existingMetaCheck.exists), skip per-chunk pre-reads to save N read units.
    const CHUNKS_PER_BATCH = 4;
    for (let batchStart = 0; batchStart < totalChunks; batchStart += CHUNKS_PER_BATCH) {
      const writes: any[] = [];
      const batchEnd = Math.min(totalChunks, batchStart + CHUNKS_PER_BATCH);

      for (let i = batchStart; i < batchEnd; i++) {
        const start = i * CLOUD_CHUNK_RAW_BYTES;
        const end = Math.min(start + CLOUD_CHUNK_RAW_BYTES, buffer.length);
        const chunkDataB64 = buffer.subarray(start, end).toString('base64');
        const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);

        const existingChunk = existingMetaCheck.exists
          ? await fetchRawFirestoreDoc('storage_chunks', chunkId, mediaOverride, tenantId)
          : { exists: false, raw: undefined, data: undefined };
        writes.push(
          buildUpsertWrite({
            collectionName: 'storage_chunks',
            docId: chunkId,
            existingRaw: existingChunk.raw,
            fieldsObj: {
              id: chunkId,
              fileId,
              tenantId,
              uploadedByUid: existingChunk.data?.uploadedByUid || effectiveUid,
              isPublic,
              chunkIndex: i,
              totalChunks,
              data: chunkDataB64,
            },
          })
        );
      }

      const batchOk = await commitFirestoreWrites(writes, true, mediaOverride, tenantId);
      if (!batchOk) {
        enqueuePendingCloudSync({
          key: mediaOutboxKey,
          kind: 'media_upload',
          collectionName: 'media_files',
          docId: fileId,
          tenantId,
          mediaMeta: { ...meta, tenantId, filename: fileId },
        });
        return false;
      }
    }

    // Commit the authoritative media_files metadata document (reusing existingMetaCheck to avoid a duplicate read)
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
      uploadedBy: String(meta.uploadedBy || ctx.email || `tenant_admin_${tenantId}`).slice(0, 254),
      uploadedByUid: existingMetaCheck.data?.uploadedByUid || effectiveUid,
    };
    if (meta.recordId) mediaPayload.recordId = String(meta.recordId).slice(0, 160);
    if (meta.thumbnailUrl) mediaPayload.thumbnailUrl = String(meta.thumbnailUrl).slice(0, 2048);
    if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration >= 0) {
      mediaPayload.duration = Math.min(86400, meta.duration);
    }
    if (meta.resolution) mediaPayload.resolution = String(meta.resolution).slice(0, 64);

    const metaWrite = buildUpsertWrite({
      collectionName: 'media_files',
      docId: fileId,
      existingRaw: existingMetaCheck.raw,
      fieldsObj: mediaPayload,
    });

    const metaOk = await commitFirestoreWrites([metaWrite], true, mediaOverride, tenantId);
    if (metaOk) {
      missingMediaFileCache.delete(fileId);
      clearPendingCloudSync(mediaOutboxKey);
      console.log(`[FirebaseServerStorage] Persisted ${fileId} (${buffer.length} bytes, ${totalChunks} chunks, public=${isPublic}) to Cloud Firestore.`);
    } else {
      enqueuePendingCloudSync({
        key: mediaOutboxKey,
        kind: 'media_upload',
        collectionName: 'media_files',
        docId: fileId,
        tenantId,
        mediaMeta: { ...meta, tenantId, filename: fileId },
      });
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
 * Ensures an already-uploaded local `/api/images/<filename>` asset (e.g. association license
 * uploaded before account creation, or payment receipt uploaded prior to submission) is
 * permanently persisted in Cloud Firestore (`media_files` + `storage_chunks`).
 * Deduplicates safely against existing Firestore records.
 */
export async function ensureLocalImagePersistedToCloudFirestore(
  imageUrlOrFilename: string | undefined | null,
  options: {
    tenantId: string;
    category: string;
    originalName?: string;
    mimeType?: string;
    uploadedBy?: string;
    overrideAuth?: FirestoreOverrideAuth;
  }
): Promise<boolean> {
  try {
    const raw = String(imageUrlOrFilename || '').trim();
    if (!raw || raw.startsWith('data:') || /^https?:\/\//i.test(raw)) {
      return false;
    }
    let cleanName = raw.replace(/^\/api\/images\//, '').split('?')[0].trim();
    try {
      cleanName = decodeURIComponent(cleanName);
    } catch {}
    const safeFilename = path.basename(cleanName);
    if (!safeFilename || safeFilename.includes('..')) return false;

    const primaryPath = resolveContainedPath(IMAGES_DIR, safeFilename);
    let buffer: Buffer | null = null;
    if (primaryPath && fs.existsSync(primaryPath)) {
      const stat = fs.statSync(primaryPath);
      if (stat.isFile() && stat.size > 0) {
        buffer = fs.readFileSync(primaryPath);
      }
    }
    if (!buffer) {
      for (const baseDir of getPersistentMirrorDirs()) {
        for (const mirrorPath of [
          path.join(baseDir, 'vault_media', 'images', safeFilename),
          path.join(baseDir, 'images', safeFilename),
        ]) {
          try {
            if (fs.existsSync(mirrorPath)) {
              const candidate = fs.readFileSync(mirrorPath);
              if (candidate.length > 0) {
                buffer = candidate;
                if (primaryPath) {
                  try {
                    writeBufferAtomically(primaryPath, candidate);
                  } catch {}
                }
                break;
              }
            }
          } catch {}
        }
        if (buffer) break;
      }
    }
    if (!buffer || buffer.length === 0) {
      return false;
    }

    const ext = path.extname(safeFilename).toLowerCase();
    const inferredMime =
      options.mimeType && options.mimeType.trim()
        ? options.mimeType.trim()
        : ext === '.webp'
        ? 'image/webp'
        : ext === '.png'
        ? 'image/png'
        : ext === '.gif'
        ? 'image/gif'
        : ext === '.pdf'
        ? 'application/pdf'
        : ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : 'application/octet-stream';

    const cleanTenantId = sanitizeTenantId(options.tenantId);
    const cleanCategory = normalizeServerMediaCategory(options.category, safeFilename);
    return await persistFileToCloudFirestore(
      buffer,
      {
        filename: safeFilename,
        originalName: options.originalName || safeFilename,
        mimeType: inferredMime,
        size: buffer.length,
        tenantId: cleanTenantId,
        category: cleanCategory,
        url: `/api/images/${safeFilename}`,
        uploadedBy: options.uploadedBy,
        storagePath: `tenants/${cleanTenantId}/${cleanCategory}/${safeFilename}`,
      },
      options.overrideAuth
    );
  } catch (err) {
    console.warn('[FirebaseServerStorage] ensureLocalImagePersistedToCloudFirestore error:', err);
    return false;
  }
}

/**
 * Restores a media file from local disk, persistent mirrors, or permanently from Cloud Firestore
 * (`media_files` + `storage_chunks`). Automatically re-caches restored files to local disk
 * so all subsequent reads are served instantaneously.
 */
export async function restoreFileFromCloudFirestore(
  filename: string,
  targetDir = IMAGES_DIR,
  options?: {
    tenantIdHint?: string;
    overrideAuth?: FirestoreOverrideAuth;
  }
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
    if (isFirestoreReadQuotaCoolingDown()) return null;

    const cachedMissUntil = missingMediaFileCache.get(fileId) || 0;
    if (cachedMissUntil > Date.now()) {
      return null;
    }

    const metaLookup = await fetchRawFirestoreDoc(
      'media_files',
      fileId,
      options?.overrideAuth,
      options?.tenantIdHint
    );
    if (!metaLookup.exists || !metaLookup.data) {
      // Never poison the negative cache on 401/403 (private file accessed without auth) or quota cooldown
      if (!metaLookup.quotaExhausted && !metaLookup.forbidden) {
        missingMediaFileCache.set(fileId, Date.now() + MISSING_MEDIA_CACHE_TTL_MS);
        if (missingMediaFileCache.size > 500) {
          const oldestKey = missingMediaFileCache.keys().next().value;
          if (oldestKey) missingMediaFileCache.delete(oldestKey);
        }
      }
      return null;
    }

    const meta = metaLookup.data;
    const totalChunks = Number(meta.totalChunks || 0);
    const effectiveChunkTenant =
      options?.tenantIdHint || (typeof meta.tenantId === 'string' && meta.tenantId.trim() ? meta.tenantId.trim() : undefined);

    if (totalChunks > 0 && totalChunks <= MAX_CLOUD_CHUNKS) {
      const chunkBuffers: Buffer[] = [];
      for (let i = 0; i < totalChunks; i++) {
        const chunkId = `${fileId}_chunk_${i}`.slice(0, 160);
        const chunkRes = await fetchRawFirestoreDoc(
          'storage_chunks',
          chunkId,
          options?.overrideAuth,
          effectiveChunkTenant
        );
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

    if (isFirestoreWriteQuotaCoolingDown()) {
      return { cloudDeleted: false, mirrorDeleted };
    }
    const ctx = getActiveFirebaseAuthContext();
    const resolvedAuth = await resolveEffectiveFirestoreAuth({
      collectionName: 'media_files',
      tenantId: ctx.authorizedTenantId,
      allowSignedInMedia: true,
    });
    if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
      return { cloudDeleted: false, mirrorDeleted };
    }
    const delOverride: FirestoreOverrideAuth = {
      idToken: resolvedAuth.idToken,
      uid: resolvedAuth.uid,
      allowUnverifiedTenantOwner: true,
    };

    const metaLookup = await fetchRawFirestoreDoc('media_files', fileId, delOverride, resolvedAuth.tenantId);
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
      const ok = await commitFirestoreWrites(batch, true, delOverride, resolvedAuth.tenantId);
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
    '_campaigns_bundle',
    '_sections',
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
  docId: string,
  tenantIdHint?: string,
  overrideAuth?: FirestoreOverrideAuth
): Promise<T | null> {
  const res = await fetchRawFirestoreDoc(collectionName, docId, overrideAuth, tenantIdHint);
  if (res.exists && res.data) {
    rememberSyncedDocHash(collectionName, docId, computeNormalizedDocHash(res.data));
    scheduleBackgroundOutboxFlushIfReady();
    return res.data as T;
  }
  return null;
}

export async function saveDocToFirebaseServer(
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  overrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  loadPendingOutboxIfNeeded();
  const inferredTenantId =
    typeof data?.tenantId === 'string' && data.tenantId.trim()
      ? sanitizeTenantId(data.tenantId)
      : collectionName === 'tenants' || collectionName === 'ui_elements'
      ? sanitizeTenantId(docId)
      : collectionName === 'settings' && docId.startsWith('tenant_')
      ? deriveTenantIdFromSettingsDocId(docId)
      : undefined;

  const key = docCacheKey(collectionName, docId);
  const preHashPayload: Record<string, any> = {
    ...stripSecretsDeep(data),
    ...(collectionName !== 'admins' && collectionName !== 'users' ? { id: data.id || docId } : {}),
  };
  if (collectionName === 'tenants') {
    delete preHashPayload.totalBalance;
    delete preHashPayload.currentBalance;
    delete preHashPayload.operationalBalance;
    delete preHashPayload.balanceAfter;
    if (preHashPayload.stats && typeof preHashPayload.stats === 'object') {
      const safeStats = { ...preHashPayload.stats };
      delete safeStats.totalBalance;
      preHashPayload.stats = safeStats;
    }
  }
  if (collectionName === 'settings' && !preHashPayload.tenantId) {
    preHashPayload.tenantId = deriveTenantIdFromSettingsDocId(docId);
  }
  if (collectionName === 'ui_elements' && !preHashPayload.tenantId) {
    preHashPayload.tenantId = sanitizeTenantId(docId);
  }
  const incomingHash = computeNormalizedDocHash(preHashPayload);

  // Skip completely if this exact document payload was already synced to Firestore
  if (!pendingCloudOutboxMap.has(key) && lastSyncedDocHashMap.get(key) === incomingHash) {
    return true;
  }

  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_doc',
      collectionName,
      docId,
      tenantId: inferredTenantId,
      data: preHashPayload,
    });
    return false;
  }

  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName,
    tenantId: inferredTenantId,
    overrideAuth,
  });

  if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_doc',
      collectionName,
      docId,
      tenantId: inferredTenantId,
      data: preHashPayload,
      lastError: 'missing_firebase_auth_token',
    });
    return false;
  }

  const activeOverride = toFirestoreOverrideAuth(resolvedAuth);
  const effectiveUid = resolvedAuth.uid;

  const existing = await fetchRawFirestoreDoc(collectionName, docId, activeOverride, inferredTenantId);
  if (existing.quotaExhausted) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_doc',
      collectionName,
      docId,
      tenantId: inferredTenantId,
      data: preHashPayload,
    });
    return false;
  }
  let payload: Record<string, any> = {
    ...stripSecretsDeep(data),
    ...(collectionName !== 'admins' && collectionName !== 'users' ? { id: data.id || docId } : {}),
  };

  // When updating an existing tenant document via the tenant owner's own Firebase Auth UID token,
  // preserve every non-allowlisted field from existing.data identically so Firestore's
  // affectedKeys().hasOnly(...) security gate passes cleanly without touching privileged fields.
  if (collectionName === 'tenants' && existing.exists && existing.data && activeOverride?.allowUnverifiedTenantOwner) {
    const TENANT_OWNER_ALLOWED_KEYS = new Set([
      'name', 'nameFr', 'nameEn', 'description', 'tagline', 'slogan',
      'logoUrl', 'coverUrl', 'bannerImageUrl',
      'address', 'city', 'country', 'phone', 'whatsapp', 'email', 'website',
      'facebook', 'instagram', 'youtube', 'twitter', 'linkedin',
      'primaryColor', 'secondaryColor',
      'rib', 'ribBank', 'iban', 'ibanBank', 'bankName', 'currency', 'defaultLanguage', 'isAutoLanguage',
      'isAutoCurrency', 'enablePublicDonations', 'associationDomains',
      'ownerName', 'ownerPhone', 'ownerUsername',
      'firebaseAuthEmail', 'firebaseAuthUid', 'firebaseAuthVersion',
      'credentialsUpdatedAt', 'hasCustomPassword', '_updatedAt',
    ]);
    const mergedSafe: Record<string, any> = { ...stripSecretsDeep(existing.data) };
    const incomingClean = stripSecretsDeep(data);
    for (const allowedKey of TENANT_OWNER_ALLOWED_KEYS) {
      if (incomingClean[allowedKey] !== undefined) {
        mergedSafe[allowedKey] = incomingClean[allowedKey];
      }
    }
    mergedSafe.id = existing.data.id || docId;
    payload = mergedSafe;
  } else if (collectionName === 'tenants' && !existing.exists && activeOverride?.uid && !payload.ownerUid) {
    payload.ownerUid = activeOverride.uid;
  }
  if (collectionName === 'tenants') {
    delete payload.totalBalance;
    delete payload.currentBalance;
    delete payload.operationalBalance;
    delete payload.balanceAfter;
    if (!activeOverride?.allowUnverifiedTenantOwner && payload.stats && typeof payload.stats === 'object') {
      const safeStats = { ...payload.stats };
      delete safeStats.totalBalance;
      payload.stats = safeStats;
    }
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
  if (collectionName === 'audit_logs' && !payload.actorUid) {
    payload.actorUid = existing.data?.actorUid || effectiveUid;
  }
  if (collectionName === 'platform_support_donations' && !payload.donorUid) {
    payload.donorUid = existing.data?.donorUid || effectiveUid;
  }

  const finalHash = computeNormalizedDocHash(payload);
  if (existing.exists && existing.data && computeNormalizedDocHash(existing.data) === finalHash) {
    clearPendingCloudSync(key);
    rememberSyncedDocHash(collectionName, docId, incomingHash);
    return true;
  }

  const write = buildUpsertWrite({
    collectionName,
    docId,
    fieldsObj: payload,
    existingRaw: existing.raw,
  });
  const ok = await commitFirestoreWrites([write], false, activeOverride, resolvedAuth.tenantId);
  if (ok) {
    clearPendingCloudSync(key);
    rememberSyncedDocHash(collectionName, docId, incomingHash);
    scheduleBackgroundOutboxFlushIfReady();
  } else {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_doc',
      collectionName,
      docId,
      tenantId: inferredTenantId,
      data: preHashPayload,
    });
  }
  return ok;
}

export async function listCollectionFromFirebaseServerDetailed<T = any>(
  collectionName: string
): Promise<{ ok: boolean; items: T[] }> {
  if (!PROJECT_ID) return { ok: false, items: [] };
  if (isFirestoreReadQuotaCoolingDown()) {
    return { ok: false, items: [] };
  }
  const results: T[] = [];
  let pageToken = '';
  let restListFailed = false;
  let restSucceeded = false;
  let hitQuotaLimit = false;

  const ctx = getActiveFirebaseAuthContext();
  let authHeaders = buildRestHeaders(true);
  if (!authHeaders.Authorization && ctx.authorizedSuperAdmin) {
    const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
    if (saAuth?.idToken) {
      authHeaders = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${saAuth.idToken}`,
      };
    }
  }

  try {
    for (let page = 0; page < 10; page++) {
      const url = `${FIRESTORE_DOC_BASE}/${encodeURIComponent(collectionName)}?pageSize=200${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const res = await fetch(url, {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 429) {
        const errText = await res.text().catch(() => '');
        markFirestoreReadQuotaExhausted(res.status, summarizeFirestoreRestError(errText));
        hitQuotaLimit = true;
        break;
      }
      if (!res.ok) {
        if (page === 0) restListFailed = true;
        break;
      }
      firestoreReadQuotaExhaustedUntilMs = 0;
      restSucceeded = true;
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
  // NEVER retry with :runQuery if GET already returned HTTP 429 quota exceeded.
  if (restListFailed && !hitQuotaLimit && !isFirestoreReadQuotaCoolingDown() && results.length === 0) {
    try {
      const queryUrl = `${FIRESTORE_DOC_BASE}:runQuery`;
      const qRes = await fetch(queryUrl, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: collectionName }],
            limit: 500,
          },
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (qRes.status === 429) {
        const errText = await qRes.text().catch(() => '');
        markFirestoreReadQuotaExhausted(qRes.status, summarizeFirestoreRestError(errText));
      } else if (qRes.ok) {
        firestoreReadQuotaExhaustedUntilMs = 0;
        restSucceeded = true;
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

  return { ok: restSucceeded, items: results };
}

export async function listCollectionFromFirebaseServer<T = any>(
  collectionName: string
): Promise<T[]> {
  const { items } = await listCollectionFromFirebaseServerDetailed<T>(collectionName);
  return items;
}

export async function deleteDocFromFirebaseServer(
  collectionName: string,
  docId: string,
  tenantId?: string,
  overrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  loadPendingOutboxIfNeeded();
  const key = docCacheKey(collectionName, docId);
  lastSyncedDocHashMap.delete(key);

  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
    enqueuePendingCloudSync({
      key,
      kind: 'delete_doc',
      collectionName,
      docId,
      tenantId: tenantId ? sanitizeTenantId(tenantId) : undefined,
    });
    return false;
  }
  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName,
    tenantId,
    overrideAuth,
  });
  if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
    enqueuePendingCloudSync({
      key,
      kind: 'delete_doc',
      collectionName,
      docId,
      tenantId: tenantId ? sanitizeTenantId(tenantId) : undefined,
      lastError: 'missing_firebase_auth_token',
    });
    return false;
  }
  const activeOverride = toFirestoreOverrideAuth(resolvedAuth);
  const existing = await fetchRawFirestoreDoc(collectionName, docId, activeOverride, resolvedAuth.tenantId);
  if (existing.quotaExhausted) {
    enqueuePendingCloudSync({
      key,
      kind: 'delete_doc',
      collectionName,
      docId,
      tenantId: tenantId ? sanitizeTenantId(tenantId) : undefined,
    });
    return false;
  }
  if (!existing.exists) {
    clearPendingCloudSync(key);
    return true;
  }
  const ok = await commitFirestoreWrites(
    [
      {
        delete: `${FIRESTORE_DB_ROOT}/${collectionName}/${docId}`,
      },
    ],
    false,
    activeOverride,
    resolvedAuth.tenantId
  );
  if (ok) {
    clearPendingCloudSync(key);
    scheduleBackgroundOutboxFlushIfReady();
  } else {
    enqueuePendingCloudSync({
      key,
      kind: 'delete_doc',
      collectionName,
      docId,
      tenantId: tenantId ? sanitizeTenantId(tenantId) : undefined,
    });
  }
  return ok;
}

export function extractStoragePathFromFirebaseUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('tenants/') || trimmed.startsWith('platform/')) {
    return trimmed.replace(/^\/+/, '');
  }
  if (trimmed.startsWith('gs://')) {
    const idx = trimmed.indexOf('/', 5);
    return idx > 5 ? trimmed.slice(idx + 1).replace(/^\/+/, '') : null;
  }
  if (trimmed.includes('firebasestorage.googleapis.com/v0/b/')) {
    const match = trimmed.match(/\/o\/([^?]+)/i);
    if (match && match[1]) {
      try {
        return decodeURIComponent(match[1]).replace(/^\/+/, '');
      } catch {
        return match[1].replace(/^\/+/, '');
      }
    }
  }
  if (STORAGE_BUCKET && trimmed.includes(`storage.googleapis.com/${STORAGE_BUCKET}/`)) {
    const marker = `storage.googleapis.com/${STORAGE_BUCKET}/`;
    const idx = trimmed.indexOf(marker);
    if (idx !== -1) {
      const rest = trimmed.slice(idx + marker.length).split('?')[0];
      try {
        return decodeURIComponent(rest).replace(/^\/+/, '');
      } catch {
        return rest.replace(/^\/+/, '');
      }
    }
  }
  return null;
}

export function extractLocalMediaFilenameFromUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^\/api\/(?:images|videos|thumbnails)\/([^/?#]+)/i);
  if (match && match[1]) {
    try {
      return path.basename(decodeURIComponent(match[1]));
    } catch {
      return path.basename(match[1]);
    }
  }
  return null;
}

/**
 * Deletes an object from Firebase Storage via the authenticated REST API using the caller's
 * verified Super Admin or Tenant Admin Firebase ID token.
 * Strictly validates that non-Super-Admin callers cannot delete paths outside `tenants/{tenantId}/`.
 */
export async function deleteFirebaseStorageObjectFromServer(
  storagePathOrUrl: string,
  tenantId?: string
): Promise<boolean> {
  if (!STORAGE_BUCKET || !storagePathOrUrl) return false;
  const objectPath = extractStoragePathFromFirebaseUrl(storagePathOrUrl);
  if (!objectPath || objectPath.includes('..')) return false;

  // Enforce strict tenant isolation when tenantId is provided
  if (tenantId) {
    const cleanTenant = sanitizeTenantId(tenantId);
    if (
      cleanTenant &&
      cleanTenant !== 'portal' &&
      !objectPath.startsWith(`tenants/${cleanTenant}/`)
    ) {
      return false;
    }
  }

  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName: 'media_files',
    tenantId,
    allowSignedInMedia: true,
  });
  if (!resolvedAuth?.idToken) {
    return false;
  }

  const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(
    STORAGE_BUCKET
  )}/o/${encodeURIComponent(objectPath)}`;

  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Firebase ${resolvedAuth.idToken}`,
      },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok || res.status === 404) {
      return true;
    }
    if (res.status === 401 || res.status === 403) {
      const retryRes = await fetch(url, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${resolvedAuth.idToken}`,
        },
        signal: AbortSignal.timeout(12000),
      });
      if (retryRes.ok || retryRes.status === 404) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Deletes all media referenced by URLs/paths (both `/api/images|videos|thumbnails/*` and Firebase Storage URLs)
 * strictly within the authorized tenant scope.
 */
export async function deleteMediaUrlsFromServerAndCloud(
  urls: Array<string | undefined | null>,
  tenantId?: string
): Promise<{ deletedStoragePaths: string[]; deletedMediaFiles: string[] }> {
  const cleanTenant = tenantId ? sanitizeTenantId(tenantId) : undefined;
  const storagePaths = new Set<string>();
  const localFilenames = new Set<string>();

  for (const raw of urls || []) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:')) continue;
    const sp = extractStoragePathFromFirebaseUrl(trimmed);
    if (sp) {
      if (!cleanTenant || sp.startsWith(`tenants/${cleanTenant}/`)) {
        storagePaths.add(sp);
      }
    }
    const localName = extractLocalMediaFilenameFromUrl(trimmed);
    if (localName) {
      localFilenames.add(localName);
    }
  }

  const deletedStoragePaths: string[] = [];
  const deletedMediaFiles: string[] = [];

  for (const sp of storagePaths) {
    const ok = await deleteFirebaseStorageObjectFromServer(sp, cleanTenant).catch(() => false);
    if (ok) deletedStoragePaths.push(sp);
    // Also remove its Firestore media_files index record if present
    const mfId = `mf_${sp.replace(/[^a-zA-Z0-9_\-]/g, '_')}`.slice(0, 128);
    await deleteDocFromFirebaseServer('media_files', mfId, cleanTenant).catch(() => {});
  }

  for (const filename of localFilenames) {
    // Delete local file from images/videos/thumbnails directories & persistent mirrors + Firestore media_files/storage_chunks
    for (const dir of [IMAGES_DIR, VIDEOS_DIR, THUMBNAILS_DIR]) {
      const target = resolveContainedPath(dir, filename);
      try {
        if (target && fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      } catch {}
    }
    await deleteMediaFileFromCloudFirestore(filename).catch(() => {});
    deletedMediaFiles.push(filename);
  }

  return { deletedStoragePaths, deletedMediaFiles };
}

function collectStringsFromObject(obj: any, out: Set<string>, depth = 0): void {
  if (!obj || depth > 5) return;
  if (typeof obj === 'string') {
    const s = obj.trim();
    if (
      s.startsWith('/api/images/') ||
      s.startsWith('/api/videos/') ||
      s.startsWith('/api/thumbnails/') ||
      s.includes('firebasestorage.googleapis.com/') ||
      s.startsWith('tenants/')
    ) {
      out.add(s);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) collectStringsFromObject(item, out, depth + 1);
    return;
  }
  if (typeof obj === 'object') {
    for (const val of Object.values(obj)) {
      collectStringsFromObject(val, out, depth + 1);
    }
  }
}

/**
 * Permanently deletes an entire association (`tenantId`) and ALL of its strictly tenant-scoped
 * Firestore documents, media_files, storage_chunks, server disk/mirror media files, and Firebase Storage objects.
 * Refuses to touch `tenant_nour`, `portal`, `default`, `master`, or malformed IDs.
 */
export async function deleteTenantAllCloudDataFromFirebaseServer(
  tenantId: string,
  knownMediaUrls: string[] = []
): Promise<{
  tenantDocDeleted: boolean;
  deletedDocsCount: number;
  deletedStoragePaths: string[];
  deletedMediaFiles: string[];
  allStoragePathsFound: string[];
}> {
  const cleanTenant = sanitizeTenantId(tenantId);
  if (
    !cleanTenant ||
    cleanTenant === 'tenant_nour' ||
    cleanTenant === 'portal' ||
    cleanTenant === 'default' ||
    cleanTenant === 'master'
  ) {
    return {
      tenantDocDeleted: false,
      deletedDocsCount: 0,
      deletedStoragePaths: [],
      deletedMediaFiles: [],
      allStoragePathsFound: [],
    };
  }

  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName: 'tenants',
    tenantId: cleanTenant,
  });
  const activeOverride = resolvedAuth ? toFirestoreOverrideAuth(resolvedAuth) : undefined;

  const collectedMediaUrls = new Set<string>((knownMediaUrls || []).filter(Boolean));
  let deletedDocsCount = 0;

  // Helper: fetch full raw document names for a tenantId query so we delete the EXACT Firestore doc IDs
  const fetchTenantDocRefs = async (collectionName: string): Promise<Array<{ docPath: string; docId: string; data?: any }>> => {
    if (!PROJECT_ID || !resolvedAuth?.idToken) return [];
    const url = `${FIRESTORE_DOC_BASE}:runQuery`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${resolvedAuth.idToken}`,
        },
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
            limit: 2000,
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      const out: Array<{ docPath: string; docId: string; data?: any }> = [];
      for (const row of rows) {
        if (row?.document?.name) {
          const fullName = String(row.document.name);
          const parsed = fromFirestoreDocument(row.document);
          const docId = fullName.split('/').pop() || '';
          if (docId) {
            out.push({ docPath: fullName, docId, data: parsed || undefined });
          }
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  // 1. Inspect tenant document first to gather any logo/banner/legalDocument media URLs
  if (resolvedAuth?.idToken) {
    const existingTenantDoc = await fetchRawFirestoreDoc('tenants', cleanTenant, activeOverride, cleanTenant).catch(
      (): { exists: boolean; data?: Record<string, any> } => ({ exists: false })
    );
    if (existingTenantDoc.exists && existingTenantDoc.data) {
      collectStringsFromObject(existingTenantDoc.data, collectedMediaUrls);
    }
  }

  // 2. Delete all tenant-scoped documents across every collection
  const TENANT_CHILD_COLLECTIONS = [
    'activities',
    'campaigns',
    'campaign_contributions',
    'polls',
    'operations',
    'contributions',
    'members',
    'board_members',
    'tenant_board_access',
    'sub_admins',
    'owners',
    'tenant_payments',
    'setup_service_requests',
    'ad_campaign_requests',
    'storage_chunks',
    'media_files',
  ];

  const allDeleteDocPaths: string[] = [];
  for (const col of TENANT_CHILD_COLLECTIONS) {
    const refs = await fetchTenantDocRefs(col);
    for (const r of refs) {
      // Double-check strict tenantId equality before queueing any delete
      if (r.data && r.data.tenantId && sanitizeTenantId(r.data.tenantId) !== cleanTenant) {
        continue;
      }
      if (r.data) {
        collectStringsFromObject(r.data, collectedMediaUrls);
        if (col === 'media_files' && typeof r.data.storagePath === 'string' && r.data.storagePath.startsWith(`tenants/${cleanTenant}/`)) {
          collectedMediaUrls.add(r.data.storagePath);
        }
        if (col === 'media_files' && typeof r.data.fileName === 'string' && r.data.fileName) {
          collectedMediaUrls.add(`/api/images/${r.data.fileName}`);
        }
      }
      allDeleteDocPaths.push(r.docPath);
    }
  }

  // 3. Also delete deterministic tenant-scoped settings, financial balance & ui_elements docs
  const deterministicDocs: Array<{ col: string; id: string }> = [
    { col: 'settings', id: cleanTenant },
    { col: 'settings', id: `${cleanTenant}_visibility` },
    { col: 'settings', id: `${cleanTenant}_member_card` },
    { col: 'settings', id: `${cleanTenant}_registration_fields` },
    { col: 'settings', id: `${cleanTenant}_records_meta` },
    { col: 'settings', id: `${cleanTenant}_polls_meta` },
    { col: 'settings', id: `${cleanTenant}_activities_meta` },
    { col: 'settings', id: `${cleanTenant}_campaigns_meta` },
    { col: 'settings', id: `${cleanTenant}_campaigns_bundle` },
    { col: 'settings', id: `${cleanTenant}_sections` },
    { col: 'ui_elements', id: cleanTenant },
    { col: 'tenant_financial_balances', id: cleanTenant },
  ];

  if (resolvedAuth?.idToken) {
    for (const det of deterministicDocs) {
      const snap = await fetchRawFirestoreDoc(det.col, det.id, activeOverride, cleanTenant).catch(
        (): { exists: boolean; data?: Record<string, any> } => ({ exists: false })
      );
      if (snap.exists) {
        if (snap.data) collectStringsFromObject(snap.data, collectedMediaUrls);
        allDeleteDocPaths.push(`${FIRESTORE_DB_ROOT}/${det.col}/${det.id}`);
      }
    }
  }

  // Commit child deletions in safe batches of 20
  const BATCH_SIZE = 20;
  for (let i = 0; i < allDeleteDocPaths.length; i += BATCH_SIZE) {
    const slice = allDeleteDocPaths.slice(i, i + BATCH_SIZE);
    const writes = slice.map((docPath) => ({ delete: docPath }));
    const ok = await commitFirestoreWrites(writes, true, activeOverride, cleanTenant);
    if (ok) {
      deletedDocsCount += slice.length;
    } else {
      for (const w of writes) {
        const singleOk = await commitFirestoreWrites([w], true, activeOverride, cleanTenant);
        if (singleOk) deletedDocsCount += 1;
      }
    }
  }

  // 4. Delete collected media files strictly belonging to this tenant from Firebase Storage & local disk/mirrors
  const allStoragePathsFound: string[] = [];
  for (const raw of collectedMediaUrls) {
    const sp = extractStoragePathFromFirebaseUrl(raw);
    if (sp && sp.startsWith(`tenants/${cleanTenant}/`)) {
      allStoragePathsFound.push(sp);
    }
  }
  const mediaCleanup = await deleteMediaUrlsFromServerAndCloud(Array.from(collectedMediaUrls), cleanTenant);

  // 5. Finally delete the primary `tenants/{cleanTenant}` document itself
  const tenantDocDeleted = await deleteDocFromFirebaseServer('tenants', cleanTenant, cleanTenant, activeOverride);
  if (tenantDocDeleted) {
    deletedDocsCount += 1;
  }

  return {
    tenantDocDeleted,
    deletedDocsCount,
    deletedStoragePaths: mediaCleanup.deletedStoragePaths,
    deletedMediaFiles: mediaCleanup.deletedMediaFiles,
    allStoragePathsFound: Array.from(new Set(allStoragePathsFound)),
  };
}

function buildTenantItemPayload(params: {
  collectionName: string;
  cleanTenant: string;
  item: Record<string, any>;
  existingData?: Record<string, any>;
  effectiveUid: string;
  timestamp: string;
}): Record<string, any> {
  const { collectionName, cleanTenant, item, existingData, effectiveUid, timestamp } = params;
  const safeItem = stripSecretsDeep(item);
  if (collectionName === 'activities') {
    delete safeItem.proofDocumentUrl;
    delete safeItem.proofAttachment;
  }
  const payload: Record<string, any> = {
    ...safeItem,
    id: String(item.id),
    tenantId: cleanTenant,
    ownerUid: existingData?.ownerUid || effectiveUid,
    _updatedAt: timestamp,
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
    payload.donorUid = existingData?.donorUid || effectiveUid;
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
    // Never persist running financial balances into publicly-readable Firestore operations docs
    delete payload.balanceAfter;
    delete payload.currentBalance;
    delete payload.operationalBalance;
    if (Array.isArray(payload.revisions)) {
      payload.revisions = payload.revisions.map((r: any) => {
        if (!r || typeof r !== 'object') return r;
        const { balanceAfter: _omitted, ...safeRev } = r;
        return safeRev;
      });
    }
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
  return payload;
}

export async function saveSingleTenantDocToFirebaseServer(
  collectionName: string,
  tenantId: string,
  item: Record<string, any>,
  timestamp?: string,
  _merge: boolean = true,
  overrideAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  if (!item?.id) return false;
  loadPendingOutboxIfNeeded();
  const cleanTenant = sanitizeTenantId(tenantId);
  const docId = `${cleanTenant}_${item.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const key = docCacheKey(collectionName, docId);
  const previewPayload = buildTenantItemPayload({
    collectionName,
    cleanTenant,
    item,
    effectiveUid: 'hash_placeholder',
    timestamp: timestamp || new Date().toISOString(),
  });
  const incomingHash = computeNormalizedDocHash(previewPayload);

  if (!pendingCloudOutboxMap.has(key) && lastSyncedDocHashMap.get(key) === incomingHash) {
    return true;
  }

  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_tenant_item',
      collectionName,
      docId,
      tenantId: cleanTenant,
      data: stripSecretsDeep(item),
    });
    return false;
  }

  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName,
    tenantId: cleanTenant,
    overrideAuth,
  });
  if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_tenant_item',
      collectionName,
      docId,
      tenantId: cleanTenant,
      data: stripSecretsDeep(item),
      lastError: 'missing_firebase_auth_token',
    });
    return false;
  }
  const activeOverride = toFirestoreOverrideAuth(resolvedAuth);

  const existing = await fetchRawFirestoreDoc(collectionName, docId, activeOverride, cleanTenant);
  if (existing.quotaExhausted) {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_tenant_item',
      collectionName,
      docId,
      tenantId: cleanTenant,
      data: stripSecretsDeep(item),
    });
    return false;
  }
  const payload = buildTenantItemPayload({
    collectionName,
    cleanTenant,
    item,
    existingData: existing.data,
    effectiveUid: resolvedAuth.uid,
    timestamp: timestamp || new Date().toISOString(),
  });
  const finalHash = computeNormalizedDocHash(payload);
  if (existing.exists && existing.data && computeNormalizedDocHash(existing.data) === finalHash) {
    clearPendingCloudSync(key);
    rememberSyncedDocHash(collectionName, docId, incomingHash);
    return true;
  }

  const write = buildUpsertWrite({
    collectionName,
    docId,
    fieldsObj: payload,
    existingRaw: existing.raw,
  });
  const ok = await commitFirestoreWrites([write], false, activeOverride, cleanTenant);
  if (ok) {
    clearPendingCloudSync(key);
    rememberSyncedDocHash(collectionName, docId, incomingHash);
    scheduleBackgroundOutboxFlushIfReady();
  } else {
    enqueuePendingCloudSync({
      key,
      kind: 'upsert_tenant_item',
      collectionName,
      docId,
      tenantId: cleanTenant,
      data: stripSecretsDeep(item),
    });
  }
  return ok;
}

/**
 * Syncs tenant items to Cloud Firestore safely with diff-only optimization and durable outbox fallback:
 * - Skips items whose normalized content hash matches the last synced Firestore state (0 reads + 0 writes!)
 * - Upserts only changed items in fast parallel waves with preserved ownerUid/createdAt
 * - ONLY deletes IDs explicitly listed in `removedItemIds` (NEVER blind-deletes existing records!)
 * - Queues any quota-blocked or failed item/deletion into the persistent outbox so no edit is ever lost.
 */
export async function syncTenantCollectionToFirebaseServer(
  collectionName: string,
  tenantId: string,
  items: any[],
  removedItemIds: string[] = [],
  _options?: { reconcileDeletions?: boolean; overrideAuth?: FirestoreOverrideAuth }
): Promise<boolean> {
  loadPendingOutboxIfNeeded();
  const cleanTenant = sanitizeTenantId(tenantId);
  const nowIso = new Date().toISOString();
  const removedSet = new Set((removedItemIds || []).filter(Boolean));
  const validItems = (items || []).filter((item) => item && item.id && !removedSet.has(String(item.id)));

  // Filter out items already confirmed identical in Firestore (0 reads, 0 writes for unchanged docs!)
  const changedItems: Array<{ item: any; docId: string; key: string; hash: string }> = [];
  for (const item of validItems) {
    const docId = `${cleanTenant}_${item.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const key = docCacheKey(collectionName, docId);
    const previewPayload = buildTenantItemPayload({
      collectionName,
      cleanTenant,
      item,
      effectiveUid: 'hash_placeholder',
      timestamp: nowIso,
    });
    const hash = computeNormalizedDocHash(previewPayload);
    if (!pendingCloudOutboxMap.has(key) && lastSyncedDocHashMap.get(key) === hash) {
      continue;
    }
    changedItems.push({ item, docId, key, hash });
  }

  const removalList = Array.from(removedSet);
  if (changedItems.length === 0 && removalList.length === 0) {
    return true;
  }

  const queueRemainingChanges = (
    startItemIdx: number,
    startRemovalIdx: number,
    reason?: string
  ) => {
    for (let j = startItemIdx; j < changedItems.length; j++) {
      const entry = changedItems[j];
      enqueuePendingCloudSync({
        key: entry.key,
        kind: 'upsert_tenant_item',
        collectionName,
        docId: entry.docId,
        tenantId: cleanTenant,
        data: stripSecretsDeep(entry.item),
        lastError: reason,
      });
    }
    for (let j = startRemovalIdx; j < removalList.length; j++) {
      const remId = removalList[j];
      const docId = `${cleanTenant}_${remId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const key = docCacheKey(collectionName, docId);
      lastSyncedDocHashMap.delete(key);
      enqueuePendingCloudSync({
        key,
        kind: 'delete_doc',
        collectionName,
        docId,
        tenantId: cleanTenant,
        lastError: reason,
      });
    }
  };

  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
    queueRemainingChanges(0, 0);
    return false;
  }

  const resolvedAuth = await resolveEffectiveFirestoreAuth({
    collectionName,
    tenantId: cleanTenant,
    overrideAuth: _options?.overrideAuth,
  });
  if (!resolvedAuth?.idToken || !resolvedAuth?.uid) {
    queueRemainingChanges(0, 0, 'missing_firebase_auth_token');
    return false;
  }
  const activeOverride = toFirestoreOverrideAuth(resolvedAuth);

  let allSucceeded = true;

  // Prepare & commit only changed upserts in fast batches of 10
  const BATCH_SIZE = 10;
  for (let i = 0; i < changedItems.length; i += BATCH_SIZE) {
    if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
      queueRemainingChanges(i, 0);
      allSucceeded = false;
      return false;
    }
    const slice = changedItems.slice(i, i + BATCH_SIZE);
    const prepared = await Promise.all(
      slice.map(async (entry) => {
        const existing = await fetchRawFirestoreDoc(collectionName, entry.docId, activeOverride, cleanTenant);
        if (existing.quotaExhausted) {
          return { entry, status: 'quota' as const, write: null };
        }
        const payload = buildTenantItemPayload({
          collectionName,
          cleanTenant,
          item: entry.item,
          existingData: existing.data,
          effectiveUid: resolvedAuth.uid,
          timestamp: nowIso,
        });
        const finalHash = computeNormalizedDocHash(payload);
        if (existing.exists && existing.data && computeNormalizedDocHash(existing.data) === finalHash) {
          clearPendingCloudSync(entry.key);
          rememberSyncedDocHash(collectionName, entry.docId, entry.hash);
          return { entry, status: 'unchanged' as const, write: null };
        }
        return {
          entry,
          status: 'write' as const,
          write: buildUpsertWrite({
            collectionName,
            docId: entry.docId,
            fieldsObj: payload,
            existingRaw: existing.raw,
          }),
        };
      })
    );

    const quotaFailed = prepared.filter((p) => p.status === 'quota');
    for (const q of quotaFailed) {
      allSucceeded = false;
      enqueuePendingCloudSync({
        key: q.entry.key,
        kind: 'upsert_tenant_item',
        collectionName,
        docId: q.entry.docId,
        tenantId: cleanTenant,
        data: stripSecretsDeep(q.entry.item),
      });
    }

    const toCommit = prepared.filter((p) => p.status === 'write' && p.write !== null);
    if (toCommit.length === 0) {
      if (isFirestoreReadQuotaCoolingDown() || isFirestoreWriteQuotaCoolingDown()) {
        queueRemainingChanges(i + BATCH_SIZE, 0);
        return false;
      }
      continue;
    }

    const batchOk = await commitFirestoreWrites(
      toCommit.map((c) => c.write),
      false,
      activeOverride,
      cleanTenant
    );
    if (batchOk) {
      for (const c of toCommit) {
        clearPendingCloudSync(c.entry.key);
        rememberSyncedDocHash(collectionName, c.entry.docId, c.entry.hash);
      }
    } else {
      if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
        for (const c of toCommit) {
          enqueuePendingCloudSync({
            key: c.entry.key,
            kind: 'upsert_tenant_item',
            collectionName,
            docId: c.entry.docId,
            tenantId: cleanTenant,
            data: stripSecretsDeep(c.entry.item),
          });
        }
        queueRemainingChanges(i + BATCH_SIZE, 0);
        return false;
      }
      // Fallback to individual item writes if a single doc in the batch failed validation
      for (const c of toCommit) {
        if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
          enqueuePendingCloudSync({
            key: c.entry.key,
            kind: 'upsert_tenant_item',
            collectionName,
            docId: c.entry.docId,
            tenantId: cleanTenant,
            data: stripSecretsDeep(c.entry.item),
          });
          allSucceeded = false;
          continue;
        }
        const singleOk = await commitFirestoreWrites([c.write], false, activeOverride, cleanTenant);
        if (singleOk) {
          clearPendingCloudSync(c.entry.key);
          rememberSyncedDocHash(collectionName, c.entry.docId, c.entry.hash);
        } else {
          allSucceeded = false;
          enqueuePendingCloudSync({
            key: c.entry.key,
            kind: 'upsert_tenant_item',
            collectionName,
            docId: c.entry.docId,
            tenantId: cleanTenant,
            data: stripSecretsDeep(c.entry.item),
          });
        }
      }
    }
  }

  // Commit explicit tombstoned deletions in batches
  for (let i = 0; i < removalList.length; i += BATCH_SIZE) {
    if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
      queueRemainingChanges(changedItems.length, i);
      allSucceeded = false;
      return false;
    }
    const slice = removalList.slice(i, i + BATCH_SIZE);
    const checks = await Promise.all(
      slice.map(async (remId) => {
        const docId = `${cleanTenant}_${remId}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
        const key = docCacheKey(collectionName, docId);
        lastSyncedDocHashMap.delete(key);
        const existing = await fetchRawFirestoreDoc(collectionName, docId, activeOverride, cleanTenant);
        return { docId, key, exists: existing.exists, quotaExhausted: Boolean(existing.quotaExhausted) };
      })
    );
    for (const c of checks) {
      if (c.quotaExhausted) {
        allSucceeded = false;
        enqueuePendingCloudSync({
          key: c.key,
          kind: 'delete_doc',
          collectionName,
          docId: c.docId,
          tenantId: cleanTenant,
        });
      } else if (!c.exists) {
        clearPendingCloudSync(c.key);
      }
    }
    const existingToDelete = checks.filter((c) => c.exists && !c.quotaExhausted);
    if (existingToDelete.length === 0) continue;
    const deleteWrites = existingToDelete.map((c) => ({
      delete: `${FIRESTORE_DB_ROOT}/${collectionName}/${c.docId}`,
    }));
    const delOk = await commitFirestoreWrites(deleteWrites, false, activeOverride, cleanTenant);
    if (delOk) {
      for (const c of existingToDelete) clearPendingCloudSync(c.key);
    } else {
      if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
        for (const c of existingToDelete) {
          enqueuePendingCloudSync({
            key: c.key,
            kind: 'delete_doc',
            collectionName,
            docId: c.docId,
            tenantId: cleanTenant,
          });
        }
        queueRemainingChanges(changedItems.length, i + BATCH_SIZE);
        return false;
      }
      for (let idx = 0; idx < existingToDelete.length; idx++) {
        const c = existingToDelete[idx];
        const singleOk = await commitFirestoreWrites([deleteWrites[idx]], false, activeOverride, cleanTenant);
        if (singleOk) {
          clearPendingCloudSync(c.key);
        } else {
          allSucceeded = false;
          enqueuePendingCloudSync({
            key: c.key,
            kind: 'delete_doc',
            collectionName,
            docId: c.docId,
            tenantId: cleanTenant,
          });
        }
      }
    }
  }

  if (allSucceeded) {
    scheduleBackgroundOutboxFlushIfReady();
  }
  return allSucceeded;
}

/**
 * Replays any durably queued Firestore mutations/media backups that were postponed during
 * a Firestore HTTP 429 quota cooldown or transient outage. Safe to call repeatedly (single-flight).
 */
export async function flushPendingCloudSyncOutbox(maxEntries: number = 25): Promise<number> {
  loadPendingOutboxIfNeeded();
  if (pendingCloudOutboxMap.size === 0) return 0;
  if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) return 0;
  if (outboxFlushInFlight) return outboxFlushInFlight;

  outboxFlushInFlight = (async () => {
    let flushedCount = 0;
    const snapshot = Array.from(pendingCloudOutboxMap.values()).slice(0, Math.max(1, maxEntries));
    for (const entry of snapshot) {
      if (isFirestoreWriteQuotaCoolingDown() || isFirestoreReadQuotaCoolingDown()) {
        break;
      }
      try {
        if (entry.kind === 'upsert_doc' && entry.data) {
          const ok = await saveDocToFirebaseServer(entry.collectionName, entry.docId, entry.data);
          if (ok) flushedCount++;
        } else if (entry.kind === 'upsert_tenant_item' && entry.data && entry.tenantId) {
          const ok = await saveSingleTenantDocToFirebaseServer(entry.collectionName, entry.tenantId, entry.data);
          if (ok) flushedCount++;
        } else if (entry.kind === 'delete_doc') {
          const ok = await deleteDocFromFirebaseServer(entry.collectionName, entry.docId, entry.tenantId);
          if (ok) flushedCount++;
        } else if (entry.kind === 'media_upload' && entry.mediaMeta) {
          const safeFile = path.basename(entry.mediaMeta.filename || entry.docId);
          const candidateFiles = [
            path.join(IMAGES_DIR, safeFile),
            path.join(VIDEOS_DIR, safeFile),
            path.join(THUMBNAILS_DIR, safeFile),
            ...getPersistentMirrorDirs().flatMap((dir) => [
              path.join(dir, 'vault_media', 'images', safeFile),
              path.join(dir, 'vault_media', 'videos', safeFile),
              path.join(dir, 'vault_media', 'thumbnails', safeFile),
            ]),
          ];
          const foundPath = candidateFiles.find((fp) => {
            try {
              return fs.existsSync(fp);
            } catch {
              return false;
            }
          });
          if (!foundPath) {
            clearPendingCloudSync(entry.key);
            continue;
          }
          const buffer = fs.readFileSync(foundPath);
          const ok = await persistFileToCloudFirestore(buffer, entry.mediaMeta);
          if (ok) flushedCount++;
        }
      } catch {
        // Keep entry in outbox for next retry window
      }
    }
    if (flushedCount > 0) {
      console.log(
        `[FirebaseServerStorage] Flushed ${flushedCount} pending cloud sync operation(s); remaining=${pendingCloudOutboxMap.size}.`
      );
    }
    return flushedCount;
  })().finally(() => {
    outboxFlushInFlight = null;
  });

  return outboxFlushInFlight;
}

const OWNER_UID_SCOPED_COLLECTIONS = new Set([
  'members',
  'sub_admins',
  'tenant_payments',
  'setup_service_requests',
  'owners',
  'ui_elements',
]);

export async function fetchTenantCollectionFromFirebaseServer<T = any>(
  collectionName: string,
  tenantId: string,
  options?: { allowTenantVaultAuth?: boolean }
): Promise<T[]> {
  if (!PROJECT_ID) return [];
  if (isFirestoreReadQuotaCoolingDown()) return [];
  const cleanTenant = sanitizeTenantId(tenantId);
  const url = `${FIRESTORE_DOC_BASE}:runQuery`;

  const buildQueryBody = (filterField: 'tenantId' | 'ownerUid', filterValue: string) =>
    JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        where: {
          fieldFilter: {
            field: { fieldPath: filterField },
            op: 'EQUAL',
            value: { stringValue: filterValue },
          },
        },
        limit: 500,
      },
    });

  const runQueryWith = async (
    headers: Record<string, string>,
    filterField: 'tenantId' | 'ownerUid',
    filterValue: string
  ): Promise<{ ok: boolean; status: number; items: T[]; quotaExhausted?: boolean }> => {
    if (isFirestoreReadQuotaCoolingDown()) {
      return { ok: false, status: 429, items: [], quotaExhausted: true };
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: buildQueryBody(filterField, filterValue),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 429) {
      const errText = await res.text().catch(() => '');
      markFirestoreReadQuotaExhausted(res.status, summarizeFirestoreRestError(errText));
      return { ok: false, status: 429, items: [], quotaExhausted: true };
    }
    if (!res.ok) return { ok: false, status: res.status, items: [] };
    firestoreReadQuotaExhaustedUntilMs = 0;
    const rows = await res.json();
    if (!Array.isArray(rows)) return { ok: true, status: res.status, items: [] };
    const out: T[] = [];
    for (const row of rows) {
      if (row && row.document) {
        const parsed = fromFirestoreDocument(row.document);
        if (parsed) {
          // Always enforce strict tenantId boundary in JS too when querying by ownerUid
          if (filterField === 'ownerUid' && parsed.tenantId && sanitizeTenantId(parsed.tenantId) !== cleanTenant) {
            continue;
          }
          if (parsed.id) {
            const docId = `${cleanTenant}_${parsed.id}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
            rememberSyncedDocHash(
              collectionName,
              docId,
              computeNormalizedDocHash(
                buildTenantItemPayload({
                  collectionName,
                  cleanTenant,
                  item: parsed,
                  effectiveUid: 'hash_placeholder',
                  timestamp: '',
                })
              )
            );
          }
          out.push(parsed as T);
        }
      }
    }
    scheduleBackgroundOutboxFlushIfReady();
    return { ok: true, status: res.status, items: out };
  };

  try {
    const ctx = getActiveFirebaseAuthContext();
    const isOwnerUidScoped = OWNER_UID_SCOPED_COLLECTIONS.has(collectionName);
    const canUseTenantVault =
      TENANT_SCOPED_COLLECTIONS.has(collectionName) &&
      (options?.allowTenantVaultAuth === true || ctx.authorizedTenantId === cleanTenant);

    // For ownerUid-scoped private collections (members, sub_admins, etc.), Firestore Security Rules
    // require `where ownerUid == request.auth.uid` (unless caller is Bootstrap Super Admin).
    if (isOwnerUidScoped && canUseTenantVault) {
      const tenantAuth = await getTenantFirebaseOverrideAuth(cleanTenant).catch(() => undefined);
      if (tenantAuth?.idToken && tenantAuth?.uid) {
        const tenantHeaders = {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tenantAuth.idToken}`,
        };
        const ownerTry = await runQueryWith(tenantHeaders, 'ownerUid', tenantAuth.uid);
        if (ownerTry.ok) return ownerTry.items;
      }
    }

    // Also try Super Admin vault auth if authorized as Super Admin
    if (isOwnerUidScoped && ctx.authorizedSuperAdmin) {
      const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
      if (saAuth?.idToken) {
        const saTry = await runQueryWith(
          {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${saAuth.idToken}`,
          },
          'tenantId',
          cleanTenant
        );
        if (saTry.ok) return saTry.items;
      }
    }

    let initialHeaders = buildRestHeaders(true);
    let initialFilterField: 'tenantId' | 'ownerUid' = 'tenantId';
    let initialFilterValue = cleanTenant;

    if (!ctx.firebaseIdToken && canUseTenantVault) {
      const tenantAuth = await getTenantFirebaseOverrideAuth(cleanTenant).catch(() => undefined);
      if (tenantAuth?.idToken) {
        initialHeaders = {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tenantAuth.idToken}`,
        };
        if (isOwnerUidScoped && tenantAuth.uid) {
          initialFilterField = 'ownerUid';
          initialFilterValue = tenantAuth.uid;
        }
      }
    }

    const firstTry = await runQueryWith(initialHeaders, initialFilterField, initialFilterValue);
    if (firstTry.ok) return firstTry.items;

    // If first try failed with 401/403, try bound tenant auth (if allowed) or public unauthenticated read
    if (firstTry.status === 401 || firstTry.status === 403) {
      if (canUseTenantVault) {
        const tenantAuth = await getTenantFirebaseOverrideAuth(cleanTenant).catch(() => undefined);
        if (tenantAuth?.idToken) {
          const retryField: 'tenantId' | 'ownerUid' =
            isOwnerUidScoped && tenantAuth.uid ? 'ownerUid' : 'tenantId';
          const retryVal = retryField === 'ownerUid' ? tenantAuth.uid : cleanTenant;
          const tenantTry = await runQueryWith(
            {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tenantAuth.idToken}`,
            },
            retryField,
            retryVal
          );
          if (tenantTry.ok) return tenantTry.items;
        }
      }
      if (initialHeaders.Authorization && !isOwnerUidScoped) {
        const pubTry = await runQueryWith(buildRestHeaders(false), 'tenantId', cleanTenant);
        if (pubTry.ok) return pubTry.items;
      }
    }
    return [];
  } catch {
    return [];
  }
}

// Automatically queue Cloud Firestore backup whenever `offloadBase64ToDisk` offloads an embedded image
registerOffloadCloudBackupHook((info) => {
  const ctx = getActiveFirebaseAuthContext();
  const effectiveTenant = ctx.authorizedTenantId || undefined;
  if (!ctx.firebaseIdToken && !effectiveTenant) {
    return;
  }
  const task = persistFileToCloudFirestore(info.buffer, {
    filename: info.filename,
    originalName: info.filename,
    mimeType: info.mimeType,
    size: info.buffer.length,
    url: info.url,
    tenantId: effectiveTenant,
    category: info.category || 'images',
    uploadedBy: ctx.email || (effectiveTenant ? `tenant_admin_${effectiveTenant}` : 'admin'),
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

/**
 * Synchronizes verified Firebase Auth UID access documents (`tenant_board_access/{tenantId}_{uid}`)
 * so Firestore Security Rules (`isTenantBoardMember`) can cryptographically verify board members
 * for `tenant_financial_balances/{tenantId}` without trusting client-supplied role claims.
 */
export async function syncTenantBoardAccessToFirebaseServer(
  tenantId: string,
  members: any[],
  boardMembers: any[]
): Promise<boolean> {
  const cleanTenant = sanitizeTenantId(tenantId);
  if (!cleanTenant) return false;
  const activeBoardMemberIds = new Set<string>();
  for (const bm of Array.isArray(boardMembers) ? boardMembers : []) {
    if (!bm || typeof bm !== 'object') continue;
    if (bm.isActive === false || bm.status === 'inactive') continue;
    if (bm.tenantId && sanitizeTenantId(bm.tenantId) !== cleanTenant) continue;
    if (bm.associationId && sanitizeTenantId(bm.associationId) !== cleanTenant) continue;
    if (bm.memberId) activeBoardMemberIds.add(String(bm.memberId));
    if (bm.id) activeBoardMemberIds.add(String(bm.id));
  }

  const desiredActiveByUid = new Map<string, { memberId: string }>();
  const inactiveKnownDocIds = new Set<string>();
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || !m.id || !m.firebaseAuthUid) continue;
    const uid = String(m.firebaseAuthUid).trim();
    if (uid.length < 6) continue;
    if (m.tenantId && sanitizeTenantId(m.tenantId) !== cleanTenant) continue;
    const isActiveBoard = m.status === 'active' && activeBoardMemberIds.has(String(m.id));
    const accessDocId = `${cleanTenant}_${uid}`;
    if (isActiveBoard) {
      desiredActiveByUid.set(uid, { memberId: String(m.id) });
    } else {
      inactiveKnownDocIds.add(accessDocId);
    }
  }

  // Also query existing Firestore tenant_board_access docs for this tenant so any deleted
  // or removed board member UIDs are immediately revoked and purged from Firestore.
  if (PROJECT_ID && !isFirestoreReadQuotaCoolingDown()) {
    try {
      const resolvedAuth = await resolveEffectiveFirestoreAuth({
        collectionName: 'tenant_board_access',
        tenantId: cleanTenant,
      });
      if (resolvedAuth?.idToken) {
        const res = await fetch(`${FIRESTORE_DOC_BASE}:runQuery`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${resolvedAuth.idToken}`,
          },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'tenant_board_access' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'tenantId' },
                  op: 'EQUAL',
                  value: { stringValue: cleanTenant },
                },
              },
              limit: 200,
            },
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (!row?.document?.name) continue;
              const docId = String(row.document.name).split('/').pop() || '';
              const parsed = fromFirestoreDocument(row.document);
              const docUid = String(parsed?.uid || '').trim();
              if (docId && (!docUid || !desiredActiveByUid.has(docUid))) {
                inactiveKnownDocIds.add(docId);
              }
            }
          }
        }
      }
    } catch {}
  }

  const tasks: Promise<boolean>[] = [];
  for (const [uid, info] of desiredActiveByUid.entries()) {
    const accessDocId = `${cleanTenant}_${uid}`;
    tasks.push(
      saveDocToFirebaseServer('tenant_board_access', accessDocId, {
        id: accessDocId,
        tenantId: cleanTenant,
        memberId: info.memberId,
        uid,
        active: true,
      }).catch(() => false)
    );
  }
  for (const staleDocId of inactiveKnownDocIds) {
    tasks.push(
      deleteDocFromFirebaseServer('tenant_board_access', staleDocId, cleanTenant).catch(() => false)
    );
  }
  if (tasks.length === 0) return true;
  const results = await Promise.all(tasks);
  return results.every(Boolean);
}

/**
 * Persists the association's current & operational financial balance snapshot strictly inside the
 * board-member & admin-only Firestore collection `tenant_financial_balances/{tenantId}`.
 */
export async function syncTenantFinancialBalanceToFirebaseServer(
  tenantId: string,
  currentBalance: number,
  operationalBalance?: number
): Promise<boolean> {
  const cleanTenant = sanitizeTenantId(tenantId);
  if (!cleanTenant) return false;
  const safeCurrent = Number.isFinite(Number(currentBalance)) ? Number(currentBalance) : 0;
  const safeOperational = Number.isFinite(Number(operationalBalance))
    ? Number(operationalBalance)
    : safeCurrent;
  return saveDocToFirebaseServer('tenant_financial_balances', cleanTenant, {
    id: cleanTenant,
    tenantId: cleanTenant,
    currentBalance: safeCurrent,
    operationalBalance: safeOperational,
  }).catch(() => false);
}

