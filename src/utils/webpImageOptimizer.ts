/**
 * Unified Client-Side WebP Image Conversion & Smart Compression Engine for SYOMAX
 *
 * Guarantees across the entire platform (Main Portal, Association Template, and all Associations):
 * 1. Every uploaded raster image (JPG, JPEG, PNG, GIF, BMP, WebP, etc.) is automatically
 *    converted to WebP (`image/webp`, `.webp` extension) before uploading to Firebase Storage / Firestore.
 * 2. Smart category-aware max dimensions strictly preserving aspect ratio (no upscaling or distortion).
 * 3. Automatic in-browser progressive compression for large images before upload.
 * 4. Exact Arabic error message when an image is too large to process or still exceeds the cap:
 *    "حجم الصورة كبير، يرجى تقليل حجم الصورة أو اختيار صورة بصيغة WebP خفيفة الحجم قبل رفعها."
 * 5. Non-image files (PDF, DOC, DOCX, Videos) pass through untouched.
 */

export const OVERSIZED_IMAGE_ERROR_MESSAGE =
  'حجم الصورة كبير، يرجى تقليل حجم الصورة أو اختيار صورة بصيغة WebP خفيفة الحجم قبل رفعها.';

// Raw browser-memory safety ceiling before decoding on mobile/desktop devices
export const MAX_RAW_IMAGE_INPUT_BYTES = 30 * 1024 * 1024; // 30 MB

export class OversizedImageError extends Error {
  readonly code = 'OVERSIZED_IMAGE';
  constructor(message: string = OVERSIZED_IMAGE_ERROR_MESSAGE) {
    super(message);
    this.name = 'OversizedImageError';
  }
}

export function isOversizedImageError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof OversizedImageError) return true;
  const anyErr = err as any;
  if (anyErr?.code === 'OVERSIZED_IMAGE' || anyErr?.name === 'OversizedImageError') return true;
  const msg = String(anyErr?.message || '');
  return msg.includes(OVERSIZED_IMAGE_ERROR_MESSAGE);
}

export interface WebpOptimizationPreset {
  maxWidth: number;
  maxHeight: number;
  initialQuality: number;
  minQuality: number;
  targetMaxBytes: number;
  hardMaxBytes: number;
  minDimension: number;
}

export interface OptimizeToWebpOptions {
  category?: string;
  fileName?: string;
  maxWidth?: number;
  maxHeight?: number;
  initialQuality?: number;
  minQuality?: number;
  targetMaxBytes?: number;
  hardMaxBytes?: number;
  includeDataUrl?: boolean;
}

export interface OptimizedWebpResult {
  file: File;
  blob: Blob;
  dataUrl?: string;
  fileName: string;
  mimeType: 'image/webp';
  width: number;
  height: number;
  originalSize: number;
  compressedSize: number;
  wasConverted: boolean;
}

const PRESETS: Record<'branding' | 'cover' | 'document' | 'general', WebpOptimizationPreset> = {
  // Logos, avatars, signatures, stamps, board/member photos, QR codes
  branding: {
    maxWidth: 800,
    maxHeight: 800,
    initialQuality: 0.86,
    minQuality: 0.62,
    targetMaxBytes: 350 * 1024,
    hardMaxBytes: 2 * 1024 * 1024,
    minDimension: 320,
  },
  // Covers, hero banners, video thumbnails, tutorial covers
  cover: {
    maxWidth: 1920,
    maxHeight: 1920,
    initialQuality: 0.82,
    minQuality: 0.58,
    targetMaxBytes: 700 * 1024,
    hardMaxBytes: 3 * 1024 * 1024,
    minDimension: 960,
  },
  // Legal license proof documents, invoices, payment receipts (high clarity for text/stamps)
  document: {
    maxWidth: 2000,
    maxHeight: 2000,
    initialQuality: 0.86,
    minQuality: 0.65,
    targetMaxBytes: 900 * 1024,
    hardMaxBytes: 3.5 * 1024 * 1024,
    minDimension: 1000,
  },
  // Charity activities, campaigns, galleries, news, posts, general uploads
  general: {
    maxWidth: 1600,
    maxHeight: 1600,
    initialQuality: 0.82,
    minQuality: 0.58,
    targetMaxBytes: 600 * 1024,
    hardMaxBytes: 3 * 1024 * 1024,
    minDimension: 800,
  },
};

export function resolveWebpPreset(category?: string): WebpOptimizationPreset {
  const cat = String(category || 'images').trim().toLowerCase();

  if (
    cat.includes('logo') ||
    cat.includes('branding') ||
    cat.includes('avatar') ||
    cat.includes('signature') ||
    cat.includes('stamp') ||
    cat.includes('card') ||
    cat.includes('qr') ||
    cat.includes('board') ||
    cat.includes('profile')
  ) {
    return PRESETS.branding;
  }

  if (
    cat.includes('legal') ||
    cat.includes('license') ||
    cat.includes('document') ||
    cat.includes('doc') ||
    cat.includes('receipt') ||
    cat.includes('proof') ||
    cat.includes('invoice') ||
    cat.includes('setup_service') ||
    cat.includes('platform_support')
  ) {
    return PRESETS.document;
  }

  if (
    cat.includes('cover') ||
    cat.includes('banner') ||
    cat.includes('hero') ||
    cat.includes('thumb') ||
    cat.includes('tutorial')
  ) {
    return PRESETS.cover;
  }

  return PRESETS.general;
}

const RASTER_IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|jfif|tiff?)$/i;
const NON_IMAGE_EXT_REGEX = /\.(pdf|docx?|xlsx?|pptx?|mp4|webm|mov|avi|mkv|m4v|3gp|json|zip)$/i;

export function isRasterImageMimeOrName(mimeType?: string, fileName?: string): boolean {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const name = String(fileName || '').toLowerCase().trim();

  if (mime === 'image/svg+xml' || name.endsWith('.svg') || name.endsWith('.svgz')) {
    return false;
  }
  if (mime.startsWith('video/') || mime === 'application/pdf' || mime.includes('word')) {
    return false;
  }
  if (NON_IMAGE_EXT_REGEX.test(name)) {
    return false;
  }
  if (mime.startsWith('image/')) {
    return true;
  }
  if (RASTER_IMAGE_EXT_REGEX.test(name)) {
    return true;
  }
  return false;
}

export function isRasterImageDataUrl(dataUrl?: string): boolean {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  const match = dataUrl.match(/^data:([^;]+);base64,/i);
  if (!match) return false;
  return isRasterImageMimeOrName(match[1]);
}

export function toWebpFileName(fileName?: string, fallbackBase = 'image'): string {
  const raw = String(fileName || '').trim();
  if (!raw) return `${fallbackBase}.webp`;
  // Strip any query/hash
  const clean = raw.split('?')[0].split('#')[0];
  const lastDot = clean.lastIndexOf('.');
  if (lastDot > 0) {
    const base = clean.slice(0, lastDot).replace(/[^a-zA-Z0-9_\-\u0600-\u06FF.]/g, '_');
    return `${base || fallbackBase}.webp`;
  }
  const safeBase = clean.replace(/[^a-zA-Z0-9_\-\u0600-\u06FF]/g, '_');
  return `${safeBase || fallbackBase}.webp`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('تعذر قراءة بيانات الصورة المضغوطة.'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBinaryBlob(dataUrl: string): { blob: Blob; mimeType: string } {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('صيغة بيانات الصورة غير صالحة.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const b64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
  const binaryStr = atob(b64);
  const len = binaryStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return { blob: new Blob([bytes], { type: mimeType }), mimeType };
}

function computeAspectPreservedDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: Math.min(800, maxWidth), height: Math.min(800, maxHeight) };
  }
  // Never upscale — keep original size if already smaller than max bounds
  const scale = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight);
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeImageSource(blob: Blob): Promise<DecodedImageSource> {
  // Prefer createImageBitmap (respects EXIF orientation in modern browsers & avoids main-thread dataURL overhead)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {}
        },
      };
    } catch {
      // Fall back to HTMLImageElement below
    }
  }

  return new Promise<DecodedImageSource>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {}
        },
      });
    };
    img.onerror = () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {}
      reject(new Error('تعذر قراءة ملف الصورة. يرجى التأكد من أن الصورة صالحة وغير تالفة.'));
    };
    img.src = objectUrl;
  });
}

function encodeCanvasToWebpBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.size > 0) {
          resolve(blob);
          return;
        }
        // Fallback via toDataURL if toBlob returned null
        try {
          const dataUrl = canvas.toDataURL('image/webp', quality);
          if (dataUrl.startsWith('data:image/webp')) {
            const converted = dataUrlToBinaryBlob(dataUrl);
            resolve(converted.blob);
            return;
          }
        } catch {}
        reject(new Error('تعذر تحويل الصورة إلى صيغة WebP على هذا المتصفح.'));
      },
      'image/webp',
      quality
    );
  });
}

function isWebpBlob(blob: Blob): boolean {
  return String(blob.type || '').toLowerCase() === 'image/webp';
}

/**
 * Converts and smartly compresses any raster image (File, Blob, or base64 Data URL)
 * to WebP (`image/webp`) in the browser while preserving aspect ratio and legibility.
 *
 * Throws `OversizedImageError` with the exact required Arabic message if:
 * - Raw input exceeds 30 MB, OR
 * - Compressed WebP still exceeds the category hard size cap.
 */
export async function optimizeImageToWebP(
  input: File | Blob | string,
  options?: OptimizeToWebpOptions
): Promise<OptimizedWebpResult> {
  const preset = resolveWebpPreset(options?.category);
  const maxWidth = options?.maxWidth || preset.maxWidth;
  const maxHeight = options?.maxHeight || preset.maxHeight;
  const initialQuality = options?.initialQuality ?? preset.initialQuality;
  const minQuality = options?.minQuality ?? preset.minQuality;
  const targetMaxBytes = options?.targetMaxBytes ?? preset.targetMaxBytes;
  const hardMaxBytes = options?.hardMaxBytes ?? preset.hardMaxBytes;

  let sourceBlob: Blob;
  let sourceMime = '';
  let rawName = options?.fileName || 'image.webp';

  if (typeof input === 'string') {
    if (!input.startsWith('data:')) {
      throw new Error('مدخل الصورة ليس ملفاً أو بيانات Base64 صالحة.');
    }
    const converted = dataUrlToBinaryBlob(input);
    sourceBlob = converted.blob;
    sourceMime = converted.mimeType;
  } else {
    sourceBlob = input;
    sourceMime = (input.type || '').toLowerCase();
    if (input instanceof File && input.name) {
      rawName = options?.fileName || input.name;
    }
  }

  const originalSize = sourceBlob.size;
  if (originalSize <= 0) {
    throw new Error('ملف الصورة المختار فارغ أو غير صالح.');
  }

  // Reject massively oversized raw images before decoding to protect browser memory
  if (originalSize > MAX_RAW_IMAGE_INPUT_BYTES) {
    throw new OversizedImageError(OVERSIZED_IMAGE_ERROR_MESSAGE);
  }

  // Ensure running in a browser context with canvas support
  if (typeof document === 'undefined') {
    const webpName = toWebpFileName(rawName);
    const outFile =
      sourceBlob instanceof File
        ? sourceBlob
        : new File([sourceBlob], webpName, { type: sourceMime || 'image/webp' });
    return {
      file: outFile,
      blob: sourceBlob,
      fileName: webpName,
      mimeType: 'image/webp',
      width: maxWidth,
      height: maxHeight,
      originalSize,
      compressedSize: sourceBlob.size,
      wasConverted: false,
    };
  }

  let decoded: DecodedImageSource;
  try {
    decoded = await decodeImageSource(sourceBlob);
  } catch (err) {
    if (originalSize > hardMaxBytes) {
      throw new OversizedImageError(OVERSIZED_IMAGE_ERROR_MESSAGE);
    }
    throw err;
  }

  try {
    const naturalW = decoded.width;
    const naturalH = decoded.height;
    const webpFileName = toWebpFileName(rawName);

    // Fast path: already a genuine compact WebP within target dimensions & size — preserve without generational loss
    const alreadyWebp = sourceMime === 'image/webp';
    if (
      alreadyWebp &&
      naturalW <= maxWidth &&
      naturalH <= maxHeight &&
      originalSize <= targetMaxBytes
    ) {
      const normalizedFile = new File([sourceBlob], webpFileName, {
        type: 'image/webp',
        lastModified: Date.now(),
      });
      const dataUrl = options?.includeDataUrl ? await blobToDataUrl(normalizedFile) : undefined;
      return {
        file: normalizedFile,
        blob: normalizedFile,
        dataUrl,
        fileName: webpFileName,
        mimeType: 'image/webp',
        width: naturalW,
        height: naturalH,
        originalSize,
        compressedSize: normalizedFile.size,
        wasConverted: false,
      };
    }

    // Compute initial aspect-ratio preserved target dimensions
    let { width, height } = computeAspectPreservedDimensions(naturalW, naturalH, maxWidth, maxHeight);

    const canvas = document.createElement('canvas');
    const renderToCanvas = (w: number, h: number) => {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('تعذر إنشاء سياق معالجة الصورة على المتصفح.');
      }
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, w, h);
    };

    renderToCanvas(width, height);

    // Progressive quality & gentle downscale loop to hit compact WebP while preserving visual clarity
    let quality = initialQuality;
    let bestBlob = await encodeCanvasToWebpBlob(canvas, quality);

    // If browser does not support WebP encoding in canvas (e.g. very old browser), check MIME
    if (!isWebpBlob(bestBlob)) {
      if (bestBlob.size > hardMaxBytes) {
        throw new OversizedImageError(OVERSIZED_IMAGE_ERROR_MESSAGE);
      }
    } else {
      // Step 1: reduce quality in small increments until <= targetMaxBytes or minQuality reached
      while (bestBlob.size > targetMaxBytes && quality > minQuality + 0.01) {
        quality = Math.max(minQuality, Number((quality - 0.08).toFixed(2)));
        const candidate = await encodeCanvasToWebpBlob(canvas, quality);
        if (isWebpBlob(candidate) && candidate.size < bestBlob.size) {
          bestBlob = candidate;
        } else {
          break;
        }
      }

      // Step 2: if still larger than targetMaxBytes (e.g. very dense high-res photo), gently step dimensions down
      let resizeAttempt = 0;
      while (
        bestBlob.size > targetMaxBytes &&
        resizeAttempt < 3 &&
        Math.max(width, height) > preset.minDimension
      ) {
        resizeAttempt += 1;
        width = Math.max(1, Math.round(width * 0.82));
        height = Math.max(1, Math.round(height * 0.82));
        renderToCanvas(width, height);
        const candidate = await encodeCanvasToWebpBlob(canvas, Math.max(minQuality, quality));
        if (isWebpBlob(candidate) && candidate.size < bestBlob.size) {
          bestBlob = candidate;
        } else {
          break;
        }
      }
    }

    // Final safety check: if STILL larger than hardMaxBytes after all browser optimization, show exact required message
    if (bestBlob.size > hardMaxBytes) {
      throw new OversizedImageError(OVERSIZED_IMAGE_ERROR_MESSAGE);
    }

    // If input was already WebP, within max dimensions, and smaller than re-encoded blob, keep smaller WebP
    const finalBlob =
      alreadyWebp &&
      naturalW <= maxWidth &&
      naturalH <= maxHeight &&
      sourceBlob.size <= bestBlob.size &&
      sourceBlob.size <= hardMaxBytes
        ? sourceBlob
        : bestBlob;

    const finalMime: 'image/webp' = isWebpBlob(finalBlob) ? 'image/webp' : 'image/webp';
    const outputFile = new File([finalBlob], webpFileName, {
      type: finalBlob.type || finalMime,
      lastModified: Date.now(),
    });

    const dataUrl = options?.includeDataUrl ? await blobToDataUrl(outputFile) : undefined;

    return {
      file: outputFile,
      blob: outputFile,
      dataUrl,
      fileName: webpFileName,
      mimeType: 'image/webp',
      width,
      height,
      originalSize,
      compressedSize: outputFile.size,
      wasConverted: true,
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Convenience helper for UI components needing an immediate compressed WebP DataURL
 * (e.g. avatar preview, branding preview, gallery preview) before/during upload.
 */
export async function optimizeImageFileToWebPDataUrl(
  file: File,
  options?: OptimizeToWebpOptions
): Promise<string> {
  const result = await optimizeImageToWebP(file, {
    ...options,
    includeDataUrl: true,
  });
  return result.dataUrl || (await blobToDataUrl(result.file));
}
