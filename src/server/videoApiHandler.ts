import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import {
  DATA_DIR,
  VIDEOS_DIR,
  THUMBNAILS_DIR,
  CHUNKS_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
  mirrorBinaryFileToVault,
} from './storageEngine';
import {
  persistFileToCloudFirestore,
  restoreFileFromCloudFirestore,
  deleteMediaFileFromCloudFirestore,
  getDocFromFirebaseServer,
  authorizeTenantCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  hasTenantSectionPermission,
  validateSafeUploadedBuffer,
  resolveContainedPath,
  type VerifiedCaller,
} from './securityMiddleware';

export interface StoredVideoRecord {
  id: string;
  tenantId?: string;
  uploadedByUid?: string;
  activityId?: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  fileSizeFormatted: string;
  duration: number;
  durationFormatted: string;
  width: number;
  height: number;
  resolution: string;
  storageKey: string;
  cdnUrl: string;
  thumbnailUrl: string;
  fileName: string;
  thumbnailFileName?: string;
  processingStatus: 'uploading' | 'processing' | 'ready' | 'error';
  uploadedAt: string;
  isUploadedDirectly: boolean;
}

const REGISTRY_FILE = path.join(DATA_DIR, 'videos_registry.json');
const SAFE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{3,120}$/;

function ensureVideoDirectories() {
  ensureStorageDirectories();
  if (!fs.existsSync(REGISTRY_FILE)) {
    writeJsonFileAtomicSync(REGISTRY_FILE, []);
  }
}

export function loadVideosRegistry(): StoredVideoRecord[] {
  ensureVideoDirectories();
  const parsed = readJsonFileSync<StoredVideoRecord[]>(REGISTRY_FILE, () => []);
  return Array.isArray(parsed) ? parsed : [];
}

export function saveVideosRegistry(records: StoredVideoRecord[]) {
  ensureVideoDirectories();
  writeJsonFileAtomicSync(REGISTRY_FILE, records, 'video_thumb');
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes === 0) return '0 بايت';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} ميجابايت`;
  const kb = bytes / 1024;
  return `${Math.round(kb)} كيلوبايت`;
}

function formatDuration(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function getExtensionFromMime(mimeType: string, originalName: string): string {
  const lowerMime = (mimeType || '').toLowerCase();
  if (lowerMime.includes('webm')) return '.webm';
  if (lowerMime.includes('quicktime') || lowerMime.includes('mov')) return '.mov';
  if (lowerMime.includes('ogg')) return '.ogv';
  if (originalName) {
    const ext = path.extname(originalName).toLowerCase();
    if (['.mp4', '.webm', '.mov', '.m4v', '.ogv'].includes(ext)) {
      return ext;
    }
  }
  return '.mp4';
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

function isPlatformVideoCaller(caller: VerifiedCaller): boolean {
  return caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin';
}

function resolveVideoCallerTenant(
  caller: VerifiedCaller,
  req: IncomingMessage,
  bodyTenant?: unknown
): string {
  if (!isPlatformVideoCaller(caller)) {
    return normalizeTenantId(caller.tenantId);
  }
  const raw = String(bodyTenant || req.headers['x-tenant-id'] || 'tenant_nour').trim();
  return raw === 'portal' ? 'portal' : normalizeTenantId(raw || 'tenant_nour');
}

function readChunkOwnerTenant(videoChunkDir: string): string | null {
  try {
    const ownerFile = path.join(videoChunkDir, '.owner.json');
    if (!fs.existsSync(ownerFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(ownerFile, 'utf-8'));
    if (parsed && typeof parsed.tenantId === 'string' && parsed.tenantId.trim()) {
      const t = parsed.tenantId.trim();
      return t === 'portal' ? 'portal' : normalizeTenantId(t);
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

function writeChunkOwnerTenant(videoChunkDir: string, tenantId: string, uploadedByUid: string): void {
  try {
    const ownerFile = path.join(videoChunkDir, '.owner.json');
    if (!fs.existsSync(ownerFile)) {
      fs.writeFileSync(
        ownerFile,
        JSON.stringify({ tenantId, uploadedByUid, createdAt: new Date().toISOString() }),
        'utf-8'
      );
    }
  } catch {
    // Non-fatal
  }
}

function canCallerMutateExistingVideo(
  caller: VerifiedCaller,
  existingRecord?: StoredVideoRecord | null,
  chunkOwnerTenant?: string | null
): boolean {
  if (isPlatformVideoCaller(caller)) return true;
  const callerTenant = normalizeTenantId(caller.tenantId);
  if (existingRecord) {
    if (!existingRecord.tenantId) return false;
    const ownerTenant =
      existingRecord.tenantId === 'portal' ? 'portal' : normalizeTenantId(existingRecord.tenantId);
    return ownerTenant !== 'portal' && ownerTenant === callerTenant;
  }
  if (chunkOwnerTenant) {
    return chunkOwnerTenant !== 'portal' && chunkOwnerTenant === callerTenant;
  }
  return true;
}

function requireVideoManageAuth(req: IncomingMessage, res: ServerResponse): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول لإدارة ملفات الفيديو.', statusCode: 401 }, req);
    return null;
  }
  if (caller.role === 'master_super_admin' || caller.role === 'admin') {
    const reqTenantHeader = typeof req.headers['x-tenant-id'] === 'string'
      ? decodeURIComponent(req.headers['x-tenant-id'])
      : '';
    const effectiveTenant = caller.role === 'admin' ? caller.tenantId : (reqTenantHeader || 'tenant_nour');
    if (effectiveTenant && effectiveTenant !== '*' && effectiveTenant !== 'portal') {
      authorizeTenantCloudContextForCurrentRequest(effectiveTenant);
    }
    return caller;
  }
  if (caller.role === 'platform_sub_admin') {
    if (
      caller.platformPermissions?.content_manage ||
      caller.platformPermissions?.media_manage ||
      caller.platformPermissions?.associations_manage
    ) {
      return caller;
    }
  }
  if (caller.role === 'sub_admin') {
    if (
      hasTenantSectionPermission(caller, 'activities', 'canAdd') ||
      hasTenantSectionPermission(caller, 'activities', 'canEdit') ||
      hasTenantSectionPermission(caller, 'activities', 'canDelete') ||
      hasTenantSectionPermission(caller, 'campaigns', 'canAdd') ||
      hasTenantSectionPermission(caller, 'campaigns', 'canEdit') ||
      hasTenantSectionPermission(caller, 'campaigns', 'canDelete')
    ) {
      if (caller.tenantId && caller.tenantId !== '*' && caller.tenantId !== 'portal') {
        authorizeTenantCloudContextForCurrentRequest(caller.tenantId);
      }
      return caller;
    }
  }
  sendJson(res, 403, { success: false, error: 'ممنوع: لا تملك صلاحية رفع أو حذف ملفات الفيديو.', statusCode: 403 }, req);
  return null;
}

function readHeaderBytes(filePath: string, length = 4096): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Resolves a video file on disk by videoId even if registry is missing the entry
 */
function findPhysicalVideoFile(videoId: string): { filePath: string; fileName: string; mimeType: string } | null {
  ensureVideoDirectories();
  const safeId = path.basename(videoId);
  if (!safeId || safeId.includes('..') || safeId.includes('/') || safeId.includes('\\')) return null;
  for (const ext of ['.mp4', '.webm', '.mov', '.m4v', '.ogv']) {
    const candidate = `${safeId}${ext}`;
    const fullPath = resolveContainedPath(VIDEOS_DIR, candidate);
    if (fullPath && fs.existsSync(fullPath)) {
      const mimeType =
        ext === '.webm'
          ? 'video/webm'
          : ext === '.mov'
          ? 'video/quicktime'
          : ext === '.ogv'
          ? 'video/ogg'
          : 'video/mp4';
      return { filePath: fullPath, fileName: candidate, mimeType };
    }
  }
  return null;
}

export async function handleVideoApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/videos')) {
    return false;
  }

  ensureVideoDirectories();

  if (req.method === 'OPTIONS') {
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.statusCode = 204;
    res.end();
    return true;
  }

  const cleanPath = url.split('?')[0];

  // 1. POST /api/videos/thumbnail -> Upload Base64 JPEG Thumbnail to disk (Authenticated Admin)
  if (req.method === 'POST' && cleanPath === '/api/videos/thumbnail') {
    const caller = requireVideoManageAuth(req, res);
    if (!caller) return true;

    try {
      const parsed = await readLargeJsonBody(req, 25 * 1024 * 1024);
      const rawVideoId = String(parsed.videoId || '').trim();
      const dataUrl = String(parsed.dataUrl || '');
      if (!rawVideoId || !SAFE_VIDEO_ID_REGEX.test(rawVideoId) || !dataUrl) {
        sendJson(res, 400, { success: false, error: 'معرف الفيديو أو بيانات الصورة المصغرة غير صالحة.' }, req);
        return true;
      }

      const safeVideoId = rawVideoId;
      const effectiveTenant = resolveVideoCallerTenant(caller, req, parsed.tenantId);
      const existingRecords = loadVideosRegistry();
      const existingIdx = existingRecords.findIndex((r) => r.id === safeVideoId);
      const existingRecord = existingIdx !== -1 ? existingRecords[existingIdx] : null;
      const existingChunkDir = resolveContainedPath(CHUNKS_DIR, safeVideoId);
      const chunkOwner = existingChunkDir && fs.existsSync(existingChunkDir)
        ? readChunkOwnerTenant(existingChunkDir)
        : null;
      if (!canCallerMutateExistingVideo(caller, existingRecord, chunkOwner)) {
        sendJson(
          res,
          403,
          { success: false, error: 'ممنوع: لا يمكن تعديل الصورة المصغرة لفيديو يخص جمعية أخرى.' },
          req
        );
        return true;
      }

      const base64Match = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
      const declaredMime = base64Match ? base64Match[1] : 'image/jpeg';
      const base64Data = base64Match ? base64Match[2] : dataUrl.split(',')[1];

      if (!base64Data) {
        sendJson(res, 400, { success: false, error: 'Invalid base64 image data' }, req);
        return true;
      }

      const thumbBuffer = Buffer.from(base64Data, 'base64');
      const imgCheck = validateSafeUploadedBuffer(thumbBuffer, declaredMime, `${safeVideoId}.webp`, { allowVideo: false });
      if (!imgCheck.ok || imgCheck.kind !== 'image') {
        sendJson(res, 400, { success: false, error: imgCheck.ok ? 'نوع الصورة المصغرة غير مدعوم.' : imgCheck.error }, req);
        return true;
      }

      const thumbExt = imgCheck.ext || '.webp';
      const thumbFileName = `${safeVideoId}${thumbExt}`;
      const thumbPath = resolveContainedPath(THUMBNAILS_DIR, thumbFileName);
      if (!thumbPath) {
        sendJson(res, 400, { success: false, error: 'مسار الصورة غير صالح.' }, req);
        return true;
      }
      const tmpPath = `${thumbPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, thumbBuffer);
      fs.renameSync(tmpPath, thumbPath);
      mirrorBinaryFileToVault('thumbnails', thumbFileName, thumbBuffer);

      const thumbnailUrl = `/api/videos/thumbnail/${safeVideoId}`;

      if (existingIdx !== -1) {
        existingRecords[existingIdx].thumbnailUrl = thumbnailUrl;
        existingRecords[existingIdx].thumbnailFileName = thumbFileName;
        saveVideosRegistry(existingRecords);
      }

      const cloudPersisted = await persistFileToCloudFirestore(thumbBuffer, {
        filename: thumbFileName,
        originalName: thumbFileName,
        mimeType: imgCheck.mime,
        size: thumbBuffer.length,
        url: thumbnailUrl,
        tenantId: effectiveTenant,
        category: 'video_thumbnails',
        recordId: safeVideoId,
        uploadedBy: caller.displayName,
        uploadedByUid: caller.subjectId,
      }).catch(() => false);

      sendJson(
        res,
        200,
        {
          success: true,
          thumbnailUrl,
          thumbnailFileName: thumbFileName,
          fileId: thumbFileName,
          cloudPersisted,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'Failed to save thumbnail' }, req);
      return true;
    }
  }

  // 2. POST /api/videos/upload-chunk -> Chunked upload for large videos (Authenticated Admin)
  if (req.method === 'POST' && cleanPath === '/api/videos/upload-chunk') {
    const caller = requireVideoManageAuth(req, res);
    if (!caller) return true;

    req.setTimeout(15 * 60 * 1000);
    res.setTimeout(15 * 60 * 1000);

    try {
      const rawId = String(req.headers['x-video-id'] || '').trim();
      const videoId = rawId || `vid-${Date.now()}`;
      const chunkIndex = Number(req.headers['x-chunk-index'] ?? 0);
      const totalChunks = Number(req.headers['x-total-chunks'] ?? 1);

      if (
        !SAFE_VIDEO_ID_REGEX.test(videoId) ||
        !Number.isInteger(chunkIndex) ||
        chunkIndex < 0 ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > 5000 ||
        chunkIndex >= totalChunks
      ) {
        sendJson(res, 400, { success: false, error: 'بيانات جزء الفيديو أو المعرف غير صالحة' }, req);
        return true;
      }

      const videoChunkDir = resolveContainedPath(CHUNKS_DIR, videoId);
      if (!videoChunkDir) {
        sendJson(res, 400, { success: false, error: 'معرف الفيديو غير صالح.' }, req);
        return true;
      }
      const effectiveTenant = resolveVideoCallerTenant(caller, req);
      const existingRecord = loadVideosRegistry().find((r) => r.id === videoId) || null;
      const existingChunkOwner = fs.existsSync(videoChunkDir) ? readChunkOwnerTenant(videoChunkDir) : null;
      if (!canCallerMutateExistingVideo(caller, existingRecord, existingChunkOwner)) {
        sendJson(res, 403, { success: false, error: 'ممنوع: لا يمكن الكتابة فوق فيديو يخص جمعية أخرى.' }, req);
        return true;
      }
      if (!fs.existsSync(videoChunkDir)) {
        fs.mkdirSync(videoChunkDir, { recursive: true });
      }
      writeChunkOwnerTenant(videoChunkDir, effectiveTenant, caller.subjectId);

      const chunkFilePath = resolveContainedPath(
        videoChunkDir,
        `chunk_${String(chunkIndex).padStart(6, '0')}.part`
      );
      if (!chunkFilePath) {
        sendJson(res, 400, { success: false, error: 'رقم الجزء غير صالح.' }, req);
        return true;
      }

      const chunks: Buffer[] = [];
      let chunkBytes = 0;
      const MAX_CHUNK_BYTES = 50 * 1024 * 1024;

      await new Promise<void>((resolve, reject) => {
        req.on('data', (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          chunkBytes += buf.length;
          if (chunkBytes > MAX_CHUNK_BYTES) {
            reject(new Error('حجم الجزء الواحد كبير جدًا'));
            req.destroy();
            return;
          }
          chunks.push(buf);
        });
        req.on('end', () => resolve());
        req.on('error', (err) => reject(err));
      });

      const buffer = Buffer.concat(chunks);
      const tmpPart = `${chunkFilePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPart, buffer);
      fs.renameSync(tmpPart, chunkFilePath);

      sendJson(
        res,
        200,
        {
          success: true,
          videoId,
          chunkIndex,
          totalChunks,
          receivedBytes: buffer.length,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[VideoStorage] Chunk upload error:', err);
      sendJson(res, 500, { success: false, error: err?.message || 'فشل رفع جزء الفيديو إلى الخادم' }, req);
      return true;
    }
  }

  // 3. POST /api/videos/upload-complete -> Assemble chunks & verify magic bytes (Authenticated Admin)
  if (req.method === 'POST' && cleanPath === '/api/videos/upload-complete') {
    const caller = requireVideoManageAuth(req, res);
    if (!caller) return true;

    req.setTimeout(30 * 60 * 1000);
    res.setTimeout(30 * 60 * 1000);

    try {
      const body = await readLargeJsonBody(req, 10 * 1024 * 1024);
      const videoId = String(body.videoId || '').trim();
      const originalName = path.basename(String(body.originalName || 'activity-video.mp4'));
      const mimeType = String(body.mimeType || 'video/mp4');
      const activityId = body.activityId ? String(body.activityId) : undefined;
      const duration = Number(body.duration || 0);
      const width = Number(body.width || 1280);
      const height = Number(body.height || 720);
      const resolution = String(body.resolution || '720p HD');
      const hasThumb = Boolean(body.thumbnailSaved);
      const totalChunks = Number(body.totalChunks || 1);

      if (
        !SAFE_VIDEO_ID_REGEX.test(videoId) ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > 5000
      ) {
        sendJson(res, 400, { success: false, error: 'معرف الفيديو أو عدد الأجزاء غير صالح' }, req);
        return true;
      }

      const videoChunkDir = resolveContainedPath(CHUNKS_DIR, videoId);
      if (!videoChunkDir || !fs.existsSync(videoChunkDir)) {
        sendJson(res, 400, { success: false, error: 'لم يتم العثور على أجزاء الفيديو المرفوعة على الخادم' }, req);
        return true;
      }

      const effectiveTenant = resolveVideoCallerTenant(caller, req, body.tenantId);
      const existingRecord = loadVideosRegistry().find((r) => r.id === videoId) || null;
      const chunkOwner = readChunkOwnerTenant(videoChunkDir);
      if (!canCallerMutateExistingVideo(caller, existingRecord, chunkOwner)) {
        sendJson(res, 403, { success: false, error: 'ممنوع: لا يمكن إتمام رفع فيديو يخص جمعية أخرى.' }, req);
        return true;
      }

      const ext = getExtensionFromMime(mimeType, originalName);
      const fileName = `${videoId}${ext}`;
      const finalFilePath = resolveContainedPath(VIDEOS_DIR, fileName);
      if (!finalFilePath) {
        sendJson(res, 400, { success: false, error: 'اسم ملف الفيديو غير صالح.' }, req);
        return true;
      }
      const tmpFinalPath = `${finalFilePath}.tmp.${process.pid}.${Date.now()}`;

      let totalAssembledBytes = 0;
      const writeFd = fs.openSync(tmpFinalPath, 'w');
      try {
        for (let i = 0; i < totalChunks; i++) {
          const partPath = resolveContainedPath(videoChunkDir, `chunk_${String(i).padStart(6, '0')}.part`);
          if (!partPath || !fs.existsSync(partPath)) {
            throw new Error(`الجزء رقم ${i + 1} من ${totalChunks} مفقود، يرجى إعادة المحاولة.`);
          }
          const partBuffer = fs.readFileSync(partPath);
          fs.writeSync(writeFd, partBuffer);
          totalAssembledBytes += partBuffer.length;
        }
        fs.fsyncSync(writeFd);
      } finally {
        fs.closeSync(writeFd);
      }

      // Magic-byte validation of assembled video header before finalizing
      const headerBuf = readHeaderBytes(tmpFinalPath, 4096);
      const vidCheck = validateSafeUploadedBuffer(headerBuf, mimeType, originalName, { allowVideo: true });
      if (!vidCheck.ok || vidCheck.kind !== 'video') {
        try {
          if (fs.existsSync(tmpFinalPath)) fs.unlinkSync(tmpFinalPath);
        } catch {}
        sendJson(
          res,
          400,
          { success: false, error: vidCheck.ok ? 'صيغة الملف المرفوع ليست فيديو صالحاً.' : vidCheck.error },
          req
        );
        return true;
      }

      fs.renameSync(tmpFinalPath, finalFilePath);

      try {
        for (const f of fs.readdirSync(videoChunkDir)) {
          fs.unlinkSync(path.join(videoChunkDir, f));
        }
        fs.rmdirSync(videoChunkDir);
      } catch {}

      const streamUrl = `/api/videos/stream/${videoId}`;
      const thumbWebpPath = resolveContainedPath(THUMBNAILS_DIR, `${videoId}.webp`);
      const thumbJpgPath = resolveContainedPath(THUMBNAILS_DIR, `${videoId}.jpg`);
      const existingThumbName =
        thumbWebpPath && fs.existsSync(thumbWebpPath)
          ? `${videoId}.webp`
          : thumbJpgPath && fs.existsSync(thumbJpgPath)
          ? `${videoId}.jpg`
          : undefined;
      const thumbExists = hasThumb || Boolean(existingThumbName);
      const thumbnailUrl = thumbExists ? `/api/videos/thumbnail/${videoId}` : '';

      const record: StoredVideoRecord = {
        id: videoId,
        tenantId: effectiveTenant,
        uploadedByUid: caller.subjectId,
        activityId,
        originalName,
        mimeType: vidCheck.mime,
        fileSize: totalAssembledBytes,
        fileSizeFormatted: formatBytes(totalAssembledBytes),
        duration,
        durationFormatted: formatDuration(duration),
        width,
        height,
        resolution,
        storageKey: `videos/${fileName}`,
        cdnUrl: streamUrl,
        thumbnailUrl,
        fileName,
        thumbnailFileName: thumbExists ? (existingThumbName || `${videoId}.webp`) : undefined,
        processingStatus: 'ready',
        uploadedAt: new Date().toISOString(),
        isUploadedDirectly: true,
      };

      const records = loadVideosRegistry();
      const filtered = records.filter((r) => r.id !== videoId);
      filtered.unshift(record);
      saveVideosRegistry(filtered);

      let cloudPersisted = false;
      try {
        const videoBuf =
          totalAssembledBytes <= 95 * 1024 * 1024
            ? fs.readFileSync(finalFilePath)
            : Buffer.alloc(0);
        if (videoBuf.length > 0) {
          mirrorBinaryFileToVault('videos', fileName, videoBuf);
          cloudPersisted = await persistFileToCloudFirestore(videoBuf, {
            filename: fileName,
            originalName,
            mimeType: record.mimeType,
            size: totalAssembledBytes,
            url: streamUrl,
            tenantId: effectiveTenant,
            category: 'videos',
            recordId: activityId || videoId,
            thumbnailUrl: record.thumbnailUrl,
            duration: record.duration,
            resolution: record.resolution,
            uploadedBy: caller.displayName,
            uploadedByUid: caller.subjectId,
          });
        }
      } catch {}

      sendJson(
        res,
        201,
        {
          success: true,
          video: record,
          fileId: fileName,
          cloudPersisted,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[VideoStorage] Complete chunked upload error:', err);
      sendJson(res, 500, { success: false, error: err?.message || 'فشل تجميع وحفظ ملف الفيديو على الخادم' }, req);
      return true;
    }
  }

  // 4. POST /api/videos/upload -> Direct Binary Stream Upload to Disk (Authenticated Admin)
  if (req.method === 'POST' && cleanPath === '/api/videos/upload') {
    const caller = requireVideoManageAuth(req, res);
    if (!caller) return true;

    req.setTimeout(30 * 60 * 1000);
    res.setTimeout(30 * 60 * 1000);

    try {
      const rawId = String(req.headers['x-video-id'] || '').trim();
      const videoId = rawId || `vid-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      if (!SAFE_VIDEO_ID_REGEX.test(videoId)) {
        sendJson(res, 400, { success: false, error: 'معرف الفيديو غير صالح.' }, req);
        return true;
      }

      const effectiveTenant = resolveVideoCallerTenant(caller, req);
      const existingRecord = loadVideosRegistry().find((r) => r.id === videoId) || null;
      if (!canCallerMutateExistingVideo(caller, existingRecord, null)) {
        sendJson(res, 403, { success: false, error: 'ممنوع: لا يمكن الكتابة فوق فيديو يخص جمعية أخرى.' }, req);
        return true;
      }

      const originalName = path.basename(
        req.headers['x-file-name'] || req.headers['x-video-filename']
          ? decodeURIComponent(String(req.headers['x-file-name'] || req.headers['x-video-filename']))
          : 'activity-video.mp4'
      );
      const mimeType = String(
        req.headers['x-mime-type'] || req.headers['x-video-mimetype'] || req.headers['content-type'] || 'video/mp4'
      );
      const activityId = req.headers['x-activity-id'] ? String(req.headers['x-activity-id']) : undefined;
      const duration = Number(req.headers['x-duration'] || 0);
      const width = Number(req.headers['x-width'] || 1280);
      const height = Number(req.headers['x-height'] || 720);
      const resolution = String(req.headers['x-resolution'] || '720p HD');
      const hasThumb = req.headers['x-thumbnail-saved'] === 'true';

      const ext = getExtensionFromMime(mimeType, originalName);
      const fileName = `${videoId}${ext}`;
      const filePath = resolveContainedPath(VIDEOS_DIR, fileName);
      if (!filePath) {
        sendJson(res, 400, { success: false, error: 'مسار الملف غير صالح.' }, req);
        return true;
      }
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;

      let totalBytes = 0;
      const MAX_BYTES = 2048 * 1024 * 1024;
      const writeStream = fs.createWriteStream(tmpPath);

      req.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_BYTES) {
          writeStream.destroy();
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {}
          sendJson(
            res,
            413,
            {
              success: false,
              error: 'حجم ملف الفيديو يتجاوز الحد الأقصى المسموح به (2 جيجابايت)',
            },
            req
          );
          req.destroy();
        }
      });

      req.pipe(writeStream);

      writeStream.on('finish', () => {
        if (res.writableEnded) return;

        // Validate video file magic bytes
        try {
          const headerBuf = readHeaderBytes(tmpPath, 4096);
          const vidCheck = validateSafeUploadedBuffer(headerBuf, mimeType, originalName, { allowVideo: true });
          if (!vidCheck.ok || vidCheck.kind !== 'video') {
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {}
            sendJson(
              res,
              400,
              { success: false, error: vidCheck.ok ? 'الملف المرفوع ليس فيديو صالحاً.' : vidCheck.error },
              req
            );
            return;
          }
          fs.renameSync(tmpPath, filePath);

          const streamUrl = `/api/videos/stream/${videoId}`;
          const thumbWebpPath = resolveContainedPath(THUMBNAILS_DIR, `${videoId}.webp`);
          const thumbJpgPath = resolveContainedPath(THUMBNAILS_DIR, `${videoId}.jpg`);
          const existingThumbName =
            thumbWebpPath && fs.existsSync(thumbWebpPath)
              ? `${videoId}.webp`
              : thumbJpgPath && fs.existsSync(thumbJpgPath)
              ? `${videoId}.jpg`
              : undefined;
          const thumbExists = hasThumb || Boolean(existingThumbName);
          const thumbnailUrl = thumbExists ? `/api/videos/thumbnail/${videoId}` : '';

          const record: StoredVideoRecord = {
            id: videoId,
            tenantId: effectiveTenant,
            uploadedByUid: caller.subjectId,
            activityId,
            originalName,
            mimeType: vidCheck.mime,
            fileSize: totalBytes,
            fileSizeFormatted: formatBytes(totalBytes),
            duration,
            durationFormatted: formatDuration(duration),
            width,
            height,
            resolution,
            storageKey: `videos/${fileName}`,
            cdnUrl: streamUrl,
            thumbnailUrl,
            fileName,
            thumbnailFileName: thumbExists ? (existingThumbName || `${videoId}.webp`) : undefined,
            processingStatus: 'ready',
            uploadedAt: new Date().toISOString(),
            isUploadedDirectly: true,
          };

          const records = loadVideosRegistry();
          const filtered = records.filter((r) => r.id !== videoId);
          filtered.unshift(record);
          saveVideosRegistry(filtered);

          const finalizeCloud = async (): Promise<boolean> => {
            try {
              const videoBuf =
                totalBytes <= 95 * 1024 * 1024 && fs.existsSync(filePath)
                  ? fs.readFileSync(filePath)
                  : Buffer.alloc(0);
              if (videoBuf.length === 0) return false;
              mirrorBinaryFileToVault('videos', fileName, videoBuf);
              return await persistFileToCloudFirestore(videoBuf, {
                filename: fileName,
                originalName,
                mimeType: record.mimeType,
                size: totalBytes,
                url: streamUrl,
                tenantId: effectiveTenant,
                category: String(req.headers['x-storage-category'] || 'videos'),
                recordId: activityId || videoId,
                thumbnailUrl: record.thumbnailUrl,
                duration: record.duration,
                resolution: record.resolution,
                uploadedBy: caller.displayName,
                uploadedByUid: caller.subjectId,
              });
            } catch {
              return false;
            }
          };
          finalizeCloud().then((cloudPersisted) => {
            sendJson(
              res,
              201,
              {
                success: true,
                video: record,
                url: streamUrl,
                streamUrl,
                permanentUrl: streamUrl,
                videoId,
                filename: fileName,
                fileId: fileName,
                size: totalBytes,
                cloudPersisted,
              },
              req
            );
          });
        } catch (err: any) {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {}
          sendJson(res, 500, { success: false, error: err?.message || 'فشل التحقق من ملف الفيديو.' }, req);
        }
      });

      writeStream.on('error', (err) => {
        console.error('[VideoStorage] Write stream error:', err);
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
        if (!res.writableEnded) {
          sendJson(res, 500, { success: false, error: 'فشل حفظ ملف الفيديو على الخادم' }, req);
        }
      });

      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ أثناء رفع الفيديو' }, req);
      return true;
    }
  }

  // 5. GET /api/videos/stream/:id -> HTTP 206 Partial Content Range Video Streaming (Public, contained & sandboxed)
  if (req.method === 'GET' && cleanPath.startsWith('/api/videos/stream/')) {
    let videoId = '';
    try {
      videoId = decodeURIComponent(cleanPath.replace('/api/videos/stream/', '')).trim();
    } catch {
      res.statusCode = 400;
      res.end('Invalid video id');
      return true;
    }
    if (!videoId || videoId.includes('..') || videoId.includes('/') || videoId.includes('\\')) {
      res.statusCode = 400;
      res.end('Invalid path');
      return true;
    }

    const records = loadVideosRegistry();
    const record = records.find((r) => r.id === videoId);

    let filePath = record ? resolveContainedPath(VIDEOS_DIR, record.fileName) || '' : '';
    let contentType = record?.mimeType || 'video/mp4';

    if (!filePath || !fs.existsSync(filePath)) {
      let physical = findPhysicalVideoFile(videoId);
      if (!physical) {
        const baseId = path.basename(videoId);
        const candidates = Array.from(
          new Set(
            [
              record?.fileName ? path.basename(record.fileName) : '',
              `${baseId}.mp4`,
              `${baseId}.webm`,
              `${baseId}.mov`,
              `${baseId}.m4v`,
              `${baseId}.ogv`,
              baseId,
            ].filter(Boolean)
          )
        );
        for (const candidateName of candidates) {
          const restored = await restoreFileFromCloudFirestore(candidateName, VIDEOS_DIR);
          if (restored && restored.length > 0) {
            physical = findPhysicalVideoFile(videoId);
            if (!physical) {
              const directPath = resolveContainedPath(VIDEOS_DIR, candidateName);
              if (directPath && fs.existsSync(directPath)) {
                physical = {
                  filePath: directPath,
                  fileName: candidateName,
                  mimeType: getExtensionFromMime('', candidateName) === '.webm' ? 'video/webm' : 'video/mp4',
                };
              }
            }
            if (physical) break;
          }
        }
      }
      if (physical) {
        filePath = physical.filePath;
        contentType = physical.mimeType;
      } else {
        res.statusCode = 404;
        res.end('Video file not found');
        return true;
      }
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (start >= fileSize || end >= fileSize || isNaN(start) || isNaN(end) || start > end) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.end();
        return true;
      }

      const chunksize = end - start + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });

      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunksize);
      fileStream.pipe(res);
    } else {
      res.statusCode = 200;
      res.setHeader('Content-Length', fileSize);
      fs.createReadStream(filePath).pipe(res);
    }
    return true;
  }

  // 6. GET /api/videos/thumbnail/:id -> Serve Thumbnail Image safely (WebP & legacy JPEG/PNG)
  if (req.method === 'GET' && cleanPath.startsWith('/api/videos/thumbnail/')) {
    let rawId = '';
    try {
      rawId = decodeURIComponent(cleanPath.replace('/api/videos/thumbnail/', '')).trim();
    } catch {
      res.statusCode = 400;
      res.end('Invalid id');
      return true;
    }
    const baseId = path.basename(rawId).replace(/\.(webp|jpe?g|png)$/i, '');
    const candidates: Array<{ fileName: string; mime: string }> = [
      { fileName: `${baseId}.webp`, mime: 'image/webp' },
      { fileName: `${baseId}.jpg`, mime: 'image/jpeg' },
      { fileName: `${baseId}.png`, mime: 'image/png' },
    ];

    let resolvedPath: string | null = null;
    let resolvedMime = 'image/webp';
    for (const c of candidates) {
      const p = resolveContainedPath(THUMBNAILS_DIR, c.fileName);
      if (p && fs.existsSync(p)) {
        resolvedPath = p;
        resolvedMime = c.mime;
        break;
      }
    }

    if (!resolvedPath) {
      for (const c of candidates) {
        await restoreFileFromCloudFirestore(c.fileName, THUMBNAILS_DIR);
        const p = resolveContainedPath(THUMBNAILS_DIR, c.fileName);
        if (p && fs.existsSync(p)) {
          resolvedPath = p;
          resolvedMime = c.mime;
          break;
        }
      }
    }

    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      res.statusCode = 404;
      res.end('Thumbnail not found');
      return true;
    }

    const stat = fs.statSync(resolvedPath);
    res.statusCode = 200;
    applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
    res.setHeader('Content-Type', resolvedMime);
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(resolvedPath).pipe(res);
    return true;
  }

  // 7. GET /api/videos/:id/meta -> Single Video Metadata
  if (req.method === 'GET' && cleanPath.endsWith('/meta')) {
    let videoId = '';
    try {
      videoId = decodeURIComponent(cleanPath.replace('/api/videos/', '').replace('/meta', '')).trim();
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid video id' }, req);
      return true;
    }
    const records = loadVideosRegistry();
    const record = records.find((r) => r.id === videoId);
    if (!record) {
      const physical = findPhysicalVideoFile(videoId);
      if (physical) {
        const st = fs.statSync(physical.filePath);
        const hasMetaThumb =
          fs.existsSync(path.join(THUMBNAILS_DIR, `${path.basename(videoId)}.webp`)) ||
          fs.existsSync(path.join(THUMBNAILS_DIR, `${path.basename(videoId)}.jpg`));
        sendJson(
          res,
          200,
          {
            success: true,
            video: {
              id: videoId,
              originalName: physical.fileName,
              mimeType: physical.mimeType,
              fileSize: st.size,
              fileSizeFormatted: formatBytes(st.size),
              duration: 0,
              durationFormatted: '00:00',
              width: 1280,
              height: 720,
              resolution: 'HD',
              storageKey: `videos/${physical.fileName}`,
              cdnUrl: `/api/videos/stream/${videoId}`,
              thumbnailUrl: hasMetaThumb ? `/api/videos/thumbnail/${videoId}` : '',
              fileName: physical.fileName,
              processingStatus: 'ready',
              uploadedAt: st.mtime.toISOString(),
              isUploadedDirectly: true,
            },
          },
          req
        );
        return true;
      }
      sendJson(res, 404, { success: false, error: 'Video not found' }, req);
      return true;
    }
    sendJson(res, 200, { success: true, video: record }, req);
    return true;
  }

  // 8. GET /api/videos -> List all videos & storage metrics
  if (req.method === 'GET' && cleanPath === '/api/videos') {
    const records = loadVideosRegistry();
    const totalBytes = records.reduce((acc, item) => acc + (item.fileSize || 0), 0);
    sendJson(
      res,
      200,
      {
        success: true,
        videos: records,
        totalCount: records.length,
        totalBytes,
        totalFormatted: formatBytes(totalBytes),
        maxFileSizeMB: 2048,
        totalStorageQuotaGB: 50,
      },
      req
    );
    return true;
  }

  // 9. DELETE /api/videos/:id -> Delete video from disk, persistent vault, Cloud Firestore & registry (Authenticated Admin)
  if (req.method === 'DELETE' && cleanPath.startsWith('/api/videos/')) {
    const caller = requireVideoManageAuth(req, res);
    if (!caller) return true;

    const videoId = path.basename(decodeURIComponent(cleanPath.replace('/api/videos/', '')).trim());
    if (!videoId || videoId.includes('..')) {
      sendJson(res, 400, { success: false, error: 'معرف الفيديو غير صالح.' }, req);
      return true;
    }
    const records = loadVideosRegistry();
    const target = records.find((r) => r.id === videoId || r.fileName === videoId);
    const physical = !target ? findPhysicalVideoFile(videoId) : null;
    const videoFileName = target?.fileName || physical?.fileName || (videoId.includes('.') ? videoId : `${videoId}.mp4`);

    // Cross-tenant IDOR guard: tenant-scoped callers may ONLY delete videos owned by their own tenant
    if (!isPlatformVideoCaller(caller)) {
      const callerTenant = normalizeTenantId(caller.tenantId);
      let ownerTenant = target?.tenantId
        ? target.tenantId === 'portal'
          ? 'portal'
          : normalizeTenantId(target.tenantId)
        : '';
      if (!ownerTenant) {
        const cloudDoc = await getDocFromFirebaseServer('media_files', videoFileName).catch(() => null);
        if (cloudDoc && typeof cloudDoc.tenantId === 'string' && cloudDoc.tenantId.trim()) {
          const ct = cloudDoc.tenantId.trim();
          ownerTenant = ct === 'portal' ? 'portal' : normalizeTenantId(ct);
        }
      }
      if (!ownerTenant || ownerTenant === 'portal' || ownerTenant !== callerTenant) {
        sendJson(
          res,
          403,
          { success: false, error: 'ممنوع: لا يمكن حذف فيديو يخص جمعية أخرى أو البوابة الرئيسية.' },
          req
        );
        return true;
      }
    }

    const baseThumbStem = videoId.replace(/\.[^.]+$/, '');
    const thumbCandidates = target?.thumbnailFileName
      ? [target.thumbnailFileName]
      : [`${baseThumbStem}.webp`, `${baseThumbStem}.jpg`];

    const videoFilePath = resolveContainedPath(VIDEOS_DIR, videoFileName);
    if (videoFilePath && fs.existsSync(videoFilePath)) {
      try {
        fs.unlinkSync(videoFilePath);
      } catch {}
    }

    for (const tName of thumbCandidates) {
      const thumbFilePath = resolveContainedPath(THUMBNAILS_DIR, tName);
      if (thumbFilePath && fs.existsSync(thumbFilePath)) {
        try {
          fs.unlinkSync(thumbFilePath);
        } catch {}
      }
    }

    const [videoCloudCleanup] = await Promise.all([
      deleteMediaFileFromCloudFirestore(videoFileName, ['videos']),
      ...thumbCandidates.map((tName) => deleteMediaFileFromCloudFirestore(tName, ['thumbnails'])),
    ]);

    const updated = records.filter((r) => r.id !== videoId && r.fileName !== videoId);
    saveVideosRegistry(updated);

    sendJson(
      res,
      200,
      {
        success: true,
        deletedId: videoId,
        cloudDeleted: videoCloudCleanup.cloudDeleted,
        remainingCount: updated.length,
      },
      req
    );
    return true;
  }

  return false;
}

