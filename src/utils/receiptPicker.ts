// Universal Native Receipt Gallery & File Browser Utility
//
// Uses clean <input type="file"> WITHOUT any `capture` attribute:
// - Android: opens native Photo Gallery / Photo Picker & File Manager (JPG, JPEG, PNG, WebP, HEIC, PDF)
// - iPhone / iPad (iOS / iPadOS): opens Photo Library ("مكتبة الصور") & Files ("اختيار ملف") cleanly
// - Desktop (Windows / macOS / Linux): opens native OS File Explorer filtered to receipt images & PDF
// Never forces or invokes the camera, and preserves file-input accessibility (sr-only instead of display:none).

import { OVERSIZED_IMAGE_ERROR_MESSAGE, isRasterImageMimeOrName } from './webpImageOptimizer';

export const UNIVERSAL_RECEIPT_ACCEPT =
  'image/*,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf,application/pdf';

export const ACCEPTED_RECEIPT_TYPES = UNIVERSAL_RECEIPT_ACCEPT;
export const MOBILE_DOCUMENT_PICKER_ACCEPT = UNIVERSAL_RECEIPT_ACCEPT;

export const MAX_RECEIPT_FILE_SIZE = 30 * 1024 * 1024; // 30 MB raw ceiling before automatic browser WebP compression

export interface ReceiptValidationResult {
  valid: boolean;
  error?: string;
}

export function isMobileOrTabletOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  if (
    (/Linux|Macintosh/i.test(ua) &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1) ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches)
  ) {
    return true;
  }
  return false;
}

// Always returns universal image/* + explicit extensions + application/pdf on all platforms
// so Android Photo Picker / Gallery, iOS Photo Library, and Desktop file browsers all list photos cleanly.
export function getDeviceReceiptAcceptAttribute(): string {
  return UNIVERSAL_RECEIPT_ACCEPT;
}

// Ensures a selected file always has a clean filename with a valid extension
export function normalizeReceiptFileName(file: File): string {
  const rawName = (file.name || '').trim() || `receipt_${Date.now()}`;
  const lower = rawName.toLowerCase();
  if (
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.heic') ||
    lower.endsWith('.heif') ||
    lower.endsWith('.pdf')
  ) {
    return rawName;
  }

  const mime = (file.type || '').toLowerCase();
  if (mime.includes('png')) return `${rawName}.png`;
  if (mime.includes('webp')) return `${rawName}.webp`;
  if (mime.includes('heic')) return `${rawName}.heic`;
  if (mime.includes('heif')) return `${rawName}.heif`;
  if (mime.includes('pdf')) return `${rawName}.pdf`;
  return `${rawName}.jpg`;
}

export function validateReceiptFile(file: File): ReceiptValidationResult {
  if (!file) {
    return { valid: false, error: 'لم يتم اختيار أي ملف.' };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      error: 'الملف المختار فارغ أو غير صالح. يرجى اختيار ملف وصل صحيح من جهازك.',
    };
  }

  if (file.size > MAX_RECEIPT_FILE_SIZE) {
    const isImage = isRasterImageMimeOrName(file.type, file.name);
    return {
      valid: false,
      error: isImage
        ? OVERSIZED_IMAGE_ERROR_MESSAGE
        : `حجم ملف الوصل كبير جداً (${formatFileSize(file.size)}). الحد الأقصى المسموح به هو 30 ميغابايت.`,
    };
  }

  const nameLower = (file.name || '').toLowerCase();
  const allowedExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.pdf'];
  const hasAllowedExt = allowedExtensions.some((ext) => nameLower.endsWith(ext));

  const mime = file.type ? file.type.toLowerCase() : '';
  const isAllowedImageMime =
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/pjpeg' ||
    mime === 'image/png' ||
    mime === 'image/x-png' ||
    mime === 'image/webp' ||
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/heic-sequence' ||
    mime === 'image/heif-sequence';
  const isPdfMime = mime === 'application/pdf';

  const hasExplicitDisallowedMime =
    Boolean(mime) &&
    mime !== 'application/octet-stream' &&
    !isAllowedImageMime &&
    !isPdfMime;

  if (hasExplicitDisallowedMime || (!hasAllowedExt && !isAllowedImageMime && !isPdfMime)) {
    return {
      valid: false,
      error:
        'صيغة الملف غير مدعومة. يرجى اختيار صورة لوصل الدفع بصيغة (JPG, JPEG, PNG, WebP) أو ملف (PDF) المحفوظ في جهازك.',
    };
  }

  return { valid: true };
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Synchronously triggers the <input type="file"> element using the user gesture
// without setting any `capture` attribute. Clearing `.value` is handled cleanly.
export function openNativeReceiptPicker(
  inputElement: HTMLInputElement | null,
  _onFilePicked?: (file: File) => void
): void {
  if (!inputElement) return;

  inputElement.removeAttribute('capture');
  inputElement.removeAttribute('webkitcapture');
  inputElement.removeAttribute('mozcapture');
  inputElement.setAttribute('accept', UNIVERSAL_RECEIPT_ACCEPT);

  try {
    inputElement.value = '';
  } catch {
    // ignore read-only quirks in strict WebViews
  }
  inputElement.click();
}
