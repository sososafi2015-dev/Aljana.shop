import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Language } from '../types';
import { translations } from '../translations';
import {
  COUNTRY_TO_LANGUAGE,
  detectAutoVisitorLanguage,
  formatLocalizedDate,
  getDefaultLanguageForCountry,
  getDirectionForLanguage,
  isSupportedLanguage,
  SUPPORTED_LANGUAGES,
} from '../utils/languageEngine';
import { tr as translatePhrase } from '../i18n/tr';
import { getAllTenants, resolveTenantIdFromUrl } from '../tenantStorage';

export const USER_LANGUAGE_OVERRIDE_KEY = 'syomax_user_language_override';
export const DETECTED_VISITOR_COUNTRY_KEY = 'syomax_detected_visitor_country';

interface SetLanguageOptions {
  manual?: boolean;
}

interface LanguageContextValue {
  lang: Language;
  language: Language;
  dir: 'rtl' | 'ltr';
  isRtl: boolean;
  isManualOverride: boolean;
  detectedCountryCode: string | null;
  setLang: (newLang: Language, options?: SetLanguageOptions) => void;
  resetToAutoLanguage: () => void;
  applyAssociationDefaultLanguageIfAuto: (assocLang?: Language, countryHint?: string) => void;
  t: (typeof translations)['ar'];
  tr: (arText: string, vars?: Record<string, string | number>) => string;
  formatDate: (dateInput?: string | Date | null, options?: Intl.DateTimeFormatOptions) => string;
}

const LanguageContext = createContext<LanguageContextValue | undefined>(undefined);

function getSavedManualLanguage(): Language | null {
  try {
    if (typeof window === 'undefined') return null;
    const saved = localStorage.getItem(USER_LANGUAGE_OVERRIDE_KEY);
    if (saved && isSupportedLanguage(saved.trim().toLowerCase())) {
      return saved.trim().toLowerCase() as Language;
    }
  } catch {}
  return null;
}

function getInitialAssociationLanguageFromUrl(): Language | null {
  try {
    if (typeof window === 'undefined') return null;
    const tenantId = resolveTenantIdFromUrl();
    if (!tenantId || tenantId === 'portal') return null;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    const tenants = getAllTenants();
    const tenant = tenants.find((t) => t.id === tenantId || t.slug === tenantId);
    if (!tenant) return null;

    // Apply association's country language automatically if entering admin or activation screen on direct link
    const isAdminOrActivation =
      tab === 'admin' ||
      tenant.status === 'pending_subscription' ||
      tenant.status === 'pending_activation';

    if (isAdminOrActivation) {
      if (tenant.defaultLanguage && isSupportedLanguage(tenant.defaultLanguage)) {
        return tenant.defaultLanguage;
      }
      if (tenant.country) {
        return getDefaultLanguageForCountry(tenant.country);
      }
    }
  } catch {}
  return null;
}

function computeInitialLanguage(): { lang: Language; isManual: boolean } {
  const manual = getSavedManualLanguage();
  if (manual) {
    return { lang: manual, isManual: true };
  }
  const assocInitial = getInitialAssociationLanguageFromUrl();
  if (assocInitial) {
    return { lang: assocInitial, isManual: false };
  }
  return { lang: detectAutoVisitorLanguage(), isManual: false };
}

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialState = useMemo(() => computeInitialLanguage(), []);
  const [lang, setLangState] = useState<Language>(initialState.lang);
  const [isManualOverride, setIsManualOverride] = useState<boolean>(initialState.isManual);
  const [detectedCountryCode, setDetectedCountryCode] = useState<string | null>(null);

  // Sync ref prevents async /api/geo/detect from ever overriding a manual user choice
  const manualOverrideRef = useRef<boolean>(initialState.isManual);
  const assocExplicitAppliedRef = useRef<boolean>(Boolean(getInitialAssociationLanguageFromUrl()));

  // Sync HTML document dir, lang, title, and font attributes whenever language changes
  useEffect(() => {
    const dir = getDirectionForLanguage(lang);
    if (typeof document !== 'undefined') {
      document.documentElement.dir = dir;
      document.documentElement.lang = lang;
      if (document.body) {
        document.body.dir = dir;
        if (lang === 'ar') {
          document.body.style.fontFamily = "'Cairo', sans-serif";
        } else if (lang === 'zh') {
          document.body.style.fontFamily = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', 'Plus Jakarta Sans', sans-serif";
        } else if (lang === 'ja') {
          document.body.style.fontFamily = "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Meiryo', 'Noto Sans JP', 'Plus Jakarta Sans', sans-serif";
        } else {
          document.body.style.fontFamily = "'Plus Jakarta Sans', 'Cairo', sans-serif";
        }
      }
      document.title = translatePhrase('SYOMAX • منصة العمل الجمعوي', lang);
    }
  }, [lang]);

  // Refine visitor language from backend Geo-IP headers on first visit ONLY when no manual override exists
  useEffect(() => {
    if (manualOverrideRef.current || getSavedManualLanguage()) return;
    let cancelled = false;

    const detectFromServer = async () => {
      try {
        const res = await fetch('/api/geo/detect', {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !data?.success || !data?.countryCode) return;

        const serverIso = String(data.countryCode).trim().toUpperCase();
        setDetectedCountryCode(serverIso);
        try {
          localStorage.setItem(DETECTED_VISITOR_COUNTRY_KEY, serverIso);
        } catch {}

        if (
          manualOverrideRef.current ||
          getSavedManualLanguage() ||
          assocExplicitAppliedRef.current
        ) {
          return;
        }

        const source = String(data.source || 'default');
        const serverDefaultLang = isSupportedLanguage(data.defaultLanguage)
          ? (data.defaultLanguage as Language)
          : undefined;

        if ((source.startsWith('header:') || source.startsWith('ip:')) && COUNTRY_TO_LANGUAGE[serverIso]) {
          const nextLang =
            serverDefaultLang || detectAutoVisitorLanguage(serverIso, source);
          setLangState(nextLang);
        } else if (source !== 'default') {
          const detected = detectAutoVisitorLanguage(serverIso, source);
          setLangState(detected);
        }
      } catch {
        // Browser detection remains active seamlessly
      }
    };

    detectFromServer();
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync across open tabs/windows when user switches language
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === USER_LANGUAGE_OVERRIDE_KEY) {
        const saved = getSavedManualLanguage();
        if (saved) {
          manualOverrideRef.current = true;
          setIsManualOverride(true);
          setLangState(saved);
        } else {
          manualOverrideRef.current = false;
          setIsManualOverride(false);
          setLangState(detectAutoVisitorLanguage(detectedCountryCode, 'header:sync'));
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [detectedCountryCode]);

  const setLang = useCallback((newLang: Language, options?: SetLanguageOptions) => {
    if (!isSupportedLanguage(newLang)) return;
    const isManual = options?.manual !== false;
    if (isManual) {
      manualOverrideRef.current = true;
      setIsManualOverride(true);
      try {
        if (typeof window !== 'undefined') {
          localStorage.setItem(USER_LANGUAGE_OVERRIDE_KEY, newLang);
        }
      } catch {}
    }
    setLangState(newLang);
  }, []);

  const resetToAutoLanguage = useCallback(() => {
    manualOverrideRef.current = false;
    assocExplicitAppliedRef.current = false;
    setIsManualOverride(false);
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(USER_LANGUAGE_OVERRIDE_KEY);
      }
    } catch {}
    const detected = detectAutoVisitorLanguage(
      detectedCountryCode,
      detectedCountryCode ? 'header:cached' : null
    );
    setLangState(detected);
  }, [detectedCountryCode]);

  const applyAssociationDefaultLanguageIfAuto = useCallback(
    (assocLang?: Language, countryHint?: string) => {
      if (manualOverrideRef.current || getSavedManualLanguage()) {
        return;
      }
      const targetLang =
        assocLang && isSupportedLanguage(assocLang)
          ? assocLang
          : countryHint
            ? getDefaultLanguageForCountry(countryHint)
            : null;

      if (targetLang) {
        assocExplicitAppliedRef.current = true;
        setLangState(targetLang);
      }
    },
    []
  );

  const dir = getDirectionForLanguage(lang);
  const isRtl = dir === 'rtl';

  const t = useMemo(() => translations[lang] || translations.ar, [lang]);

  const tr = useCallback(
    (arText: string, vars?: Record<string, string | number>) =>
      translatePhrase(arText, lang, vars),
    [lang]
  );

  const formatDate = useCallback(
    (dateInput?: string | Date | null, options?: Intl.DateTimeFormatOptions) =>
      formatLocalizedDate(dateInput, lang, options),
    [lang]
  );

  const value = useMemo<LanguageContextValue>(
    () => ({
      lang,
      language: lang,
      dir,
      isRtl,
      isManualOverride,
      detectedCountryCode,
      setLang,
      resetToAutoLanguage,
      applyAssociationDefaultLanguageIfAuto,
      t,
      tr,
      formatDate,
    }),
    [
      lang,
      dir,
      isRtl,
      isManualOverride,
      detectedCountryCode,
      setLang,
      resetToAutoLanguage,
      applyAssociationDefaultLanguageIfAuto,
      t,
      tr,
      formatDate,
    ]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (ctx) return ctx;

  // Safe fallback if rendered outside provider
  const fallbackLang: Language = getSavedManualLanguage() || 'ar';
  return {
    lang: fallbackLang,
    language: fallbackLang,
    dir: getDirectionForLanguage(fallbackLang),
    isRtl: fallbackLang === 'ar',
    isManualOverride: false,
    detectedCountryCode: null,
    setLang: () => {},
    resetToAutoLanguage: () => {},
    applyAssociationDefaultLanguageIfAuto: () => {},
    t: translations[fallbackLang] || translations.ar,
    tr: (arText: string, vars?: Record<string, string | number>) =>
      translatePhrase(arText, fallbackLang, vars),
    formatDate: (dateInput?: string | Date | null, options?: Intl.DateTimeFormatOptions) =>
      formatLocalizedDate(dateInput, fallbackLang, options),
  };
}

export { SUPPORTED_LANGUAGES };
