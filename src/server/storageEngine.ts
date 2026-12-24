import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { applyCorsAndSecurityHeaders, validateSafeUploadedBuffer } from './securityMiddleware';
import { getPersistentMirrorDirs } from './persistentSecretsVault';

export const COLD_EPOCH_ISO = '1970-01-01T00:00:00.000Z';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const IMAGES_DIR = path.join(DATA_DIR, 'images');
export const VIDEOS_DIR = path.join(DATA_DIR, 'videos');
export const THUMBNAILS_DIR = path.join(DATA_DIR, 'thumbnails');
export const CHUNKS_DIR = path.join(DATA_DIR, 'chunks');

let storageDirsEnsured = false;

export function ensureStorageDirectories(): void {
  if (storageDirsEnsured) return;
  for (const dir of [DATA_DIR, IMAGES_DIR, VIDEOS_DIR, THUMBNAILS_DIR, CHUNKS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  storageDirsEnsured = true;
}

function getRelativeDataPath(absPath: string): string | null {
  const rel = path.relative(DATA_DIR, absPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return rel;
}

export function mirrorBinaryFileToVault(
  subdir: 'images' | 'videos' | 'thumbnails',
  filename: string,
  buffer: Buffer
): void {
  if (!filename || !Buffer.isBuffer(buffer) || buffer.length === 0) return;
  const safeName = path.basename(filename);
  const dirs = getPersistentMirrorDirs();
  for (const rootDir of dirs) {
    try {
      const targetDir = path.join(rootDir, 'vault_media', subdir);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const targetPath = path.join(targetDir, safeName);
      if (fs.existsSync(targetPath)) {
        try {
          const st = fs.statSync(targetPath);
          if (st.size === buffer.length) continue;
        } catch {}
      }
      const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, targetPath);
    } catch {
      // Best-effort mirror to next candidate directory
    }
  }
}

export function readBinaryFileFromVault(
  subdir: 'images' | 'videos' | 'thumbnails',
  filename: string
): Buffer | null {
  if (!filename) return null;
  const safeName = path.basename(filename);
  const dirs = getPersistentMirrorDirs();
  for (const rootDir of dirs) {
    try {
      const targetPath = path.join(rootDir, 'vault_media', subdir, safeName);
      if (fs.existsSync(targetPath)) {
        const buf = fs.readFileSync(targetPath);
        if (buf && buf.length > 0) return buf;
      }
    } catch {
      // Continue trying remaining mirror directories
    }
  }
  return null;
}

export function findBinaryFilePathInVault(
  subdir: 'images' | 'videos' | 'thumbnails',
  filename: string
): string | null {
  if (!filename) return null;
  const safeName = path.basename(filename);
  const dirs = getPersistentMirrorDirs();
  for (const rootDir of dirs) {
    try {
      const targetPath = path.join(rootDir, 'vault_media', subdir, safeName);
      if (fs.existsSync(targetPath)) {
        const st = fs.statSync(targetPath);
        if (st.isFile() && st.size > 0) return targetPath;
      }
    } catch {}
  }
  return null;
}

function extractJsonSnapshotTimestampMs(parsed: any): number {
  if (!parsed || typeof parsed !== 'object') return 0;
  const parseTs = (val: unknown): number => {
    if (typeof val === 'number' && Number.isFinite(val) && val > 1_000_000_000_000) return val;
    if (typeof val === 'string' && val.trim()) {
      const ms = Date.parse(val.trim());
      if (Number.isFinite(ms) && ms > 0) return ms;
    }
    return 0;
  };
  let best = Math.max(
    parseTs(parsed._updatedAt),
    parseTs(parsed.updatedAt),
    parseTs(parsed.lastUpdated),
    parseTs(parsed.updated_at)
  );
  if (best > 0) return best;

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.activities)
    ? parsed.activities
    : Array.isArray(parsed.campaigns)
    ? parsed.campaigns
    : Array.isArray(parsed.polls)
    ? parsed.polls
    : Array.isArray(parsed.tutorials)
    ? parsed.tutorials
    : Array.isArray(parsed.tenants)
    ? parsed.tenants
    : Array.isArray(parsed.videos)
    ? parsed.videos
    : null;

  if (list) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const ts = Math.max(
        parseTs(item._updatedAt),
        parseTs(item.updatedAt),
        parseTs(item.lastUpdated),
        parseTs(item.submittedAt),
        parseTs(item.createdAt)
      );
      if (ts > best) best = ts;
    }
  }
  return best;
}

function mirrorJsonToPersistentVault(absPath: string, serialized: string): void {
  const rel = getRelativeDataPath(absPath);
  if (!rel) return;
  const dirs = getPersistentMirrorDirs();
  for (const rootDir of dirs) {
    try {
      const targetPath = path.join(rootDir, 'vault_data', rel);
      const targetDir = path.dirname(targetPath);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
      fs.writeFileSync(tmpPath, serialized, 'utf-8');
      fs.renameSync(tmpPath, targetPath);
    } catch {
      // Best-effort mirror to next candidate directory
    }
  }
}

/**
 * Normalizes a tenant ID to a safe filesystem key
 */
export function normalizeTenantId(tenantId?: string | null): string {
  if (!tenantId || tenantId.trim() === '' || tenantId === 'default' || tenantId === 'master' || tenantId === 'portal') {
    return 'tenant_nour';
  }
  const clean = tenantId.replace(/[^a-zA-Z0-9_-]/g, '').trim();
  return clean || 'tenant_nour';
}

export type OffloadCloudBackupHook = (params: {
  filename: string;
  buffer: Buffer;
  mimeType: string;
  url: string;
  category: string;
}) => void;

function getOffloadCloudBackupHook(): OffloadCloudBackupHook | null {
  return ((globalThis as any)['__syomax_offload_cloud_backup_hook__'] as OffloadCloudBackupHook | null) || null;
}

export function registerOffloadCloudBackupHook(hook: OffloadCloudBackupHook): void {
  (globalThis as any)['__syomax_offload_cloud_backup_hook__'] = hook;
}

/**
 * Offloads a single base64 Data URL (image, PDF, document, or video) to permanent disk storage
 * + outside-release persistent vault mirror + Cloud Firestore backup hook,
 * and returns its permanent `/api/images/...` or `/api/videos/stream/...` URL.
 */
export function offloadBase64ToDisk(dataUrl: string, prefix = 'media'): string {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return dataUrl;
  }

  try {
    ensureStorageDirectories();
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return dataUrl;

    const header = dataUrl.slice(0, commaIdx);
    const base64Payload = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/^data:([^;]+);base64$/i);
    if (!mimeMatch || !base64Payload) return dataUrl;

    const mimeType = mimeMatch[1].toLowerCase().split(';')[0].trim();
    if (mimeType.includes('svg') || mimeType.includes('html') || mimeType.includes('javascript') || mimeType.includes('xml')) {
      return '';
    }

    const buffer = Buffer.from(base64Payload, 'base64');
    if (buffer.length === 0) return '';

    const check = validateSafeUploadedBuffer(buffer, mimeType, '', {
      allowVideo: mimeType.startsWith('video/'),
    });
    if (!check.ok) {
      console.warn('[StorageEngine] Rejected unsafe embedded base64 media:', check.error);
      return '';
    }

    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);

    if (check.kind === 'video') {
      const ext = check.ext || '.mp4';
      const videoId = `vid-${hash}`;
      const filename = `${videoId}${ext}`;
      const filePath = path.join(VIDEOS_DIR, filename);
      if (!fs.existsSync(filePath)) {
        const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpPath, buffer);
        fs.renameSync(tmpPath, filePath);
      }
      mirrorBinaryFileToVault('videos', filename, buffer);
      const videoUrl = `/api/videos/stream/${videoId}`;
      try {
        getOffloadCloudBackupHook()?.({
          filename,
          buffer,
          mimeType: check.mime,
          url: videoUrl,
          category: 'videos',
        });
      } catch {}
      return videoUrl;
    }

    const ext = check.ext || '.jpg';
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'media';
    const filename = `${safePrefix}-${hash}${ext}`;
    const filePath = path.join(IMAGES_DIR, filename);

    if (!fs.existsSync(filePath)) {
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, filePath);
    }
    mirrorBinaryFileToVault('images', filename, buffer);

    const imageUrl = `/api/images/${filename}`;
    try {
      getOffloadCloudBackupHook()?.({
        filename,
        buffer,
        mimeType: check.mime,
        url: imageUrl,
        category: safePrefix || 'images',
      });
    } catch {}

    return imageUrl;
  } catch (err) {
    console.error('[StorageEngine] Failed to offload base64 media to disk:', err);
    return dataUrl;
  }
}

/**
 * Recursively traverses any JSON payload (objects/arrays) and offloads all embedded `data:` strings
 * into permanent disk files under `/data/images` or `/data/videos`.
 */
export function offloadEmbeddedMediaDeep<T>(input: T, keyHint = 'media'): T {
  if (!input) return input;

  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      return offloadBase64ToDisk(input, keyHint) as unknown as T;
    }
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item, idx) => offloadEmbeddedMediaDeep(item, `${keyHint}_${idx}`)) as unknown as T;
  }

  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input as Record<string, any>)) {
      out[k] = offloadEmbeddedMediaDeep(v, k);
    }
    return out as T;
  }

  return input;
}

interface DiskCacheEntry<T> {
  data: T;
  mtimeMs: number;
  checkedAt?: number;
  vaultCheckedAt?: number;
}

const diskCacheMap = new Map<string, DiskCacheEntry<any>>();
const STAT_RECHECK_INTERVAL_MS = 1000;
const VAULT_CHECK_INTERVAL_MS = 60_000;

/**
 * Reads a JSON file from disk and outside-release persistent vault mirrors,
 * automatically selecting the newest valid copy by logical timestamp (falling back to mtimeMs)
 * and healing the primary disk file when a redeploy replaced `./data/*` with an older snapshot.
 */
export function readJsonFileSync<T>(filePath: string, fallbackFactory?: (() => T) | T): T {
  ensureStorageDirectories();
  const absPath = path.resolve(filePath);
  const now = Date.now();
  const cached = diskCacheMap.get(absPath);

  // Fast O(1) zero-syscall path: writes in this process update diskCacheMap immediately.
  if (cached && cached.checkedAt && now - cached.checkedAt < STAT_RECHECK_INTERVAL_MS) {
    return cached.data as T;
  }

  const rel = getRelativeDataPath(absPath);

  try {
    const primaryExists = fs.existsSync(absPath);
    const primaryStat = primaryExists ? fs.statSync(absPath) : null;

    if (
      cached &&
      primaryStat &&
      cached.mtimeMs === primaryStat.mtimeMs &&
      cached.vaultCheckedAt &&
      now - cached.vaultCheckedAt < VAULT_CHECK_INTERVAL_MS
    ) {
      cached.checkedAt = now;
      return cached.data as T;
    }

    type Candidate = { path: string; data: T; logicalTs: number; mtimeMs: number; isPrimary: boolean };
    const candidates: Candidate[] = [];

    const tryLoadCandidate = (candidatePath: string, isPrimary: boolean) => {
      try {
        if (!fs.existsSync(candidatePath)) return;
        const st = fs.statSync(candidatePath);
        if (!st.isFile() || st.size === 0) return;
        const raw = fs.readFileSync(candidatePath, 'utf-8');
        if (!raw || !raw.trim()) return;
        const parsed = JSON.parse(raw) as T;
        candidates.push({
          path: candidatePath,
          data: parsed,
          logicalTs: extractJsonSnapshotTimestampMs(parsed),
          mtimeMs: st.mtimeMs,
          isPrimary,
        });
      } catch {
        // Ignore corrupted candidate and rely on surviving healthy mirrors
      }
    };

    tryLoadCandidate(absPath, true);
    if (rel) {
      for (const rootDir of getPersistentMirrorDirs()) {
        tryLoadCandidate(path.join(rootDir, 'vault_data', rel), false);
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        if (b.logicalTs !== a.logicalTs) return b.logicalTs - a.logicalTs;
        if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
        return a.isPrimary ? -1 : 1;
      });

      const winner = candidates[0];

      // Heal primary disk file if the persistent mirror had newer data (e.g. after a redeploy)
      if (!winner.isPrimary) {
        try {
          const dir = path.dirname(absPath);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const tmpPath = `${absPath}.heal.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmpPath, JSON.stringify(winner.data, null, 2), 'utf-8');
          fs.renameSync(tmpPath, absPath);
        } catch {}
      }

      const finalMtime = fs.existsSync(absPath) ? fs.statSync(absPath).mtimeMs : winner.mtimeMs;
      const stampedNow = Date.now();
      diskCacheMap.set(absPath, {
        data: winner.data,
        mtimeMs: finalMtime,
        checkedAt: stampedNow,
        vaultCheckedAt: stampedNow,
      });
      return winner.data;
    }
  } catch (err) {
    console.error(`[StorageEngine] Error reading ${absPath}:`, err);
    const cached = diskCacheMap.get(absPath);
    if (cached) return cached.data as T;
  }

  if (typeof fallbackFactory === 'function') {
    return (fallbackFactory as () => T)();
  }
  return fallbackFactory as T;
}

/**
 * Writes a JSON file atomically to disk (offloading any embedded base64 media first),
 * mirrors it outside the release directory for redeploy durability,
 * and updates the mtime-verified cache immediately.
 */
export function writeJsonFileAtomicSync<T>(filePath: string, data: T, prefixHint = 'media'): T {
  ensureStorageDirectories();
  const absPath = path.resolve(filePath);
  const dir = path.dirname(absPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const sanitizedData = offloadEmbeddedMediaDeep(data, prefixHint);
  const serialized = JSON.stringify(sanitizedData, null, 2);
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;

  try {
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, serialized, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, absPath);

    mirrorJsonToPersistentVault(absPath, serialized);

    const stat = fs.statSync(absPath);
    const stampedNow = Date.now();
    diskCacheMap.set(absPath, {
      data: sanitizedData,
      mtimeMs: stat.mtimeMs,
      checkedAt: stampedNow,
      vaultCheckedAt: stampedNow,
    });
    return sanitizedData;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    console.error(`[StorageEngine] Failed atomic write to ${absPath}:`, err);
    throw err;
  }
}

/**
 * High-capacity JSON request body reader (supports up to 150MB payloads for batch syncs/media).
 */
export function readLargeJsonBody(req: IncomingMessage, maxBytes = 150 * 1024 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        reject(new Error(`حجم البيانات المرسلة يتجاوز الحد الأقصى المسموح به (${Math.round(maxBytes / (1024 * 1024))} ميجابايت)`));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (totalBytes === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        if (!raw.trim()) {
          resolve({});
          return;
        }
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('تنسيق البيانات المرسلة (JSON) غير صالح'));
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Computes storage statistics across images, videos, thumbnails, and JSON databases.
 */
export function getStorageSystemMetrics() {
  ensureStorageDirectories();
  const countDir = (dir: string) => {
    let filesCount = 0;
    let bytes = 0;
    try {
      if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir)) {
          if (name.includes('.tmp.')) continue;
          const p = path.join(dir, name);
          const st = fs.statSync(p);
          if (st.isFile()) {
            filesCount++;
            bytes += st.size;
          }
        }
      }
    } catch {}
    return { filesCount, bytes };
  };

  const images = countDir(IMAGES_DIR);
  const videos = countDir(VIDEOS_DIR);
  const thumbnails = countDir(THUMBNAILS_DIR);
  const dbs = countDir(DATA_DIR);

  const totalUsedBytes = images.bytes + videos.bytes + thumbnails.bytes + dbs.bytes;
  const totalQuotaBytes = 50 * 1024 * 1024 * 1024; // 50 GB scalable storage allocation

  return {
    status: 'healthy',
    engine: 'Permanent Disk & Object Storage Engine v2',
    imagesCount: images.filesCount,
    imagesBytes: images.bytes,
    videosCount: videos.filesCount,
    videosBytes: videos.bytes,
    thumbnailsCount: thumbnails.filesCount,
    thumbnailsBytes: thumbnails.bytes,
    databasesCount: dbs.filesCount,
    databasesBytes: dbs.bytes,
    totalUsedBytes,
    totalQuotaBytes,
    maxVideoSizeMB: 2048,
    maxImageSizeMB: 100,
    timestamp: new Date().toISOString(),
  };
}

export function sendNoCacheJson(
  res: ServerResponse,
  statusCode: number,
  payload: any,
  req?: IncomingMessage
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  applyCorsAndSecurityHeaders(req, res, { isApi: true });
  res.end(JSON.stringify(payload));
}
