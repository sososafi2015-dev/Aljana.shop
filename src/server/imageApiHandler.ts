import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  DATA_DIR,
  IMAGES_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadBase64ToDisk,
  readJsonFileSync,
  readLargeJsonBody,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  persistFileToCloudFirestore,
  restoreFileFromCloudFirestore,
  deleteMediaFileFromCloudFirestore,
  getDocFromFirebaseServer,
  syncLocalMediaToCloudInBackground,
  authorizeTenantCloudContextForCurrentRequest,
  authorizeSuperAdminCloudContextForCurrentRequest,
  isFirestoreWriteQuotaCoolingDown,
} from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  verifyTenantProofAccessCaller,
  hasTenantSectionPermission,
  validateSafeUploadedBuffer,
  resolveContainedPath,
  enforceRateLimit,
} from './securityMiddleware';
import {
  getProtectedProofOwners,
  registerProtectedProofFile,
} from './proofAccessRegistry';
import { getPersistentMirrorDirs } from './persistentSecretsVault';
import { BoundedLruCache } from './concurrencyEngine';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';

interface CachedPublicImage {
  buffer: Buffer;
  mimeType: string;
  etag: string;
  size: number;
}

const MAX_CACHEABLE_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB max per cached hot public image
const publicImageCache = new BoundedLruCache<CachedPublicImage>({
  maxEntries: 256,
  maxBytes: 64 * 1024 * 1024, // 64 MB total memory cap
});

let imagesDirInitialized = false;
function ensureImagesDir() {
  if (imagesDirInitialized) return;
  ensureStorageDirectories();
  syncLocalMediaToCloudInBackground();
  imagesDirInitialized = true;
}

const MEDIA_OWNERS_FILE = path.join(DATA_DIR, 'media_owners_registry.json');

interface MediaOwnerEntry {
  tenantId: string;
  uploadedByUid?: string;
  category?: string;
  updatedAt: string;
}

function loadMediaOwnersRegistry(): Record<string, MediaOwnerEntry> {
  const parsed = readJsonFileSync<Record<string, MediaOwnerEntry>>(MEDIA_OWNERS_FILE, () => ({}));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function recordMediaFileOwner(
  filename: string,
  tenantId: string,
  uploadedByUid?: string,
  category?: string
): void {
  try {
    const safeName = path.basename(filename);
    if (!safeName) return;
    const registry = loadMediaOwnersRegistry();
    registry[safeName] = {
      tenantId: tenantId === 'portal' ? 'portal' : normalizeTenantId(tenantId),
      uploadedByUid,
      category,
      updatedAt: new Date().toISOString(),
    };
    writeJsonFileAtomicSync(MEDIA_OWNERS_FILE, registry);
  } catch {
    // Non-fatal
  }
}

function removeMediaFileOwner(filename: string): void {
  try {
    const safeName = path.basename(filename);
    if (!safeName) return;
    const registry = loadMediaOwnersRegistry();
    if (registry[safeName]) {
      delete registry[safeName];
      writeJsonFileAtomicSync(MEDIA_OWNERS_FILE, registry);
    }
  } catch {
    // Non-fatal
  }
}

function getMediaFileOwner(filename: string): MediaOwnerEntry | null {
  const safeName = path.basename(filename);
  if (!safeName) return null;
  const registry = loadMediaOwnersRegistry();
  return registry[safeName] || null;
}

const LEGACY_PUBLIC_ASSET_RECOVERY_MAP: Record<string, string> = {
  'img-709989248012dbae.png': 'syomax-logo.jpg',
  'img-14c1a98e525c0ae1.png': 'donations-cover.jpg',
};

function mirrorImageToPersistentVault(filename: string, buffer: Buffer): void {
  const safeName = path.basename(filename);
  for (const baseDir of getPersistentMirrorDirs()) {
    try {
      const mirrorImagesDir = path.join(baseDir, 'images');
      if (!fs.existsSync(mirrorImagesDir)) {
        fs.mkdirSync(mirrorImagesDir, { recursive: true, mode: 0o700 });
      }
      const targetPath = path.join(mirrorImagesDir, safeName);
      if (!fs.existsSync(targetPath)) {
        const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpPath, buffer);
        fs.renameSync(tmpPath, targetPath);
      }
    } catch {
      // Non-fatal if a mirror path is unwritable
    }
  }
}

function restoreImageFromPersistentVault(filename: string, destPath: string): boolean {
  const safeName = path.basename(filename);
  for (const baseDir of getPersistentMirrorDirs()) {
    const mirrorCandidates = [
      path.join(baseDir, 'images', safeName),
      path.join(baseDir, 'vault_media', 'images', safeName),
    ];
    for (const mirrorPath of mirrorCandidates) {
      try {
        if (fs.existsSync(mirrorPath)) {
          const buf = fs.readFileSync(mirrorPath);
          if (buf.length > 0) {
            const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
            fs.writeFileSync(tmpPath, buf);
            fs.renameSync(tmpPath, destPath);
            return true;
          }
        }
      } catch {
        // Try next mirror
      }
    }
  }

  // Auto-recover known legacy platform logo & donations cover assets from bundled public/ files
  const bundledFileName = LEGACY_PUBLIC_ASSET_RECOVERY_MAP[safeName];
  if (bundledFileName) {
    const publicCandidates = [
      path.resolve(process.cwd(), 'public', bundledFileName),
      path.resolve(process.cwd(), 'dist', bundledFileName),
    ];
    for (const candidate of publicCandidates) {
      try {
        if (fs.existsSync(candidate)) {
          const buf = fs.readFileSync(candidate);
          if (buf.length > 0) {
            const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
            fs.writeFileSync(tmpPath, buf);
            fs.renameSync(tmpPath, destPath);
            mirrorImageToPersistentVault(safeName, buf);
            return true;
          }
        }
      } catch {
        // Try next candidate
      }
    }
  }

  return false;
}

function detectMimeFromFileHeader(filePath: string, fallbackExt: string): string {
  try {
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return 'image/jpeg';
    }
    if (bytesRead >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return 'image/png';
    }
    if (bytesRead >= 6 && head.subarray(0, 6).toString('ascii').startsWith('GIF8')) {
      return 'image/gif';
    }
    if (
      bytesRead >= 12 &&
      head.subarray(0, 4).toString('ascii') === 'RIFF' &&
      head.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (bytesRead >= 4 && head.subarray(0, 4).toString('ascii') === '%PDF') {
      return 'application/pdf';
    }
  } catch {
    // Fallback to extension mapping
  }
  return getMimeFromExt(fallbackExt);
}

const PUBLIC_UPLOAD_CATEGORIES = new Set([
  'legal_documents',
  'legal_docs',
  'documents',
  'payment_proof',
  'payment_proofs',
  'receipts',
  'receipt',
  'support_receipts',
  'support_receipt',
  'setup_receipts',
  'setup_receipt',
  'donations',
  'donation_proof',
  'donation_proofs',
  'contributions',
  'contribution_proof',
  'membership_proofs',
  'membership_proof',
  'platform_support',
  'setup_service',
  'ad_payment_proof',
]);

const PLATFORM_PUBLIC_CLOUD_RECEIPT_CATEGORIES = new Set([
  'support_receipts',
  'support_receipt',
  'platform_support',
  'setup_receipts',
  'setup_receipt',
  'setup_service',
  'payment_proof',
  'payment_proofs',
  'receipts',
  'receipt',
  'ad_payment_proof',
]);

const FORBIDDEN_SERVE_EXT_REGEX = /\.(svg|svgz|html?|xhtml|xml|js|mjs|cjs|php\d?|phtml|exe|sh)$/i;
const OVERSIZED_IMAGE_ERROR_MESSAGE =
  'حجم الصورة كبير، يرجى تقليل حجم الصورة أو اختيار صورة بصيغة WebP خفيفة الحجم قبل رفعها.';
const MAX_COMPRESSED_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling for raster images after WebP compression

function getMimeFromExt(ext: string): string {
  const e = ext.toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.webp') return 'image/webp';
  if (e === '.gif') return 'image/gif';
  if (e === '.pdf') return 'application/pdf';
  if (e === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (e === '.doc') return 'application/msword';
  return 'image/jpeg';
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

function authorizeImageUpload(
  req: IncomingMessage,
  res: ServerResponse,
  category: string,
  requestedTenant: string
): { allowed: boolean; isPublicFlow: boolean; actorName: string; actorUid: string; effectiveTenant: string } {
  const cleanCat = String(category || 'images').trim().toLowerCase();
  const cleanReqTenant = String(requestedTenant || '').trim();
  const caller = resolveVerifiedCaller(req);

  if (caller) {
    const isPlatformCaller =
      caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin';
    if (
      !isPlatformCaller &&
      cleanReqTenant &&
      cleanReqTenant !== 'default' &&
      (cleanReqTenant === 'portal' || normalizeTenantId(cleanReqTenant) !== caller.tenantId)
    ) {
      sendJson(
        res,
        403,
        { success: false, error: 'ممنوع: غير مصرح برفع ملفات لجمعية أخرى أو للبوابة الرئيسية.' },
        req
      );
      return { allowed: false, isPublicFlow: false, actorName: '', actorUid: '', effectiveTenant: '' };
    }
    const effectiveTenant = !isPlatformCaller
      ? normalizeTenantId(caller.tenantId)
      : cleanReqTenant === 'portal'
      ? 'portal'
      : normalizeTenantId(cleanReqTenant || 'tenant_nour');
    if (isPlatformCaller) {
      authorizeSuperAdminCloudContextForCurrentRequest();
    }
    if (effectiveTenant && effectiveTenant !== 'portal') {
      authorizeTenantCloudContextForCurrentRequest(effectiveTenant);
    }
    return {
      allowed: true,
      isPublicFlow: false,
      actorName: caller.displayName,
      actorUid: caller.subjectId,
      effectiveTenant,
    };
  }

  if (PUBLIC_UPLOAD_CATEGORIES.has(cleanCat)) {
    if (!enforceRateLimit(req, res, 'public_image_upload', 20, 15 * 60 * 1000)) {
      return { allowed: false, isPublicFlow: true, actorName: '', actorUid: '', effectiveTenant: '' };
    }
    const effectiveTenant =
      cleanReqTenant === 'portal' ? 'portal' : normalizeTenantId(cleanReqTenant || 'tenant_nour');
    return {
      allowed: true,
      isPublicFlow: true,
      actorName: 'public_uploader',
      actorUid: 'public_guest',
      effectiveTenant,
    };
  }

  sendJson(
    res,
    401,
    { success: false, error: 'غير مصرح: يلزم تسجيل الدخول لرفع هذا النوع من الملفات.' },
    req
  );
  return { allowed: false, isPublicFlow: false, actorName: '', actorUid: '', effectiveTenant: '' };
}

export async function handleImageApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/images')) {
    return false;
  }

  ensureImagesDir();

  if (req.method === 'OPTIONS') {
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.statusCode = 204;
    res.end();
    return true;
  }

  const cleanPath = url.split('?')[0];

  // 1. POST /api/images/upload (Direct binary stream upload with strict magic-byte validation)
  if (req.method === 'POST' && cleanPath === '/api/images/upload') {
    req.setTimeout(10 * 60 * 1000);
    res.setTimeout(10 * 60 * 1000);

    try {
      const rawName = (req.headers['x-image-filename'] || req.headers['x-file-name'])
        ? decodeURIComponent(String(req.headers['x-image-filename'] || req.headers['x-file-name']))
        : 'image.jpg';
      const mimeType = String(req.headers['x-image-mimetype'] || req.headers['x-mime-type'] || req.headers['content-type'] || 'image/jpeg');
      const rawTenantHeader = req.headers['x-tenant-id'] ? decodeURIComponent(String(req.headers['x-tenant-id'])) : 'tenant_nour';
      const category = req.headers['x-storage-category'] ? decodeURIComponent(String(req.headers['x-storage-category'])) : 'images';
      const storagePath = req.headers['x-storage-path'] ? decodeURIComponent(String(req.headers['x-storage-path'])) : undefined;
      const recordId = req.headers['x-record-id'] ? decodeURIComponent(String(req.headers['x-record-id'])) : undefined;

      const authCheck = authorizeImageUpload(req, res, category, rawTenantHeader);
      if (!authCheck.allowed) return true;
      const tenantId = authCheck.effectiveTenant;

      const maxAllowedBytes = authCheck.isPublicFlow ? 15 * 1024 * 1024 : 100 * 1024 * 1024;
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      await new Promise<void>((resolve, reject) => {
        req.on('data', (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxAllowedBytes) {
            reject(new Error(`حجم الملف يتجاوز الحد الأقصى المسموح به (${Math.round(maxAllowedBytes / (1024 * 1024))} ميجابايت)`));
            req.destroy();
            return;
          }
          chunks.push(buf);
        });
        req.on('end', () => resolve());
        req.on('error', (err) => reject(err));
      });

      const buffer = Buffer.concat(chunks);
      const validation = validateSafeUploadedBuffer(buffer, mimeType, rawName, { allowVideo: false });
      if (!validation.ok) {
        sendJson(res, 400, { success: false, error: validation.error }, req);
        return true;
      }
      if (validation.kind === 'image' && buffer.length > MAX_COMPRESSED_IMAGE_BYTES) {
        sendJson(res, 413, { success: false, error: OVERSIZED_IMAGE_ERROR_MESSAGE }, req);
        return true;
      }

      const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
      const isProofCategory = category.trim().toLowerCase() === 'activity_proof';
      const filename = isProofCategory
        ? `activity_proof-${hash}${validation.ext}`
        : `img-${hash}${validation.ext}`;
      const filePath = resolveContainedPath(IMAGES_DIR, filename);
      if (!filePath) {
        sendJson(res, 400, { success: false, error: 'اسم ملف غير صالح.' }, req);
        return true;
      }

      if (!fs.existsSync(filePath)) {
        const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpPath, buffer);
        fs.renameSync(tmpPath, filePath);
      }

      mirrorImageToPersistentVault(filename, buffer);

      const imageUrl = `/api/images/${filename}`;
      recordMediaFileOwner(filename, tenantId, authCheck.actorUid, category);
      if (isProofCategory) {
        registerProtectedProofFile(filename, tenantId);
      }

      const cleanCategoryLower = category.trim().toLowerCase();
      let publicCloudOverride:
        | { idToken: string; uid: string; isSuperAdminOverride: true }
        | undefined;
      if (
        authCheck.isPublicFlow &&
        (tenantId === 'portal' || PLATFORM_PUBLIC_CLOUD_RECEIPT_CATEGORIES.has(cleanCategoryLower))
      ) {
        const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
        if (saAuth?.idToken && saAuth?.uid) {
          publicCloudOverride = {
            idToken: saAuth.idToken,
            uid: saAuth.uid,
            isSuperAdminOverride: true,
          };
        }
      }

      let cloudPersisted = await persistFileToCloudFirestore(
        buffer,
        {
          filename,
          originalName: path.basename(rawName),
          mimeType: validation.mime,
          size: buffer.length,
          url: imageUrl,
          storagePath,
          tenantId,
          category,
          recordId,
          uploadedBy: authCheck.actorName,
          uploadedByUid: authCheck.actorUid,
        },
        publicCloudOverride
      );

      if (!cloudPersisted && authCheck.isPublicFlow && !publicCloudOverride && !isFirestoreWriteQuotaCoolingDown()) {
        const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
        if (saAuth?.idToken && saAuth?.uid) {
          cloudPersisted = await persistFileToCloudFirestore(
            buffer,
            {
              filename,
              originalName: path.basename(rawName),
              mimeType: validation.mime,
              size: buffer.length,
              url: imageUrl,
              storagePath,
              tenantId,
              category,
              recordId,
              uploadedBy: authCheck.actorName,
              uploadedByUid: authCheck.actorUid,
            },
            { idToken: saAuth.idToken, uid: saAuth.uid, isSuperAdminOverride: true }
          );
        }
      }

      const quotaCoolingDown = isFirestoreWriteQuotaCoolingDown();
      sendJson(
        res,
        201,
        {
          success: true,
          url: imageUrl,
          filename,
          fileId: filename,
          size: buffer.length,
          mimeType: validation.mime,
          cloudPersisted,
          quotaCoolingDown,
          cloudQueued: !cloudPersisted && quotaCoolingDown,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[ImageStorage] Upload error:', err);
      sendJson(res, 500, { success: false, error: err?.message || 'فشل رفع وحفظ الصورة على الخادم' }, req);
      return true;
    }
  }

  // 2. POST /api/images/base64 (Convert Base64 DataURL to permanent file on disk + Cloud Firestore)
  if (req.method === 'POST' && cleanPath === '/api/images/base64') {
    req.setTimeout(10 * 60 * 1000);
    res.setTimeout(10 * 60 * 1000);

    try {
      const parsed = await readLargeJsonBody(req, 100 * 1024 * 1024);
      const rawTenant = String(parsed.tenantId || 'tenant_nour');
      const category = String(parsed.category || parsed.prefix || 'images');

      const authCheck = authorizeImageUpload(req, res, category, rawTenant);
      if (!authCheck.allowed) return true;

      const dataUrl = String(parsed.dataUrl || '');
      if (!dataUrl.startsWith('data:')) {
        sendJson(res, 200, { success: true, url: dataUrl }, req);
        return true;
      }

      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        sendJson(res, 400, { success: false, error: 'صيغة البيانات Base64 غير صالحة' }, req);
        return true;
      }
      const header = dataUrl.slice(0, commaIdx);
      const b64Payload = dataUrl.slice(commaIdx + 1);
      const mimeMatch = header.match(/^data:([^;]+);base64$/i);
      if (!mimeMatch || !b64Payload) {
        sendJson(res, 400, { success: false, error: 'صيغة البيانات Base64 غير صالحة' }, req);
        return true;
      }
      const rawBuf = Buffer.from(b64Payload, 'base64');
      const maxAllowedBytes = authCheck.isPublicFlow ? 15 * 1024 * 1024 : 100 * 1024 * 1024;
      if (rawBuf.length > maxAllowedBytes) {
        sendJson(res, 413, { success: false, error: 'حجم الملف المرفق يتجاوز الحد المسموح به.' }, req);
        return true;
      }

      const validation = validateSafeUploadedBuffer(rawBuf, mimeMatch[1], parsed.fileName || '', { allowVideo: false });
      if (!validation.ok) {
        sendJson(res, 400, { success: false, error: validation.error }, req);
        return true;
      }
      if (validation.kind === 'image' && rawBuf.length > MAX_COMPRESSED_IMAGE_BYTES) {
        sendJson(res, 413, { success: false, error: OVERSIZED_IMAGE_ERROR_MESSAGE }, req);
        return true;
      }

      const isProofCategory =
        category.trim().toLowerCase() === 'activity_proof' ||
        String(parsed.prefix || '').trim().toLowerCase() === 'activity_proof';
      const safePrefix = isProofCategory
        ? 'activity_proof'
        : String(parsed.prefix || 'img').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'img';
      const permanentUrl = offloadBase64ToDisk(dataUrl, safePrefix);
      if (!permanentUrl || permanentUrl.startsWith('data:')) {
        sendJson(res, 400, { success: false, error: 'تعذر معالجة وحفظ الملف المرفوع.' }, req);
        return true;
      }

      const effectiveTenant = authCheck.effectiveTenant;
      const filename = path.basename(permanentUrl.replace('/api/images/', ''));
      recordMediaFileOwner(filename, effectiveTenant, authCheck.actorUid, category);
      if (isProofCategory) {
        registerProtectedProofFile(filename, effectiveTenant);
      }
      let cloudPersisted = false;
      const filePath = resolveContainedPath(IMAGES_DIR, filename);
      if (filePath && fs.existsSync(filePath)) {
        const buffer = fs.readFileSync(filePath);
        mirrorImageToPersistentVault(filename, buffer);
        const cleanCategoryLower = category.trim().toLowerCase();
        let publicCloudOverride:
          | { idToken: string; uid: string; isSuperAdminOverride: true }
          | undefined;
        if (
          authCheck.isPublicFlow &&
          (effectiveTenant === 'portal' || PLATFORM_PUBLIC_CLOUD_RECEIPT_CATEGORIES.has(cleanCategoryLower))
        ) {
          const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
          if (saAuth?.idToken && saAuth?.uid) {
            publicCloudOverride = {
              idToken: saAuth.idToken,
              uid: saAuth.uid,
              isSuperAdminOverride: true,
            };
          }
        }
        cloudPersisted = await persistFileToCloudFirestore(
          buffer,
          {
            filename,
            originalName: path.basename(String(parsed.fileName || filename)),
            mimeType: validation.mime,
            size: buffer.length,
            url: permanentUrl,
            tenantId: effectiveTenant,
            category,
            recordId: parsed.recordId,
            uploadedBy: authCheck.actorName,
            uploadedByUid: authCheck.actorUid,
          },
          publicCloudOverride
        );
        if (!cloudPersisted && authCheck.isPublicFlow && !publicCloudOverride && !isFirestoreWriteQuotaCoolingDown()) {
          const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
          if (saAuth?.idToken && saAuth?.uid) {
            cloudPersisted = await persistFileToCloudFirestore(
              buffer,
              {
                filename,
                originalName: path.basename(String(parsed.fileName || filename)),
                mimeType: validation.mime,
                size: buffer.length,
                url: permanentUrl,
                tenantId: effectiveTenant,
                category,
                recordId: parsed.recordId,
                uploadedBy: authCheck.actorName,
                uploadedByUid: authCheck.actorUid,
              },
              { idToken: saAuth.idToken, uid: saAuth.uid, isSuperAdminOverride: true }
            );
          }
        }
      }

      const quotaCoolingDown = isFirestoreWriteQuotaCoolingDown();
      sendJson(
        res,
        201,
        {
          success: true,
          url: permanentUrl,
          filename,
          fileId: filename,
          mimeType: validation.mime,
          size: rawBuf.length,
          cloudPersisted,
          quotaCoolingDown,
          cloudQueued: !cloudPersisted && quotaCoolingDown,
        },
        req
      );
      return true;
    } catch (err: any) {
      console.error('[ImageStorage] Base64 upload error:', err);
      sendJson(res, 500, { success: false, error: err?.message || 'فشل حفظ الصورة على الخادم' }, req);
      return true;
    }
  }

  // 3. GET /api/images/:filename (Serve stored image/doc safely with path containment & sandboxed headers)
  if (req.method === 'GET' && cleanPath.startsWith('/api/images/')) {
    let rawFilename = '';
    try {
      rawFilename = decodeURIComponent(cleanPath.replace('/api/images/', '')).trim();
    } catch {
      res.statusCode = 400;
      res.end('Invalid filename');
      return true;
    }

    const filePath = resolveContainedPath(IMAGES_DIR, rawFilename);
    if (!filePath) {
      res.statusCode = 400;
      res.end('Invalid path');
      return true;
    }

    const safeFilename = path.basename(filePath);
    if (FORBIDDEN_SERVE_EXT_REGEX.test(safeFilename)) {
      res.statusCode = 403;
      res.end('Forbidden file type');
      return true;
    }

    const proofProtection = getProtectedProofOwners(safeFilename);
    if (proofProtection.isProtected) {
      const caller = resolveVerifiedCaller(req);
      if (!caller) {
        sendJson(
          res,
          401,
          {
            success: false,
            error: 'غير مصرح: معاينة وتحميل وثائق الإثبات مقتصر على المنخرطين الفعّالين وإدارة الجمعية فقط.',
          },
          req
        );
        return true;
      }

      let isAuthorized = false;
      if (proofProtection.tenants.size > 0) {
        for (const ownerTenant of proofProtection.tenants) {
          if (verifyTenantProofAccessCaller(req, ownerTenant)) {
            isAuthorized = true;
            break;
          }
        }
      } else {
        let reqTenantRaw = (req.headers['x-tenant-id'] as string | undefined)?.trim();
        if (!reqTenantRaw) {
          try {
            const parsedReqUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
            reqTenantRaw = parsedReqUrl.searchParams.get('tenantId')?.trim() || undefined;
          } catch {}
        }
        const fallbackTenant = reqTenantRaw
          ? normalizeTenantId(reqTenantRaw)
          : caller.tenantId && caller.tenantId !== '*'
          ? caller.tenantId
          : 'tenant_nour';
        isAuthorized = Boolean(verifyTenantProofAccessCaller(req, fallbackTenant));
      }

      if (!isAuthorized) {
        sendJson(
          res,
          403,
          {
            success: false,
            error: 'ممنوع: لا تملك صلاحية الوصول إلى وثيقة الإثبات الخاصة بهذه الجمعية.',
          },
          req
        );
        return true;
      }
    }

    if (!proofProtection.isProtected) {
      const cachedImg = publicImageCache.get(safeFilename);
      if (cachedImg) {
        applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
        res.setHeader('ETag', cachedImg.etag);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        if (req.headers['if-none-match'] === cachedImg.etag) {
          res.statusCode = 304;
          res.end();
          return true;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', cachedImg.mimeType);
        res.setHeader('Content-Length', cachedImg.size);
        res.end(cachedImg.buffer);
        return true;
      }
    }

    const reqCaller = resolveVerifiedCaller(req);
    const isPrivilegedMediaCaller = Boolean(
      reqCaller &&
        (reqCaller.role === 'master_super_admin' ||
          reqCaller.role === 'platform_sub_admin' ||
          reqCaller.role === 'admin' ||
          reqCaller.role === 'sub_admin')
    );
    let restoredViaPrivilegedCloud = false;

    if (!fs.existsSync(filePath)) {
      const restoredFromVault = restoreImageFromPersistentVault(safeFilename, filePath);
      if (!restoredFromVault || !fs.existsSync(filePath)) {
        let tenantHintForRestore: string | undefined;
        if (reqCaller) {
          if (reqCaller.role === 'master_super_admin' || reqCaller.role === 'platform_sub_admin') {
            authorizeSuperAdminCloudContextForCurrentRequest();
            restoredViaPrivilegedCloud = true;
          } else if (
            (reqCaller.role === 'admin' || reqCaller.role === 'sub_admin') &&
            reqCaller.tenantId &&
            reqCaller.tenantId !== '*'
          ) {
            authorizeTenantCloudContextForCurrentRequest(reqCaller.tenantId);
            tenantHintForRestore = reqCaller.tenantId;
            restoredViaPrivilegedCloud = true;
          }
        }
        const restored = await restoreFileFromCloudFirestore(safeFilename, IMAGES_DIR, {
          tenantIdHint: tenantHintForRestore,
        });
        if (!restored || !fs.existsSync(filePath)) {
          res.statusCode = 404;
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.end('Image not found');
          return true;
        }
      }
    }

    try {
      const stat = fs.statSync(filePath);
      const ext = path.extname(safeFilename);
      const mimeType = detectMimeFromFileHeader(filePath, ext);
      applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
      if (proofProtection.isProtected || (restoredViaPrivilegedCloud && isPrivilegedMediaCaller)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Cache-Control', 'private, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        const parsedReqUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
        if (
          parsedReqUrl.searchParams.get('download') === '1' ||
          parsedReqUrl.searchParams.get('download') === 'true'
        ) {
          res.setHeader('Content-Disposition', `attachment; filename="${safeFilename.replace(/"/g, '')}"`);
        }
        fs.createReadStream(filePath).pipe(res);
        return true;
      }

      const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304;
        res.end();
        return true;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', stat.size);
      if (stat.size <= MAX_CACHEABLE_IMAGE_BYTES) {
        const buf = fs.readFileSync(filePath);
        publicImageCache.set(
          safeFilename,
          { buffer: buf, mimeType, etag, size: buf.length },
          { ttlMs: 10 * 60 * 1000, bytes: buf.length }
        );
        res.end(buf);
      } else {
        fs.createReadStream(filePath).pipe(res);
      }
      return true;
    } catch {
      res.statusCode = 500;
      res.end('Error reading image');
      return true;
    }
  }

  // 4. DELETE /api/images/:filename (Authenticated Admin — delete from disk, vault mirrors & Cloud Firestore)
  if (req.method === 'DELETE' && cleanPath.startsWith('/api/images/')) {
    const caller = resolveVerifiedCaller(req);
    if (!caller) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول لحذف ملفات الصور.' }, req);
      return true;
    }

    const canDeleteImage =
      caller.role === 'master_super_admin' ||
      caller.role === 'admin' ||
      (caller.role === 'platform_sub_admin' &&
        Boolean(
          caller.platformPermissions?.content_manage ||
            caller.platformPermissions?.media_manage ||
            caller.platformPermissions?.associations_manage
        )) ||
      (caller.role === 'sub_admin' &&
        (hasTenantSectionPermission(caller, 'activities', 'canDelete') ||
          hasTenantSectionPermission(caller, 'activities', 'canEdit') ||
          hasTenantSectionPermission(caller, 'campaigns', 'canDelete') ||
          hasTenantSectionPermission(caller, 'campaigns', 'canEdit') ||
          hasTenantSectionPermission(caller, 'settings', 'canEdit')));

    if (!canDeleteImage) {
      sendJson(res, 403, { success: false, error: 'ممنوع: لا تملك صلاحية حذف ملفات الصور.' }, req);
      return true;
    }

    const headerTenant = req.headers['x-tenant-id'] ? String(req.headers['x-tenant-id']).trim() : '';
    const effectiveTenant =
      caller.role !== 'master_super_admin' && caller.role !== 'platform_sub_admin'
        ? caller.tenantId
        : normalizeTenantId(headerTenant || 'tenant_nour');
    if (effectiveTenant) {
      authorizeTenantCloudContextForCurrentRequest(effectiveTenant);
    }

    let rawFilename = '';
    try {
      rawFilename = decodeURIComponent(cleanPath.replace('/api/images/', '')).trim();
    } catch {
      sendJson(res, 400, { success: false, error: 'اسم الملف غير صالح.' }, req);
      return true;
    }

    const filePath = resolveContainedPath(IMAGES_DIR, rawFilename);
    if (!filePath) {
      sendJson(res, 400, { success: false, error: 'مسار الملف غير صالح.' }, req);
      return true;
    }

    const safeFilename = path.basename(filePath);
    if (
      LEGACY_PUBLIC_ASSET_RECOVERY_MAP[safeFilename] ||
      safeFilename === 'syomax-logo.jpg' ||
      safeFilename === 'donations-cover.jpg'
    ) {
      sendJson(res, 403, { success: false, error: 'لا يمكن حذف الأصول الافتراضية المحمية للمنصة.' }, req);
      return true;
    }

    const isPlatformCaller =
      caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin';

    // Cross-tenant IDOR guard: tenant-scoped callers may ONLY delete files owned by their own tenant
    if (!isPlatformCaller) {
      const callerTenant = normalizeTenantId(caller.tenantId);
      const knownOwners = new Set<string>();
      const localOwner = getMediaFileOwner(safeFilename);
      if (localOwner?.tenantId) {
        knownOwners.add(localOwner.tenantId === 'portal' ? 'portal' : normalizeTenantId(localOwner.tenantId));
      }
      const proofInfo = getProtectedProofOwners(safeFilename);
      for (const pt of proofInfo.tenants) {
        if (pt) knownOwners.add(pt === 'portal' ? 'portal' : normalizeTenantId(pt));
      }
      if (knownOwners.size === 0) {
        const cloudDoc = await getDocFromFirebaseServer('media_files', safeFilename).catch(() => null);
        if (cloudDoc && typeof cloudDoc.tenantId === 'string' && cloudDoc.tenantId.trim()) {
          const ct = cloudDoc.tenantId.trim();
          knownOwners.add(ct === 'portal' ? 'portal' : normalizeTenantId(ct));
        }
      }

      if (knownOwners.has('portal') || knownOwners.size === 0 || !knownOwners.has(callerTenant)) {
        sendJson(
          res,
          403,
          { success: false, error: 'ممنوع: لا يمكن حذف ملف يخص جمعية أخرى أو البوابة الرئيسية.' },
          req
        );
        return true;
      }
    }

    let diskDeleted = false;
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
        diskDeleted = true;
      } catch {
        // Non-fatal
      }
    }

    publicImageCache.delete(safeFilename);
    removeMediaFileOwner(safeFilename);
    const cleanup = await deleteMediaFileFromCloudFirestore(safeFilename, ['images']);

    sendJson(
      res,
      200,
      {
        success: true,
        deletedFilename: safeFilename,
        diskDeleted,
        mirrorDeleted: cleanup.mirrorDeleted,
        cloudDeleted: cleanup.cloudDeleted,
      },
      req
    );
    return true;
  }

  return false;
}
