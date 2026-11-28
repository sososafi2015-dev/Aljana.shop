import React, { useEffect, useRef, useState } from 'react';
import { Globe, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { Language } from '../types';
import {
  formatCurrencyValue,
  getCurrencyByCode,
  getCurrencyForCountry,
  getCurrencyLabel,
} from '../utils/currencyEngine';
import { useCurrency } from '../context/CurrencyContext';
import { SUPPORTED_PAYMENT_COUNTRIES } from '../data/countriesData';
import { tr } from '../i18n/tr';
import { getLocalizedCountryName } from '../utils/languageEngine';

export interface SmartAmountProps {
  amount: number;
  baseCurrencyCode?: string;
  lang?: Language;
  sign?: '+' | '-' | 'auto' | 'none';
  layout?: 'inline' | 'stacked';
  displayMode?: 'accounting' | 'visitor';
  showSymbol?: boolean;
  forceDecimals?: boolean;
  compactZeroDecimals?: boolean;
  showEquivalent?: boolean;
  className?: string;
  primaryClassName?: string;
  equivalentClassName?: string;
  secondaryClassName?: string;
}

export const SmartAmount: React.FC<SmartAmountProps> = ({
  amount,
  baseCurrencyCode = 'MAD',
  lang = 'ar',
  sign = 'none',
  layout = 'inline',
  displayMode = 'accounting',
  showSymbol = true,
  forceDecimals = false,
  compactZeroDecimals = true,
  showEquivalent = true,
  className = '',
  primaryClassName = '',
  equivalentClassName = '',
  secondaryClassName = '',
}) => {
  const { visitorCurrency, convertFromTo } = useCurrency();
  const baseDef = getCurrencyByCode(baseCurrencyCode);
  const resolvedEquivalentClass = equivalentClassName || secondaryClassName;

  const num = Number(amount);
  const safeNum = Number.isFinite(num) ? num : 0;
  const absNum = Math.abs(safeNum);

  let prefixSign = '';
  if (sign === '+') {
    prefixSign = absNum > 0 ? '+' : '';
  } else if (sign === '-') {
    prefixSign = absNum > 0 ? '-' : '';
  } else if (sign === 'auto') {
    if (safeNum > 0) prefixSign = '+';
    else if (safeNum < 0) prefixSign = '-';
  }

  const isVisitorDiff = visitorCurrency.code !== baseDef.code;

  const formattedBase = formatCurrencyValue(absNum, baseDef.code, lang, {
    showSymbol,
    forceDecimals,
    compactZeroDecimals,
  });

  const convertedAbs = isVisitorDiff
    ? convertFromTo(absNum, baseDef.code, visitorCurrency.code)
    : absNum;

  const formattedConverted = isVisitorDiff
    ? formatCurrencyValue(convertedAbs, visitorCurrency.code, lang, {
        showSymbol,
        forceDecimals: false,
        compactZeroDecimals: true,
      })
    : formattedBase;

  const isVisitorPrimary = displayMode === 'visitor' && isVisitorDiff;
  const primaryText = isVisitorPrimary ? formattedConverted : formattedBase;
  const secondaryText = isVisitorPrimary ? formattedBase : formattedConverted;

  const shouldShowSecondary =
    showEquivalent &&
    isVisitorDiff &&
    (isVisitorPrimary ? absNum >= 0 : absNum > 0);

  const secondaryPrefix = isVisitorPrimary
    ? lang === 'ar'
      ? 'الأصل: '
      : lang === 'fr'
      ? 'Orig. '
      : 'Orig. '
    : '≈ ';

  if (layout === 'stacked') {
    return (
      <span className={`inline-flex flex-col leading-tight ${className}`}>
        <span className={primaryClassName}>
          {prefixSign}
          {primaryText}
        </span>
        {shouldShowSecondary && (
          <span
            className={
              resolvedEquivalentClass ||
              'text-[11px] font-semibold opacity-75 mt-0.5 whitespace-nowrap'
            }
            title={`${formattedBase} ≈ ${formattedConverted}`}
          >
            {secondaryPrefix}
            {prefixSign}
            {secondaryText}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={`inline-flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 ${className}`}>
      <span className={primaryClassName}>
        {prefixSign}
        {primaryText}
      </span>
      {shouldShowSecondary && (
        <span
          className={
            resolvedEquivalentClass ||
            'text-[11px] font-semibold opacity-75 whitespace-nowrap'
          }
          title={`${formattedBase} ≈ ${formattedConverted}`}
        >
          ({secondaryPrefix}
          {prefixSign}
          {secondaryText})
        </span>
      )}
    </span>
  );
};

interface VisitorCurrencySelectorProps {
  lang?: Language;
  variant?: 'light' | 'dark';
  compact?: boolean;
  className?: string;
}

export const VisitorCurrencySelector: React.FC<VisitorCurrencySelectorProps> = ({
  lang = 'ar',
  variant = 'light',
  compact = false,
  className = '',
}) => {
  const {
    visitorCountryCode,
    visitorCurrency,
    hasManualCountryOverride,
    setVisitorCountryCode,
    clearVisitorCountryOverride,
  } = useCurrency();

  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen]);

  const currentCountry =
    SUPPORTED_PAYMENT_COUNTRIES.find((c) => c.id === visitorCountryCode) ||
    SUPPORTED_PAYMENT_COUNTRIES[0];

  const currLabel = getCurrencyLabel(visitorCurrency, lang);

  const buttonClasses =
    variant === 'dark'
      ? 'bg-slate-800/90 hover:bg-slate-700 text-slate-100 border-slate-700'
      : 'bg-white hover:bg-emerald-50/60 text-slate-700 border-slate-200 hover:border-emerald-300 shadow-xs';

  return (
    <div ref={dropdownRef} className={`relative inline-block ${className}`}>
      <button
        id="btn-visitor-currency-selector"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${buttonClasses}`}
        title={
          lang === 'ar'
            ? `عملة العرض الحالية: ${visitorCurrency.nameAr} (${visitorCurrency.code})`
            : lang === 'fr'
            ? `Devise d'affichage : ${visitorCurrency.nameFr} (${visitorCurrency.code})`
            : `Display currency: ${visitorCurrency.nameEn} (${visitorCurrency.code})`
        }
      >
        <span className="text-sm leading-none">{currentCountry?.flag || '🌐'}</span>
        <span className="font-bold whitespace-nowrap">
          {compact ? `${currLabel} (${visitorCurrency.code})` : `${currLabel} (${visitorCurrency.code})`}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 opacity-60 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div
          id="visitor-currency-dropdown"
          role="listbox"
          className={`absolute top-full mt-2 w-72 bg-white border border-slate-200 rounded-2xl shadow-2xl z-[120] p-2 text-slate-800 ${
            lang === 'ar' ? 'left-0' : 'right-0'
          }`}
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
        >
          <div className="px-2.5 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
              <Globe className="w-3.5 h-3.5 text-emerald-600" />
              <span>
                {lang === 'ar'
                  ? 'عملة العرض (حسب اختيارك)'
                  : lang === 'fr'
                  ? 'Devise d’affichage'
                  : 'Display Currency'}
              </span>
            </div>
            {hasManualCountryOverride ? (
              <button
                type="button"
                onClick={() => {
                  clearVisitorCountryOverride();
                  setIsOpen(false);
                }}
                className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-lg cursor-pointer"
                title={tr('الرجوع إلى عملة بلدك تلقائياً', lang)}
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>{tr('تلقائي', lang)}</span>
              </button>
            ) : (
              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg">
                {tr('تحديد تلقائي', lang)}
              </span>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto py-1 space-y-0.5">
            {SUPPORTED_PAYMENT_COUNTRIES.map((country) => {
              const cDef = getCurrencyForCountry(country.id);
              const isSelected = country.id === visitorCountryCode && visitorCurrency.code === cDef.code;
              return (
                <button
                  key={country.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    setVisitorCountryCode(country.id);
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-50 text-emerald-900 font-bold'
                      : 'hover:bg-slate-50 text-slate-700 font-medium'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-base leading-none shrink-0">{country.flag}</span>
                    <span className="truncate">
                      {getLocalizedCountryName(country.id, lang)}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11px] font-mono text-slate-500">
                      {cDef.code} ({getCurrencyLabel(cDef, lang)})
                    </span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

