import React, { useState, useEffect } from 'react';
import { HeartHandshake, ArrowLeft, CheckCircle2, Coins, Target } from 'lucide-react';
import { DEFAULT_DONATIONS_COVER_IMAGE } from '../portalSettingsStorage';
import { SmartAmount } from './SmartAmount';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';

export interface PortalDonationsSummary {
  totalCollected: number;
  totalTarget: number;
  activeCampaignsCount: number;
  baseCurrencyCode: string;
}

interface DonationTeaserSectionProps {
  onOpenDonationsPage: () => void;
  customTitle?: string;
  customDescription?: string;
  coverImage?: string;
  coverOverlayOpacity?: number; // 0 to 100
  financialSummary?: PortalDonationsSummary;
}

export const DonationTeaserSection: React.FC<DonationTeaserSectionProps> = ({
  onOpenDonationsPage,
  customTitle,
  customDescription,
  coverImage,
  coverOverlayOpacity,
  financialSummary,
}) => {
  const { lang } = useLanguage();
  const title = tr(customTitle || 'تبرع وشارك في مشاريع التنمية', lang);
  const description = tr(
    customDescription ||
      'ساهم وشارك في الخير. تبرع وساهم في دعم مشاريع الجمعيات ومبادراتها الخيرية والتنموية، وكن جزءًا من صناعة أثر إيجابي في المجتمع.',
    lang
  );

  const targetImage = coverImage?.trim() || DEFAULT_DONATIONS_COVER_IMAGE;
  const [currentImgSrc, setCurrentImgSrc] = useState<string>(targetImage);

  // Synchronize image whenever prop updates
  useEffect(() => {
    setCurrentImgSrc(targetImage);
  }, [targetImage]);

  const opacityPercent =
    typeof coverOverlayOpacity === 'number'
      ? Math.max(0, Math.min(100, coverOverlayOpacity))
      : 80;
  const overlayAlpha = opacityPercent / 100;

  const baseCurrencyCode = financialSummary?.baseCurrencyCode || 'MAD';
  const hasSummaryNumbers =
    financialSummary &&
    (financialSummary.totalCollected > 0 || financialSummary.totalTarget > 0);

  return (
    <section
      id="donations-and-projects-teaser-section"
      className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 lg:py-12 space-y-6 sm:space-y-8"
      aria-label={tr('تبرع وشارك في مشاريع التنمية', lang)}
    >
      <div
        id="donation-teaser-banner"
        onClick={onOpenDonationsPage}
        className="w-full bg-white rounded-3xl border border-amber-300/80 shadow-xl hover:shadow-2xl transition-all duration-300 overflow-hidden ring-2 ring-amber-400/20 flex flex-col md:grid md:grid-cols-12 min-h-[380px] lg:min-h-[420px] cursor-pointer group"
      >
        {/* Visual Media Column (Desktop & Tablet) */}
        <div className="md:col-span-5 lg:col-span-5 relative min-h-[260px] sm:min-h-[300px] md:min-h-full overflow-hidden bg-slate-900 group">
          <img
            src={currentImgSrc}
            alt={tr('التبرع والمساهمة في مشاريع الجمعيات التنموية', lang)}
            referrerPolicy="no-referrer"
            onError={() => {
              if (currentImgSrc !== DEFAULT_DONATIONS_COVER_IMAGE) {
                setCurrentImgSrc(DEFAULT_DONATIONS_COVER_IMAGE);
              }
            }}
            className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-700"
          />
          <div
            className="absolute inset-0 bg-gradient-to-t md:bg-gradient-to-l from-slate-950/90 via-slate-950/40 to-transparent transition-opacity duration-300 pointer-events-none"
            style={{ opacity: overlayAlpha }}
          />
        </div>

        {/* Information & Action Column */}
        <div className="md:col-span-7 lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between space-y-6">
          <div className="space-y-3">
            {/* Category / Initiative Badge */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-700 text-xs font-black shadow-xs">
                <HeartHandshake className="w-4 h-4 text-amber-600" />
                <span>{tr('مبادرات النفع العام • حملات التبرع والمشاريع التنموية', lang)}</span>
              </div>
            </div>

            {/* Section Title */}
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 leading-tight">
              {title}
            </h2>

            {/* Section Description */}
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed font-medium">
              {description}
            </p>

            {/* Live Financial Summary Strip reactive to Top Currency Switcher (Hidden from UI) */}
            {false && hasSummaryNumbers && financialSummary && (
              <div
                id="portal-donations-financial-summary"
                className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/80">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-bold mb-0.5">
                    <Coins className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>{tr('إجمالي التبرعات المحصلة', lang)}</span>
                  </div>
                  <div className="text-sm sm:text-base font-black text-slate-900 mt-0.5">
                    <SmartAmount
                      amount={financialSummary.totalCollected}
                      baseCurrencyCode={baseCurrencyCode}
                      lang={lang}
                      displayMode="visitor"
                      layout="stacked"
                      equivalentClassName="text-[10px] font-semibold text-slate-500 mt-0.5"
                    />
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-800 font-bold mb-0.5">
                    <Target className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>{tr('أهداف التمويل النشطة', lang)}</span>
                  </div>
                  <div className="text-sm sm:text-base font-black text-emerald-700 mt-0.5">
                    <SmartAmount
                      amount={financialSummary.totalTarget}
                      baseCurrencyCode={baseCurrencyCode}
                      lang={lang}
                      displayMode="visitor"
                      layout="stacked"
                      equivalentClassName="text-[10px] font-semibold text-emerald-700/80 mt-0.5"
                    />
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200/80">
                  <div className="text-[11px] text-amber-800 font-bold mb-0.5">
                    {tr('ابدأ التبرع (الحد الأدنى)', lang)}
                  </div>
                  <div className="text-sm sm:text-base font-black text-amber-800 mt-0.5">
                    <SmartAmount
                      amount={100}
                      baseCurrencyCode="MAD"
                      lang={lang}
                      displayMode="visitor"
                      layout="stacked"
                      equivalentClassName="text-[10px] font-semibold text-amber-800/80 mt-0.5"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Key Quality Assurances */}
            <div className="pt-1 flex items-center gap-2 flex-wrap">
              <div className="px-3 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>{tr('تحويل مباشر لحسابات ومشاريع الجمعيات', lang)}</span>
              </div>
              <div className="px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                <span>{tr('فرز ذكي حسب دولتك ومدينتك', lang)}</span>
              </div>
            </div>
          </div>

          {/* Prominent CTA Action */}
          <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-4">
            <div className="flex flex-col items-stretch sm:items-end gap-1.5 w-full sm:w-auto">
              <button
                type="button"
                id="btn-explore-donations-page"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDonationsPage();
                }}
                className="w-full sm:w-auto px-8 py-4 bg-orange-500 hover:bg-orange-600 text-white font-black text-sm sm:text-base rounded-2xl shadow-xl shadow-orange-500/25 hover:shadow-2xl hover:scale-[1.01] transition-all flex items-center justify-center gap-3 cursor-pointer active:scale-95 group/btn border border-orange-400/40"
              >
                <span>{tr('استكشف الجمعيات وتبرع الآن', lang)}</span>
                <ArrowLeft className="w-5 h-5 text-white rtl:group-hover/btn:-translate-x-1.5 ltr:rotate-180 ltr:group-hover/btn:translate-x-1.5 transition-transform" />
              </button>
              <span className="text-[11px] text-slate-400 text-center sm:text-end font-medium">
                {tr('انقر للانتقال إلى واجهة الجمعيات والمشاريع التنموية', lang)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default DonationTeaserSection;

