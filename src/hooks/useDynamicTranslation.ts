import { useEffect, useMemo, useState } from 'react';
import { Language } from '../types';
import { tr } from '../i18n/tr';
import { hasArabicText } from '../utils/languageEngine';

const TEXT_CACHE_KEY_PREFIX = 'syomax_dyn_tr_v1_';
const IMAGE_CACHE_KEY_PREFIX = 'syomax_img_tr_v1_';

const memoryTextCache = new Map<string, string>();
const memoryImageCache = new Map<string, ImageTranslationResult>();
const failedTextKeys = new Set<string>();
const failedImageKeys = new Set<string>();
const listeners = new Set<() => void>();

let textServiceUnavailable = false;
let imageServiceUnavailable = false;

// Pending batch queue per language
const pendingByLang = new Map<Language, Set<string>>();
let batchTimer: ReturnType<typeof setTimeout> | null = null;

export interface ImageTranslationResult {
  hasArabicText: boolean;
  originalText: string;
  translatedText: string;
}

function readLocalCache(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalCache(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota errors
  }
}

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

function getCachedText(text: string, lang: Language): string | null {
  const memKey = `${lang}::${text}`;
  const mem = memoryTextCache.get(memKey);
  if (mem) return mem;

  const lsKey = `${TEXT_CACHE_KEY_PREFIX}${lang}::${text}`;
  const stored = readLocalCache(lsKey);
  if (stored && stored.trim()) {
    memoryTextCache.set(memKey, stored);
    return stored;
  }
  return null;
}

function setCachedText(text: string, lang: Language, translated: string) {
  const memKey = `${lang}::${text}`;
  memoryTextCache.set(memKey, translated);
  writeLocalCache(`${TEXT_CACHE_KEY_PREFIX}${lang}::${text}`, translated);
}

async function flushTextBatch() {
  batchTimer = null;
  if (typeof window === 'undefined' || textServiceUnavailable) return;

  const entries = Array.from(pendingByLang.entries());
  pendingByLang.clear();

  for (const [lang, textSet] of entries) {
    const texts = Array.from(textSet).filter((t) => {
      const k = `${lang}::${t}`;
      return !memoryTextCache.has(k) && !failedTextKeys.has(k);
    });
    if (texts.length === 0) continue;

    // Split into safe chunks of 30
    for (let i = 0; i < texts.length; i += 30) {
      const chunk = texts.slice(i, i + 30);
      try {
        const resp = await fetch('/api/translate/text', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetLang: lang, texts: chunk }),
        });

        if (resp.status === 503) {
          textServiceUnavailable = true;
          return;
        }
        if (!resp.ok) {
          chunk.forEach((t) => failedTextKeys.add(`${lang}::${t}`));
          continue;
        }

        const data = await resp.json();
        const map = (data?.translations || {}) as Record<string, string>;
        let changed = false;
        for (const t of chunk) {
          const translated = map[t];
          if (typeof translated === 'string' && translated.trim()) {
            setCachedText(t, lang, translated.trim());
            changed = true;
          } else {
            failedTextKeys.add(`${lang}::${t}`);
          }
        }
        if (changed) notifyListeners();
      } catch {
        chunk.forEach((t) => failedTextKeys.add(`${lang}::${t}`));
      }
    }
  }
}

function enqueueDynamicText(text: string, lang: Language) {
  if (typeof window === 'undefined' || lang === 'ar' || textServiceUnavailable) return;
  const clean = text.trim();
  if (!clean || !hasArabicText(clean)) return;
  const k = `${lang}::${clean}`;
  if (getCachedText(clean, lang) || failedTextKeys.has(k)) return;

  let set = pendingByLang.get(lang);
  if (!set) {
    set = new Set<string>();
    pendingByLang.set(lang, set);
  }
  if (set.has(clean)) return;
  set.add(clean);

  if (!batchTimer) {
    batchTimer = setTimeout(flushTextBatch, 80);
  }
}

/**
 * Synchronously resolves a text string using:
 * 1. Curated central dictionary `tr()`
 * 2. Cached live AI translation (for newly added admin content)
 * 3. Original text fallback while optionally queueing background live translation
 */
export function resolveDynamicText(
  rawText: string | null | undefined,
  lang: Language,
  queueIfMissing = false
): string {
  const clean = (rawText || '').trim();
  if (!clean) return '';
  if (lang === 'ar') return clean;

  const dict = tr(clean, lang);
  if (dict && !hasArabicText(dict)) {
    return dict;
  }

  const cached = getCachedText(clean, lang);
  if (cached) return cached;

  if (queueIfMissing && hasArabicText(clean)) {
    enqueueDynamicText(clean, lang);
  }
  return dict || clean;
}

/**
 * React hook that keeps dynamically translated content reactive on language switch
 * without page reloads. Works for arbitrary newly added titles, descriptions, locations, and polls.
 */
export function useDynamicTranslations(
  texts: Array<string | null | undefined>,
  lang: Language
): (rawText?: string | null) => string {
  const [, setTick] = useState(0);

  useEffect(() => {
    const onUpdate = () => setTick((t) => t + 1);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const signature = useMemo(
    () => `${lang}::${texts.map((t) => (t || '').trim()).join('\u0001')}`,
    [lang, texts]
  );

  useEffect(() => {
    if (lang === 'ar') return;
    for (const raw of texts) {
      const clean = (raw || '').trim();
      if (!clean || !hasArabicText(clean)) continue;
      const dict = tr(clean, lang);
      if (hasArabicText(dict)) {
        enqueueDynamicText(clean, lang);
      }
    }
  }, [signature, lang]);

  return useMemo(() => {
    return (rawText?: string | null) => resolveDynamicText(rawText, lang, false);
  }, [lang, signature]);
}

// Known embedded text inside built-in/legacy platform raster images (zero latency, works offline)
const KNOWN_IMAGE_EMBEDDED_TEXT: Array<{ match: string; arabicText: string }> = [
  { match: 'img-c455e797fcb99310.png', arabicText: 'الجمعيات الذكية' },
];

const inflightImages = new Map<string, Promise<ImageTranslationResult | null>>();

function getImageCacheKey(imageUrl: string, lang: Language): string {
  const shortUrl =
    imageUrl.length > 220 ? `${imageUrl.slice(0, 120)}_${imageUrl.length}` : imageUrl;
  return `${lang}::${shortUrl}`;
}

export function getKnownImageTranslation(
  imageUrl: string,
  lang: Language
): ImageTranslationResult | null {
  if (!imageUrl || lang === 'ar') return null;
  for (const item of KNOWN_IMAGE_EMBEDDED_TEXT) {
    if (imageUrl.includes(item.match)) {
      return {
        hasArabicText: true,
        originalText: item.arabicText,
        translatedText: tr(item.arabicText, lang),
      };
    }
  }
  return null;
}

export async function translateImagePosterText(
  imageUrl: string,
  lang: Language
): Promise<ImageTranslationResult | null> {
  if (!imageUrl || lang === 'ar' || typeof window === 'undefined') return null;

  const known = getKnownImageTranslation(imageUrl, lang);
  if (known) return known;

  const clean = imageUrl.trim();
  if (
    !clean ||
    clean.startsWith('https://images.unsplash.com/') ||
    clean.includes('transparency_governance_backdrop') ||
    clean.includes('transparency_portal_bg') ||
    clean.includes('syomax_donations_cover_clean')
  ) {
    return { hasArabicText: false, originalText: '', translatedText: '' };
  }

  const cacheKey = getImageCacheKey(clean, lang);
  const mem = memoryImageCache.get(cacheKey);
  if (mem) return mem;

  const storedRaw = readLocalCache(`${IMAGE_CACHE_KEY_PREFIX}${cacheKey}`);
  if (storedRaw) {
    try {
      const parsed = JSON.parse(storedRaw) as ImageTranslationResult;
      if (typeof parsed?.hasArabicText === 'boolean') {
        memoryImageCache.set(cacheKey, parsed);
        return parsed;
      }
    } catch {}
  }

  if (imageServiceUnavailable || failedImageKeys.has(cacheKey)) {
    return null;
  }

  const inflight = inflightImages.get(cacheKey);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const resp = await fetch('/api/translate/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl: clean, targetLang: lang }),
      });

      if (resp.status === 503) {
        imageServiceUnavailable = true;
        return null;
      }
      if (!resp.ok) {
        failedImageKeys.add(cacheKey);
        return null;
      }

      const data = await resp.json();
      const result: ImageTranslationResult = {
        hasArabicText: Boolean(data?.hasArabicText && data?.translatedText),
        originalText: String(data?.originalText || '').trim(),
        translatedText: String(data?.translatedText || '').trim(),
      };
      memoryImageCache.set(cacheKey, result);
      writeLocalCache(`${IMAGE_CACHE_KEY_PREFIX}${cacheKey}`, JSON.stringify(result));
      return result;
    } catch {
      failedImageKeys.add(cacheKey);
      return null;
    } finally {
      inflightImages.delete(cacheKey);
    }
  })();

  inflightImages.set(cacheKey, promise);
  return promise;
}
