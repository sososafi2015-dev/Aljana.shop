/**
 * Unified Media Persistence Guard & Monotonic Anti-Rollback Engine for SYOMAX.
 *
 * Prevents older Firestore snapshots, IndexedDB cache replays, or stale server responses
 * from reverting newly uploaded images/videos across all platform sections while still
 * allowing genuinely newer updates from any device/browser to synchronize immediately.
 */

import { deleteFromFirebaseStorage } from '../firebase';

const GUARD_STORAGE_PREFIX = 'syomax_mutation_guard_v1:';
const inMemoryMutationTs = new Map<string, number>();
const inFlightMutationSeq = new Map<string, number>();

const PROTECTED_DEFAULT_PATTERNS = [
  '/syomax-logo',
  '/donations-cover',
  'images.unsplash.com',
  'unsplash.com',
  '/assets/',
];

export function parseTimestampMs(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 ? value : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 1_000_000_000_000) return numeric;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  if (typeof value === 'object') {
    const obj = value as any;
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = obj.toMillis();
        return Number.isFinite(ms) && ms > 0 ? ms : 0;
      } catch {
        return 0;
      }
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000 + Math.floor((Number(obj.nanoseconds) || 0) / 1_000_000);
    }
  }
  return 0;
}

export function extractRecordTimestampMs(record: any): number {
  if (!record || typeof record !== 'object') return 0;
  return Math.max(
    parseTimestampMs(record._updatedAt),
    parseTimestampMs(record.updatedAt),
    parseTimestampMs(record.lastUpdated),
    parseTimestampMs(record.createdAt)
  );
}

export function getLocalMutationTimestamp(scopeKey: string): number {
  const cleanKey = String(scopeKey || '').trim();
  if (!cleanKey) return 0;
  let ts = inMemoryMutationTs.get(cleanKey) || 0;
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const stored = Number(localStorage.getItem(`${GUARD_STORAGE_PREFIX}${cleanKey}`) || '0');
      if (Number.isFinite(stored) && stored > ts) {
        ts = stored;
        inMemoryMutationTs.set(cleanKey, ts);
      }
    } catch {}
  }
  return ts;
}

export function recordLocalMutationTimestamp(scopeKey: string, tsMs?: number | string): number {
  const cleanKey = String(scopeKey || '').trim();
  if (!cleanKey) return Date.now();
  const parsed = tsMs !== undefined ? parseTimestampMs(tsMs) : Date.now();
  const prev = getLocalMutationTimestamp(cleanKey);
  const next = Math.max(prev, parsed || Date.now());
  inMemoryMutationTs.set(cleanKey, next);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`${GUARD_STORAGE_PREFIX}${cleanKey}`, String(next));
    } catch {}
  }
  return next;
}

export function beginMutationSequence(scopeKey: string): number {
  const cleanKey = String(scopeKey || '').trim();
  const next = (inFlightMutationSeq.get(cleanKey) || 0) + 1;
  inFlightMutationSeq.set(cleanKey, next);
  return next;
}

export function isLatestMutationSequence(scopeKey: string, seq: number): boolean {
  const cleanKey = String(scopeKey || '').trim();
  return (inFlightMutationSeq.get(cleanKey) || 0) === seq;
}

/**
 * Returns true if an incoming snapshot/fetch payload is strictly older than our
 * recorded local mutation timestamp or current in-memory timestamp.
 * Uses a small 500ms tolerance for equal-millisecond server/client round-trips,
 * while strictly rejecting any snapshot older than a completed local write.
 */
export function isIncomingSnapshotStale(
  scopeKey: string,
  incomingTs: unknown,
  currentInMemoryTs?: unknown
): boolean {
  const localGuardTs = getLocalMutationTimestamp(scopeKey);
  const currentTs = parseTimestampMs(currentInMemoryTs);
  const baselineTs = Math.max(localGuardTs, currentTs);
  if (baselineTs <= 0) return false;

  const incomingMs = parseTimestampMs(incomingTs);
  // If we have a real local/current timestamp and the incoming payload has NO timestamp at all,
  // treat it as stale so an untimestamped seed/legacy snapshot cannot overwrite fresh data.
  if (incomingMs <= 0) return true;

  return incomingMs + 500 < baselineTs;
}

export function isPermanentMediaUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/api/images/') ||
    trimmed.startsWith('/api/videos/') ||
    trimmed.startsWith('/')
  );
}

export function isCloudPermanentMediaUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('https://firebasestorage.googleapis.com/') ||
    trimmed.startsWith('https://storage.googleapis.com/')
  );
}

/**
 * Verifies that an uploaded media URL is actually reachable (HTTP 200/206) before
 * persisting its reference or cleaning up an old replaced asset.
 */
export async function verifyMediaUrlAccessible(
  url: string,
  options?: { isVideo?: boolean; timeoutMs?: number }
): Promise<boolean> {
  if (!isPermanentMediaUrl(url)) return false;
  if (typeof fetch === 'undefined') return true;

  const timeoutMs = options?.timeoutMs ?? 8000;
  const isVideo = Boolean(options?.isVideo) || url.includes('/api/videos/');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // First attempt HEAD (fastest for images & Firebase Storage URLs)
      const headRes = await fetch(url, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (headRes.ok) {
        return true;
      }
      // Some endpoints or CORS configs disallow HEAD; retry with lightweight ranged GET
      if (headRes.status === 405 || headRes.status === 403 || isVideo) {
        const rangeRes = await fetch(url, {
          method: 'GET',
          headers: isVideo ? { Range: 'bytes=0-63' } : undefined,
          cache: 'no-store',
          signal: controller.signal,
        });
        return rangeRes.ok || rangeRes.status === 206;
      }
      return false;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // If browser CORS blocks fetch on an external Firebase Storage URL while image loads via <img>,
    // verify via Image element load when in browser and not a video.
    if (!isVideo && typeof window !== 'undefined' && typeof Image !== 'undefined') {
      return await new Promise<boolean>((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(false), timeoutMs);
        img.onload = () => {
          clearTimeout(timer);
          resolve(true);
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve(false);
        };
        img.src = url;
      });
    }
    return false;
  }
}

function isProtectedDefaultAsset(url: string): boolean {
  const lower = url.toLowerCase();
  return PROTECTED_DEFAULT_PATTERNS.some((pattern) => lower.includes(pattern));
}

/**
 * Safely deletes an old Firebase Storage file ONLY AFTER:
 * 1. The new URL is verified permanent and accessible.
 * 2. The new URL is strictly different from the old URL.
 * 3. The old URL is a user-uploaded Firebase Storage URL (never a default/shared asset).
 * Failures during old-file cleanup are intentionally non-fatal.
 */
export async function safeDeleteOldStorageFileIfReplaced(
  oldUrl?: string | null,
  newUrl?: string | null
): Promise<boolean> {
  if (!oldUrl || !newUrl) return false;
  const cleanOld = String(oldUrl).trim();
  const cleanNew = String(newUrl).trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return false;
  if (!isPermanentMediaUrl(cleanNew)) return false;
  if (!isCloudPermanentMediaUrl(cleanOld)) return false;
  if (isProtectedDefaultAsset(cleanOld)) return false;

  const newReachable = await verifyMediaUrlAccessible(cleanNew);
  if (!newReachable) return false;

  try {
    return await deleteFromFirebaseStorage(cleanOld);
  } catch {
    return false;
  }
}
