import { AssociationSettings, AssociationTenant, Language } from '../types';
import { GEO_DATABASE, resolveCountryGeoData } from '../data/geoCitiesDatabase';
import { SUPPORTED_PAYMENT_COUNTRIES } from '../data/countriesData';
import { detectAutoCountryCode, resolveCountryIsoCode } from './currencyEngine';

export interface LanguageMetadata {
  code: Language;
  nativeName: string;
  shortLabel: string;
  labelAr: string;
  labelFr: string;
  labelEn: string;
  flag: string;
  dir: 'rtl' | 'ltr';
  locale: string;
}

export const SUPPORTED_LANGUAGES: Record<Language, LanguageMetadata> = {
  ar: {
    code: 'ar',
    nativeName: 'العربية',
    shortLabel: 'عربي',
    labelAr: 'العربية',
    labelFr: 'Arabe',
    labelEn: 'Arabic',
    flag: '🇲🇦',
    dir: 'rtl',
    locale: 'ar-MA',
  },
  fr: {
    code: 'fr',
    nativeName: 'Français',
    shortLabel: 'FR',
    labelAr: 'الفرنسية',
    labelFr: 'Français',
    labelEn: 'French',
    flag: '🇫🇷',
    dir: 'ltr',
    locale: 'fr-FR',
  },
  en: {
    code: 'en',
    nativeName: 'English',
    shortLabel: 'EN',
    labelAr: 'الإنجليزية',
    labelFr: 'Anglais',
    labelEn: 'English',
    flag: '🇬🇧',
    dir: 'ltr',
    locale: 'en-US',
  },
};

export const LANGUAGE_LIST: LanguageMetadata[] = [
  SUPPORTED_LANGUAGES.ar,
  SUPPORTED_LANGUAGES.fr,
  SUPPORTED_LANGUAGES.en,
];

/**
 * Primary official / default platform language per country ISO-3166-1 alpha-2 code.
 */
export const COUNTRY_TO_LANGUAGE: Record<string, Language> = {
  // Arab States -> Arabic
  MA: 'ar',
  SA: 'ar',
  AE: 'ar',
  QA: 'ar',
  KW: 'ar',
  BH: 'ar',
  OM: 'ar',
  JO: 'ar',
  PS: 'ar',
  EG: 'ar',
  DZ: 'ar',
  TN: 'ar',
  LY: 'ar',
  MR: 'ar',
  LB: 'ar',
  IQ: 'ar',
  SD: 'ar',
  YE: 'ar',
  // Francophone Europe -> French
  FR: 'fr',
  BE: 'fr',
  CH: 'fr',
  LU: 'fr',
  // Anglophone & International -> English
  GB: 'en',
  UK: 'en',
  US: 'en',
  CA: 'en',
  IE: 'en',
  DE: 'en',
  ES: 'en',
  IT: 'en',
  NL: 'en',
  SE: 'en',
  AT: 'en',
  PT: 'en',
  FI: 'en',
  GR: 'en',
  TR: 'en',
};

/**
 * Countries with multiple commonly used official/business languages supported by the platform.
 */
export const MULTILINGUAL_COUNTRIES: Record<string, { primary: Language; secondary: Language[] }> = {
  MA: { primary: 'ar', secondary: ['fr', 'en'] },
  DZ: { primary: 'ar', secondary: ['fr', 'en'] },
  TN: { primary: 'ar', secondary: ['fr', 'en'] },
  LB: { primary: 'ar', secondary: ['fr', 'en'] },
  FR: { primary: 'fr', secondary: ['en', 'ar'] },
  BE: { primary: 'fr', secondary: ['en'] },
  CH: { primary: 'fr', secondary: ['en'] },
  CA: { primary: 'en', secondary: ['fr'] },
};

export function isSupportedLanguage(val: unknown): val is Language {
  return val === 'ar' || val === 'fr' || val === 'en';
}

export function getDirectionForLanguage(lang: Language): 'rtl' | 'ltr' {
  return lang === 'ar' ? 'rtl' : 'ltr';
}

export function hasArabicText(text?: string | null): boolean {
  if (!text) return false;
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Extracts supported base language preferences (ar | fr | en) in priority order from browser/Accept-Language tags.
 */
export function extractPreferredSupportedLanguages(
  languagesInput?: readonly string[] | string | null
): Language[] {
  const rawList: string[] = [];
  if (Array.isArray(languagesInput)) {
    for (const item of languagesInput) {
      if (item) rawList.push(String(item));
    }
  } else if (typeof languagesInput === 'string' && languagesInput.trim()) {
    for (const part of languagesInput.split(',')) {
      const tag = part.split(';')[0].trim();
      if (tag) rawList.push(tag);
    }
  }

  const result: Language[] = [];
  for (const tag of rawList) {
    const base = tag.toLowerCase().replace('_', '-').split('-')[0];
    if (isSupportedLanguage(base) && !result.includes(base)) {
      result.push(base);
    }
  }
  return result;
}

/**
 * Determines the appropriate default language for a country.
 * - For association creation (`isVisitorDetection = false`): uses the country's primary official/standard language.
 * - For visitor auto-detection (`isVisitorDetection = true`): for multilingual countries, respects the user's primary browser language if it is one of that country's official/common languages.
 */
export function getDefaultLanguageForCountry(
  countryNameOrIso?: string,
  navigatorLanguages?: readonly string[] | string | null,
  isVisitorDetection = false
): Language {
  const cleanQuery = (countryNameOrIso || '').trim();
  if (!cleanQuery) {
    if (isVisitorDetection) {
      const preferred = extractPreferredSupportedLanguages(navigatorLanguages);
      if (preferred.length > 0) return preferred[0];
    }
    return 'ar';
  }

  const iso = resolveCountryIsoCode(cleanQuery);
  const multi = MULTILINGUAL_COUNTRIES[iso];

  if (isVisitorDetection && multi) {
    const preferred = extractPreferredSupportedLanguages(navigatorLanguages);
    if (preferred.length > 0) {
      const firstPref = preferred[0];
      if (firstPref === multi.primary || multi.secondary.includes(firstPref)) {
        return firstPref;
      }
    }
    return multi.primary;
  }

  return COUNTRY_TO_LANGUAGE[iso] || 'en';
}

/**
 * Checks whether browser has a concrete timezone or locale region hint before falling back to default 'MA'.
 */
export function hasExplicitBrowserCountrySignal(): boolean {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    // Any known non-empty timezone other than generic UTC/GMT gives a country/continent signal
    if (tz && tz !== 'UTC' && tz !== 'Etc/UTC' && tz !== 'GMT') {
      return true;
    }
    if (typeof navigator !== 'undefined') {
      const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
      for (const localeStr of langs) {
        if (!localeStr) continue;
        const parts = localeStr.replace('_', '-').split('-');
        if (parts.length >= 2 && parts[parts.length - 1].length === 2) {
          return true;
        }
      }
    }
  } catch {}
  return false;
}

/**
 * Pure automatic visitor language detection based on detected country + browser preferences.
 * Never reads manual user overrides from localStorage.
 */
export function detectAutoVisitorLanguage(
  serverCountryIso?: string | null,
  serverCountrySource?: string | null
): Language {
  try {
    const navLangs =
      typeof navigator !== 'undefined'
        ? navigator.languages?.length
          ? navigator.languages
          : navigator.language
            ? [navigator.language]
            : []
        : [];

    if (serverCountryIso && serverCountrySource) {
      const upper = serverCountryIso.trim().toUpperCase();
      if (serverCountrySource.startsWith('header:')) {
        return getDefaultLanguageForCountry(upper, navLangs, true);
      }
      if (serverCountrySource !== 'default' && !hasExplicitBrowserCountrySignal()) {
        return getDefaultLanguageForCountry(upper, navLangs, true);
      }
    }

    const clientCountry = detectAutoCountryCode();
    // If browser has no explicit timezone/region signal (fell back to 'MA'), rely on browser language directly if available
    if (clientCountry === 'MA' && !hasExplicitBrowserCountrySignal()) {
      const preferred = extractPreferredSupportedLanguages(navLangs);
      if (preferred.length > 0) return preferred[0];
    }

    return getDefaultLanguageForCountry(clientCountry, navLangs, true);
  } catch {
    return 'ar';
  }
}

/**
 * Resolves localized text cleanly with fallback (target lang -> en -> ar / fr).
 */
export function getLocalizedText(
  lang: Language,
  ar?: string | null,
  fr?: string | null,
  en?: string | null
): string {
  const cleanAr = (ar || '').trim();
  const cleanFr = (fr || '').trim();
  const cleanEn = (en || '').trim();

  if (lang === 'fr') return cleanFr || cleanEn || cleanAr;
  if (lang === 'en') return cleanEn || cleanFr || cleanAr;
  return cleanAr || cleanEn || cleanFr;
}

/**
 * Returns the localized association name with safe fallback across existing and newly created associations.
 */
export function getLocalizedAssociationName(
  entity?: Partial<AssociationTenant | AssociationSettings> | null,
  lang: Language = 'ar'
): string {
  if (!entity) return '';
  return getLocalizedText(lang, entity.name, entity.nameFr, entity.nameEn);
}

/**
 * Returns the localized association tagline with safe fallback.
 */
export function getLocalizedAssociationTagline(
  entity?: Partial<AssociationTenant | AssociationSettings> | null,
  lang: Language = 'ar'
): string {
  if (!entity) return '';
  const anyEntity = entity as any;
  return getLocalizedText(lang, entity.tagline, anyEntity.taglineFr, anyEntity.taglineEn);
}

/**
 * Returns a localized country display name across all 30+ supported countries.
 */
export function getLocalizedCountryName(
  countryCodeOrName?: string | null,
  lang: Language = 'ar'
): string {
  const raw = (countryCodeOrName || '').trim();
  if (!raw) {
    return lang === 'fr' ? 'Maroc' : lang === 'en' ? 'Morocco' : 'المغرب';
  }
  const geo = resolveCountryGeoData(raw);
  if (geo) {
    if (lang === 'fr') return geo.nameFr || geo.nameEn || geo.nameAr;
    if (lang === 'en') return geo.nameEn || geo.nameFr || geo.nameAr;
    return geo.nameAr;
  }
  const iso = resolveCountryIsoCode(raw);
  const geoByIso = GEO_DATABASE[iso];
  if (geoByIso) {
    if (lang === 'fr') return geoByIso.nameFr || geoByIso.nameEn || geoByIso.nameAr;
    if (lang === 'en') return geoByIso.nameEn || geoByIso.nameFr || geoByIso.nameAr;
    return geoByIso.nameAr;
  }
  const fallback = SUPPORTED_PAYMENT_COUNTRIES.find((c) => c.id === iso);
  if (fallback) {
    return lang === 'ar' ? fallback.nameAr : fallback.nameEn;
  }
  return raw;
}

/**
 * Translates city names stored in Arabic to Latin/French/English equivalents when available in GEO_DATABASE.
 */
export function getLocalizedCityName(
  cityName?: string | null,
  countryCodeOrName?: string | null,
  lang: Language = 'ar'
): string {
  const cleanCity = (cityName || '').trim();
  if (!cleanCity) return '';
  if (lang === 'ar') return cleanCity;

  const searchDatabases = countryCodeOrName
    ? [resolveCountryGeoData(countryCodeOrName), ...Object.values(GEO_DATABASE)].filter(Boolean)
    : Object.values(GEO_DATABASE);

  const lowerCity = cleanCity.toLowerCase();
  for (const country of searchDatabases) {
    if (!country) continue;
    for (const c of country.cities) {
      if (
        c.name === cleanCity ||
        c.name.toLowerCase() === lowerCity ||
        (c.nameFr && c.nameFr.toLowerCase() === lowerCity) ||
        (c.aliases && c.aliases.some((a) => a.toLowerCase() === lowerCity))
      ) {
        return c.nameFr || c.name;
      }
    }
  }
  return cleanCity;
}

/**
 * Formats an ISO/YYYY-MM-DD date string cleanly according to active platform language.
 */
export function formatLocalizedDate(
  dateInput?: string | Date | null,
  lang: Language = 'ar',
  options?: Intl.DateTimeFormatOptions
): string {
  if (!dateInput) return '';
  try {
    const dateObj = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(dateObj.getTime())) return String(dateInput);
    const locale = SUPPORTED_LANGUAGES[lang]?.locale || 'ar-MA';
    return new Intl.DateTimeFormat(locale, options || {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(dateObj);
  } catch {
    return String(dateInput);
  }
}
