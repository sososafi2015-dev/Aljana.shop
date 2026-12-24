import React, { useEffect, useState } from 'react';
import { Check, Copy, Link2, Share2, Target, X } from 'lucide-react';
import type { AssociationSettings, DonationCampaign, Language } from '../types';
import { tr } from '../i18n/tr';
import { getLocalizedAssociationName, getLocalizedText, hasArabicText } from '../utils/languageEngine';
import { useDynamicTranslations } from '../hooks/useDynamicTranslation';

interface CampaignShareModalProps {
  campaign: DonationCampaign | null;
  settings: AssociationSettings;
  activeTenantId?: string;
  lang: Language;
  onClose: () => void;
}

export function buildCampaignDirectUrl(
  campaign: DonationCampaign,
  activeTenantId?: string
): string {
  const fallbackOrigin = 'https://syomax.com';
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : fallbackOrigin;
  const resolvedTenant =
    (activeTenantId && activeTenantId !== 'portal' ? activeTenantId : '') ||
    campaign.tenantId ||
    campaign.associationId ||
    'tenant_nour';

  try {
    const url = new URL(origin + '/');
    if (resolvedTenant && resolvedTenant !== 'portal') {
      url.searchParams.set('tenant', resolvedTenant);
    }
    url.searchParams.set('campaignId', campaign.id);
    return url.toString();
  } catch {
    return `${origin}/?tenant=${encodeURIComponent(resolvedTenant)}&campaignId=${encodeURIComponent(campaign.id)}`;
  }
}

async function copyTextReliably(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below for restricted iframe contexts
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}

function resolveShareableImageUrl(coverImage?: string): string {
  if (!coverImage) return '';
  const trimmed = coverImage.trim();
  if (!trimmed || trimmed.startsWith('data:')) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${trimmed}`;
  }
  return '';
}

export const CampaignShareModal: React.FC<CampaignShareModalProps> = ({
  campaign,
  settings,
  activeTenantId,
  lang,
  onClose,
}) => {
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [copiedDirectLink, setCopiedDirectLink] = useState(false);

  useEffect(() => {
    setFeedbackMessage(null);
    setCopiedDirectLink(false);
  }, [campaign?.id]);

  useEffect(() => {
    if (!campaign) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [campaign, onClose]);

  const dynTr = useDynamicTranslations(
    [campaign?.title, campaign?.targetProject],
    lang
  );

  if (!campaign) return null;

  const isRtl = lang === 'ar';
  const assocName = getLocalizedAssociationName(settings, lang) || settings.name || '';
  const rawCampaignTitle = getLocalizedText(
    lang,
    campaign.title,
    (campaign as any).titleFr,
    (campaign as any).titleEn
  );
  const rawTargetProject = getLocalizedText(
    lang,
    campaign.targetProject,
    (campaign as any).targetProjectFr,
    (campaign as any).targetProjectEn
  );
  const campaignTitle =
    lang === 'ar'
      ? rawCampaignTitle
      : !hasArabicText(tr(campaign.title, lang))
      ? tr(campaign.title, lang)
      : hasArabicText(rawCampaignTitle)
      ? dynTr(rawCampaignTitle)
      : rawCampaignTitle;
  const targetProject =
    lang === 'ar'
      ? rawTargetProject
      : campaign.targetProject && !hasArabicText(tr(campaign.targetProject, lang))
      ? tr(campaign.targetProject, lang)
      : hasArabicText(rawTargetProject)
      ? dynTr(rawTargetProject)
      : rawTargetProject;

  const directUrl = buildCampaignDirectUrl(campaign, activeTenantId);
  const shareableImageUrl = resolveShareableImageUrl(campaign.coverImage);

  const shareLines = [
    campaignTitle,
    assocName ? `${assocName}` : '',
    targetProject ? `🎯 ${targetProject}` : '',
    directUrl,
    shareableImageUrl ? `🖼️ ${shareableImageUrl}` : '',
  ].filter(Boolean);

  const fullShareText = shareLines.join('\n');
  const socialCompactText = [campaignTitle, assocName ? `(${assocName})` : '', directUrl]
    .filter(Boolean)
    .join('\n');

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(fullShareText)}`;
  const facebookUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(
    directUrl
  )}&quote=${encodeURIComponent(`${campaignTitle}${assocName ? ` — ${assocName}` : ''}`)}`;
  const telegramText = [
    campaignTitle,
    assocName ? `(${assocName})` : '',
    targetProject ? `🎯 ${targetProject}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const telegramUrl = `https://t.me/share/url?url=${encodeURIComponent(
    directUrl
  )}&text=${encodeURIComponent(telegramText)}`;
  const xText = [campaignTitle, assocName ? `— ${assocName}` : '']
    .filter(Boolean)
    .join(' ');
  const xUrl = `https://x.com/intent/tweet?url=${encodeURIComponent(
    directUrl
  )}&text=${encodeURIComponent(xText)}`;

  const handleCopyDirectLink = async () => {
    await copyTextReliably(directUrl);
    setCopiedDirectLink(true);
    setFeedbackMessage(tr('تم نسخ رابط الحملة بنجاح', lang));
    setTimeout(() => {
      setCopiedDirectLink(false);
    }, 3000);
  };

  const handleCopyForSocialApp = async (platform: 'instagram' | 'tiktok') => {
    await copyTextReliably(socialCompactText);
    setFeedbackMessage(
      platform === 'instagram'
        ? tr('تم نسخ رابط الحملة وتفاصيلها بنجاح، يمكنك لصقه الآن في إنستغرام', lang)
        : tr('تم نسخ رابط الحملة وتفاصيلها بنجاح، يمكنك لصقه الآن في تيكتوك', lang)
    );
  };

  return (
    <div
      id={`campaign-share-modal-${campaign.id}`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/65 backdrop-blur-sm animate-fadeIn"
      dir={isRtl ? 'rtl' : 'ltr'}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`share-modal-title-${campaign.id}`}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-700 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Share2 className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h3 id={`share-modal-title-${campaign.id}`} className="text-base sm:text-lg font-extrabold truncate">
                {tr('مشاركة الحملة الخيرية', lang)}
              </h3>
              <p className="text-xs text-emerald-100/90 truncate">
                {tr('شارك هذه الحملة لدعم المشروع والوصول إلى أكبر عدد من المساهمين', lang)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full hover:bg-white/15 text-emerald-100 hover:text-white transition-colors cursor-pointer shrink-0"
            aria-label={tr('إغلاق', lang)}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 sm:p-6 space-y-5 overflow-y-auto">
          {/* Campaign Preview Card */}
          <div className="flex items-center gap-3.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-700 shrink-0 border border-slate-200 dark:border-slate-700">
              <img
                src={
                  campaign.coverImage ||
                  'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=400&q=80'
                }
                alt={campaignTitle}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              {targetProject && (
                <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold max-w-full">
                  <Target className="w-3 h-3 shrink-0" />
                  <span className="truncate">{targetProject}</span>
                </div>
              )}
              <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white line-clamp-2 leading-snug">
                {campaignTitle}
              </h4>
              {assocName && (
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate font-medium">
                  {assocName}
                </p>
              )}
            </div>
          </div>

          {/* Social Platforms Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
            {/* WhatsApp */}
            <a
              id={`share-whatsapp-${campaign.id}`}
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/70 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50 transition-all group cursor-pointer active:scale-95"
            >
              <span className="w-11 h-11 rounded-2xl bg-[#25D366] text-white flex items-center justify-center shadow-md shadow-[#25D366]/25 group-hover:scale-105 transition-transform">
                <svg viewBox="0 0 24 24" className="w-6 h-6 fill-current" aria-hidden="true">
                  <path d="M12.031 2c-5.516 0-9.969 4.453-9.969 9.969 0 1.766.469 3.484 1.344 5l-1.406 5.156 5.281-1.375c1.469.797 3.109 1.219 4.75 1.219 5.516 0 9.969-4.453 9.969-9.969S17.547 2 12.031 2zm5.813 14.125c-.25.703-1.438 1.344-2 1.422-.516.078-1.172.109-1.891-.125-.438-.141-1-.328-1.719-.641-3.016-1.297-4.984-4.344-5.141-4.547-.141-.203-1.219-1.625-1.219-3.094 0-1.469.766-2.188 1.047-2.484.281-.297.609-.375.813-.375.203 0 .406.016.578.016.188 0 .438-.078.688.516.25.609.859 2.094.938 2.25.078.156.125.344.031.547-.094.203-.141.328-.297.5-.141.172-.313.391-.438.516-.156.156-.313.328-.141.641.188.313.813 1.344 1.75 2.172 1.203 1.078 2.219 1.406 2.531 1.563.313.156.5.125.672-.078.188-.203.781-.906.984-1.219.203-.313.406-.266.688-.156.281.109 1.781.844 2.094 1 .313.156.516.234.594.359.078.125.078.734-.172 1.438z" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('واتساب', lang)}
              </span>
            </a>

            {/* Instagram */}
            <a
              id={`share-instagram-${campaign.id}`}
              href="https://www.instagram.com/"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => handleCopyForSocialApp('instagram')}
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-pink-200/80 dark:border-pink-800/50 bg-pink-50/70 hover:bg-pink-100 dark:bg-pink-950/30 dark:hover:bg-pink-900/40 transition-all group cursor-pointer active:scale-95"
            >
              <span
                className="w-11 h-11 rounded-2xl text-white flex items-center justify-center shadow-md shadow-pink-500/25 group-hover:scale-105 transition-transform"
                style={{
                  background:
                    'linear-gradient(135deg, #F58529 0%, #DD2A7B 45%, #8134AF 75%, #515BD4 100%)',
                }}
              >
                <svg viewBox="0 0 24 24" className="w-5 h-5 fill-none stroke-current" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
                  <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                  <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('إنستغرام', lang)}
              </span>
            </a>

            {/* Facebook */}
            <a
              id={`share-facebook-${campaign.id}`}
              href={facebookUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-blue-200/80 dark:border-blue-800/60 bg-blue-50/70 hover:bg-blue-100 dark:bg-blue-950/35 dark:hover:bg-blue-900/45 transition-all group cursor-pointer active:scale-95"
            >
              <span className="w-11 h-11 rounded-2xl bg-[#1877F2] text-white flex items-center justify-center shadow-md shadow-[#1877F2]/25 group-hover:scale-105 transition-transform">
                <svg viewBox="0 0 24 24" className="w-6 h-6 fill-current" aria-hidden="true">
                  <path d="M22 12c0-5.523-4.477-10-10-10S2 6.477 2 12c0 4.991 3.657 9.128 8.438 9.878v-6.987h-2.54V12h2.54V9.797c0-2.506 1.492-3.89 3.777-3.89 1.094 0 2.238.195 2.238.195v2.46h-1.26c-1.243 0-1.63.771-1.63 1.562V12h2.773l-.443 2.89h-2.33v6.988C18.343 21.128 22 16.991 22 12z" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('فايسبوك', lang)}
              </span>
            </a>

            {/* TikTok */}
            <a
              id={`share-tiktok-${campaign.id}`}
              href="https://www.tiktok.com/"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => handleCopyForSocialApp('tiktok')}
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-100/80 hover:bg-slate-200/80 dark:bg-slate-800/80 dark:hover:bg-slate-700 transition-all group cursor-pointer active:scale-95"
            >
              <span className="w-11 h-11 rounded-2xl bg-slate-950 text-white flex items-center justify-center shadow-md shadow-slate-900/25 group-hover:scale-105 transition-transform relative overflow-hidden">
                <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
                  <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('تيكتوك', lang)}
              </span>
            </a>

            {/* Telegram */}
            <a
              id={`share-telegram-${campaign.id}`}
              href={telegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-sky-200/80 dark:border-sky-800/60 bg-sky-50/70 hover:bg-sky-100 dark:bg-sky-950/35 dark:hover:bg-sky-900/45 transition-all group cursor-pointer active:scale-95"
            >
              <span className="w-11 h-11 rounded-2xl bg-[#229ED9] text-white flex items-center justify-center shadow-md shadow-[#229ED9]/25 group-hover:scale-105 transition-transform">
                <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
                  <path d="M21.93 3.24c.3-.95-.46-1.46-1.29-1.12L2.5 9.1c-.87.35-.86 1.07-.15 1.3l4.64 1.45 10.76-6.78c.51-.31.98-.14.59.2L9.63 13.1l-.33 4.86c.48 0 .7-.22.97-.48l2.33-2.26 4.85 3.58c.89.49 1.53.24 1.75-.82l2.73-14.74z" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('تيليغرام', lang)}
              </span>
            </a>

            {/* X (Twitter) */}
            <a
              id={`share-x-${campaign.id}`}
              href={xUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-center justify-center gap-2 p-3.5 rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-slate-100/90 hover:bg-slate-200/90 dark:bg-slate-800/90 dark:hover:bg-slate-700 transition-all group cursor-pointer active:scale-95"
            >
              <span className="w-11 h-11 rounded-2xl bg-black text-white flex items-center justify-center shadow-md shadow-black/25 group-hover:scale-105 transition-transform">
                <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
              </span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {tr('إكس', lang)}
              </span>
            </a>
          </div>

          {/* Direct Campaign Link + Copy Link Action */}
          <div className="space-y-2">
            <label
              htmlFor={`share-direct-url-${campaign.id}`}
              className="flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300"
            >
              <Link2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>{tr('رابط الحملة المباشر', lang)}</span>
            </label>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                id={`share-direct-url-${campaign.id}`}
                type="text"
                readOnly
                value={directUrl}
                onFocus={(e) => e.currentTarget.select()}
                dir="ltr"
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 font-mono truncate outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                id={`share-copy-link-${campaign.id}`}
                onClick={handleCopyDirectLink}
                className={`px-4 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer active:scale-95 ${
                  copiedDirectLink
                    ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/25'
                    : 'bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white shadow-sm'
                }`}
              >
                {copiedDirectLink ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>{tr('تم النسخ', lang)}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    <span>{tr('نسخ الرابط', lang)}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Copy / Share Confirmation Banner */}
          {feedbackMessage && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm font-bold animate-fadeIn"
            >
              <span className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <Check className="w-3.5 h-3.5" />
              </span>
              <span>{feedbackMessage}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
