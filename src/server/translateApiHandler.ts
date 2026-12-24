import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { GoogleGenAI } from '@google/genai';
import { resolveEffectiveAssistantApiKey } from './assistantSecretsVault';
import {
  assertSafeExternalDomainOrUrl,
  enforceRateLimit,
  resolveContainedPath,
  sendSecureJson,
} from './securityMiddleware';
import { readLargeJsonBody } from './storageEngine';
import { SUPPORTED_LANGUAGES, isSupportedLanguage } from '../utils/languageEngine';
import type { Language } from '../types';

const TRANSLATE_MODEL = 'gemini-helium';
const MAX_BATCH_TEXTS = 40;
const MAX_TEXT_LENGTH = 2500;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 2000;

const ARABIC_REGEX = /[\u0600-\u06FF]/;

const textCache = new Map<string, string>();
const imageCache = new Map<
  string,
  { hasArabicText: boolean; originalText: string; translatedText: string }
>();

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V) {
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, value);
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function getTargetLanguageName(lang: Language): string {
  return SUPPORTED_LANGUAGES[lang]?.labelEn || 'English';
}

function createGeminiClient(): GoogleGenAI | null {
  const resolved = resolveEffectiveAssistantApiKey();
  const apiKey = resolved.apiKey || process.env.GEMINI_API_KEY || '';
  if (!apiKey.trim()) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function parseJsonObjectSafe(raw?: string | null): Record<string, any> | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function detectMimeFromPathOrBuffer(filePath: string, buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 4 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
    return 'image/gif';
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return null;
}

const LEGACY_IMAGE_FALLBACKS: Record<string, string> = {
  'img-709989248012dbae.png': path.resolve(process.cwd(), 'public/syomax-logo.jpg'),
  'img-14c1a98e525c0ae1.png': path.resolve(process.cwd(), 'public/donations-cover.jpg'),
};

async function loadImageBytesSafely(
  imageUrl: string
): Promise<{ dataBase64: string; mimeType: string } | { error: string; status: number }> {
  const cleanUrl = String(imageUrl || '').trim();
  if (!cleanUrl) {
    return { error: 'Missing imageUrl', status: 400 };
  }

  // Handle data URLs directly (bounded)
  if (cleanUrl.startsWith('data:image/')) {
    const m = cleanUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
    if (!m) {
      return { error: 'Unsupported data URL image format', status: 400 };
    }
    const rawMime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
      return { error: 'Image size out of allowed bounds', status: 413 };
    }
    return { dataBase64: buf.toString('base64'), mimeType: rawMime };
  }

  // Handle local /api/images/* assets safely from disk without outbound requests
  if (cleanUrl.startsWith('/api/images/')) {
    const rawName = decodeURIComponent(cleanUrl.slice('/api/images/'.length).split('?')[0]);
    const imagesDir = path.resolve(process.cwd(), 'data/images');
    const resolved = resolveContainedPath(imagesDir, rawName);
    let targetPath: string | null = resolved && fs.existsSync(resolved) ? resolved : null;

    if (!targetPath && LEGACY_IMAGE_FALLBACKS[rawName] && fs.existsSync(LEGACY_IMAGE_FALLBACKS[rawName])) {
      targetPath = LEGACY_IMAGE_FALLBACKS[rawName];
    }
    if (!targetPath) {
      return { error: 'Image not found on local server disk', status: 404 };
    }
    const stat = fs.statSync(targetPath);
    if (stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) {
      return { error: 'Image size out of allowed bounds', status: 413 };
    }
    const buf = fs.readFileSync(targetPath);
    const mimeType = detectMimeFromPathOrBuffer(targetPath, buf);
    if (!mimeType) {
      return { error: 'Unsupported image format', status: 400 };
    }
    return { dataBase64: buf.toString('base64'), mimeType };
  }

  // Handle safe public HTTPS URLs (SSRF-checked)
  if (cleanUrl.startsWith('https://')) {
    const safeCheck = await assertSafeExternalDomainOrUrl(cleanUrl);
    if (!safeCheck.ok) {
      return { error: safeCheck.error || 'Blocked unsafe image URL', status: 400 };
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(cleanUrl, {
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timeout);
      if (!resp.ok) {
        return { error: `Failed to fetch remote image (${resp.status})`, status: 502 };
      }
      const contentType = String(resp.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
      const contentLength = Number(resp.headers.get('content-length') || 0);
      if (contentLength > MAX_IMAGE_BYTES) {
        return { error: 'Remote image exceeds size limit', status: 413 };
      }
      const arr = await resp.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
        return { error: 'Remote image size out of allowed bounds', status: 413 };
      }
      const mimeType =
        detectMimeFromPathOrBuffer(cleanUrl, buf) ||
        (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(contentType)
          ? contentType
          : null);
      if (!mimeType) {
        return { error: 'Remote resource is not a supported image', status: 400 };
      }
      return { dataBase64: buf.toString('base64'), mimeType };
    } catch {
      return { error: 'Failed to download remote image', status: 502 };
    }
  }

  return { error: 'Unsupported image URL scheme', status: 400 };
}

/**
 * Handles server-side dynamic translation & poster OCR translation:
 * - POST /api/translate/text
 * - POST /api/translate/image
 */
export async function handleTranslateApi(
  req: IncomingMessage,
  res: ServerResponse,
  rawUrl: string
): Promise<boolean> {
  const pathname = (rawUrl || '').split('?')[0];
  if (pathname !== '/api/translate/text' && pathname !== '/api/translate/image') {
    return false;
  }

  if (req.method !== 'POST') {
    sendSecureJson(req, res, 405, { success: false, error: 'Method Not Allowed' });
    return true;
  }

  // ---- Route 1: Batch Text Translation ----
  if (pathname === '/api/translate/text') {
    if (!enforceRateLimit(req, res, 'translate_text', 60, 60_000)) {
      return true;
    }

    const body = await readLargeJsonBody(req);
    const targetLang = body?.targetLang;
    const rawTexts: unknown[] = Array.isArray(body?.texts) ? body.texts : [];

    if (!isSupportedLanguage(targetLang) || targetLang === 'ar') {
      sendSecureJson(req, res, 400, {
        success: false,
        error: 'Invalid target language for translation.',
      });
      return true;
    }

    const cleanedTexts = Array.from(
      new Set(
        rawTexts
          .filter((item): item is string => typeof item === 'string')
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s.length <= MAX_TEXT_LENGTH && ARABIC_REGEX.test(s))
      )
    ).slice(0, MAX_BATCH_TEXTS);

    const translations: Record<string, string> = {};
    const toTranslate: string[] = [];

    for (const txt of cleanedTexts) {
      const cacheKey = `${targetLang}::${txt}`;
      const hit = textCache.get(cacheKey);
      if (hit) {
        translations[txt] = hit;
      } else {
        toTranslate.push(txt);
      }
    }

    if (toTranslate.length === 0) {
      sendSecureJson(req, res, 200, { success: true, translations, cached: true });
      return true;
    }

    const ai = createGeminiClient();
    if (!ai) {
      sendSecureJson(req, res, 503, {
        success: false,
        error: 'Translation service is not configured on the server.',
        translations,
      });
      return true;
    }

    try {
      const langName = getTargetLanguageName(targetLang);
      const indexedInput = toTranslate.map((text, index) => ({ index, text }));

      const interaction = await ai.interactions.create({
        model: TRANSLATE_MODEL,
        store: false,
        system_instruction: `You are a professional translator for a charitable associations platform. Translate each Arabic text accurately and naturally into ${langName}. Preserve numbers, proper nouns (transliterated neatly), currency codes, and meaning. Never add commentary. Return JSON matching the schema with the exact same index values.`,
        input: JSON.stringify({ targetLanguage: langName, items: indexedInput }),
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    index: { type: 'integer' },
                    translation: { type: 'string' },
                  },
                  required: ['index', 'translation'],
                },
              },
            },
            required: ['items'],
          },
        },
      } as any);

      const parsed = parseJsonObjectSafe((interaction as any)?.output_text);
      const items: Array<{ index: number; translation: string }> = Array.isArray(parsed?.items)
        ? parsed.items
        : [];

      for (const item of items) {
        if (
          typeof item?.index === 'number' &&
          item.index >= 0 &&
          item.index < toTranslate.length &&
          typeof item.translation === 'string' &&
          item.translation.trim()
        ) {
          const original = toTranslate[item.index];
          const translated = item.translation.trim();
          translations[original] = translated;
          setBoundedCache(textCache, `${targetLang}::${original}`, translated);
        }
      }

      sendSecureJson(req, res, 200, { success: true, translations });
    } catch (err: any) {
      console.error('[Translate Text API Error]:', err?.message || err);
      sendSecureJson(req, res, 502, {
        success: false,
        error: 'Unable to complete live translation right now.',
        translations,
      });
    }
    return true;
  }

  // ---- Route 2: Image / Poster Arabic Text OCR + Translation ----
  if (pathname === '/api/translate/image') {
    if (!enforceRateLimit(req, res, 'translate_image', 30, 60_000)) {
      return true;
    }

    const body = await readLargeJsonBody(req);
    const targetLang = body?.targetLang;
    const imageUrl = typeof body?.imageUrl === 'string' ? body.imageUrl.trim() : '';

    if (!isSupportedLanguage(targetLang) || targetLang === 'ar') {
      sendSecureJson(req, res, 400, {
        success: false,
        error: 'Invalid target language for image translation.',
      });
      return true;
    }
    if (!imageUrl || imageUrl.length > 2_000_000) {
      sendSecureJson(req, res, 400, {
        success: false,
        error: 'Invalid imageUrl.',
      });
      return true;
    }

    const cacheKey = `${targetLang}::${imageUrl.length > 200 ? imageUrl.slice(0, 120) + imageUrl.length : imageUrl}`;
    const cached = imageCache.get(cacheKey);
    if (cached) {
      sendSecureJson(req, res, 200, { success: true, ...cached, cached: true });
      return true;
    }

    const ai = createGeminiClient();
    if (!ai) {
      sendSecureJson(req, res, 503, {
        success: false,
        error: 'Image translation service is not configured on the server.',
      });
      return true;
    }

    const img = await loadImageBytesSafely(imageUrl);
    if ('error' in img) {
      sendSecureJson(req, res, img.status, { success: false, error: img.error });
      return true;
    }

    try {
      const langName = getTargetLanguageName(targetLang);
      const interaction = await ai.interactions.create({
        model: TRANSLATE_MODEL,
        store: false,
        input: [
          {
            type: 'image',
            mime_type: img.mimeType,
            data: img.dataBase64,
          },
          {
            type: 'text',
            text: `Inspect this image or promotional poster carefully. If it contains clearly legible embedded Arabic text (headlines, banners, poster slogans, event titles, callouts, labels), set hasArabicText to true, extract the Arabic text in originalText, and provide an accurate natural translation into ${langName} in translatedText. If it is a regular photograph with no embedded Arabic text (or only tiny illegible background text), set hasArabicText to false and empty strings for originalText and translatedText.`,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              hasArabicText: { type: 'boolean' },
              originalText: { type: 'string' },
              translatedText: { type: 'string' },
            },
            required: ['hasArabicText', 'originalText', 'translatedText'],
          },
        },
      } as any);

      const parsed = parseJsonObjectSafe((interaction as any)?.output_text);
      const result = {
        hasArabicText: Boolean(parsed?.hasArabicText && String(parsed?.translatedText || '').trim()),
        originalText: String(parsed?.originalText || '').trim(),
        translatedText: String(parsed?.translatedText || '').trim(),
      };
      setBoundedCache(imageCache, cacheKey, result);
      sendSecureJson(req, res, 200, { success: true, ...result });
    } catch (err: any) {
      console.error('[Translate Image API Error]:', err?.message || err);
      sendSecureJson(req, res, 502, {
        success: false,
        error: 'Unable to analyze image text right now.',
      });
    }
    return true;
  }

  return false;
}
