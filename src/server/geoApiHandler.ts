import type { IncomingMessage, ServerResponse } from 'http';
import { 
  GEO_DATABASE, 
  resolveCountryGeoData, 
  getCitiesForCountry, 
  searchCitiesInCountry, 
  isCityValidForCountry 
} from '../data/geoCitiesDatabase';

import {
  COUNTRY_TO_CURRENCY,
  getCountryDisplayName,
  getCurrencyForCountry,
} from '../utils/currencyEngine';
import {
  COUNTRY_TO_LANGUAGE,
  getDefaultLanguageForCountry,
  getDirectionForLanguage,
} from '../utils/languageEngine';
import { applyCorsAndSecurityHeaders, sendSecureJson } from './securityMiddleware';

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

const IP_GEO_CACHE = new Map<string, { countryCode: string; expiresAt: number }>();

function isValidKnownCountry(code: string): boolean {
  return Boolean(
    /^[A-Z]{2}$/.test(code) &&
      code !== 'XX' &&
      code !== 'T1' &&
      (COUNTRY_TO_CURRENCY[code] || COUNTRY_TO_LANGUAGE[code])
  );
}

function isPublicIpAddress(ip: string): boolean {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/i, '').trim();
  if (!clean || clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return false;
  if (
    clean.startsWith('10.') ||
    clean.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(clean) ||
    clean.startsWith('169.254.') ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe80:')
  ) {
    return false;
  }
  return /^[0-9a-fA-F:.]{3,45}$/.test(clean);
}

function extractClientIp(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  if (raw) {
    const first = String(raw).split(',')[0].trim();
    if (first) return first.replace(/^::ffff:/i, '');
  }
  const xri = req.headers['x-real-ip'];
  const realIp = Array.isArray(xri) ? xri[0] : xri;
  if (realIp) return String(realIp).trim().replace(/^::ffff:/i, '');
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '').trim();
}

async function lookupCountryByIpCached(ip: string): Promise<string | null> {
  if (!isPublicIpAddress(ip)) return null;
  const now = Date.now();
  const cached = IP_GEO_CACHE.get(ip);
  if (cached && cached.expiresAt > now) {
    return cached.countryCode;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const resp = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json: any = await resp.json();
    const cc = String(json?.country_code || '').trim().toUpperCase();
    if (json?.success !== false && /^[A-Z]{2}$/.test(cc) && cc !== 'XX') {
      if (IP_GEO_CACHE.size > 2000) {
        IP_GEO_CACHE.clear();
      }
      IP_GEO_CACHE.set(ip, { countryCode: cc, expiresAt: now + 6 * 60 * 60 * 1000 });
      return cc;
    }
  } catch {
    // Silent fallback when offline or blocked
  }
  return null;
}

async function detectCountryFromRequest(req: IncomingMessage): Promise<{ countryCode: string; source: string }> {
  const geoHeaderNames = [
    'cf-ipcountry',
    'x-vercel-ip-country',
    'x-appengine-country',
    'cloudfront-viewer-country',
    'x-country-code',
    'x-geo-country',
    'x-client-country',
  ];

  for (const hName of geoHeaderNames) {
    const raw = req.headers[hName];
    const val = (Array.isArray(raw) ? raw[0] : raw || '').trim().toUpperCase();
    if (isValidKnownCountry(val)) {
      return { countryCode: val, source: `header:${hName}` };
    }
  }

  // Fallback to real public client IP lookup (cached, fast 900ms timeout) when running without CDN geo header
  const clientIp = extractClientIp(req);
  if (isPublicIpAddress(clientIp)) {
    const ipCountry = await lookupCountryByIpCached(clientIp);
    if (ipCountry && /^[A-Z]{2}$/.test(ipCountry)) {
      return { countryCode: ipCountry, source: 'ip:geoip' };
    }
  }

  // Fallback to Accept-Language region subtag (e.g. ar-SA, fr-FR, zh-CN, ja-JP)
  const acceptLang = String(req.headers['accept-language'] || '');
  const parts = acceptLang.split(',');
  for (const part of parts) {
    const tag = part.split(';')[0].trim().replace('_', '-');
    const subParts = tag.split('-');
    if (subParts.length >= 2) {
      const region = subParts[subParts.length - 1].toUpperCase();
      if (isValidKnownCountry(region)) {
        return { countryCode: region, source: 'accept-language' };
      }
    }
  }

  return { countryCode: 'MA', source: 'default' };
}

export async function handleGeoApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const fullUrl = req.url || '';
  if (!fullUrl.startsWith('/api/geo')) {
    return false;
  }

  // Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.statusCode = 204;
    res.end();
    return true;
  }

  const urlObj = new URL(fullUrl, 'http://localhost:3000');
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';

  // 0. GET /api/geo/detect -> Detect visitor country, default language, direction, and official currency
  if (method === 'GET' && pathname === '/api/geo/detect') {
    const { countryCode, source } = await detectCountryFromRequest(req);
    const currency = getCurrencyForCountry(countryCode);
    const geoData = resolveCountryGeoData(countryCode);
    const acceptLangHeader = String(req.headers['accept-language'] || '');
    const defaultLanguage = getDefaultLanguageForCountry(countryCode, acceptLangHeader, true);
    const dir = getDirectionForLanguage(defaultLanguage);
    sendJson(
      res,
      200,
      {
        success: true,
        countryCode,
        countryNameAr: geoData?.nameAr || getCountryDisplayName(countryCode, 'ar'),
        countryNameFr: geoData?.nameFr || getCountryDisplayName(countryCode, 'fr'),
        countryNameEn: geoData?.nameEn || getCountryDisplayName(countryCode, 'en'),
        flag: geoData?.flag || '🌐',
        defaultLanguage,
        dir,
        currencyCode: currency.code,
        currencyShortAr: currency.shortAr,
        currencyShortFr: currency.shortFr,
        currencyShortEn: currency.shortEn,
        source,
      },
      req
    );
    return true;
  }

  // 1. GET /api/geo/cities?country=...&q=...
  if (method === 'GET' && pathname === '/api/geo/cities') {
    const countryParam = urlObj.searchParams.get('country') || '';
    const queryParam = urlObj.searchParams.get('q') || urlObj.searchParams.get('query') || '';

    if (!countryParam.trim()) {
      sendJson(
        res,
        400,
        {
          success: false,
          error: 'يرجى تحديد اسم أو رمز الدولة (مثال: country=المغرب أو country=MA).',
        },
        req
      );
      return true;
    }

    const geoData = resolveCountryGeoData(countryParam);
    if (!geoData) {
      sendJson(
        res,
        404,
        {
          success: false,
          error: `عذراً، لم يتم العثور على قاعدة بيانات مدن للدولة المحددة: «${countryParam}».`,
          cities: [],
        },
        req
      );
      return true;
    }

    const matchedCities = queryParam.trim()
      ? searchCitiesInCountry(geoData.id, queryParam.trim())
      : geoData.cities;

    sendJson(
      res,
      200,
      {
        success: true,
        country: geoData.nameAr,
        countryCode: geoData.id,
        flag: geoData.flag,
        total: matchedCities.length,
        cities: matchedCities,
      },
      req
    );
    return true;
  }

  // 2. GET /api/geo/validate-city?country=...&city=...
  if (method === 'GET' && pathname === '/api/geo/validate-city') {
    const countryParam = urlObj.searchParams.get('country') || '';
    const cityParam = urlObj.searchParams.get('city') || '';

    if (!countryParam || !cityParam) {
      sendJson(
        res,
        400,
        {
          success: false,
          error: 'يرجى تزويد الدولة والمدينة للتحقق.',
        },
        req
      );
      return true;
    }

    const isValid = isCityValidForCountry(cityParam, countryParam);
    sendJson(
      res,
      200,
      {
        success: true,
        isValid,
        city: cityParam,
        country: countryParam,
      },
      req
    );
    return true;
  }

  // 3. GET /api/geo/countries -> returns list of all available countries
  if (method === 'GET' && pathname === '/api/geo/countries') {
    const countries = Object.values(GEO_DATABASE).map((c) => ({
      id: c.id,
      nameAr: c.nameAr,
      nameEn: c.nameEn,
      nameFr: c.nameFr,
      flag: c.flag,
      citiesCount: c.cities.length,
      currencyCode: getCurrencyForCountry(c.id).code,
      defaultLanguage: getDefaultLanguageForCountry(c.id),
    }));

    sendJson(
      res,
      200,
      {
        success: true,
        total: countries.length,
        countries,
      },
      req
    );
    return true;
  }

  return false;
}
