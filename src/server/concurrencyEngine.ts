import zlib from 'zlib';
import type { IncomingMessage, ServerResponse } from 'http';
import { applyCorsAndSecurityHeaders } from './securityMiddleware';

/**
 * SYOMAX High-Concurrency Server Engine
 *
 * Provides zero-dependency concurrency primitives for high-traffic workloads:
 * 1. Singleflight promise coalescing (eliminates Firestore thundering herds)
 * 2. Per-tenant async FIFO write locks (eliminates concurrent financial lost updates)
 * 3. Bounded TTL idempotency registry (prevents duplicate financial operations)
 * 4. Bounded LRU memory cache with byte/entry caps (hot images, SEO HTML, read projections)
 * 5. Global & per-tenant cache version counters for instant write-through invalidation
 * 6. Public `?force=true` cooldown guard (protects Firestore daily read quota)
 * 7. Pre-serialized + pre-gzipped public JSON response cache
 */

// ============================================================================
// 1. Singleflight Promise Coalescing
// ============================================================================
const inFlightPromises = new Map<string, Promise<any>>();

export function singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightPromises.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = (async () => {
    try {
      return await fn();
    } finally {
      if (inFlightPromises.get(key) === promise) {
        inFlightPromises.delete(key);
      }
    }
  })();
  inFlightPromises.set(key, promise);
  return promise;
}

// ============================================================================
// 2. Per-Key Async FIFO Write Mutex (Zero Lost Updates on Concurrent Writes)
// ============================================================================
const writeLockChains = new Map<string, Promise<void>>();

export async function withTenantWriteLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeLockChains.get(lockKey) || Promise.resolve();
  let releaseCurrent!: () => void;
  const currentDone = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.then(() => currentDone);
  writeLockChains.set(lockKey, tail);

  await previous;
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (writeLockChains.get(lockKey) === tail) {
      writeLockChains.delete(lockKey);
    }
  }
}

// ============================================================================
// 3. Bounded TTL Idempotency Registry (Prevents Duplicate Financial Writes)
// ============================================================================
interface IdempotencyEntry {
  operationId: string;
  operation: any;
  expiresAt: number;
}

const idempotencyMap = new Map<string, IdempotencyEntry>();
const IDEMPOTENCY_MAX_ENTRIES = 5000;
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

export function getIdempotentOperation(tenantId: string, rawKey?: string | null): IdempotencyEntry | null {
  const key = String(rawKey || '').trim();
  if (!key) return null;
  const fullKey = `${tenantId}::${key}`;
  const entry = idempotencyMap.get(fullKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    idempotencyMap.delete(fullKey);
    return null;
  }
  return entry;
}

export function recordIdempotentOperation(
  tenantId: string,
  rawKey: string | null | undefined,
  operation: any
): void {
  const key = String(rawKey || '').trim();
  if (!key || !operation?.id) return;
  const fullKey = `${tenantId}::${key}`;
  const now = Date.now();
  if (idempotencyMap.size >= IDEMPOTENCY_MAX_ENTRIES) {
    // Evict expired first, then oldest (Map preserves insertion order)
    for (const [k, v] of idempotencyMap.entries()) {
      if (v.expiresAt <= now) {
        idempotencyMap.delete(k);
      }
      if (idempotencyMap.size < IDEMPOTENCY_MAX_ENTRIES * 0.85) break;
    }
    if (idempotencyMap.size >= IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = idempotencyMap.keys().next().value;
      if (oldest !== undefined) idempotencyMap.delete(oldest);
    }
  }
  idempotencyMap.set(fullKey, {
    operationId: String(operation.id),
    operation,
    expiresAt: now + IDEMPOTENCY_TTL_MS,
  });
}

// ============================================================================
// 4. Public `?force=true` Cooldown Guard (Protects Firestore Quota)
// ============================================================================
const publicForceCooldownMap = new Map<string, number>();

/**
 * Allows authenticated admins to force-sync immediately, while rate-limiting
 * unauthenticated public `?force=true` query parameters to prevent read storms.
 */
export function shouldAllowForceReconcile(
  scopeKey: string,
  requestedForce: boolean,
  isAuthenticatedAdmin: boolean,
  publicCooldownMs = 60_000
): boolean {
  if (!requestedForce) return false;
  const now = Date.now();
  const effectiveKey = isAuthenticatedAdmin ? `admin:${scopeKey}` : scopeKey;
  const effectiveCooldown = isAuthenticatedAdmin ? 15_000 : publicCooldownMs;
  const last = publicForceCooldownMap.get(effectiveKey) || 0;
  if (now - last < effectiveCooldown) {
    return false;
  }
  publicForceCooldownMap.set(effectiveKey, now);
  if (publicForceCooldownMap.size > 2000) {
    const oldest = publicForceCooldownMap.keys().next().value;
    if (oldest !== undefined) publicForceCooldownMap.delete(oldest);
  }
  return true;
}

// ============================================================================
// 5. Global & Per-Tenant Write-Through Cache Version Counter
// ============================================================================
let globalProjectionVersion = 1;
const tenantVersionMap = new Map<string, number>();

export function getGlobalProjectionVersion(): number {
  return globalProjectionVersion;
}

export function getTenantProjectionVersion(tenantId: string): number {
  return tenantVersionMap.get(tenantId) || 0;
}

export function bumpTenantProjectionVersion(tenantId?: string): void {
  globalProjectionVersion++;
  if (tenantId) {
    tenantVersionMap.set(tenantId, (tenantVersionMap.get(tenantId) || 0) + 1);
  }
}

// ============================================================================
// 6. Bounded LRU Cache (Supports both maxEntries and maxBytes caps)
// ============================================================================
interface LruNode<V> {
  value: V;
  bytes: number;
  expiresAt: number;
}

export class BoundedLruCache<V> {
  private map = new Map<string, LruNode<V>>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(options: { maxEntries: number; maxBytes?: number }) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.maxBytes = options.maxBytes ?? Number.MAX_SAFE_INTEGER;
  }

  get(key: string): V | undefined {
    const node = this.map.get(key);
    if (!node) return undefined;
    if (node.expiresAt > 0 && node.expiresAt <= Date.now()) {
      this.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, node);
    return node.value;
  }

  set(key: string, value: V, options?: { ttlMs?: number; bytes?: number }): void {
    const bytes = Math.max(0, options?.bytes ?? 0);
    if (bytes > this.maxBytes) return;

    if (this.map.has(key)) {
      this.delete(key);
    }

    const expiresAt = options?.ttlMs ? Date.now() + options.ttlMs : 0;
    this.map.set(key, { value, bytes, expiresAt });
    this.totalBytes += bytes;

    while (this.map.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }
  }

  delete(key: string): void {
    const node = this.map.get(key);
    if (!node) return;
    this.totalBytes = Math.max(0, this.totalBytes - node.bytes);
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  stats(): { entries: number; totalBytes: number } {
    return { entries: this.map.size, totalBytes: this.totalBytes };
  }
}

// ============================================================================
// 7. Pre-Serialized + Pre-Gzipped Public JSON Response Cache
// ============================================================================
interface CachedJsonBuffers {
  utf8: Buffer;
  gzip: Buffer | null;
}

const publicJsonBufferCache = new BoundedLruCache<CachedJsonBuffers>({
  maxEntries: 512,
  maxBytes: 32 * 1024 * 1024, // 32 MB cap
});

export function sendCachedPublicJson(
  req: IncomingMessage | undefined,
  res: ServerResponse,
  cacheKey: string,
  buildPayload: () => any,
  ttlMs = 15_000
): boolean {
  let entry = publicJsonBufferCache.get(cacheKey);
  if (!entry) {
    const payload = buildPayload();
    const utf8 = Buffer.from(JSON.stringify(payload), 'utf8');
    const gzip = utf8.length >= 1024 ? zlib.gzipSync(utf8, { level: 6 }) : null;
    entry = { utf8, gzip };
    publicJsonBufferCache.set(cacheKey, entry, {
      ttlMs,
      bytes: utf8.length + (gzip ? gzip.length : 0),
    });
  }

  applyCorsAndSecurityHeaders(req, res, { isApi: true });
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');

  const acceptEncoding = String(req?.headers?.['accept-encoding'] || '');
  if (entry.gzip && acceptEncoding.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', entry.gzip.length);
    res.end(entry.gzip);
  } else {
    res.setHeader('Content-Length', entry.utf8.length);
    res.end(entry.utf8);
  }
  return true;
}
