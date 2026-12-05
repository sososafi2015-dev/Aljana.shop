import React, { useEffect, useRef, useState } from 'react';
import { Globe, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { LANGUAGE_LIST } from '../utils/languageEngine';

interface LanguageSwitcherProps {
  variant?: 'light' | 'dark' | 'indigo';
  compact?: boolean;
  className?: string;
  id?: string;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  variant = 'light',
  compact = false,
  className = '',
  id = 'btn-language-switcher',
}) => {
  const { lang, dir, isManualOverride, setLang, resetToAutoLanguage, tr } = useLanguage();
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

  const activeMeta = LANGUAGE_LIST.find((l) => l.code === lang) || LANGUAGE_LIST[0];

  const buttonClasses =
    variant === 'dark'
      ? 'bg-slate-800/90 hover:bg-slate-700 text-slate-100 border-slate-700'
      : variant === 'indigo'
        ? 'bg-white/10 hover:bg-white/20 text-white border-white/20'
        : 'bg-white hover:bg-emerald-50/60 text-slate-700 border-slate-200 hover:border-emerald-300 shadow-xs';

  return (
    <div ref={dropdownRef} className={`relative inline-block ${className}`}>
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${buttonClasses}`}
        title={tr('لغة العرض')}
      >
        <Globe className={`w-3.5 h-3.5 shrink-0 ${variant === 'light' ? 'text-emerald-600' : 'text-emerald-400'}`} />
        <span className="text-sm leading-none shrink-0">{activeMeta.flag}</span>
        <span className="font-bold whitespace-nowrap">
          {compact ? activeMeta.shortLabel : activeMeta.nativeName}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 opacity-60 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div
          id="language-switcher-dropdown"
          role="listbox"
          className={`absolute top-full mt-2 w-64 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-2xl shadow-2xl z-[130] p-2 text-slate-800 ${
            dir === 'rtl' ? 'left-0' : 'right-0'
          }`}
          dir={dir}
        >
          <div className="px-2.5 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
              <Globe className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="truncate">{tr('لغة العرض')}</span>
            </div>

            {isManualOverride ? (
              <button
                type="button"
                onClick={() => {
                  resetToAutoLanguage();
                  setIsOpen(false);
                }}
                className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-lg cursor-pointer shrink-0"
                title={tr('الرجوع إلى اللغة التلقائية حسب بلدك')}
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>{tr('تلقائي')}</span>
              </button>
            ) : (
              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg shrink-0">
                {tr('تحديد تلقائي')}
              </span>
            )}
          </div>

          <div className="py-1 space-y-0.5 max-h-80 overflow-y-auto overscroll-contain">
            {LANGUAGE_LIST.map((item) => {
              const isSelected = item.code === lang;
              let secondaryLabel = item.labelEn;
              if (lang === 'ar') secondaryLabel = item.labelAr;
              else if (lang === 'fr') secondaryLabel = item.labelFr;
              else if (lang === 'en') secondaryLabel = item.labelEn;
              else {
                try {
                  const dn = new Intl.DisplayNames([lang], { type: 'language' });
                  secondaryLabel = dn.of(item.code) || item.labelEn;
                } catch {
                  secondaryLabel = item.labelEn;
                }
              }

              return (
                <button
                  key={item.code}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-lang-option={item.code}
                  onClick={() => {
                    setLang(item.code, { manual: true });
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-50 text-emerald-900 font-bold'
                      : 'hover:bg-slate-50 text-slate-700 font-medium'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-base leading-none shrink-0">{item.flag}</span>
                    <span className="truncate font-bold">{item.nativeName}</span>
                    {secondaryLabel.toLowerCase() !== item.nativeName.toLowerCase() && (
                      <span className="text-[10px] text-slate-400 font-normal truncate">
                        ({secondaryLabel})
                      </span>
                    )}
                  </span>
                  {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
