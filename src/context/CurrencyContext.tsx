import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  COUNTRY_TO_CURRENCY,
  CURRENCY_DEFINITIONS,
  CurrencyDefinition,
  DEFAULT_USD_RATES,
  convertCurrencyAmount,
  detectAutoCountryCode,
  detectClientCountryCode,
  formatCurrencyValue,
  FormatCurrencyOptions,
  getCountryDisplayName,
  getCurrencyByCode,
  getCurrencyForCountry,
  resolveCountryIsoCode,
} from '../utils/currencyEngine';
import { Language } from '../types';

const VISITOR_COUNTRY_OVERRIDE_KEY = 'syomax_visitor_country_override';
const VISITOR_CURRENCY_OVERRIDE_KEY = 'syomax_visitor_currency_override';
const RATES_STORAGE_KEY = 'syomax_currency_rates_cache_v1';

interface CurrencyContextValue {
  visitorCountryCode: string;
  visitorCountryNameAr: string;
  visitorCurrency: CurrencyDefinition;
  rates: Record<string, number>;
  ratesSource: string;
  ratesUpdatedAt: string | null;
  isLoadingRates: boolean;
  hasManualCountryOverride: boolean;
  setVisitorCountryCode: (countryCodeOrName: string) => void;
  setVisitorCurrencyCode: (currencyCode: string, countryIsoHint?: string) => void;
  clearVisitorCountryOverride: () => void;
  convertFromTo: (amount: number, fromCode: string, toCode?: string) => number;
  formatAmount: (
    amount: number,
    currencyCode: string,
    lang?: Language,
    options?: FormatCurrencyOptions
  ) => string;
}

const CurrencyContext = createContext<CurrencyContextValue | undefined>(undefined);

function loadCachedRates(): { rates: Record<string, number>; updatedAt: string | null; source: string } {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(RATES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.rates && typeof parsed.rates === 'object') {
          return {
            rates: { ...DEFAULT_USD_RATES, ...parsed.rates },
            updatedAt: parsed.updatedAt || null,
            source: parsed.source || 'local_cache',
          };
        }
      }
    }
  } catch {}
  return {
    rates: { ...DEFAULT_USD_RATES },
    updatedAt: null,
    source: 'baseline',
  };
}

function getSavedCurrencyOverride(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const saved = localStorage.getItem(VISITOR_CURRENCY_OVERRIDE_KEY);
    if (!saved) return null;
    const upper = saved.trim().toUpperCase();
    return CURRENCY_DEFINITIONS[upper] ? upper : null;
  } catch {
    return null;
  }
}

function getSavedCountryOverride(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const saved = localStorage.getItem(VISITOR_COUNTRY_OVERRIDE_KEY);
    if (!saved) return null;
    const upper = saved.trim().toUpperCase();
    return COUNTRY_TO_CURRENCY[upper] ? upper : null;
  } catch {
    return null;
  }
}

function hasManualSavedOverride(): boolean {
  return Boolean(getSavedCountryOverride() || getSavedCurrencyOverride());
}

function findCountryForCurrency(currencyCode: string): string | null {
  const upper = currencyCode.trim().toUpperCase();
  const preferredOrder = ['MA', 'SA', 'AE', 'FR', 'US', 'GB', 'EG', 'QA', 'KW', 'CA', 'TR', 'DZ', 'TN', 'JO'];
  for (const iso of preferredOrder) {
    if (COUNTRY_TO_CURRENCY[iso] === upper) return iso;
  }
  const entry = Object.entries(COUNTRY_TO_CURRENCY).find(([, c]) => c === upper);
  return entry ? entry[0] : null;
}

export const CurrencyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialCache = useMemo(() => loadCachedRates(), []);

  const [visitorCountryCode, setVisitorCountryCodeState] = useState<string>(() => {
    const savedCountry = getSavedCountryOverride();
    if (savedCountry) return savedCountry;
    const savedCurrency = getSavedCurrencyOverride();
    if (savedCurrency) {
      const mapped = findCountryForCurrency(savedCurrency);
      if (mapped) return mapped;
    }
    return detectClientCountryCode();
  });

  const [manualCurrencyCode, setManualCurrencyCode] = useState<string | null>(() => {
    const savedCurr = getSavedCurrencyOverride();
    if (savedCurr) return savedCurr;
    const savedCountry = getSavedCountryOverride();
    if (savedCountry) return getCurrencyForCountry(savedCountry).code;
    return null;
  });

  const [hasManualCountryOverride, setHasManualCountryOverride] = useState<boolean>(() =>
    hasManualSavedOverride()
  );

  // Sync ref prevents async /api/geo/detect from EVER overwriting a manual selection
  const manualOverrideRef = useRef<boolean>(hasManualSavedOverride());

  const [rates, setRates] = useState<Record<string, number>>(initialCache.rates);
  const [ratesSource, setRatesSource] = useState<string>(initialCache.source);
  const [ratesUpdatedAt, setRatesUpdatedAt] = useState<string | null>(initialCache.updatedAt);
  const [isLoadingRates, setIsLoadingRates] = useState<boolean>(false);

  // Fetch live USD-anchored exchange rates on boot (skip if cached live rates are < 6 hours old)
  useEffect(() => {
    const cachedTs = initialCache.updatedAt ? Date.parse(initialCache.updatedAt) : 0;
    if (cachedTs > 0 && Date.now() - cachedTs < 6 * 60 * 60 * 1000 && initialCache.source !== 'baseline') {
      return;
    }

    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 3500) : null;

    const fetchRates = async () => {
      setIsLoadingRates(true);
      try {
        const res = await fetch('/api/currency/rates', {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        });
        if (!res.ok) return;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return;
        const data = await res.json();
        if (!cancelled && data?.success && data?.rates && typeof data.rates === 'object') {
          const merged = { ...DEFAULT_USD_RATES, ...data.rates };
          setRates(merged);
          setRatesSource(String(data.source || 'live'));
          setRatesUpdatedAt(data.updatedAt || new Date().toISOString());
          try {
            localStorage.setItem(
              RATES_STORAGE_KEY,
              JSON.stringify({
                rates: merged,
                updatedAt: data.updatedAt || new Date().toISOString(),
                source: data.source || 'live',
              })
            );
          } catch {}
        }
      } catch {
        // Fallback rates remain active cleanly
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (!cancelled) setIsLoadingRates(false);
      }
    };

    fetchRates();
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      controller?.abort();
    };
  }, [initialCache.source, initialCache.updatedAt]);

  // Refine visitor country from server Geo headers ONLY if no manual preference has been chosen
  useEffect(() => {
    if (manualOverrideRef.current || hasManualSavedOverride()) return;
    let cancelled = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 3500) : null;

    const detectFromServer = async () => {
      try {
        const res = await fetch('/api/geo/detect', {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller?.signal,
        });
        if (!res.ok) return;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return;
        const data = await res.json();
        if (
          cancelled ||
          manualOverrideRef.current ||
          hasManualSavedOverride() ||
          !data?.success ||
          !data?.countryCode
        ) {
          return;
        }

        const serverIso = String(data.countryCode).trim().toUpperCase();
        const source = String(data.source || 'default');
        if (!COUNTRY_TO_CURRENCY[serverIso]) return;

        // Prioritize explicit CDN/Proxy IP geo-header or GeoIP lookup, or Accept-Language when browser detection fell back to default 'MA'
        const clientAutoDetected = detectAutoCountryCode();
        if (
          source.startsWith('header:') ||
          source.startsWith('ip:') ||
          (source !== 'default' && clientAutoDetected === 'MA')
        ) {
          if (!manualOverrideRef.current && !hasManualSavedOverride()) {
            setVisitorCountryCodeState(serverIso);
          }
        }
      } catch {
        // Browser detection remains active
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    };

    detectFromServer();
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      controller?.abort();
    };
  }, []);

  // Sync across tabs/windows if storage changes
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === VISITOR_COUNTRY_OVERRIDE_KEY || e.key === VISITOR_CURRENCY_OVERRIDE_KEY) {
        const savedCurr = getSavedCurrencyOverride();
        const savedCountry = getSavedCountryOverride();
        const hasManual = Boolean(savedCurr || savedCountry);
        manualOverrideRef.current = hasManual;
        setHasManualCountryOverride(hasManual);
        setManualCurrencyCode(savedCurr || (savedCountry ? getCurrencyForCountry(savedCountry).code : null));
        if (savedCountry) {
          setVisitorCountryCodeState(savedCountry);
        } else if (savedCurr) {
          const mapped = findCountryForCurrency(savedCurr);
          if (mapped) setVisitorCountryCodeState(mapped);
        } else {
          setVisitorCountryCodeState(detectAutoCountryCode());
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const setVisitorCountryCode = useCallback((countryCodeOrName: string) => {
    const iso = resolveCountryIsoCode(countryCodeOrName);
    const currDef = getCurrencyForCountry(iso);
    manualOverrideRef.current = true;
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(VISITOR_COUNTRY_OVERRIDE_KEY, iso);
        localStorage.setItem(VISITOR_CURRENCY_OVERRIDE_KEY, currDef.code);
      }
    } catch {}
    setHasManualCountryOverride(true);
    setManualCurrencyCode(currDef.code);
    setVisitorCountryCodeState(iso);
  }, []);

  const setVisitorCurrencyCode = useCallback((currencyCode: string, countryIsoHint?: string) => {
    const currDef = getCurrencyByCode(currencyCode);
    const resolvedIso = countryIsoHint
      ? resolveCountryIsoCode(countryIsoHint)
      : findCountryForCurrency(currDef.code) || visitorCountryCode;
    manualOverrideRef.current = true;
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(VISITOR_CURRENCY_OVERRIDE_KEY, currDef.code);
        if (resolvedIso && COUNTRY_TO_CURRENCY[resolvedIso]) {
          localStorage.setItem(VISITOR_COUNTRY_OVERRIDE_KEY, resolvedIso);
        }
      }
    } catch {}
    setHasManualCountryOverride(true);
    setManualCurrencyCode(currDef.code);
    if (resolvedIso && COUNTRY_TO_CURRENCY[resolvedIso]) {
      setVisitorCountryCodeState(resolvedIso);
    }
  }, [visitorCountryCode]);

  const clearVisitorCountryOverride = useCallback(() => {
    manualOverrideRef.current = false;
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem(VISITOR_COUNTRY_OVERRIDE_KEY);
        localStorage.removeItem(VISITOR_CURRENCY_OVERRIDE_KEY);
      }
    } catch {}
    setHasManualCountryOverride(false);
    setManualCurrencyCode(null);
    const detected = detectAutoCountryCode();
    setVisitorCountryCodeState(detected);
  }, []);

  const visitorCurrency = useMemo(() => {
    if (manualCurrencyCode && CURRENCY_DEFINITIONS[manualCurrencyCode]) {
      return getCurrencyByCode(manualCurrencyCode);
    }
    return getCurrencyForCountry(visitorCountryCode);
  }, [manualCurrencyCode, visitorCountryCode]);

  const visitorCountryNameAr = useMemo(
    () => getCountryDisplayName(visitorCountryCode, 'ar'),
    [visitorCountryCode]
  );

  const convertFromTo = useCallback(
    (amount: number, fromCode: string, toCode?: string) => {
      const target = toCode || visitorCurrency.code;
      return convertCurrencyAmount(amount, fromCode, target, rates);
    },
    [rates, visitorCurrency.code]
  );

  const formatAmount = useCallback(
    (
      amount: number,
      currencyCode: string,
      lang: Language = 'ar',
      options?: FormatCurrencyOptions
    ) => {
      return formatCurrencyValue(amount, currencyCode, lang, options);
    },
    []
  );

  const value = useMemo<CurrencyContextValue>(
    () => ({
      visitorCountryCode,
      visitorCountryNameAr,
      visitorCurrency,
      rates,
      ratesSource,
      ratesUpdatedAt,
      isLoadingRates,
      hasManualCountryOverride,
      setVisitorCountryCode,
      setVisitorCurrencyCode,
      clearVisitorCountryOverride,
      convertFromTo,
      formatAmount,
    }),
    [
      visitorCountryCode,
      visitorCountryNameAr,
      visitorCurrency,
      rates,
      ratesSource,
      ratesUpdatedAt,
      isLoadingRates,
      hasManualCountryOverride,
      setVisitorCountryCode,
      setVisitorCurrencyCode,
      clearVisitorCountryOverride,
      convertFromTo,
      formatAmount,
    ]
  );

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
};

export function useCurrency(): CurrencyContextValue {
  const ctx = useContext(CurrencyContext);
  if (ctx) return ctx;

  // Graceful fallback if rendered outside provider in isolated previews/tests
  const fallbackCountry = detectClientCountryCode();
  const fallbackCurrency = getCurrencyForCountry(fallbackCountry);
  return {
    visitorCountryCode: fallbackCountry,
    visitorCountryNameAr: getCountryDisplayName(fallbackCountry, 'ar'),
    visitorCurrency: fallbackCurrency,
    rates: DEFAULT_USD_RATES,
    ratesSource: 'baseline',
    ratesUpdatedAt: null,
    isLoadingRates: false,
    hasManualCountryOverride: false,
    setVisitorCountryCode: () => {},
    setVisitorCurrencyCode: () => {},
    clearVisitorCountryOverride: () => {},
    convertFromTo: (amount: number, fromCode: string, toCode?: string) =>
      convertCurrencyAmount(amount, fromCode, toCode || fallbackCurrency.code, DEFAULT_USD_RATES),
    formatAmount: (
      amount: number,
      currencyCode: string,
      lang: Language = 'ar',
      options?: FormatCurrencyOptions
    ) => formatCurrencyValue(amount, currencyCode || getCurrencyByCode().code, lang, options),
  };
}

