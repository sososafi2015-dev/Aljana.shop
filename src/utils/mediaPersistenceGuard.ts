/**
 * Unified Media Persistence Guard & Monotonic Anti-Rollback Engine for SYOMAX.
 *
 * Prevents older Firestore snapshots, IndexedDB cache replays, or stale server responses
 * from reverting newly uploaded images/videos across all platform sections while still
 * allowing genuinely newer updates from any device/browser to synchronize immediately.
 */

import { deleteFromFirebaseStorage } from '../firebase';
import { registerCacheResetter } from './cacheSyncManager';

const GUARD_STORAGE_PREFIX = 'syomax_mutation_guard_v1:';
/**
 * Maximum window during which a local write guard can suppress an immediately
 * stale in-flight echo from server/cache. After this window expires, authoritative
 * Firebase/server snapshots are ALWAYS accepted so cross-device updates, reloads,
 * and clock skew can never be blocked by old localStorage timestamps.
 */
const LOCAL_MUTATION_GUARD_TTL_MS = 20_000;

interface MutationGuardEntry {
  ts: number;
  recordedAt: number;
}

const inMemoryMutationGuard = new Map<string, MutationGuardEntry>();
const inFlightMutationSeq = new Map<string, number>();

export function clearAllLocalMutationGuards(): void {
  inMemoryMutationGuard.clear();
  inFlightMutationSeq.clear();
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(GUARD_STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        try {
          localStorage.removeItem(key);
        } catch {}
      }
    } catch {}
  }
}

registerCacheResetter(clearAllLocalMutationGuards);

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
    return value > 86_400_000 ? value : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 1_000_000_000_000) return numeric;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 86_400_000 ? parsed : 0;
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
    if (typeof obj._seconds === 'number') {
      return obj._seconds * 1000 + Math.floor((Number(obj._nanoseconds) || 0) / 1_000_000);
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

function isGuardEntryActive(entry: MutationGuardEntry | undefined): boolean {
  if (!entry || !Number.isFinite(entry.ts) || entry.ts <= 0) return false;
  const ageMs = Date.now() - entry.recordedAt;
  // Expire if older than TTL or if local clock jumped backwards significantly
  return ageMs >= -5_000 && ageMs <= LOCAL_MUTATION_GUARD_TTL_MS;
}

export function getLocalMutationTimestamp(scopeKey: string): number {
  const cleanKey = String(scopeKey || '').trim();
  if (!cleanKey) return 0;

  let activeEntry = inMemoryMutationGuard.get(cleanKey);
  if (activeEntry && !isGuardEntryActive(activeEntry)) {
    inMemoryMutationGuard.delete(cleanKey);
    activeEntry = undefined;
  }

  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    const storageKey = `${GUARD_STORAGE_PREFIX}${cleanKey}`;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        let parsedEntry: MutationGuardEntry | null = null;
        if (raw.startsWith('{')) {
          const obj = JSON.parse(raw);
          if (obj && typeof obj.ts === 'number' && typeof obj.recordedAt === 'number') {
            parsedEntry = { ts: obj.ts, recordedAt: obj.recordedAt };
          }
        } else {
          const legacyNum = Number(raw);
          if (Number.isFinite(legacyNum) && legacyNum > 0) {
            parsedEntry = { ts: legacyNum, recordedAt: legacyNum };
          }
        }

        if (parsedEntry && isGuardEntryActive(parsedEntry)) {
          if (!activeEntry || parsedEntry.ts > activeEntry.ts) {
            activeEntry = parsedEntry;
            inMemoryMutationGuard.set(cleanKey, parsedEntry);
          }
        } else {
          // Prune expired legacy/stale guard so it never accumulates or blocks future syncs
          localStorage.removeItem(storageKey);
        }
      }
    } catch {}
  }

  return activeEntry ? activeEntry.ts : 0;
}

export function recordLocalMutationTimestamp(scopeKey: string, tsMs?: number | string): number {
  const cleanKey = String(scopeKey || '').trim();
  const now = Date.now();
  if (!cleanKey) return now;
  const parsed = tsMs !== undefined ? parseTimestampMs(tsMs) : now;
  const prev = getLocalMutationTimestamp(cleanKey);
  const next = Math.max(prev, parsed || now);
  const entry: MutationGuardEntry = { ts: next, recordedAt: now };
  inMemoryMutationGuard.set(cleanKey, entry);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`${GUARD_STORAGE_PREFIX}${cleanKey}`, JSON.stringify(entry));
    } catch {}
  }
  return next;
}

export function clearLocalMutationTimestamp(scopeKey: string): void {
  const cleanKey = String(scopeKey || '').trim();
  if (!cleanKey) return;
  inMemoryMutationGuard.delete(cleanKey);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(`${GUARD_STORAGE_PREFIX}${cleanKey}`);
    } catch {}
  }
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
 * Returns true ONLY if an incoming snapshot/fetch payload is strictly older than an active
 * recent local mutation (within LOCAL_MUTATION_GUARD_TTL_MS) or strictly older than a
 * timestamped in-memory record.
 *
 * Once the short post-write grace window expires, authoritative Firebase/server snapshots
 * are never blocked by localStorage.
 */
export function isIncomingSnapshotStale(
  scopeKey: string,
  incomingTs: unknown,
  currentInMemoryTs?: unknown
): boolean {
  const localGuardTs = getLocalMutationTimestamp(scopeKey);
  const currentTs = parseTimestampMs(currentInMemoryTs);
  const incomingMs = parseTimestampMs(incomingTs);

  // During the short post-write grace window, protect against stale or untimestamped echoes
  if (localGuardTs > 0) {
    if (incomingMs <= 0) return true;
    if (incomingMs + 500 < localGuardTs) return true;
  }

  // Outside the grace window, only reject if BOTH payloads carry valid timestamps and incoming is older
  if (currentTs > 0 && incomingMs > 0 && incomingMs + 500 < currentTs) {
    return true;
  }

  return false;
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
