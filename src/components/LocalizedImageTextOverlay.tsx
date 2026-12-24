import React, { useEffect, useState } from 'react';
import { Languages, Eye, X } from 'lucide-react';
import { Language } from '../types';
import { tr } from '../i18n/tr';
import {
  getKnownImageTranslation,
  translateImagePosterText,
  ImageTranslationResult,
} from '../hooks/useDynamicTranslation';

interface LocalizedImageTextOverlayProps {
  imageUrl?: string | null;
  lang: Language;
  /** Placement offset to avoid colliding with existing corner badges */
  position?: 'top-start' | 'top-end' | 'bottom-center';
  /** Auto-expand the translated overlay strip by default when Arabic text is detected */
  defaultExpanded?: boolean;
  /** Optional className for outer positioning wrapper */
  className?: string;
}

/**
 * Non-destructive localized text overlay for promotional posters & images that contain
 * embedded Arabic text. Preserves the original image asset untouched without distorting
 * its layout, design, or Firebase Storage URL.
 * Renders NOTHING when `lang === 'ar'` or when no embedded Arabic text is detected.
 */
export const LocalizedImageTextOverlay: React.FC<LocalizedImageTextOverlayProps> = ({
  imageUrl,
  lang,
  position = 'bottom-center',
  defaultExpanded = false,
  className = '',
}) => {
  const [result, setResult] = useState<ImageTranslationResult | null>(() =>
    imageUrl && lang !== 'ar' ? getKnownImageTranslation(imageUrl, lang) : null
  );
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [defaultExpanded, imageUrl, lang]);

  useEffect(() => {
    if (!imageUrl || lang === 'ar') {
      setResult(null);
      return;
    }

    const known = getKnownImageTranslation(imageUrl, lang);
    if (known) {
      setResult(known);
      return;
    }

    let cancelled = false;
    void translateImagePosterText(imageUrl, lang).then((res) => {
      if (!cancelled) {
        setResult(res && res.hasArabicText ? res : null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [imageUrl, lang]);

  if (lang === 'ar' || !result?.hasArabicText || !result.translatedText) {
    return null;
  }

  const posClass =
    position === 'top-start'
      ? 'top-2 start-2'
      : position === 'top-end'
      ? 'top-2 end-2'
      : 'bottom-11 inset-x-2';

  return (
    <div
      className={`absolute ${posClass} z-20 pointer-events-auto ${className}`}
      onClick={(e) => e.stopPropagation()}
      dir="ltr"
    >
      {expanded ? (
        <div className="bg-slate-950/90 backdrop-blur-md text-white rounded-xl border border-emerald-400/40 shadow-lg p-2.5 sm:p-3 space-y-1.5 max-w-full">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] sm:text-[11px] font-bold text-emerald-300">
              <Languages className="w-3.5 h-3.5 shrink-0" />
              <span>{tr('النص المترجم داخل الصورة', lang)}</span>
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(false);
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-[10px] font-bold text-slate-200 transition-colors cursor-pointer"
              title={tr('عرض الصورة الأصلية', lang)}
            >
              <Eye className="w-3 h-3" />
              <span className="hidden sm:inline">{tr('عرض الصورة الأصلية', lang)}</span>
              <X className="w-3 h-3 sm:hidden" />
            </button>
          </div>
          <p className="text-xs sm:text-[13px] font-semibold leading-snug text-white whitespace-pre-line line-clamp-4">
            {result.translatedText}
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(true);
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950/85 hover:bg-emerald-700 text-white border border-white/20 text-[10px] sm:text-[11px] font-bold backdrop-blur-md shadow-md transition-colors cursor-pointer"
          title={result.translatedText}
        >
          <Languages className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
          <span>{tr('عرض النص المترجم', lang)}</span>
        </button>
      )}
    </div>
  );
};
