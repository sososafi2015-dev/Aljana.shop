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

export interface LanguageScopeConfig {
  defaultLanguage?: Language;
  country?: string;
  isAutoLanguage?: boolean;
  enforceAssociationLanguage?: boolean;
}

interface LanguageContextValue {
  lang: Language;
  language: Language;
  dir: 'rtl' | 'ltr';
  isRtl: boolean;
  isManualOverride: boolean;
  scopeId: string;
  detectedCountryCode: string | null;
  setLang: (newLang: Language, options?: SetLanguageOptions) => void;
  resetToAutoLanguage: () => void;
  applyAssociationDefaultLanguageIfAuto: (assocLang?: Language, countryHint?: string, scopeOverride?: string) => void;
  setLanguageScope: (scopeId: string, config?: LanguageScopeConfig) => void;
  clearScopeOverride: (targetScope?: string) => void;
  t: (typeof translations)['ar'];
  tr: (arText: string, vars?: Record<string, string | number>) => string;
  formatDate: (dateInput?: string | Date | null, options?: Intl.DateTimeFormatOptions) => string;
}

const LanguageContext = createContext<LanguageContextValue | undefined>(undefined);

export function getScopedLanguageOverrideKey(scopeId?: string | null): string {
  const clean = (scopeId || '').trim();
  if (!clean || clean === 'portal') {
    return USER_LANGUAGE_OVERRIDE_KEY;
  }
  return `${USER_LANGUAGE_OVERRIDE_KEY}_${clean}`;
}

function getSavedManualLanguage(scopeId: string = 'portal'): Language | null {
  try {
    if (typeof window === 'undefined') return null;
    const saved = localStorage.getItem(getScopedLanguageOverrideKey(scopeId));
    if (saved && isSupportedLanguage(saved.trim().toLowerCase())) {
      return saved.trim().toLowerCase() as Language;
    }
  } catch {}
  return null;
}

function getInitialAssociationContextFromUrl(): {
  scopeId: string;
  lang: Language | null;
  country?: string;
  isAutoLanguage?: boolean;
} {
  try {
    if (typeof window === 'undefined') {
      return { scopeId: 'portal', lang: null };
    }
    const tenantId = resolveTenantIdFromUrl();
    if (!tenantId || tenantId === 'portal') {
      return { scopeId: 'portal', lang: null };
    }
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    const tenants = getAllTenants();
    const tenant = tenants.find((t) => t.id === tenantId || t.slug === tenantId);
    if (!tenant) {
      return { scopeId: 'portal', lang: null };
    }

    const isAdminOrActivation =
      tab === 'admin' ||
      tenant.status === 'pending_subscription' ||
      tenant.status === 'pending_activation';

    if (isAdminOrActivation) {
      const countryLang = tenant.country ? getDefaultLanguageForCountry(tenant.country) : undefined;
      const candidateLang =
        tenant.defaultLanguage && isSupportedLanguage(tenant.defaultLanguage)
          ? tenant.defaultLanguage
          : countryLang;
      const resolvedLang =
        tenant.isAutoLanguage === false && candidateLang
          ? candidateLang
          : tenant.isAutoLanguage === true && countryLang
            ? countryLang
            : candidateLang && !(candidateLang === 'ar' && countryLang && countryLang !== 'ar')
              ? candidateLang
              : countryLang || null;
      return {
        scopeId: tenant.id,
        lang: resolvedLang,
        country: tenant.country,
        isAutoLanguage: tenant.isAutoLanguage,
      };
    }
  } catch {}
  return { scopeId: 'portal', lang: null };
}

function computeInitialLanguage(): {
  scopeId: string;
  lang: Language;
  isManual: boolean;
  assocConfig: LanguageScopeConfig | null;
} {
  const initialCtx = getInitialAssociationContextFromUrl();
  if (initialCtx.scopeId !== 'portal') {
    const scopedManual = getSavedManualLanguage(initialCtx.scopeId);
    if (scopedManual) {
      return {
        scopeId: initialCtx.scopeId,
        lang: scopedManual,
        isManual: true,
        assocConfig: {
          defaultLanguage: initialCtx.lang || undefined,
          country: initialCtx.country,
          isAutoLanguage: initialCtx.isAutoLanguage,
          enforceAssociationLanguage: true,
        },
      };
    }
    if (initialCtx.lang) {
      return {
        scopeId: initialCtx.scopeId,
        lang: initialCtx.lang,
        isManual: initialCtx.isAutoLanguage === false,
        assocConfig: {
          defaultLanguage: initialCtx.lang,
          country: initialCtx.country,
          isAutoLanguage: initialCtx.isAutoLanguage,
          enforceAssociationLanguage: true,
        },
      };
    }
  }

  const portalManual = getSavedManualLanguage('portal');
  if (portalManual) {
    return {
      scopeId: 'portal',
      lang: portalManual,
      isManual: true,
      assocConfig: null,
    };
  }
  return {
    scopeId: 'portal',
    lang: detectAutoVisitorLanguage(),
    isManual: false,
    assocConfig: null,
  };
}

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialState = useMemo(() => computeInitialLanguage(), []);
  const [scopeId, setScopeId] = useState<string>(initialState.scopeId);
  const [lang, setLangState] = useState<Language>(initialState.lang);
  const [isManualOverride, setIsManualOverride] = useState<boolean>(initialState.isManual);
  const [detectedCountryCode, setDetectedCountryCode] = useState<string | null>(null);

  const scopeRef = useRef<string>(initialState.scopeId);
  const assocConfigRef = useRef<LanguageScopeConfig | null>(initialState.assocConfig);
  const manualOverrideRef = useRef<boolean>(initialState.isManual);
  const assocExplicitAppliedRef = useRef<boolean>(initialState.scopeId !== 'portal');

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
    }
  }, [lang]);

  // Refine visitor language from backend Geo-IP headers on first visit ONLY when on portal & no manual override exists
  useEffect(() => {
    if (scopeRef.current !== 'portal' || manualOverrideRef.current || getSavedManualLanguage('portal')) {
      return;
    }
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
          scopeRef.current !== 'portal' ||
          manualOverrideRef.current ||
          getSavedManualLanguage('portal') ||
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

  // Sync across open tabs/windows when user switches language in the active scope
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      const activeKey = getScopedLanguageOverrideKey(scopeRef.current);
      if (e.key === activeKey) {
        const saved = getSavedManualLanguage(scopeRef.current);
        if (saved) {
          manualOverrideRef.current = true;
          setIsManualOverride(true);
          setLangState(saved);
        } else if (scopeRef.current !== 'portal' && assocConfigRef.current?.enforceAssociationLanguage) {
          const cfg = assocConfigRef.current;
          const autoLang = cfg.country ? getDefaultLanguageForCountry(cfg.country) : 'ar';
          const nextLang =
            cfg.isAutoLanguage === false && cfg.defaultLanguage && isSupportedLanguage(cfg.defaultLanguage)
              ? cfg.defaultLanguage
              : cfg.defaultLanguage && isSupportedLanguage(cfg.defaultLanguage) && !(cfg.defaultLanguage === 'ar' && autoLang !== 'ar')
                ? cfg.defaultLanguage
                : autoLang;
          const isExplicit = cfg.isAutoLanguage === false;
          manualOverrideRef.current = isExplicit;
          setIsManualOverride(isExplicit);
          setLangState(nextLang);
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
          localStorage.setItem(getScopedLanguageOverrideKey(scopeRef.current), newLang);
        }
      } catch {}
    }
    setLangState(newLang);
  }, []);

  const clearScopeOverride = useCallback((targetScope?: string) => {
    const resolvedTarget = (targetScope || scopeRef.current || 'portal').trim() || 'portal';
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(getScopedLanguageOverrideKey(resolvedTarget));
      }
    } catch {}
    if (resolvedTarget === scopeRef.current) {
      manualOverrideRef.current = false;
      setIsManualOverride(false);
    }
  }, []);

  const resetToAutoLanguage = useCallback(() => {
    const activeScope = scopeRef.current || 'portal';
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(getScopedLanguageOverrideKey(activeScope));
      }
    } catch {}

    if (activeScope !== 'portal' && assocConfigRef.current?.enforceAssociationLanguage) {
      const cfg = assocConfigRef.current;
      const countryLang = cfg.country ? getDefaultLanguageForCountry(cfg.country) : 'ar';
      const targetLang =
        cfg.isAutoLanguage === false && cfg.defaultLanguage && isSupportedLanguage(cfg.defaultLanguage)
          ? cfg.defaultLanguage
          : countryLang;
      const isExplicit = cfg.isAutoLanguage === false;
      manualOverrideRef.current = isExplicit;
      assocExplicitAppliedRef.current = true;
      setIsManualOverride(isExplicit);
      setLangState(targetLang);
      return;
    }

    manualOverrideRef.current = false;
    assocExplicitAppliedRef.current = false;
    setIsManualOverride(false);
    const detected = detectAutoVisitorLanguage(
      detectedCountryCode,
      detectedCountryCode ? 'header:cached' : null
    );
    setLangState(detected);
  }, [detectedCountryCode]);

  const setLanguageScope = useCallback(
    (nextScopeId: string, config?: LanguageScopeConfig) => {
      const cleanScope = (nextScopeId || 'portal').trim() || 'portal';
      scopeRef.current = cleanScope;
      assocConfigRef.current = config || null;
      setScopeId(cleanScope);

      if (cleanScope !== 'portal' && config?.enforceAssociationLanguage) {
        const scopedManual = getSavedManualLanguage(cleanScope);
        if (scopedManual) {
          manualOverrideRef.current = true;
          assocExplicitAppliedRef.current = true;
          setIsManualOverride(true);
          setLangState(scopedManual);
          return;
        }

        const countryAuto = config.country ? getDefaultLanguageForCountry(config.country) : undefined;
        const candidateDefault =
          config.defaultLanguage && isSupportedLanguage(config.defaultLanguage)
            ? config.defaultLanguage
            : undefined;
        let targetLang: Language = 'ar';
        if (config.isAutoLanguage === false && candidateDefault) {
          targetLang = candidateDefault;
        } else if (config.isAutoLanguage === true && countryAuto) {
          targetLang = countryAuto;
        } else if (candidateDefault && !(candidateDefault === 'ar' && countryAuto && countryAuto !== 'ar')) {
          targetLang = candidateDefault;
        } else if (countryAuto) {
          targetLang = countryAuto;
        }

        const isExplicit = config.isAutoLanguage === false;
        manualOverrideRef.current = isExplicit;
        assocExplicitAppliedRef.current = true;
        setIsManualOverride(isExplicit);
        setLangState(targetLang);
        return;
      }

      // Portal / public visitor mode
      assocExplicitAppliedRef.current = false;
      const portalManual = getSavedManualLanguage('portal');
      if (portalManual) {
        manualOverrideRef.current = true;
        setIsManualOverride(true);
        setLangState(portalManual);
        return;
      }

      manualOverrideRef.current = false;
      setIsManualOverride(false);
      const detected = detectAutoVisitorLanguage(
        detectedCountryCode,
        detectedCountryCode ? 'header:cached' : null
      );
      setLangState(detected);
    },
    [detectedCountryCode]
  );

  const applyAssociationDefaultLanguageIfAuto = useCallback(
    (assocLang?: Language, countryHint?: string, scopeOverride?: string) => {
      const activeScope = (scopeOverride || scopeRef.current || 'portal').trim() || 'portal';
      if (activeScope !== 'portal' && getSavedManualLanguage(activeScope)) {
        return;
      }
      if (activeScope === 'portal' && (manualOverrideRef.current || getSavedManualLanguage('portal'))) {
        return;
      }
      const countryLang = countryHint ? getDefaultLanguageForCountry(countryHint) : undefined;
      const targetLang =
        assocLang && isSupportedLanguage(assocLang) && !(assocLang === 'ar' && countryLang && countryLang !== 'ar')
          ? assocLang
          : countryLang || null;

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
      scopeId,
      detectedCountryCode,
      setLang,
      resetToAutoLanguage,
      applyAssociationDefaultLanguageIfAuto,
      setLanguageScope,
      clearScopeOverride,
      t,
      tr,
      formatDate,
    }),
    [
      lang,
      dir,
      isRtl,
      isManualOverride,
      scopeId,
      detectedCountryCode,
      setLang,
      resetToAutoLanguage,
      applyAssociationDefaultLanguageIfAuto,
      setLanguageScope,
      clearScopeOverride,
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
  const fallbackLang: Language = getSavedManualLanguage('portal') || 'ar';
  return {
    lang: fallbackLang,
    language: fallbackLang,
    dir: getDirectionForLanguage(fallbackLang),
    isRtl: fallbackLang === 'ar',
    isManualOverride: false,
    scopeId: 'portal',
    detectedCountryCode: null,
    setLang: () => {},
    resetToAutoLanguage: () => {},
    applyAssociationDefaultLanguageIfAuto: () => {},
    setLanguageScope: () => {},
    clearScopeOverride: () => {},
    t: translations[fallbackLang] || translations.ar,
    tr: (arText: string, vars?: Record<string, string | number>) =>
      translatePhrase(arText, fallbackLang, vars),
    formatDate: (dateInput?: string | Date | null, options?: Intl.DateTimeFormatOptions) =>
      formatLocalizedDate(dateInput, fallbackLang, options),
  };
}

export { SUPPORTED_LANGUAGES };
