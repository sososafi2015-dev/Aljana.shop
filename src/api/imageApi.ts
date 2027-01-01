/**
 * Client-side API for permanent image & document storage
 * Connects directly to Firebase Cloud Storage (`gen-lang-client-0919287105.firebasestorage.app`)
 * using `uploadBytesResumable` with structured tenant paths and Firestore metadata indexing,
 * plus resilient fallback to permanent server disk storage.
 */

import {
  uploadToFirebaseStorage,
  FirebaseStorageUploadOptions,
  db,
  auth,
  resolveCurrentTenantId,
  resolveCurrentUserIdentifier,
  buildStructuredStoragePath,
  firebaseConfig,
  getFirebaseIdTokenHeader,
  persistBlobToFirestoreChunks,
  isClientPublicMediaCategory,
  normalizeStorageCategoryForRules,
  sanitizeCloudMediaFileId,
  dataUrlToBlob,
} from '../firebase';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { getEffectiveAuthTokenForTenant, getMasterAuthToken } from '../authSessionClient';
import { isPermanentMediaUrl, verifyMediaUrlAccessible } from '../utils/mediaPersistenceGuard';
import {
  optimizeImageToWebP,
  isRasterImageMimeOrName,
  isRasterImageDataUrl,
  isOversizedImageError,
  toWebpFileName,
} from '../utils/webpImageOptimizer';

function fileToDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.readAsDataURL(file);
  });
}

async function indexFallbackMediaInFirestore(params: {
  url: string;
  fileId?: string;
  fileName: string;
  contentType: string;
  size: number;
  options?: FirebaseStorageUploadOptions;
}): Promise<void> {
  try {
    const user = auth.currentUser;
    if (!user) {
      return;
    }
    const tenantId = resolveCurrentTenantId(params.options?.tenantId);
    const category = normalizeStorageCategoryForRules(params.options?.category || 'images').slice(0, 64);
    const storagePath = buildStructuredStoragePath({
      fileName: params.fileName,
      tenantId,
      category,
      userId: user.uid,
    });
    const cleanDocId = sanitizeCloudMediaFileId(
      params.fileId || params.url || `mf_${storagePath.replace(/[^a-zA-Z0-9_\-]/g, '_')}`
    );
    if (!cleanDocId) return;

    const docRef = doc(db, 'media_files', cleanDocId);
    const existingSnap = await getDoc(docRef).catch(() => null);
    const existingCreatedAt = existingSnap?.exists() ? existingSnap.data()?.createdAt : null;

    const payload: Record<string, any> = {
      id: cleanDocId,
      fileName: params.fileName.slice(0, 255),
      originalName: params.fileName.slice(0, 255),
      storagePath: storagePath.slice(0, 512),
      bucket: firebaseConfig.storageBucket,
      url: params.url.slice(0, 2048),
      contentType: String(params.contentType || 'image/jpeg').split(';')[0].trim().slice(0, 128),
      size: Math.max(1, Number(params.size) || 1),
      tenantId,
      category,
      isPublic: isClientPublicMediaCategory(category, cleanDocId),
      storageBackend: 'server_disk',
      uploadedAt: new Date().toISOString(),
      uploadedBy: String(user.email || 'authenticated_user').slice(0, 254),
      uploadedByUid: user.uid,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (params.options?.recordId && String(params.options.recordId).trim()) {
      payload.recordId = String(params.options.recordId).trim().slice(0, 160);
    }

    await setDoc(docRef, payload);
  } catch (err) {
    console.warn('[imageApi] Firestore media_files fallback index notice:', err);
  }
}

/**
 * Upload an image or document file directly to permanent storage (Firebase Cloud Storage / Cloud Firestore chunks + server cache)
 */
export async function uploadImageToServer(
  file: File,
  options?: FirebaseStorageUploadOptions
): Promise<string> {
  const category = options?.category || 'images';
  let effectiveFile: File = file;
  let effectiveOptions: FirebaseStorageUploadOptions | undefined = options;

  // Automatically convert & compress all raster images to WebP before upload
  if (isRasterImageMimeOrName(file.type, file.name)) {
    const optimized = await optimizeImageToWebP(file, {
      category,
      fileName: options?.fileName || file.name,
    });
    effectiveFile = optimized.file;
    effectiveOptions = {
      ...options,
      fileName: optimized.fileName,
      contentType: optimized.file.type || 'image/webp',
    };
  } else if (file.size > 50 * 1024 * 1024) {
    // Non-image documents (e.g. PDF) keep 50MB cap
    throw new Error('حجم الملف كبير جداً (الحد الأقصى المسموح به هو 50 ميجابايت).');
  }

  const isRestrictedProof = String(category).trim().toLowerCase() === 'activity_proof';

  // 1. Try Firebase Cloud Storage + Server/Firestore Cloud Bridge first (skipped for restricted activity_proof)
  if (!isRestrictedProof) {
    try {
      const cleanName = (effectiveFile.name || 'image.webp').replace(/[^a-zA-Z0-9_.-]/g, '_');
      const firebaseUrl = await uploadToFirebaseStorage(effectiveFile, category, {
        ...effectiveOptions,
        fileName: cleanName,
        contentType: effectiveFile.type || 'image/webp',
      });
      if (firebaseUrl && (firebaseUrl.startsWith('http') || firebaseUrl.startsWith('/api/'))) {
        return firebaseUrl;
      }
    } catch (fbErr) {
      if (isOversizedImageError(fbErr)) {
        throw fbErr;
      }
      console.warn('[imageApi] Firebase Storage direct upload notice, falling back to server upload:', fbErr);
    }
  }

  // 2. Permanent server endpoint with Firebase ID token forwarding + Cloud Firestore chunk guarantee
  try {
    const tenantId = resolveCurrentTenantId(effectiveOptions?.tenantId);
    const userInfo = resolveCurrentUserIdentifier();
    const resolvedFileName = effectiveFile.name || 'image.webp';
    const resolvedMime = effectiveFile.type || 'image/webp';
    const storagePath = buildStructuredStoragePath({
      fileName: resolvedFileName,
      tenantId,
      category,
      userId: userInfo.uid,
    });
    effectiveOptions?.onProgress?.(35, Math.round(effectiveFile.size * 0.35), effectiveFile.size);
    const authToken = getEffectiveAuthTokenForTenant(tenantId) || getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader();
    const res = await fetch('/api/images/upload', {
      method: 'POST',
      headers: {
        'x-image-filename': encodeURIComponent(resolvedFileName),
        'x-image-mimetype': resolvedMime,
        'x-tenant-id': encodeURIComponent(tenantId),
        'x-storage-category': encodeURIComponent(category),
        'x-storage-path': encodeURIComponent(storagePath),
        ...(effectiveOptions?.recordId ? { 'x-record-id': encodeURIComponent(effectiveOptions.recordId) } : {}),
        'x-uploaded-by': encodeURIComponent(userInfo.email),
        'x-uploaded-by-uid': encodeURIComponent(userInfo.uid),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...fbHeaders,
      },
      body: effectiveFile,
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success && data.url) {
        const resolvedFileId = sanitizeCloudMediaFileId(data.fileId || data.filename || data.url);
        if (!data.cloudPersisted && resolvedFileId && auth.currentUser) {
          await persistBlobToFirestoreChunks(effectiveFile, {
            fileId: resolvedFileId,
            originalName: resolvedFileName,
            mimeType: resolvedMime,
            tenantId,
            category,
            url: data.url,
            storagePath,
            recordId: effectiveOptions?.recordId,
          });
        } else if (!data.cloudPersisted && !isRestrictedProof) {
          await indexFallbackMediaInFirestore({
            url: data.url,
            fileId: resolvedFileId,
            fileName: resolvedFileName,
            contentType: resolvedMime,
            size: effectiveFile.size,
            options: effectiveOptions,
          });
        }
        effectiveOptions?.onProgress?.(100, effectiveFile.size, effectiveFile.size);
        const reachable = await verifyMediaUrlAccessible(data.url).catch(() => true);
        if (!reachable) {
          throw new Error('تعذر التحقق من الوصول إلى الصورة المرفوعة.');
        }
        return data.url;
      }
    } else if (res.status === 400 || res.status === 403 || res.status === 413 || res.status === 429) {
      const errJson = await res.json().catch(() => null);
      if (errJson?.error) {
        const directErr = new Error(errJson.error);
        (directErr as any).isDirectUploadRejection = true;
        throw directErr;
      }
    }
  } catch (err: any) {
    if (isOversizedImageError(err) || err?.isDirectUploadRejection) {
      throw err;
    }
    console.warn('[imageApi] Direct binary upload failed, falling back to base64 upload:', err);
  }

  // 3. Fallback: convert File to base64 and store permanently via /api/images/base64
  const dataUrl = await fileToDataUrl(effectiveFile);
  if (dataUrl) {
    const permanentUrl = await uploadBase64ImageToServer(
      dataUrl,
      effectiveFile.name || 'image.webp',
      effectiveOptions
    );
    if (permanentUrl && !permanentUrl.startsWith('data:')) {
      return permanentUrl;
    }
  }

  throw new Error('فشل رفع الصورة إلى الخادم الدائم');
}

/**
 * Convert a base64 Data URL to a permanent URL in Firebase Cloud Storage / Cloud Firestore chunks
 */
export async function uploadBase64ImageToServer(
  dataUrl: string,
  filename?: string,
  options?: FirebaseStorageUploadOptions
): Promise<string> {
  // If already a permanent URL or external URL, return as-is
  if (!dataUrl || !dataUrl.startsWith('data:')) {
    return dataUrl;
  }

  const category = options?.category || 'images';
  let effectiveDataUrl = dataUrl;
  let effectiveFile: File | null = null;
  let cleanName = (filename || options?.fileName || 'image.webp').replace(/[^a-zA-Z0-9_.-]/g, '_');

  // Enforce WebP conversion for all raster base64 images
  if (isRasterImageDataUrl(dataUrl)) {
    const optimized = await optimizeImageToWebP(dataUrl, {
      category,
      fileName: cleanName,
      includeDataUrl: true,
    });
    effectiveFile = optimized.file;
    effectiveDataUrl = optimized.dataUrl || (await fileToDataUrl(optimized.file));
    cleanName = toWebpFileName(cleanName).replace(/[^a-zA-Z0-9_.-]/g, '_');
  }

  const isRestrictedProof = category.trim().toLowerCase() === 'activity_proof';

  // 1. Try Firebase Cloud Storage + Server/Firestore Cloud Bridge first (skipped for restricted activity_proof)
  if (!isRestrictedProof) {
    try {
      const firebaseUrl = await uploadToFirebaseStorage(effectiveFile || effectiveDataUrl, category, {
        ...options,
        fileName: cleanName,
        contentType: effectiveFile?.type || options?.contentType,
      });
      if (firebaseUrl && (firebaseUrl.startsWith('http') || firebaseUrl.startsWith('/api/'))) {
        return firebaseUrl;
      }
    } catch (fbErr) {
      if (isOversizedImageError(fbErr)) {
        throw fbErr;
      }
      console.warn('[imageApi] Firebase Storage base64 upload notice, falling back to server endpoint:', fbErr);
    }
  }

  // 2. Permanent server endpoint with Firebase ID token forwarding + Cloud Firestore chunk guarantee
  try {
    const tenantId = resolveCurrentTenantId(options?.tenantId);
    const userInfo = resolveCurrentUserIdentifier();
    const authToken = getEffectiveAuthTokenForTenant(tenantId) || getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader();
    const res = await fetch('/api/images/base64', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId,
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...fbHeaders,
      },
      body: JSON.stringify({
        dataUrl: effectiveDataUrl,
        filename: cleanName,
        fileName: cleanName,
        tenantId,
        category,
        prefix: isRestrictedProof ? 'activity_proof' : undefined,
        recordId: options?.recordId,
        uploadedBy: userInfo.email,
        uploadedByUid: userInfo.uid,
      }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success && data.url) {
        const approxSize = Math.round(((effectiveDataUrl.length - (effectiveDataUrl.indexOf(',') + 1)) * 3) / 4);
        const resolvedFileId = sanitizeCloudMediaFileId(data.fileId || data.filename || data.url);
        if (!data.cloudPersisted && resolvedFileId && auth.currentUser) {
          try {
            const converted = dataUrlToBlob(effectiveDataUrl);
            await persistBlobToFirestoreChunks(converted.blob, {
              fileId: resolvedFileId,
              originalName: cleanName,
              mimeType: data.mimeType || converted.mimeType || 'image/webp',
              tenantId,
              category,
              url: data.url,
              recordId: options?.recordId,
            });
          } catch {}
        } else if (!data.cloudPersisted && !isRestrictedProof) {
          await indexFallbackMediaInFirestore({
            url: data.url,
            fileId: resolvedFileId,
            fileName: cleanName,
            contentType: data.mimeType || 'image/webp',
            size: data.size || approxSize,
            options,
          });
        }
        options?.onProgress?.(100, approxSize, approxSize);
        const reachable = await verifyMediaUrlAccessible(data.url).catch(() => true);
        if (!reachable) {
          throw new Error('تعذر التحقق من الوصول إلى الصورة المرفوعة.');
        }
        return data.url;
      }
    }
    const errPayload = await res.json().catch(() => null);
    if (res.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('syomax-auth-expired', { detail: { tenantId } }));
    }
    throw new Error(errPayload?.error || `فشل رفع الصورة إلى الخادم الدائم (${res.status})`);
  } catch (err: any) {
    console.error('[imageApi] Base64 upload failed:', err);
    if (err instanceof Error && err.message && !isPermanentMediaUrl(effectiveDataUrl)) {
      throw err;
    }
  }

  throw new Error('فشل رفع الصورة إلى الخادم الدائم، يرجى المحاولة مرة أخرى.');
}

/**
 * Convert any image or document (data URL, blob URL, or File) to a permanent Firebase Storage / server URL
 */
export async function ensurePermanentImageUrl(
  input: string | File,
  optionsOrCategory?: FirebaseStorageUploadOptions | string
): Promise<string> {
  if (!input) return '';

  const options: FirebaseStorageUploadOptions | undefined =
    typeof optionsOrCategory === 'string'
      ? { category: optionsOrCategory, fileName: `${optionsOrCategory}.webp` }
      : optionsOrCategory;

  if (input instanceof File) {
    return await uploadImageToServer(input, options);
  }

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('data:')) {
      return await uploadBase64ImageToServer(
        trimmed,
        options?.fileName || 'image.webp',
        options
      );
    }
    if (trimmed.startsWith('blob:')) {
      const blob = await fetch(trimmed).then((r) => {
        if (!r.ok) {
          throw new Error('تعذر قراءة الصورة المؤقتة لرفعها إلى التخزين الدائم.');
        }
        return r.blob();
      });
      const file = new File([blob], options?.fileName || 'image.webp', {
        type: blob.type || 'image/webp',
      });
      const uploaded = await uploadImageToServer(file, options);
      if (!uploaded || uploaded.startsWith('blob:') || uploaded.startsWith('data:')) {
        throw new Error('تعذر حفظ الصورة في التخزين الدائم. يرجى إعادة رفع الصورة.');
      }
      return uploaded;
    }
    return trimmed;
  }

  return input;
}


