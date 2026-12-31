import React from 'react';
import { useLanguage } from '../context/LanguageContext';

interface CardBrandLogosProps {
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  showAcceptedLabel?: boolean;
}

export const CardBrandLogos: React.FC<CardBrandLogosProps> = ({
  size = 'sm',
  className = '',
  showAcceptedLabel = false,
}) => {
  const { tr } = useLanguage();

  const chipPadding =
    size === 'xs'
      ? 'px-1.5 py-0.5 rounded'
      : size === 'md'
      ? 'px-2.5 py-1 rounded-lg'
      : 'px-2 py-0.5 rounded-md';

  const visaSize =
    size === 'xs' ? 'h-3 w-auto' : size === 'md' ? 'h-4 w-auto' : 'h-3.5 w-auto';

  const mcSize =
    size === 'xs' ? 'h-3.5 w-auto' : size === 'md' ? 'h-4.5 w-auto' : 'h-4 w-auto';

  return (
    <div
      className={`inline-flex items-center flex-wrap gap-1.5 ${className}`}
      data-testid="card-brand-logos"
    >
      {showAcceptedLabel && (
        <span className="text-[10px] font-bold text-slate-500 me-0.5">
          {tr('البطاقات المقبولة:')}
        </span>
      )}
      <div className="inline-flex items-center gap-1.5" dir="ltr">
        {/* Visa Official Wordmark SVG Badge */}
        <span
          className={`inline-flex items-center justify-center bg-white border border-slate-200/90 shadow-2xs ${chipPadding}`}
          title="Visa"
          aria-label="Visa"
        >
          <svg
            viewBox="0 0 64 22"
            className={visaSize}
            role="img"
            aria-label="VISA"
          >
            <path
              d="M25.6 17.6L28.1 4.4H32L29.5 17.6H25.6ZM42.8 4.7C42 4.4 40.7 4.1 39.2 4.1C35.3 4.1 32.6 6.1 32.6 9C32.6 11.1 34.6 12.3 36.1 13C37.6 13.7 38.1 14.2 38.1 14.9C38.1 15.9 36.9 16.4 35.7 16.4C34.1 16.4 33.3 16.2 32 15.6L31.4 15.3L30.8 18.9C31.8 19.3 33.6 19.7 35.4 19.7C39.6 19.7 42.3 17.7 42.3 14.6C42.3 12.9 41.3 11.6 39 10.5C37.6 9.8 36.7 9.3 36.7 8.6C36.7 8 37.5 7.3 39.1 7.3C40.4 7.3 41.4 7.6 42.1 7.9L42.5 8.1L42.8 4.7ZM53.1 4.4H50.1C49.2 4.4 48.5 4.7 48.1 5.6L42.4 17.6H46.5L47.3 15.4H52.3L52.8 17.6H56.4L53.1 4.4ZM48.4 12.4C48.7 11.6 50 8.2 50 8.2C50 8.2 50.3 7.3 50.5 6.8L50.8 8.1C50.8 8.1 51.6 11.5 51.7 12.4H48.4ZM21.7 4.4L17.9 13.4L17.5 11.4C16.8 9.1 14.6 6.6 12.2 5.4L15.7 17.6H19.8L25.9 4.4H21.7Z"
              fill="#1A1F71"
            />
            <path
              d="M14.3 4.4H8.1L8 4.7C12.9 5.9 16.1 8.8 17.5 12.3L16.1 5.7C15.9 4.7 15.2 4.4 14.3 4.4Z"
              fill="#F7B600"
            />
          </svg>
        </span>

        {/* Mastercard Official Overlapping Circles + Wordmark SVG Badge */}
        <span
          className={`inline-flex items-center justify-center gap-1 bg-white border border-slate-200/90 shadow-2xs ${chipPadding}`}
          title="Mastercard"
          aria-label="Mastercard"
        >
          <svg
            viewBox="0 0 36 22"
            className={mcSize}
            role="img"
            aria-label="Mastercard"
          >
            <circle cx="13" cy="11" r="9" fill="#EB001B" />
            <circle cx="23" cy="11" r="9" fill="#F79E1B" />
            <path
              d="M18 3.86A8.98 8.98 0 0 1 21.18 11 8.98 8.98 0 0 1 18 18.14 8.98 8.98 0 0 1 14.82 11 8.98 8.98 0 0 1 18 3.86Z"
              fill="#FF5F00"
            />
          </svg>
          {size !== 'xs' && (
            <span className="text-[10px] font-bold tracking-tight text-slate-800 leading-none">
              Mastercard
            </span>
          )}
        </span>
      </div>
    </div>
  );
};
