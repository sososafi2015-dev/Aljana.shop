import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  optimizeImageToWebP,
  isRasterImageMimeOrName,
} from './webpImageOptimizer';

/**
 * Document & Invoice Optimization Utility for Association Operations
 * - Optimizes photos of invoices/receipts/licenses (converting to sharp WebP while keeping numbers & text razor sharp)
 * - Processes PDF documents & images
 * - Automatically uploads files to permanent Firebase Storage / server storage so URLs are lightweight and permanent
 */

export interface OptimizedProofFile {
  dataUrl: string;
  name: string;
  size: number; // optimized size in bytes
  originalSize: number; // original size in bytes
  type: 'image' | 'pdf';
  mimeType: string;
}

export const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0 بايت';
  const k = 1024;
  const sizes = ['بايت', 'كيلوبايت', 'ميجابايت'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const val = parseFloat((bytes / Math.pow(k, i)).toFixed(1));
  return `${val} ${sizes[i] || 'ميجابايت'}`;
};

/**
 * Optimizes an image invoice/receipt/legal license document to sharp WebP
 * and uploads it to permanent Firebase Storage / server storage.
 */
export const optimizeInvoiceImage = async (file: File): Promise<OptimizedProofFile> => {
  if (!isRasterImageMimeOrName(file.type, file.name)) {
    throw new Error('الملف المختار ليس صورة صالحة (JPG, PNG, WebP)');
  }

  const optimized = await optimizeImageToWebP(file, {
    category: 'documents',
    fileName: file.name || 'document.webp',
  });

  const permanentUrl = await ensurePermanentImageUrl(optimized.file, {
    category: 'documents',
    fileName: optimized.fileName,
    contentType: 'image/webp',
  });

  return {
    dataUrl: permanentUrl,
    name: optimized.fileName,
    size: optimized.compressedSize,
    originalSize: optimized.originalSize,
    type: 'image',
    mimeType: 'image/webp',
  };
};

/**
 * Processes a PDF document or invoice image and uploads to permanent server storage
 */
export const processInvoiceDocument = (file: File): Promise<OptimizedProofFile> => {
  return new Promise((resolve, reject) => {
    if (file.type.startsWith('image/')) {
      return optimizeInvoiceImage(file).then(resolve).catch(reject);
    }

    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      if (file.size > 50 * 1024 * 1024) {
        return reject(new Error('حجم ملف PDF كبير جدًا (الحد الأقصى 50 ميجابايت)'));
      }

      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const rawDataUrl = e.target?.result as string;
          const permanentUrl = await ensurePermanentImageUrl(rawDataUrl, {
            category: 'documents',
            fileName: file.name || 'document.pdf',
            contentType: 'application/pdf',
          });
          resolve({
            dataUrl: permanentUrl,
            name: file.name,
            size: file.size,
            originalSize: file.size,
            type: 'pdf',
            mimeType: 'application/pdf',
          });
        } catch (err: any) {
          reject(new Error(err?.message || 'فشل رفع ملف PDF إلى الخادم الدائم'));
        }
      };
      reader.onerror = () => reject(new Error('فشل قراءة ملف PDF من الجهاز'));
      reader.readAsDataURL(file);
      return;
    }

    reject(new Error('نوع الملف غير مدعوم. يرجى اختيار صورة (JPG, PNG, WebP) أو مستند PDF'));
  });
};
