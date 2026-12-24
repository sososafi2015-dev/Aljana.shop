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
  es: {
    code: 'es',
    nativeName: 'Español',
    shortLabel: 'ES',
    labelAr: 'الإسبانية',
    labelFr: 'Espagnol',
    labelEn: 'Spanish',
    flag: '🇪🇸',
    dir: 'ltr',
    locale: 'es-ES',
  },
  de: {
    code: 'de',
    nativeName: 'Deutsch',
    shortLabel: 'DE',
    labelAr: 'الألمانية',
    labelFr: 'Allemand',
    labelEn: 'German',
    flag: '🇩🇪',
    dir: 'ltr',
    locale: 'de-DE',
  },
  it: {
    code: 'it',
    nativeName: 'Italiano',
    shortLabel: 'IT',
    labelAr: 'الإيطالية',
    labelFr: 'Italien',
    labelEn: 'Italian',
    flag: '🇮🇹',
    dir: 'ltr',
    locale: 'it-IT',
  },
  tr: {
    code: 'tr',
    nativeName: 'Türkçe',
    shortLabel: 'TR',
    labelAr: 'التركية',
    labelFr: 'Turc',
    labelEn: 'Turkish',
    flag: '🇹🇷',
    dir: 'ltr',
    locale: 'tr-TR',
  },
  pt: {
    code: 'pt',
    nativeName: 'Português',
    shortLabel: 'PT',
    labelAr: 'البرتغالية',
    labelFr: 'Portugais',
    labelEn: 'Portuguese',
    flag: '🇵🇹',
    dir: 'ltr',
    locale: 'pt-PT',
  },
  zh: {
    code: 'zh',
    nativeName: '中文',
    shortLabel: '中文',
    labelAr: 'الصينية',
    labelFr: 'Chinois',
    labelEn: 'Chinese',
    flag: '🇨🇳',
    dir: 'ltr',
    locale: 'zh-CN',
  },
  ja: {
    code: 'ja',
    nativeName: '日本語',
    shortLabel: '日本語',
    labelAr: 'اليابانية',
    labelFr: 'Japonais',
    labelEn: 'Japanese',
    flag: '🇯🇵',
    dir: 'ltr',
    locale: 'ja-JP',
  },
};

export const LANGUAGE_LIST: LanguageMetadata[] = [
  SUPPORTED_LANGUAGES.ar,
  SUPPORTED_LANGUAGES.fr,
  SUPPORTED_LANGUAGES.en,
  SUPPORTED_LANGUAGES.es,
  SUPPORTED_LANGUAGES.de,
  SUPPORTED_LANGUAGES.it,
  SUPPORTED_LANGUAGES.tr,
  SUPPORTED_LANGUAGES.pt,
  SUPPORTED_LANGUAGES.zh,
  SUPPORTED_LANGUAGES.ja,
];

export const ALL_SUPPORTED_LANGUAGE_CODES: Language[] = LANGUAGE_LIST.map((l) => l.code);

/**
 * Primary official / default platform language per country ISO-3166-1 alpha-2 code.
 */
export const COUNTRY_TO_LANGUAGE: Record<string, Language> = {
  // Arab States -> Arabic (RTL) automatically
  MA: 'ar',
  DZ: 'ar',
  TN: 'ar',
  EG: 'ar',
  MR: 'ar',
  SA: 'ar',
  AE: 'ar',
  QA: 'ar',
  KW: 'ar',
  BH: 'ar',
  OM: 'ar',
  JO: 'ar',
  SY: 'ar',
  IQ: 'ar',
  PS: 'ar',
  LB: 'ar',
  LY: 'ar',
  SD: 'ar',
  YE: 'ar',
  // Francophone -> French
  FR: 'fr',
  BE: 'fr',
  CH: 'fr',
  LU: 'fr',
  // Spanish -> Spanish
  ES: 'es',
  MX: 'es',
  AR: 'es',
  CO: 'es',
  CL: 'es',
  PE: 'es',
  // German -> German
  DE: 'de',
  AT: 'de',
  // Italian -> Italian
  IT: 'it',
  // Turkish -> Turkish
  TR: 'tr',
  // Portuguese -> Portuguese
  PT: 'pt',
  BR: 'pt',
  // Chinese -> Chinese
  CN: 'zh',
  TW: 'zh',
  HK: 'zh',
  // Japanese -> Japanese
  JP: 'ja',
  // Anglophone & International -> English
  GB: 'en',
  UK: 'en',
  US: 'en',
  CA: 'en',
  IE: 'en',
  AU: 'en',
  NZ: 'en',
  NL: 'en',
  SE: 'en',
  FI: 'en',
  GR: 'en',
};

/**
 * Non-Arab multilingual countries where visitor's supported browser language preference is respected
 * while maintaining the country's primary official language as default.
 */
export const MULTILINGUAL_COUNTRIES: Record<string, { primary: Language; secondary: Language[] }> = {
  US: { primary: 'en', secondary: ['es'] },
  CA: { primary: 'en', secondary: ['fr'] },
  FR: { primary: 'fr', secondary: ['en'] },
  BE: { primary: 'fr', secondary: ['en'] },
  CH: { primary: 'fr', secondary: ['de', 'it', 'en'] },
};

export function isSupportedLanguage(val: unknown): val is Language {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(SUPPORTED_LANGUAGES, val);
}

export function getDirectionForLanguage(lang: Language): 'rtl' | 'ltr' {
  return lang === 'ar' ? 'rtl' : 'ltr';
}

export function hasArabicText(text?: string | null): boolean {
  if (!text) return false;
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Extracts supported base language preferences in priority order from browser/Accept-Language tags.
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
 * - Arab countries always default to 'ar' automatically unless the user manually changes language.
 * - US & CA default to 'en', while respecting matching browser language preferences (e.g. 'fr' in CA, 'es' in US).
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
  const mappedLang = COUNTRY_TO_LANGUAGE[iso];

  // Arab states: always default to Arabic automatically for visitors
  if (mappedLang === 'ar') {
    return 'ar';
  }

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

  return mappedLang || 'en';
}

/**
 * Checks whether browser has a concrete timezone or locale region hint before falling back to default 'MA'.
 */
export function hasExplicitBrowserCountrySignal(): boolean {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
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
  serverCountrySource?: string | null,
  navigatorLanguagesOverride?: readonly string[] | string | null
): Language {
  try {
    const navLangs =
      navigatorLanguagesOverride !== undefined
        ? navigatorLanguagesOverride
        : typeof navigator !== 'undefined'
          ? navigator.languages?.length
            ? navigator.languages
            : navigator.language
              ? [navigator.language]
              : []
          : [];

    if (serverCountryIso && serverCountrySource) {
      const upper = serverCountryIso.trim().toUpperCase();
      if (serverCountrySource.startsWith('header:') || serverCountrySource.startsWith('ip:')) {
        return getDefaultLanguageForCountry(upper, navLangs, true);
      }
      if (serverCountrySource !== 'default' && !hasExplicitBrowserCountrySignal()) {
        return getDefaultLanguageForCountry(upper, navLangs, true);
      }
    }

    const clientCountry = detectAutoCountryCode();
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
 * Resolves localized text cleanly supporting both positional `(lang, ar, fr, en)`
 * and object `(obj, field, lang)` signatures across all supported languages.
 */
export function getLocalizedText(
  lang: Language,
  ar?: string | null,
  fr?: string | null,
  en?: string | null
): string;
export function getLocalizedText(
  obj: Record<string, any> | null | undefined,
  field: string,
  lang?: Language
): string;
export function getLocalizedText(
  langOrObj: Language | Record<string, any> | null | undefined,
  arOrField?: string | null,
  frOrLang?: string | Language | null,
  en?: string | null
): string {
  if (langOrObj === null || langOrObj === undefined) {
    return '';
  }

  if (typeof langOrObj === 'object') {
    const obj = langOrObj;
    const field = (arOrField || '').trim();
    if (!field) return '';
    const lang: Language = isSupportedLanguage(frOrLang) ? frOrLang : 'ar';

    const langSuffix = lang.charAt(0).toUpperCase() + lang.slice(1);
    const exactLangVal = obj[`${field}${langSuffix}`];
    if (typeof exactLangVal === 'string' && exactLangVal.trim()) {
      return exactLangVal.trim();
    }

    const arRaw = obj[`${field}Ar`] ?? obj[field];
    const frRaw = obj[`${field}Fr`];
    const enRaw = obj[`${field}En`];
    const cleanAr = typeof arRaw === 'string' ? arRaw.trim() : '';
    const cleanFr = typeof frRaw === 'string' ? frRaw.trim() : '';
    const cleanEn = typeof enRaw === 'string' ? enRaw.trim() : '';

    if (lang === 'ar') return cleanAr || cleanEn || cleanFr;
    if (lang === 'fr') return cleanFr || cleanEn || cleanAr;
    return cleanEn || cleanFr || cleanAr;
  }

  const lang: Language = isSupportedLanguage(langOrObj) ? langOrObj : 'ar';
  const cleanAr = (arOrField || '').trim();
  const cleanFr = (typeof frOrLang === 'string' ? frOrLang : '').trim();
  const cleanEn = (en || '').trim();

  if (lang === 'ar') return cleanAr || cleanEn || cleanFr;
  if (lang === 'fr') return cleanFr || cleanEn || cleanAr;
  return cleanEn || cleanFr || cleanAr;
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
 * Replaces a trailing Arabic city suffix (e.g. " - الرياض" or " - القاهرة") inside
 * a localized tagline/description with its localized city name when `lang !== 'ar'`.
 */
export function localizeTrailingCityInText(
  text?: string | null,
  countryCodeOrName?: string | null,
  lang: Language = 'ar'
): string {
  const clean = (text || '').trim();
  if (!clean || lang === 'ar' || !hasArabicText(clean)) return clean;

  const dashMatch = clean.match(/^(.*?)\s*([-–—•]|à|in|en|a)\s+([\u0600-\u06FF][\u0600-\u06FF\s]*)\.?$/i);
  if (dashMatch) {
    const prefix = dashMatch[1].trim();
    const sep = dashMatch[2];
    const cityAr = dashMatch[3].trim();
    const localizedCity = getLocalizedCityName(cityAr, countryCodeOrName, lang);
    if (localizedCity && localizedCity !== cityAr && !hasArabicText(localizedCity)) {
      const endsWithDot = clean.endsWith('.') ? '.' : '';
      return `${prefix} ${sep} ${localizedCity}${endsWithDot}`;
    }
  }
  return clean;
}

/**
 * Returns the localized association tagline with safe fallback across all 10 languages.
 */
export function getLocalizedAssociationTagline(
  entity?: Partial<AssociationTenant | AssociationSettings> | null,
  lang: Language = 'ar'
): string {
  if (!entity) return '';
  const anyEntity = entity as any;
  const country = anyEntity.country || undefined;
  const raw = getLocalizedText(lang, entity.tagline, anyEntity.taglineFr, anyEntity.taglineEn);
  return localizeTrailingCityInText(raw, country, lang);
}

/**
 * Returns a localized country display name across all supported languages and countries.
 */
export function getLocalizedCountryName(
  countryCodeOrName?: string | null,
  lang: Language = 'ar'
): string {
  const raw = (countryCodeOrName || '').trim();
  const iso = raw ? resolveCountryIsoCode(raw) : 'MA';

  if (lang !== 'ar' && lang !== 'fr' && lang !== 'en') {
    try {
      const locale = SUPPORTED_LANGUAGES[lang]?.locale || 'en-US';
      const displayNames = new Intl.DisplayNames([locale], { type: 'region' });
      const regionCode = iso === 'UK' ? 'GB' : iso;
      const localized = displayNames.of(regionCode);
      if (localized && localized !== regionCode) return localized;
    } catch {}
  }

  if (!raw) {
    return lang === 'fr' ? 'Maroc' : lang === 'ar' ? 'المغرب' : 'Morocco';
  }
  const geo = resolveCountryGeoData(raw);
  if (geo) {
    if (lang === 'ar') return geo.nameAr;
    if (lang === 'fr') return geo.nameFr || geo.nameEn || geo.nameAr;
    return geo.nameEn || geo.nameFr || geo.nameAr;
  }
  const geoByIso = GEO_DATABASE[iso];
  if (geoByIso) {
    if (lang === 'ar') return geoByIso.nameAr;
    if (lang === 'fr') return geoByIso.nameFr || geoByIso.nameEn || geoByIso.nameAr;
    return geoByIso.nameEn || geoByIso.nameFr || geoByIso.nameAr;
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
