import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  IMAGES_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadBase64ToDisk,
  readLargeJsonBody,
} from './storageEngine';
import {
  persistFileToCloudFirestore,
  restoreFileFromCloudFirestore,
  syncLocalMediaToCloudInBackground,
} from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  verifyTenantProofAccessCaller,
  validateSafeUploadedBuffer,
  resolveContainedPath,
  enforceRateLimit,
} from './securityMiddleware';
import {
  getProtectedProofOwners,
  registerProtectedProofFile,
} from './proofAccessRegistry';

function ensureImagesDir() {
  ensureStorageDirectories();
  syncLocalMediaToCloudInBackground();
}

const PUBLIC_UPLOAD_CATEGORIES = new Set([
  'legal_documents',
  'legal_docs',
  'documents',
  'payment_proof',
  'payment_proofs',
  'receipts',
  'receipt',
  'donations',
  'donation_proof',
  'contributions',
  'contribution_proof',
  'platform_support',
  'setup_service',
  'ad_payment_proof',
]);

const FORBIDDEN_SERVE_EXT_REGEX = /\.(svg|svgz|html?|xhtml|xml|js|mjs|cjs|php\d?|phtml|exe|sh)$/i;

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
): { allowed: boolean; isPublicFlow: boolean; actorName: string; actorUid: string } {
  const cleanCat = String(category || 'images').trim().toLowerCase();
  const caller = resolveVerifiedCaller(req);

  if (caller) {
    const cleanReqTenant = String(requestedTenant || '').trim();
    if (
      caller.role !== 'master_super_admin' &&
      caller.role !== 'platform_sub_admin' &&
      cleanReqTenant &&
      cleanReqTenant !== 'portal' &&
      cleanReqTenant !== 'default' &&
      normalizeTenantId(cleanReqTenant) !== caller.tenantId
    ) {
      sendJson(
        res,
        403,
        { success: false, error: 'ممنوع: غير مصرح برفع ملفات لجمعية أخرى.' },
        req
      );
      return { allowed: false, isPublicFlow: false, actorName: '', actorUid: '' };
    }
    return {
      allowed: true,
      isPublicFlow: false,
      actorName: caller.displayName,
      actorUid: caller.subjectId,
    };
  }

  if (PUBLIC_UPLOAD_CATEGORIES.has(cleanCat)) {
    if (!enforceRateLimit(req, res, 'public_image_upload', 20, 15 * 60 * 1000)) {
      return { allowed: false, isPublicFlow: true, actorName: '', actorUid: '' };
    }
    return {
      allowed: true,
      isPublicFlow: true,
      actorName: 'public_uploader',
      actorUid: 'public_guest',
    };
  }

  sendJson(
    res,
    401,
    { success: false, error: 'غير مصرح: يلزم تسجيل الدخول لرفع هذا النوع من الملفات.' },
    req
  );
  return { allowed: false, isPublicFlow: false, actorName: '', actorUid: '' };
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
      const tenantId = normalizeTenantId(rawTenantHeader);
      const category = req.headers['x-storage-category'] ? decodeURIComponent(String(req.headers['x-storage-category'])) : 'images';
      const storagePath = req.headers['x-storage-path'] ? decodeURIComponent(String(req.headers['x-storage-path'])) : undefined;
      const recordId = req.headers['x-record-id'] ? decodeURIComponent(String(req.headers['x-record-id'])) : undefined;

      const authCheck = authorizeImageUpload(req, res, category, rawTenantHeader);
      if (!authCheck.allowed) return true;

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

      const imageUrl = `/api/images/${filename}`;
      if (isProofCategory) {
        registerProtectedProofFile(filename, tenantId);
      }

      await persistFileToCloudFirestore(buffer, {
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
      });

      sendJson(
        res,
        201,
        {
          success: true,
          url: imageUrl,
          filename,
          size: buffer.length,
          mimeType: validation.mime,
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

      const isProofCategory =
        category.trim().toLowerCase() === 'activity_proof' ||
        String(parsed.prefix || '').trim().toLowerCase() === 'activity_proof';
      const permanentUrl = offloadBase64ToDisk(
        dataUrl,
        isProofCategory ? 'activity_proof' : parsed.prefix || 'img'
      );
      if (!permanentUrl || permanentUrl.startsWith('data:')) {
        sendJson(res, 400, { success: false, error: 'تعذر معالجة وحفظ الملف المرفوع.' }, req);
        return true;
      }

      const filename = path.basename(permanentUrl.replace('/api/images/', ''));
      if (isProofCategory) {
        registerProtectedProofFile(filename, normalizeTenantId(rawTenant));
      }
      const filePath = resolveContainedPath(IMAGES_DIR, filename);
      if (filePath && fs.existsSync(filePath)) {
        const buffer = fs.readFileSync(filePath);
        await persistFileToCloudFirestore(buffer, {
          filename,
          originalName: path.basename(String(parsed.fileName || filename)),
          mimeType: validation.mime,
          size: buffer.length,
          url: permanentUrl,
          tenantId: normalizeTenantId(rawTenant),
          category,
          recordId: parsed.recordId,
          uploadedBy: authCheck.actorName,
          uploadedByUid: authCheck.actorUid,
        });
      }

      sendJson(
        res,
        201,
        {
          success: true,
          url: permanentUrl,
          filename,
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

    if (!fs.existsSync(filePath)) {
      const restored = await restoreFileFromCloudFirestore(safeFilename, IMAGES_DIR);
      if (!restored || !fs.existsSync(filePath)) {
        res.statusCode = 404;
        res.end('Image not found');
        return true;
      }
    }

    try {
      const stat = fs.statSync(filePath);
      const ext = path.extname(safeFilename);
      res.statusCode = 200;
      applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
      res.setHeader('Content-Type', getMimeFromExt(ext));
      res.setHeader('Content-Length', stat.size);
      if (proofProtection.isProtected) {
        res.setHeader('Cache-Control', 'private, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        const parsedReqUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
        if (
          parsedReqUrl.searchParams.get('download') === '1' ||
          parsedReqUrl.searchParams.get('download') === 'true'
        ) {
          res.setHeader('Content-Disposition', `attachment; filename="${safeFilename.replace(/"/g, '')}"`);
        }
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      fs.createReadStream(filePath).pipe(res);
      return true;
    } catch {
      res.statusCode = 500;
      res.end('Error reading image');
      return true;
    }
  }

  return false;
}
