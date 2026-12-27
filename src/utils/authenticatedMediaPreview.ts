import { useState, useEffect, useCallback } from 'react';
import { getMasterAuthToken, getTenantAuthToken } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';

const IMAGE_EXT_REGEX = /\.(webp|png|jpe?g|gif|bmp|avif)(\?.*)?$/i;
const PDF_EXT_REGEX = /\.pdf(\?.*)?$/i;

export function isPdfMediaDocument(
  rawUrl?: string | null,
  mimeType?: string | null,
  fileName?: string | null
): boolean {
  const cleanMime = String(mimeType || '').trim().toLowerCase();
  const cleanUrl = String(rawUrl || '').trim().toLowerCase();
  const cleanName = String(fileName || '').trim().toLowerCase();
  if (cleanMime === 'application/pdf' || cleanMime.includes('pdf')) return true;
  if (cleanUrl.startsWith('data:application/pdf')) return true;
  if (PDF_EXT_REGEX.test(cleanUrl) || PDF_EXT_REGEX.test(cleanName)) return true;
  return false;
}

export function isImageMediaDocument(
  rawUrl?: string | null,
  mimeType?: string | null,
  fileName?: string | null
): boolean {
  if (isPdfMediaDocument(rawUrl, mimeType, fileName)) return false;
  const cleanMime = String(mimeType || '').trim().toLowerCase();
  const cleanUrl = String(rawUrl || '').trim().toLowerCase();
  const cleanName = String(fileName || '').trim().toLowerCase();
  if (cleanMime.startsWith('image/')) return true;
  if (cleanUrl.startsWith('data:image/')) return true;
  if (IMAGE_EXT_REGEX.test(cleanUrl) || IMAGE_EXT_REGEX.test(cleanName)) return true;
  return false;
}

function isProtectedServerMediaPath(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/images/') || trimmed.startsWith('/api/videos/')) {
    return true;
  }
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if (
        parsed.origin === window.location.origin &&
        (parsed.pathname.startsWith('/api/images/') || parsed.pathname.startsWith('/api/videos/'))
      ) {
        return true;
      }
    } catch {}
  }
  return false;
}

async function buildMediaAuthHeaders(tenantId?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  const masterToken = getMasterAuthToken();
  const tenantToken = tenantId ? getTenantAuthToken(tenantId) : null;
  const bearer = masterToken || tenantToken;
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  if (tenantId) {
    headers['X-Tenant-Id'] = tenantId;
  }
  const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
  return { ...headers, ...fbHeaders };
}

export async function fetchAuthenticatedMediaBlob(
  rawUrl: string,
  options?: { tenantId?: string; signal?: AbortSignal }
): Promise<{ blob: Blob; mimeType: string }> {
  const headers = await buildMediaAuthHeaders(options?.tenantId);
  const res = await fetch(rawUrl, {
    method: 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: options?.signal,
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('لا تملك صلاحية عرض هذه الوثيقة حالياً. يرجى تحديث الجلسة أو إعادة تسجيل الدخول.');
    }
    if (res.status === 404) {
      throw new Error('تعذر العثور على ملف الوثيقة على الخادم أو في التخزين السحابي.');
    }
    throw new Error(`تعذر تحميل الوثيقة (رمز الحالة: ${res.status}).`);
  }

  const blob = await res.blob();
  const mimeType = blob.type || res.headers.get('content-type') || '';
  return { blob, mimeType };
}

export interface AuthenticatedMediaState {
  resolvedUrl: string | null;
  detectedMimeType: string | null;
  isLoading: boolean;
  error: string | null;
  retry: () => void;
}

export function useAuthenticatedMediaUrl(
  rawUrl: string | null | undefined,
  options?: { tenantId?: string }
): AuthenticatedMediaState {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [detectedMimeType, setDetectedMimeType] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<number>(0);

  const tenantId = options?.tenantId;
  const retry = useCallback(() => setAttempt((prev) => prev + 1), []);

  useEffect(() => {
    const cleanUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!cleanUrl) {
      setResolvedUrl(null);
      setDetectedMimeType(null);
      setIsLoading(false);
      setError(null);
      return;
    }

    if (!isProtectedServerMediaPath(cleanUrl)) {
      setResolvedUrl(cleanUrl);
      setDetectedMimeType(null);
      setIsLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    let createdObjectUrl: string | null = null;
    const controller = new AbortController();

    setIsLoading(true);
    setError(null);
    setResolvedUrl(null);
    setDetectedMimeType(null);

    fetchAuthenticatedMediaBlob(cleanUrl, { tenantId, signal: controller.signal })
      .then(({ blob, mimeType }) => {
        if (cancelled) return;
        createdObjectUrl = URL.createObjectURL(blob);
        setResolvedUrl(createdObjectUrl);
        setDetectedMimeType(mimeType || null);
        setIsLoading(false);
      })
      .catch((err: any) => {
        if (cancelled || err?.name === 'AbortError') return;
        setError(err?.message || 'تعذر تحميل ملف الوثيقة للمعاينة.');
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [rawUrl, tenantId, attempt]);

  return { resolvedUrl, detectedMimeType, isLoading, error, retry };
}

export async function downloadAuthenticatedMediaFile(
  rawUrl: string,
  fileName?: string,
  options?: { tenantId?: string }
): Promise<boolean> {
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return false;

  const triggerDownload = (href: string, name: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const fallbackName = fileName || cleanUrl.split('/').pop()?.split('?')[0] || 'document';

  if (!isProtectedServerMediaPath(cleanUrl)) {
    triggerDownload(cleanUrl, fallbackName);
    return true;
  }

  try {
    const { blob } = await fetchAuthenticatedMediaBlob(cleanUrl, { tenantId: options?.tenantId });
    const objectUrl = URL.createObjectURL(blob);
    triggerDownload(objectUrl, fallbackName);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    return true;
  } catch {
    return false;
  }
}
