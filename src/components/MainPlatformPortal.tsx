import React, { useState, useEffect, useRef, Suspense } from 'react';
import { lazyWithRetry, SafeBoundary } from '../utils/lazyWithRetry';
import { createPortal } from 'react-dom';
import { 
  Building2, 
  Sparkles, 
  ShieldCheck, 
  Users, 
  ArrowLeft, 
  ArrowRight,
  Home,
  Search, 
  MapPin, 
  Globe, 
  CreditCard, 
  ExternalLink, 
  HeartHandshake, 
  Lock, 
  BarChart3,
  Award,
  Layers,
  ChevronLeft,
  LogIn,
  FolderKanban,
  Coins,
  MessageCircle,
  Heart,
  LayoutDashboard,
  Play,
  Video,
  Vote,
  X
} from 'lucide-react';
import { getPublicPortalTenants, MASTER_TEMPLATE_TENANT_ID } from '../tenantStorage';
import { getStoredCampaigns } from '../storage';
import { campaignsApi } from '../api/campaignsApi';
import {
  getPortalSettings,
  fetchPortalSettings,
  PORTAL_SETTINGS_EVENT,
  DEFAULT_PORTAL_SETTINGS,
  DEFAULT_WATCH_VIDEOS_COLORS
} from '../portalSettingsStorage';
import { AssociationTenant, DonationCampaign, PlatformPortalSettings, Language } from '../types';
import { DonationTeaserSection, PortalDonationsSummary } from './DonationTeaserSection';
import { usePlatformIdentity } from '../api/platformIdentityApi';
import { hexToRgba } from './WatchVideosColorSettingsPanel';
import { SmartAmount, VisitorCurrencySelector } from './SmartAmount';
import { useCurrency } from '../context/CurrencyContext';
import { getCurrencyFullName, getCurrencyLabel, resolveAssociationCurrency } from '../utils/currencyEngine';
import { useLanguage } from '../context/LanguageContext';
import { LanguageSwitcher } from './LanguageSwitcher';
import { tr } from '../i18n/tr';
import {
  getLocalizedAssociationName,
  getLocalizedAssociationTagline,
  getLocalizedCityName,
  getLocalizedCountryName,
} from '../utils/languageEngine';
import type { PublicInfoPageKey } from './PublicInfoPages';
import { getPageSeoMetadata, normalizeSeoLang, type PublicPageKey } from '../seo/seoRegistry';

const DonationProjectsPage = lazyWithRetry(() =>
  import('./DonationProjectsPage').then((m) => ({ default: m.DonationProjectsPage }))
);
const PlatformSupportModal = lazyWithRetry(() =>
  import('./PlatformSupportModal').then((m) => ({ default: m.PlatformSupportModal }))
);
const PlatformTutorialsSection = lazyWithRetry(() =>
  import('./PlatformTutorialsSection').then((m) => ({ default: m.PlatformTutorialsSection }))
);
const PublicInfoPages = lazyWithRetry(() =>
  import('./PublicInfoPages').then((m) => ({ default: m.PublicInfoPages }))
);

class WatchVideosErrorBoundary extends React.Component<
  { children: React.ReactNode; onClose: () => void; lang: Language },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode; onClose: () => void; lang: Language }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.error('WatchVideos modal error caught safely:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-8 sm:p-12 text-center bg-white rounded-3xl border border-slate-200 space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto">
            <Video className="w-7 h-7" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h3 className="text-base sm:text-lg font-black text-slate-900">
              {tr('تعذر عرض قسم الفيديوهات مؤقتاً', this.props.lang)}
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              {tr('حدث خلل تقني غير متوقع أثناء تحميل قائمة الفيديوهات. يمكنك المحاولة مجدداً أو العودة إلى الصفحة الرئيسية.', this.props.lang)}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false })}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer"
            >
              {tr('إعادة المحاولة', this.props.lang)}
            </button>
            <button
              type="button"
              onClick={this.props.onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold transition-colors cursor-pointer"
            >
              {tr('الرجوع إلى الصفحة الرئيسية للمنصة', this.props.lang)}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface MainPlatformPortalProps {
  onSelectTenant: (tenantId: string, fromDonations?: boolean) => void;
  onOpenCreateWizard: () => void;
  onOpenMasterAdmin: () => void;
  onOpenLoginModal?: () => void;
  onDirectDonate?: (assoc: AssociationTenant) => void;
  initialDonationsOpen?: boolean;
  onDonationsPageOpenChange?: (isOpen: boolean) => void;
  activePublicPage?: PublicPageKey;
  onNavigatePublicPage?: (page: PublicPageKey) => void;
}

export const MainPlatformPortal: React.FC<MainPlatformPortalProps> = ({
  onSelectTenant,
  onOpenCreateWizard,
  onOpenMasterAdmin,
  onOpenLoginModal,
  onDirectDonate,
  initialDonationsOpen = false,
  onDonationsPageOpenChange,
  activePublicPage = 'home',
  onNavigatePublicPage,
}) => {
  // Only the Master Template "جمعية النور للتنمية والتضامن" is shown on the public portal
  const tenants = getPublicPortalTenants();
  const { visitorCurrency } = useCurrency();
  const { lang, dir } = useLanguage();
  const [searchQuery, setSearchQuery] = useState('');
  const [cityFilter, setCityFilter] = useState('all');
  const [portalSettings, setPortalSettings] = useState<PlatformPortalSettings>(getPortalSettings);
  const [isDonationsPageOpen, setIsDonationsPageOpen] = useState<boolean>(initialDonationsOpen);
  const [isSupportModalOpen, setIsSupportModalOpen] = useState<boolean>(false);
  const SHOW_MAIN_PORTAL_WATCH_VIDEOS_SECTION = false;
  const [isWatchVideosOpen, setIsWatchVideosOpen] = useState<boolean>(false);
  const { identity: platformIdentity } = usePlatformIdentity();
  const [campaignsByTenant, setCampaignsByTenant] = useState<Record<string, DonationCampaign[]>>(() => {
    const map: Record<string, DonationCampaign[]> = {};
    for (const t of getPublicPortalTenants()) {
      map[t.id] = getStoredCampaigns(t.id);
    }
    return map;
  });

  // Secret Master Admin Reveal Trigger: hidden by default for users.
  // Only revealed after clicking the platform name «SYOMAX منصة العمل الجمعوي» 5 consecutive times.
  const [showMasterAdminEntry, setShowMasterAdminEntry] = useState<boolean>(false);
  const brandClickCountRef = useRef<number>(0);
  const lastBrandClickTimeRef = useRef<number>(0);
  const autoHideTimerRef = useRef<NodeJS.Timeout | null>(null);

  const handleBrandSecretClick = (e?: React.MouseEvent | React.TouchEvent) => {
    const now = Date.now();
    // If more than 4 seconds passed since last click, start fresh count at 1
    if (now - lastBrandClickTimeRef.current > 4000) {
      brandClickCountRef.current = 1;
    } else {
      brandClickCountRef.current += 1;
    }
    lastBrandClickTimeRef.current = now;

    // After 5 consecutive clicks on the platform name, reveal the admin button
    if (brandClickCountRef.current >= 5) {
      setShowMasterAdminEntry(true);
      brandClickCountRef.current = 0;

      // Reset any active auto-hide timer
      if (autoHideTimerRef.current) {
        clearTimeout(autoHideTimerRef.current);
      }

      // Automatically hide the button again after 5 minutes of inactivity
      autoHideTimerRef.current = setTimeout(() => {
        setShowMasterAdminEntry(false);
      }, 300000);
    }
  };

  useEffect(() => {
    return () => {
      if (autoHideTimerRef.current) {
        clearTimeout(autoHideTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setIsDonationsPageOpen(initialDonationsOpen);
  }, [initialDonationsOpen]);

  // Lock background scroll & handle Escape safely while the Watch Videos gallery modal is open
  useEffect(() => {
    if (!isWatchVideosOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // If an individual video player modal is open on top, let it close first
        if (document.getElementById('immersive-video-viewer-modal')) return;
        setIsWatchVideosOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isWatchVideosOpen]);

  const handleOpenDonations = () => {
    setIsDonationsPageOpen(true);
    onDonationsPageOpenChange?.(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCloseDonations = () => {
    setIsDonationsPageOpen(false);
    onDonationsPageOpenChange?.(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleScrollToHome = () => {
    setSearchQuery('');
    setCityFilter('all');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenWhatsApp = () => {
    const rawNumber = String(platformIdentity?.whatsapp || '00212718861646');
    // Clean to digits only, stripping +, 00, spaces, dashes
    const cleanDigits = rawNumber.replace(/[\s\-\(\)\.]/g, '').replace(/^\+|^00/, '');
    const message = encodeURIComponent(`السلام عليكم ورحمة الله، أتواصل معكم بخصوص ${platformIdentity?.platformName || 'SYOMAX منصة العمل الجمعوي'}`);
    const whatsappUrl = `https://wa.me/${cleanDigits}?text=${message}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  };

  // Synchronize portal settings with backend database
  useEffect(() => {
    fetchPortalSettings().then((fresh) => {
      setPortalSettings(fresh);
    });

    const handleSettingsChange = (e: any) => {
      if (e.detail) {
        setPortalSettings(e.detail);
      } else {
        setPortalSettings(getPortalSettings());
      }
    };

    window.addEventListener(PORTAL_SETTINGS_EVENT, handleSettingsChange);
    return () => window.removeEventListener(PORTAL_SETTINGS_EVENT, handleSettingsChange);
  }, []);

  // Hydrate campaigns for portal associations from backend/storage so funding targets & collected amounts stay live
  useEffect(() => {
    let cancelled = false;
    const tenantIds = tenants.map((t) => t.id);
    Promise.all(
      tenantIds.map(async (tid) => {
        try {
          const list = await campaignsApi.getCampaigns(tid);
          return [tid, list] as const;
        } catch {
          return [tid, getStoredCampaigns(tid)] as const;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, DonationCampaign[]> = {};
      for (const [tid, list] of entries) {
        next[tid] = list;
      }
      setCampaignsByTenant(next);
    });
    return () => {
      cancelled = true;
    };
  }, [tenants.length]);

  const visibility = portalSettings.visibility || DEFAULT_PORTAL_SETTINGS.visibility;
  const texts = portalSettings.texts || DEFAULT_PORTAL_SETTINGS.texts;

  // Render dedicated SEO/GEO public informational pages (/about, /features, /associations, /faq, /contact)
  if (
    activePublicPage === 'about' ||
    activePublicPage === 'features' ||
    activePublicPage === 'associations' ||
    activePublicPage === 'faq' ||
    activePublicPage === 'contact'
  ) {
    return (
      <SafeBoundary label="PublicInfoPages">
        <Suspense fallback={<div className="min-h-screen bg-slate-50 flex items-center justify-center"><div className="w-9 h-9 rounded-full border-4 border-emerald-600 border-t-transparent animate-spin" /></div>}>
          <PublicInfoPages
            page={activePublicPage as PublicInfoPageKey}
            onNavigatePage={(target) => {
              if (target === 'donations') {
                handleOpenDonations();
              } else if (target === 'association_template') {
                onSelectTenant(MASTER_TEMPLATE_TENANT_ID);
              } else {
                onNavigatePublicPage?.(target);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }}
            onOpenCreateWizard={onOpenCreateWizard}
            onOpenCertifiedTemplate={() => onSelectTenant(MASTER_TEMPLATE_TENANT_ID)}
            onSelectTenant={(tid) => onSelectTenant(tid)}
            publicTenants={tenants}
            whatsappNumber={platformIdentity?.whatsapp}
          />
        </Suspense>
      </SafeBoundary>
    );
  }

  // If user opens the dedicated donations page, render the full dedicated page
  if (isDonationsPageOpen || activePublicPage === 'donations') {
    return (
      <SafeBoundary label="DonationProjectsPage">
        <Suspense fallback={<div className="min-h-screen bg-slate-50 flex items-center justify-center"><div className="w-9 h-9 rounded-full border-4 border-emerald-600 border-t-transparent animate-spin" /></div>}>
          <DonationProjectsPage
            onBackToHome={handleCloseDonations}
            onSelectTenant={(tenantId) => onSelectTenant(tenantId, true)}
            onDirectDonate={onDirectDonate}
            customTitle={texts.donationsSectionTitle}
            customDescription={texts.donationsSectionDesc}
            coverImage={texts.donationsSectionCoverImage}
            coverOverlayOpacity={texts.donationsSectionCoverOverlayOpacity}
          />
        </Suspense>
      </SafeBoundary>
    );
  }

  // Extract unique cities
  const cities = Array.from(new Set(tenants.map((t) => t.city).filter(Boolean)));

  // Filtered tenants
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTenants = tenants.filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const matchesSearch =
      !visibility.searchFilter ||
      !normalizedQuery ||
      String(t.name || '').toLowerCase().includes(normalizedQuery) ||
      String(t.city || '').toLowerCase().includes(normalizedQuery) ||
      String(t.country || '').toLowerCase().includes(normalizedQuery) ||
      String(t.tagline || '').toLowerCase().includes(normalizedQuery);

    const matchesCity = !visibility.cityFilter || cityFilter === 'all' || t.city === cityFilter;
    return matchesSearch && matchesCity;
  });

  const masterTemplate = tenants.find((t) => t.isTemplate || t.id === MASTER_TEMPLATE_TENANT_ID) || tenants[0];

  const localizedCurrencyName = getCurrencyFullName(visitorCurrency, lang);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col" dir={dir}>
      {/* ================= TOP ANNOUNCEMENT BAR ================= */}
      {visibility.announcementBar && (
        <div className="bg-slate-900 text-slate-300 text-xs py-2 px-4 border-b border-slate-800">
          <div className="max-w-7xl mx-auto flex items-center justify-between">
            <div className="flex items-center">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                {tr(texts.announcementBadge || 'SaaS Multi-Tenant', lang)}
              </span>
            </div>

            <div className="flex items-center gap-3">
              {false && masterTemplate && (
                <button
                  id="btn-portal-topbar-app-interface"
                  onClick={() => onSelectTenant(masterTemplate.id)}
                  className="text-[11px] font-black text-emerald-300 hover:text-emerald-200 transition-colors flex items-center gap-1.5 cursor-pointer bg-emerald-950/80 px-2.5 py-1 rounded-lg border border-emerald-500/40"
                  title={tr('الانتقال إلى واجهة التطبيق الرئيسية', lang)}
                >
                  <LayoutDashboard className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{tr('تصفح واجهة التطبيق', lang)}</span>
                </button>
              )}
              {onOpenLoginModal && (
                <>
                  <button
                    onClick={onOpenLoginModal}
                    className="text-[11px] font-bold text-amber-300 hover:text-amber-200 transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>{tr('تسجيل الدخول', lang)}</span>
                  </button>
                  {showMasterAdminEntry && <span className="text-slate-600 text-xs">•</span>}
                </>
              )}
              {showMasterAdminEntry && (
                <button
                  id="btn-portal-topbar-master-admin"
                  onClick={onOpenMasterAdmin}
                  className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 transition-colors flex items-center gap-1.5 cursor-pointer animate-fade-in"
                  title={tr('دخول إلى لوحة الإدارة', lang)}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{tr('دخول إلى لوحة الإدارة', lang)}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= MAIN NAVIGATION HEADER ================= */}
      {visibility.mainHeader && (
        <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 sticky top-0 z-40 shadow-sm">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between gap-2">
            {/* Logo & Platform Name «SYOMAX منصة العمل الجمعوي» (Click 5 times consecutively to reveal Admin Button) */}
            <div
              onClick={handleBrandSecretClick}
              className="flex items-center gap-2.5 sm:gap-3.5 cursor-pointer select-none group touch-manipulation active:scale-[0.98] transition-transform"
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  handleBrandSecretClick();
                }
              }}
              title=""
            >
              {(platformIdentity?.platformLogo || portalSettings.logoUrl || texts.platformLogoUrl) ? (
                <div className="h-12 w-12 sm:h-14 sm:w-14 md:h-16 md:w-16 rounded-full bg-white border-2 border-emerald-500/30 shadow-md shadow-emerald-900/10 flex items-center justify-center p-1 shrink-0 overflow-hidden transition-all duration-300 group-hover:scale-105 group-hover:border-emerald-600 group-hover:shadow-lg group-active:scale-95">
                  <img
                    src={platformIdentity?.platformLogo || portalSettings.logoUrl || texts.platformLogoUrl || '/syomax-logo.jpg'}
                    alt={tr(texts.headerBrandName || platformIdentity?.platformName || 'شعار المنصة', lang)}
                    className="w-full h-full object-contain rounded-full select-none pointer-events-none"
                    referrerPolicy="no-referrer"
                    loading="eager"
                    onError={(e) => {
                      if (!e.currentTarget.src.endsWith('/syomax-logo.jpg')) {
                        e.currentTarget.src = '/syomax-logo.jpg';
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-gradient-to-tr from-emerald-600 to-teal-600 text-white flex items-center justify-center font-black shadow-md shadow-emerald-600/20 shrink-0 group-active:scale-95">
                  <Building2 className="w-6 h-6 sm:w-7 sm:h-7" />
                </div>
              )}
                <div>
                <div className="text-base sm:text-lg font-black text-slate-900 flex items-center gap-1.5 leading-tight group-hover:text-emerald-950 transition-colors">
                  <span>{tr(texts.headerBrandName || platformIdentity?.platformName || 'SYOMAX منصة العمل الجمعوي', lang)}</span>
                  <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 rounded text-[10px] font-black">
                    PRO
                  </span>
                </div>
                <p className="text-[11px] sm:text-xs text-slate-500 font-medium hidden sm:block mt-0.5">{tr(texts.headerBrandTagline || 'منظومة رقمية شاملة لإدارة وتطوير العمل الجمعوي', lang)}</p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 sm:gap-2.5">
              {/* Quick link to Donations & Development Projects */}
              {(visibility.donationsSection ?? true) && (
                <button
                  id="btn-portal-header-donations"
                  onClick={handleOpenDonations}
                  className="hidden md:flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-xl transition-colors border border-emerald-200 cursor-pointer"
                  title={tr('تبرع وشارك في مشاريع التنمية', lang)}
                >
                  <HeartHandshake className="w-4 h-4 text-emerald-600" />
                  <span>{tr('مشاريع التنمية والتبرع', lang)}</span>
                </button>
              )}

              {/* Top Language Switcher & Visitor Currency Selector */}
              <LanguageSwitcher variant="light" compact id="btn-portal-language-switcher" />
              <VisitorCurrencySelector lang={lang} variant="light" compact />

              {/* Prominent Login Button for existing owners & admins (Hidden from main portal header) */}
              {false && onOpenLoginModal && (
                <button
                  id="btn-portal-header-login"
                  onClick={onOpenLoginModal}
                  className="px-3 sm:px-4 py-2 sm:py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs sm:text-sm font-black rounded-xl border border-emerald-300 hover:border-emerald-400 transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer shadow-xs active:scale-95"
                  title={tr('تسجيل الدخول للجمعيات المسجلة', lang)}
                >
                  <LogIn className="w-4 h-4 text-emerald-700" />
                  <span>{tr('تسجيل الدخول', lang)}</span>
                </button>
              )}

              {/* Secret Admin Button revealed only after 5 clicks on platform name */}
              {showMasterAdminEntry && (
                <button
                  id="btn-portal-header-master-admin"
                  onClick={onOpenMasterAdmin}
                  className="flex items-center gap-1.5 px-3 py-2 sm:py-2.5 text-xs font-black text-emerald-950 bg-emerald-100 hover:bg-emerald-200 border-2 border-emerald-400/80 rounded-xl transition-all cursor-pointer shadow-md shadow-emerald-600/15 active:scale-95 animate-fade-in whitespace-nowrap"
                  title={tr('دخول إلى لوحة الإدارة', lang)}
                >
                  <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>{tr('دخول إلى لوحة الإدارة', lang)}</span>
                </button>
              )}

              {/* WhatsApp Contact Button */}
              <button
                id="btn-portal-header-whatsapp"
                onClick={handleOpenWhatsApp}
                className="px-3 sm:px-4 py-2 sm:py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-xs sm:text-sm font-black rounded-xl shadow-md shadow-emerald-500/20 hover:shadow-emerald-500/30 transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer active:scale-95 shrink-0"
                title={`${tr('تواصل معنا', lang)}: ${platformIdentity?.whatsapp || '00212718861646'}`}
              >
                <MessageCircle className="w-4 h-4 fill-white/20 shrink-0" />
                <span>{tr('تواصل معنا', lang)}</span>
              </button>

              {/* The Big Glowing Create Button (Hidden from main portal header) */}
              {false && (
                <button
                  onClick={onOpenCreateWizard}
                  className="px-3.5 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs sm:text-sm font-black rounded-xl shadow-md shadow-emerald-600/25 hover:shadow-emerald-600/35 transition-all flex items-center gap-1.5 sm:gap-2 group cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-emerald-200 group-hover:rotate-12 transition-transform shrink-0" />
                  <span>{tr(texts.createAssociationButtonText || 'إنشاء منصة للجمعية', lang)}</span>
                </button>
              )}
            </div>
          </div>
        </header>
      )}

      {/* ================= HERO SECTION ================= */}
      {visibility.heroSection && (
        <section
          style={{
            background: portalSettings.theme?.heroGradientStart && portalSettings.theme?.heroGradientEnd
              ? `linear-gradient(to bottom, ${portalSettings.theme.heroGradientStart}, ${portalSettings.theme.heroGradientEnd})`
              : undefined,
          }}
          className="relative overflow-hidden bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950 text-white py-16 sm:py-24 px-4 sm:px-6 lg:px-8"
        >
          {texts.heroBackgroundImage && (
            <img
              src={texts.heroBackgroundImage}
              alt="Hero background"
              className="absolute inset-0 w-full h-full object-cover pointer-events-none"
              style={{ opacity: (texts.heroBackgroundOverlayOpacity ?? 35) / 100 }}
            />
          )}
          {/* Glow ambient effects */}
          <div className="absolute top-0 right-1/4 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute bottom-0 left-1/4 w-96 h-96 bg-teal-500/10 rounded-full blur-3xl pointer-events-none" />

          <div className="max-w-4xl mx-auto text-center relative z-10 space-y-6">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-bold mb-2">
              <Sparkles className="w-4 h-4" />
              <span>{tr(texts.heroBadge || 'نظام مستقل لكل جمعية • Multi-Tenant & Multi-User Architecture', lang)}</span>
            </div>

            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-black text-white tracking-tight leading-tight sm:leading-snug">
              {tr(texts.heroTitleLine1 || 'أنشئ منصة رقمية متكاملة لجمعيتك', lang)}
              <br />
              <span className="bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-400 bg-clip-text text-transparent">
                {tr(texts.heroTitleHighlight || 'خلال دقيقة واحدة فقط', lang)}
              </span>
            </h1>

            <p className="text-sm sm:text-lg text-slate-300 max-w-2xl mx-auto leading-relaxed">
              {tr(
                texts.heroDescription ||
                  'المنصة تتيح لأي جمعية الحصول فوراً على نسخة إلكترونية مستقلة بالكامل مبنية على هيكل وتصميم قالب «جمعية النور للتنمية والتضامن»، مع لوحة تحكم إدارية خاصة، إدارة مالية شفافة، بطاقات منخرطين، وعزل تام لقواعد البيانات.',
                lang
              )}
            </p>

            <div className="pt-4 flex flex-col sm:flex-row items-center justify-center gap-3.5">
              <button
                onClick={onOpenCreateWizard}
                className="w-full sm:w-auto px-8 py-4 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-white font-black text-sm sm:text-base rounded-2xl shadow-xl shadow-emerald-500/30 hover:shadow-emerald-500/40 transition-all flex items-center justify-center gap-2.5 group cursor-pointer"
              >
                <Sparkles className="w-5 h-5" />
                <span>{tr(texts.heroCtaButtonText || 'إنشاء منصة احترافية للجمعية الآن', lang)}</span>
                <ArrowLeft className="w-4 h-4 rtl:group-hover:-translate-x-1 ltr:rotate-180 ltr:group-hover:translate-x-1 transition-transform" />
              </button>

              {onOpenLoginModal && (
                <button
                  id="btn-portal-hero-login"
                  onClick={onOpenLoginModal}
                  className="w-full sm:w-auto px-6 py-4 bg-slate-800/90 hover:bg-emerald-950/60 text-emerald-300 hover:text-emerald-200 border border-slate-700 hover:border-emerald-500/50 font-black text-sm sm:text-base rounded-2xl transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg active:scale-95"
                >
                  <LogIn className="w-4 h-4 text-emerald-400" />
                  <span>{tr('تسجيل الدخول إلى منصتك', lang)}</span>
                </button>
              )}

              {masterTemplate && (
                <button
                  id="btn-portal-hero-app-interface"
                  onClick={() => onSelectTenant(masterTemplate.id)}
                  className="w-full sm:w-auto px-7 py-4 bg-emerald-600 hover:bg-emerald-500 text-white border-2 border-emerald-400/80 font-black text-sm sm:text-base rounded-2xl transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-600/30 active:scale-95"
                >
                  <LayoutDashboard className="w-5 h-5 text-emerald-200" />
                  <span>{tr('تصفح واجهة القالب (النموذج المعتمد)', lang)}</span>
                  <ArrowLeft className="w-4 h-4 ltr:rotate-180" />
                </button>
              )}
            </div>

            {/* Quick Metrics Badges */}
            {visibility.heroMetrics && (
              <div className="pt-10 grid grid-cols-2 sm:grid-cols-4 gap-4 text-slate-300 max-w-3xl mx-auto">
                <div className="p-3 bg-white/5 border border-white/10 rounded-2xl backdrop-blur-sm">
                  <div className="text-xl sm:text-2xl font-black text-emerald-400">{tenants.length}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{tr('جمعيات منضمة', lang)}</div>
                </div>
                <div className="p-3 bg-white/5 border border-white/10 rounded-2xl backdrop-blur-sm">
                  <div className="text-xl sm:text-2xl font-black text-teal-400">100%</div>
                  <div className="text-xs text-slate-400 mt-0.5">{tr('عزل تام للبيانات', lang)}</div>
                </div>
                <div className="p-3 bg-white/5 border border-white/10 rounded-2xl backdrop-blur-sm">
                  <div className="text-xl sm:text-2xl font-black text-cyan-400">24/7</div>
                  <div className="text-xs text-slate-400 mt-0.5">{tr('وصول واستقرار سحابي', lang)}</div>
                </div>
                <div className="p-3 bg-white/5 border border-white/10 rounded-2xl backdrop-blur-sm">
                  <div className="text-xl sm:text-2xl font-black text-amber-400">{tr('دقيقة 1', lang)}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{tr('سرعة التدشين', lang)}</div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ================= MASTER TEMPLATE SHOWCASE ================= */}
      {/* مخفي بطلب المستخدم لمنع تكرار حقل النموذج المعتمد دون حذفه من الكود أو قاعدة البيانات */}
      {false && visibility.masterTemplateShowcase && masterTemplate && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 -mt-8 relative z-20">
          <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-xl border border-slate-200/80 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-amber-500 to-amber-600 text-white flex items-center justify-center flex-shrink-0 shadow-lg shadow-amber-500/30">
                <Award className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-base sm:text-lg font-black text-slate-900">
                    {masterTemplate.name}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-amber-100 text-amber-800 border border-amber-300">
                    {tr(texts.masterTemplateBadge || 'القالب الأساسي المعتمد (Master Template)', lang)}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-2xl">
                  {tr(texts.masterTemplateDescription || 'هذا هو النموذج والتصميم الذي يُستنسخ منه هيكل كل جمعية جديدة تسجل في المنصة. يحتوي على أقسام الأنشطة الميدانية، الدفتر المالي للشفافية، بطاقات الانخراط برمز QR، وحملات التبرع.', lang)}
                </p>
              </div>
            </div>

            <button
              onClick={() => onSelectTenant(masterTemplate.id)}
              className="w-full md:w-auto px-6 py-3.5 bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 flex-shrink-0 cursor-pointer active:scale-95"
            >
              <span>{tr(texts.masterTemplateButtonText || 'معاينة وتصفح القالب الأساسي', lang)}</span>
              <ExternalLink className="w-4 h-4 text-emerald-400" />
            </button>
          </div>
        </section>
      )}

      {/* ================= ASSOCIATIONS DIRECTORY / CATALOG ================= */}
      {visibility.catalogSection && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 lg:py-12 flex-1 space-y-6 sm:space-y-8">
          {/* Section Header & Filters */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap mb-2">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-700 text-xs font-black shadow-xs">
                  <Award className="w-4 h-4 text-amber-600" />
                  <span>{tr(texts.catalogBadge || 'القالب الأساسي المعتمد • Master Template', lang)}</span>
                </div>
                <button
                  type="button"
                  id="btn-back-to-home-catalog-header"
                  onClick={handleScrollToHome}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-slate-100 hover:bg-emerald-50 active:bg-emerald-100 text-slate-700 hover:text-emerald-800 border border-slate-200 hover:border-emerald-300 text-xs font-bold transition-all cursor-pointer shadow-xs active:scale-95 group"
                  title={tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}
                >
                  <ArrowRight className="w-3.5 h-3.5 text-emerald-600 rtl:group-hover:translate-x-0.5 ltr:rotate-180 ltr:group-hover:-translate-x-0.5 transition-transform shrink-0" />
                  <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}</span>
                </button>
              </div>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight text-slate-900 leading-tight">
                {tr(texts.catalogTitle || 'النموذج المعتمد بالواجهة العامة للمنصة', lang)}
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl leading-relaxed font-medium">
                {tr(texts.catalogDescription || 'تُعرض حصريًا «جمعية النور للتنمية والتضامن» كقالب أساسي معتمد، بينما تبقى منصات الجمعيات المنشأة من طرف المستخدمين خاصة ومستقلة وتُدار حصريًا عبر الإدارة العامة (Super Admin).', lang)}
              </p>
            </div>

            {/* Search & City Filter */}
            <div className="flex items-center gap-2.5 flex-wrap">
              {visibility.searchFilter && (
                <div className="relative min-w-[220px] sm:min-w-[260px]">
                  <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={tr(texts.searchPlaceholder || 'ابحث عن جمعية بالاسم أو المدينة...', lang)}
                    className="w-full pe-3 ps-9 py-2.5 text-xs sm:text-sm bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-500 shadow-sm"
                  />
                </div>
              )}

              {visibility.cityFilter && cities.length > 0 && (
                <select
                  value={cityFilter}
                  onChange={(e) => setCityFilter(e.target.value)}
                  className="px-3.5 py-2.5 text-xs sm:text-sm bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-500 shadow-sm font-medium cursor-pointer"
                >
                  <option value="all">{tr('كل المدن', lang)}</option>
                  {cities.map((city) => (
                    <option key={city} value={city}>
                      {getLocalizedCityName(city, undefined, lang)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Association Cards Display - Symmetrical and Balanced on Computer & Tablet */}
          {filteredTenants.length === 0 ? (
            <div className="col-span-full py-16 text-center bg-white rounded-3xl border border-slate-200 p-8 shadow-sm">
              <Building2 className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <h3 className="text-base font-bold text-slate-700">{tr('لم يتم العثور على جمعيات مطابقة للبحث', lang)}</h3>
              <p className="text-xs text-slate-400 mt-1">{tr('جرب تغيير كلمات البحث أو اختر "كل المدن".', lang)}</p>
            </div>
          ) : filteredTenants.length === 1 ? (
            /* ================= SINGLE SHOWCASE CARD (BALANCED WITH DONATIONS SECTION) ================= */
            (() => {
              const assoc = filteredTenants[0];
              const isTemplate = assoc.isTemplate || assoc.id === MASTER_TEMPLATE_TENANT_ID;
              const isInactive = assoc.status === 'inactive';
              const localizedAssocName = getLocalizedAssociationName(assoc, lang);
              const showcaseDisplayTitle = isTemplate
                ? tr('قالب أساسي لمنصة الجمعيات', lang)
                : localizedAssocName;
              const localizedTagline = getLocalizedAssociationTagline(assoc, lang);
              const localizedCity = getLocalizedCityName(assoc.city, assoc.country, lang);
              const localizedCountry = getLocalizedCountryName(assoc.country, lang);

              return (
                <div
                  key={assoc.id}
                  className="w-full bg-white rounded-3xl border border-amber-300/80 shadow-xl hover:shadow-2xl transition-all duration-300 overflow-hidden ring-2 ring-amber-400/20 flex flex-col md:grid md:grid-cols-12 min-h-[380px] lg:min-h-[420px]"
                >
                  {/* Visual Media Column (Desktop & Tablet) */}
                  <div className="md:col-span-5 lg:col-span-5 relative min-h-[260px] sm:min-h-[300px] md:min-h-full overflow-hidden bg-slate-900 group">
                    <img
                      src={assoc.bannerImageUrl || 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1200&q=80'}
                      alt={localizedAssocName}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-700"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t md:bg-gradient-to-l from-slate-950/90 via-slate-950/40 to-transparent" />
                    
                    {/* Status & Template Badges */}
                    <div className="absolute top-4 left-4 right-4 flex items-center justify-between gap-2 z-10">
                      <span className="px-3 py-1 rounded-full text-xs font-black bg-amber-500 text-white shadow-md flex items-center gap-1.5 border border-amber-400/40">
                        <Award className="w-3.5 h-3.5" />
                        <span>{tr('النموذج الأساسي المعتمد', lang)}</span>
                      </span>

                      <span
                        className={`px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 shadow-md ${
                          isInactive
                            ? 'bg-rose-600 text-white'
                            : 'bg-emerald-600 text-white'
                        }`}
                      >
                        {isInactive ? (
                          <>
                            <span className="w-2 h-2 rounded-full bg-white" />
                            <span>{tr('🔴 معطلة', lang)}</span>
                          </>
                        ) : (
                          <>
                            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                            <span>{tr('🟢 مفعلة ونشطة', lang)}</span>
                          </>
                        )}
                      </span>
                    </div>

                    {/* Location Badge */}
                    <div className="absolute bottom-4 start-4 text-white text-xs font-semibold flex items-center gap-1.5 bg-slate-900/80 px-3 py-1.5 rounded-xl backdrop-blur-md border border-white/10 z-10">
                      <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>{localizedCity}, {localizedCountry}</span>
                    </div>
                  </div>

                  {/* Information & Action Column */}
                  <div className="md:col-span-7 lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between space-y-6">
                    <div className="space-y-3">
                      {/* Pill tags */}
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{tr('عزل تام لقواعد البيانات', lang)}</span>
                        </span>
                        <span className="px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
                          {tr('نموذج استرشادي مرجعي', lang)}
                        </span>
                      </div>

                      {/* Association Title */}
                      <h3 className="text-2xl sm:text-3xl font-black text-slate-900 leading-tight">
                        {showcaseDisplayTitle}
                      </h3>

                      {/* Tagline / Description */}
                      <p className="text-sm sm:text-base text-slate-600 leading-relaxed font-medium">
                        {tr(localizedTagline || texts.masterTemplateDescription || 'هذا هو النموذج والتصميم الذي يُستنسخ منه هيكل كل جمعية جديدة تسجل في المنصة. يحتوي على أقسام الأنشطة الميدانية، الدفتر المالي للشفافية، بطاقات الانخراط برمز QR، وحملات التبرع والتصويت.', lang)}
                      </p>

                      {/* Live Financial & Campaigns Metrics (Updates immediately with VisitorCurrencySelector) - Hidden on Master Template only */}
                      {!isTemplate && (() => {
                        const assocCurr = resolveAssociationCurrency(null, assoc);
                        const assocCampaigns = (campaignsByTenant[assoc.id] || getStoredCampaigns(assoc.id)).filter(
                          (c) => c.isVisibleOnStore !== false && c.status !== 'paused'
                        );
                        const totalTarget = assocCampaigns.reduce((acc, c) => acc + (Number(c.targetAmount) || 0), 0);
                        const totalCollected = assocCampaigns.reduce((acc, c) => acc + (Number(c.collectedAmount) || 0), 0);
                        const totalBalance = Number(assoc.stats?.totalBalance ?? 0);
                        return (
                          <div className="pt-2 space-y-2.5">
                            <div className="flex items-center justify-between flex-wrap gap-2 text-[11px]">
                              <span className="font-bold text-slate-500">
                                {tr('المؤشرات المالية وحملات التبرع المباشرة:', lang)}
                              </span>
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                                <span>{tr('عملة العرض:', lang)} {localizedCurrencyName} ({visitorCurrency.code})</span>
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/80">
                                <span className="text-[11px] font-bold text-slate-500 block">
                                  {tr('رصيد الجمعية الشفاف', lang)}
                                </span>
                                <div className="text-sm sm:text-base font-black text-slate-900 mt-0.5">
                                  <SmartAmount
                                    amount={totalBalance}
                                    baseCurrencyCode={assocCurr.code}
                                    lang={lang}
                                    displayMode="visitor"
                                    layout="stacked"
                                    equivalentClassName="text-[10px] font-semibold text-slate-500 mt-0.5"
                                  />
                                </div>
                              </div>

                              <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                                <span className="text-[11px] font-bold text-emerald-800 block">
                                  {tr(`التبرعات المحصلة (${assocCampaigns.length} حملات)`, lang)}
                                </span>
                                <div className="text-sm sm:text-base font-black text-emerald-700 mt-0.5">
                                  <SmartAmount
                                    amount={totalCollected}
                                    baseCurrencyCode={assocCurr.code}
                                    lang={lang}
                                    displayMode="visitor"
                                    layout="stacked"
                                    equivalentClassName="text-[10px] font-semibold text-emerald-700/80 mt-0.5"
                                  />
                                </div>
                              </div>

                              <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200/80">
                                <span className="text-[11px] font-bold text-amber-800 block">
                                  {tr('أهداف التمويل المطلوبة', lang)}
                                </span>
                                <div className="text-sm sm:text-base font-black text-amber-800 mt-0.5">
                                  <SmartAmount
                                    amount={totalTarget}
                                    baseCurrencyCode={assocCurr.code}
                                    lang={lang}
                                    displayMode="visitor"
                                    layout="stacked"
                                    equivalentClassName="text-[10px] font-semibold text-amber-800/80 mt-0.5"
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Prominent CTA Actions */}
                    <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-4">
                      {/* Back to Platform Home Button (مخفي في الواجهة الرئيسية للمنصة فقط دون حذفه من الكود) */}
                      {false && (
                        <button
                          type="button"
                          id="btn-back-to-home-master-card"
                          onClick={handleScrollToHome}
                          className="w-full sm:w-auto px-6 py-4 bg-slate-100 hover:bg-emerald-50 active:bg-emerald-100 text-slate-700 hover:text-emerald-800 border border-slate-200 hover:border-emerald-300 font-black text-xs sm:text-sm rounded-2xl transition-all flex items-center justify-center gap-2.5 cursor-pointer shadow-xs hover:shadow active:scale-95 group order-2 sm:order-1"
                          title={tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}
                        >
                          <ArrowRight className="w-4 h-4 text-emerald-600 rtl:group-hover:translate-x-0.5 ltr:rotate-180 ltr:group-hover:-translate-x-0.5 transition-transform shrink-0" />
                          <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}</span>
                        </button>
                      )}

                      {/* Visit & Donate Actions */}
                      <div className="flex flex-col items-stretch sm:items-end gap-1.5 w-full sm:w-auto order-1 sm:order-2">
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
                          {!isTemplate && onDirectDonate && (
                            <button
                              type="button"
                              id="btn-donate-master-template-card"
                              onClick={() => onDirectDonate(assoc)}
                              className="w-full sm:w-auto px-6 py-4 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm sm:text-base rounded-2xl shadow-lg shadow-emerald-600/25 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-95"
                            >
                              <HeartHandshake className="w-5 h-5 text-amber-300" />
                              <span>{tr('تبرع الآن', lang)}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            id="btn-visit-master-template-card"
                            onClick={() => onSelectTenant(assoc.id)}
                            className="w-full sm:w-auto px-8 py-4 bg-[#43A047] hover:bg-[#3b8f3f] text-white font-black text-sm sm:text-base rounded-2xl shadow-lg shadow-[#43A047]/25 hover:shadow-xl hover:scale-[1.01] transition-all flex items-center justify-center gap-3 cursor-pointer active:scale-95 group/btn border border-[#43A047]"
                          >
                            <span>{tr('زيارة وتصفح القالب (النموذج المعتمد)', lang)}</span>
                            <ArrowLeft className="w-5 h-5 text-white rtl:group-hover/btn:-translate-x-1.5 ltr:rotate-180 ltr:group-hover/btn:translate-x-1.5 transition-transform" />
                          </button>
                        </div>
                        <span className="text-[11px] text-slate-400 text-center sm:text-end font-medium">
                          {tr('انقر للانتقال المباشر وتجربة كافة وظائف الجمعية المعتمدة', lang)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : (
            /* ================= MULTI-CARDS GRID (IF MULTIPLE ASSOCIATIONS) ================= */
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
              {filteredTenants.map((assoc) => {
                const isTemplate = assoc.isTemplate || assoc.id === MASTER_TEMPLATE_TENANT_ID;
                const isInactive = assoc.status === 'inactive';
                const assocCurr = resolveAssociationCurrency(null, assoc);
                const localizedAssocName = getLocalizedAssociationName(assoc, lang);
                const cardDisplayTitle = isTemplate
                  ? tr('قالب أساسي لمنصة الجمعيات', lang)
                  : localizedAssocName;
                const localizedTagline = getLocalizedAssociationTagline(assoc, lang);
                const localizedCity = getLocalizedCityName(assoc.city, assoc.country, lang);
                const localizedCountry = getLocalizedCountryName(assoc.country, lang);
                const assocCampaigns = (campaignsByTenant[assoc.id] || getStoredCampaigns(assoc.id)).filter(
                  (c) => c.isVisibleOnStore !== false && c.status !== 'paused'
                );
                const totalTarget = assocCampaigns.reduce((acc, c) => acc + (Number(c.targetAmount) || 0), 0);
                const totalCollected = assocCampaigns.reduce((acc, c) => acc + (Number(c.collectedAmount) || 0), 0);
                const totalBalance = Number(assoc.stats?.totalBalance ?? 0);

                return (
                  <div
                    key={assoc.id}
                    className={`bg-white rounded-3xl border overflow-hidden shadow-md hover:shadow-xl transition-all duration-300 flex flex-col ${
                      isTemplate ? 'border-amber-300 ring-2 ring-amber-400/20' : 'border-slate-200/80'
                    }`}
                  >
                    {/* Card Banner Image */}
                    <div className="h-44 sm:h-48 md:h-52 bg-slate-800 relative overflow-hidden group">
                      <img
                        src={assoc.bannerImageUrl || 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=800&q=80'}
                        alt={localizedAssocName}
                        className="w-full h-full object-cover opacity-80 group-hover:scale-105 transition-transform duration-500"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/20 to-transparent" />

                      {/* Status Badge */}
                      <div className="absolute top-3 end-3 flex items-center gap-1.5">
                        {isTemplate && (
                          <span className="px-2.5 py-1 rounded-full text-xs font-black bg-amber-500 text-white shadow-sm flex items-center gap-1">
                            <Award className="w-3.5 h-3.5" />
                            <span>{tr('النموذج الأساسي', lang)}</span>
                          </span>
                        )}
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1 shadow-sm ${
                            isInactive
                              ? 'bg-rose-600 text-white'
                              : 'bg-emerald-600 text-white'
                          }`}
                        >
                          {isInactive ? (
                            <>
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                              <span>{tr('🔴 معطلة', lang)}</span>
                            </>
                          ) : (
                            <>
                              <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                              <span>{tr('🟢 مفعلة', lang)}</span>
                            </>
                          )}
                        </span>
                      </div>

                      {/* Location Badge */}
                      <div className="absolute bottom-3 start-3 text-white text-xs font-semibold flex items-center gap-1 bg-slate-900/70 px-2.5 py-1 rounded-lg backdrop-blur-xs">
                        <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{localizedCity}, {localizedCountry}</span>
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
                      <div>
                        <h3 className="text-lg font-black text-slate-900 leading-snug">
                          {cardDisplayTitle}
                        </h3>
                        {localizedTagline && (
                          <p className="text-xs sm:text-sm text-slate-500 mt-1.5 line-clamp-2 leading-relaxed">
                            {tr(localizedTagline, lang)}
                          </p>
                        )}
                      </div>

                      {/* Reactive Financial Metrics Strip */}
                      <div className="grid grid-cols-3 gap-2 py-2.5 px-2.5 bg-slate-50 rounded-2xl border border-slate-100 text-center">
                        <div>
                          <span className="text-[10px] text-slate-400 block font-medium">{tr('الرصيد', lang)}</span>
                          <span className="text-xs font-black text-slate-800">
                            <SmartAmount
                              amount={totalBalance}
                              baseCurrencyCode={assocCurr.code}
                              lang={lang}
                              displayMode="visitor"
                              layout="stacked"
                              equivalentClassName="text-[9px] text-slate-400 mt-0.5"
                            />
                          </span>
                        </div>
                        <div className="border-x border-slate-200/80 px-1">
                          <span className="text-[10px] text-slate-400 block font-medium">{tr('تم جمع', lang)}</span>
                          <span className="text-xs font-black text-emerald-700">
                            <SmartAmount
                              amount={totalCollected}
                              baseCurrencyCode={assocCurr.code}
                              lang={lang}
                              displayMode="visitor"
                              layout="stacked"
                              equivalentClassName="text-[9px] text-emerald-700/70 mt-0.5"
                            />
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block font-medium">{tr('الهدف', lang)}</span>
                          <span className="text-xs font-black text-amber-700">
                            <SmartAmount
                              amount={totalTarget}
                              baseCurrencyCode={assocCurr.code}
                              lang={lang}
                              displayMode="visitor"
                              layout="stacked"
                              equivalentClassName="text-[9px] text-amber-700/70 mt-0.5"
                            />
                          </span>
                        </div>
                      </div>

                      {/* Tier & Official Currency info */}
                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold text-slate-400">{tr('الباقة:', lang)}</span>
                          <span className="font-bold text-emerald-700 uppercase text-[11px]">
                            {assoc.tier || 'PRO'}
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[10px] border border-slate-200">
                          {tr('العملة الرسمية:', lang)} {getCurrencyLabel(assocCurr, lang)} ({assocCurr.code})
                        </span>
                      </div>

                      {/* Button */}
                      <button
                        onClick={() => onSelectTenant(assoc.id)}
                        className={`w-full py-3 rounded-xl font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md ${
                          isTemplate
                            ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-amber-600/20'
                            : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20'
                        }`}
                      >
                        <span>{tr('زيارة وتصفح المنصة', lang)}</span>
                        <ArrowLeft className="w-4 h-4 ltr:rotate-180" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ================= DONATE AND PARTICIPATE IN DEVELOPMENT PROJECTS (TEASER ONLY) ================= */}
      {(visibility.donationsSection ?? true) && (() => {
        const masterAssoc = masterTemplate || tenants[0];
        const masterCurr = resolveAssociationCurrency(null, masterAssoc);
        const masterCampaigns = masterAssoc
          ? (campaignsByTenant[masterAssoc.id] || getStoredCampaigns(masterAssoc.id)).filter(
              (c) => c.isVisibleOnStore !== false && c.status !== 'paused'
            )
          : [];
        const portalSummary: PortalDonationsSummary = {
          totalCollected: masterCampaigns.reduce((sum, c) => sum + (Number(c.collectedAmount) || 0), 0),
          totalTarget: masterCampaigns.reduce((sum, c) => sum + (Number(c.targetAmount) || 0), 0),
          activeCampaignsCount: masterCampaigns.length,
          baseCurrencyCode: masterCurr.code,
        };
        return (
          <DonationTeaserSection
            onOpenDonationsPage={handleOpenDonations}
            customTitle={texts.donationsSectionTitle}
            customDescription={texts.donationsSectionDesc}
            coverImage={texts.donationsSectionCoverImage}
            coverOverlayOpacity={texts.donationsSectionCoverOverlayOpacity}
            financialSummary={portalSummary}
          />
        );
      })()}

      {/* ================= WATCH VIDEO TUTORIALS TEASER SECTION (شاهد شرح بالفيديو كيفية استخدام المنصة) ================= */}
      {SHOW_MAIN_PORTAL_WATCH_VIDEOS_SECTION && (() => {
        const wvColors = {
          ...DEFAULT_WATCH_VIDEOS_COLORS,
          ...(portalSettings?.watchVideosColors || {}),
        };
        const hasCoverImage = Boolean(wvColors.coverImageUrl && wvColors.coverImageUrl.trim());
        const wvOverlayAlpha = hasCoverImage
          ? Math.max(0, Math.min(100, Number(wvColors.coverOverlayOpacity ?? 88))) / 100
          : 0.96;

        return (
          <section
            id="main-portal-video-tutorials-section"
            aria-label={tr('شاهد شرح بالفيديو كيفية استخدام المنصة', lang)}
            className="w-full py-5 sm:py-8 transition-colors duration-300"
            style={{ backgroundColor: wvColors.outerSectionBgColor }}
          >
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <div
                id="watch-videos-teaser-banner"
                onClick={() => setIsWatchVideosOpen(true)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setIsWatchVideosOpen(true);
                  }
                }}
                className="relative rounded-3xl overflow-hidden shadow-xl cursor-pointer group transition-all duration-300 hover:shadow-2xl min-h-[260px] sm:min-h-[300px] flex flex-col justify-center"
                style={{
                  backgroundColor: wvColors.cardBgColor,
                  borderColor: wvColors.cardBorderColor,
                  borderWidth: '2px',
                  borderStyle: 'solid',
                  color: wvColors.mainTitleColor,
                }}
              >
                {/* Ambient Background Image & Cover Image Background with Configurable Gradient Overlay */}
                <div
                  id="watch-videos-cover-background"
                  className="absolute inset-0 z-0"
                  style={{ backgroundColor: wvColors.cardBgColor }}
                >
                  {hasCoverImage && (
                    <img
                      src={wvColors.coverImageUrl}
                      alt={tr('شاهد شرح بالفيديو كيفية استخدام المنصة', lang)}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover object-center scale-100 group-hover:scale-105 transition-transform duration-700 opacity-45"
                    />
                  )}
                  <div
                    className="absolute inset-0 pointer-events-none transition-colors duration-300"
                    style={{
                      background: `linear-gradient(135deg, ${hexToRgba(
                        wvColors.cardBgColor,
                        Math.min(1, wvOverlayAlpha + 0.06)
                      )} 0%, ${hexToRgba(
                        wvColors.cardSecondaryBgColor,
                        wvOverlayAlpha
                      )} 55%, ${hexToRgba(
                        wvColors.cardBgColor,
                        Math.max(0.45, wvOverlayAlpha - 0.04)
                      )} 100%)`,
                    }}
                  />
                  <div
                    className="absolute -right-20 -bottom-20 w-80 h-80 rounded-full blur-3xl pointer-events-none"
                    style={{ backgroundColor: hexToRgba(wvColors.cardSecondaryBgColor, 0.35) }}
                  />
                  <div
                    className="absolute -left-20 -top-20 w-80 h-80 rounded-full blur-3xl pointer-events-none"
                    style={{ backgroundColor: hexToRgba(wvColors.interactiveAccentColor, 0.15) }}
                  />
                </div>

                {/* Teaser Content */}
                <div className="relative z-10 p-6 sm:p-8 md:p-10 lg:p-12 flex flex-col md:flex-row md:items-center justify-between gap-6 lg:gap-10">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5 max-w-3xl">
                    {/* Visual Icon / Preview Box */}
                    <div
                      className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl flex items-center justify-center shrink-0 shadow-2xl border border-white/25 group-hover:scale-105 transition-transform duration-300"
                      style={{
                        backgroundColor: wvColors.iconBoxBgColor,
                        color: wvColors.iconColor,
                      }}
                    >
                      <Video
                        className="w-8 h-8 sm:w-10 sm:h-10"
                        style={{ color: wvColors.iconColor }}
                      />
                      <span
                        className="absolute -top-1.5 -left-1.5 w-6 h-6 rounded-full border-2 flex items-center justify-center shadow-md"
                        style={{
                          backgroundColor: wvColors.interactiveAccentColor,
                          borderColor: wvColors.cardBgColor,
                        }}
                      >
                        <Play
                          className="w-3 h-3 translate-x-0.5"
                          style={{
                            fill: wvColors.buttonTextColor,
                            color: wvColors.buttonTextColor,
                          }}
                        />
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      <div
                        className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full border border-white/20 text-xs font-black backdrop-blur-md transition-colors"
                        style={{
                          backgroundColor: wvColors.badgeBgColor,
                          color: wvColors.badgeTextColor,
                        }}
                      >
                        <Play
                          className="w-3.5 h-3.5"
                          style={{
                            fill: wvColors.interactiveAccentColor,
                            color: wvColors.interactiveAccentColor,
                          }}
                        />
                        <span>{tr('دليل الاستخدام المرئي خطوة بخطوة', lang)}</span>
                      </div>

                      <div>
                        <h2
                          id="watch-videos-main-section-title"
                          className="keep-white text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight leading-tight inline-block px-4 py-1.5 rounded-2xl transition-colors shadow-xs"
                          style={{
                            backgroundColor: wvColors.titleBgColor,
                            color: wvColors.mainTitleColor,
                            border: `1px solid ${hexToRgba(wvColors.cardBorderColor, 0.45)}`,
                          }}
                        >
                          {tr('شاهد شرح بالفيديو كيفية استخدام المنصة', lang)}
                        </h2>
                      </div>
                    </div>
                  </div>

                  {/* Call-to-action Button: مشاهدة الفيديوهات */}
                  <div className="w-full md:w-auto shrink-0 flex flex-col items-stretch md:items-center gap-2.5">
                    <button
                      type="button"
                      id="btn-watch-platform-videos"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsWatchVideosOpen(true);
                      }}
                      className="keep-white px-6 sm:px-8 py-3.5 sm:py-4 rounded-full shadow-xl shadow-red-950/40 hover:shadow-2xl hover:scale-[1.02] transition-all duration-300 group/btn cursor-pointer active:scale-95 flex items-center justify-center gap-3 text-sm sm:text-base font-black border-2 border-white/25"
                      style={{
                        backgroundColor:
                          wvColors.buttonBgColor && wvColors.buttonBgColor.toLowerCase() !== '#ff6b00'
                            ? wvColors.buttonBgColor
                            : '#dc2626',
                        color: wvColors.buttonTextColor || '#ffffff',
                      }}
                    >
                      <Play
                        className="w-5 h-5"
                        style={{
                          fill: wvColors.buttonTextColor || '#ffffff',
                          color: wvColors.buttonTextColor || '#ffffff',
                        }}
                      />
                      <span
                        className="keep-white"
                        style={{ color: wvColors.buttonTextColor || '#ffffff' }}
                      >
                        {tr('مشاهدة الفيديوهات', lang)}
                      </span>
                    </button>
                    <span
                      id="watch-videos-helper-text"
                      className="text-[11px] text-center font-medium transition-colors"
                      style={{ color: wvColors.helperTextColor }}
                    >
                      {tr('اضغط لفتح قائمة الفيديوهات ومشاهدتها', lang)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        );
      })()}

      {/* ================= WATCH VIDEOS FULL INTERFACE MODAL ================= */}
      {SHOW_MAIN_PORTAL_WATCH_VIDEOS_SECTION && isWatchVideosOpen && (() => {
        const wvModalColors = {
          ...DEFAULT_WATCH_VIDEOS_COLORS,
          ...(portalSettings?.watchVideosColors || {}),
        };
        const watchVideosModalNode = (
          <div
            id="main-portal-watch-videos-modal"
            role="dialog"
            aria-modal="true"
            aria-label={tr('شاهد شرح بالفيديو كيفية استخدام المنصة', lang)}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setIsWatchVideosOpen(false);
              }
            }}
            className="fixed inset-0 z-[90] backdrop-blur-md overflow-y-auto p-3 sm:p-6 md:p-8 animate-fade-in"
            style={{ backgroundColor: hexToRgba(wvModalColors.cardBgColor, 0.85) }}
            dir={dir}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="max-w-7xl mx-auto rounded-3xl shadow-2xl overflow-hidden transition-colors"
              style={{
                backgroundColor: wvModalColors.outerSectionBgColor,
                border: `2px solid ${wvModalColors.cardBorderColor}`,
              }}
            >
              {/* Top Navigation Bar inside Modal */}
              <div
                className="px-4 sm:px-6 py-4 flex items-center justify-between gap-3 sticky top-0 z-30 shadow-xs transition-colors"
                style={{
                  backgroundColor: wvModalColors.cardBgColor,
                  borderBottom: `1px solid ${hexToRgba(wvModalColors.cardBorderColor, 0.45)}`,
                }}
              >
                <button
                  type="button"
                  id="btn-close-watch-videos-back-home"
                  onClick={() => setIsWatchVideosOpen(false)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-black transition-all cursor-pointer active:scale-95 shadow-xs"
                  style={{
                    backgroundColor: wvModalColors.badgeBgColor,
                    color: wvModalColors.badgeTextColor,
                    border: `1px solid ${hexToRgba(wvModalColors.cardBorderColor, 0.5)}`,
                  }}
                >
                  <ArrowRight className="w-4 h-4 ltr:rotate-180" style={{ color: wvModalColors.interactiveAccentColor }} />
                  <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}</span>
                </button>

                <button
                  type="button"
                  id="btn-close-watch-videos-x"
                  onClick={() => setIsWatchVideosOpen(false)}
                  className="w-9 h-9 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-xs"
                  style={{
                    backgroundColor: wvModalColors.badgeBgColor || '#065f46',
                    color: '#ffffff',
                    border: `1px solid ${hexToRgba(wvModalColors.cardBorderColor, 0.5)}`,
                  }}
                  title={tr('إغلاق', lang)}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Isolated Watch Videos Gallery (main_portal_watch_videos ONLY) */}
              <div className="p-4 sm:p-6 lg:p-8" style={{ backgroundColor: wvModalColors.outerSectionBgColor }}>
                <WatchVideosErrorBoundary onClose={() => setIsWatchVideosOpen(false)} lang={lang}>
                  <Suspense fallback={<div className="py-12 flex items-center justify-center"><div className="w-8 h-8 rounded-full border-4 border-emerald-600 border-t-transparent animate-spin" /></div>}>
                    <PlatformTutorialsSection
                      activeTenantId="main_portal_watch_videos"
                      lang={lang}
                      customTitle={tr('شاهد شرح بالفيديو كيفية استخدام المنصة', lang)}
                      isMainPortalSection={true}
                      onBack={() => setIsWatchVideosOpen(false)}
                    />
                  </Suspense>
                </WatchVideosErrorBoundary>
              </div>
            </div>
          </div>
        );

        if (typeof document !== 'undefined' && document.body) {
          return createPortal(watchVideosModalNode, document.body);
        }
        return watchVideosModalNode;
      })()}

      {/* ================= PLATFORM PILLARS ================= */}
      {visibility.pillarsSection && (
        <section className="bg-slate-900 text-white py-16 px-4 sm:px-6 lg:px-8 border-t border-slate-800">
          <div className="max-w-7xl mx-auto space-y-10">
            <div className="text-center max-w-2xl mx-auto space-y-2">
              <h2 className="text-2xl sm:text-3xl font-black">{tr(texts.pillarsTitle || 'ماذا تحصل كل جمعية عند إنشائها؟', lang)}</h2>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                {tr(texts.pillarsSubtitle || 'كل جمعية تنضم للمنصة تحصل تلقائياً على نسخة مستقلة كاملة من كافة وظائف قالب جمعية النور', lang)}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {/* Feature 1 */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-emerald-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
                  <BarChart3 className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar1Title || 'إدارة مالية شفافة بالكامل', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar1Desc || 'لوحة تحكم للمصاريف والمداخيل، إيصالات الدفع، إثباتات الفواتير، ومتابعة الرصيد المالي المباشر مع عزل تام عن سائر الجمعيات.', lang)}
                </p>
              </div>

              {/* Feature 2 */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-teal-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-teal-500/10 text-teal-400 flex items-center justify-center">
                  <Users className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar2Title || 'إدارة المنخرطين والاشتراكات', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar2Desc || 'إدارة وتتبع المنخرطين واشتراكاتهم، مع إمكانية تسجيل المنخرطين عن بُعد', lang)}
                </p>
              </div>

              {/* Feature 2.1: توليد بطاقة انخراط إلكترونية لكل منخرط */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-sky-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-400 flex items-center justify-center">
                  <CreditCard className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar7Title || 'توليد بطاقة انخراط إلكترونية لكل منخرط', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar7Desc || 'إصدار بطاقة انخراط إلكترونية رسمية ومُخصّصة لكل منخرط تتضمن بيانات العضوية ورقم الانخراط، جاهزة للعرض والتحميل والطباعة فوراً.', lang)}
                </p>
              </div>

              {/* Feature 2.2: إنشاء قرارات التصويت عن بعد */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-violet-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-violet-500/10 text-violet-400 flex items-center justify-center">
                  <Vote className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar8Title || 'إنشاء قرارات التصويت عن بعد', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar8Desc || 'إنشاء وإدارة قرارات ومشاريع التصويت الإلكتروني للمنخرطين عن بُعد بكل شفافية، مع تتبع نتائج التصويت ونسب الموافقة بشكل فوري ومنظم.', lang)}
                </p>
              </div>

              {/* Feature 3 */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-cyan-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar3Title || 'أدمن من الدرجة الثانية بصلاحيات محدودة', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar3Desc || 'يمكن للأدمن الرئيسي تعيين موظفين أو مساعدين ومنحهم صلاحيات محددة للقيام بمهام وأعمال معينة داخل الجمعية', lang)}
                </p>
              </div>

              {/* Feature 4: إنشاء حملات التبرع */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-amber-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-400 flex items-center justify-center">
                  <HeartHandshake className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar4Title || 'إنشاء حملات التبرع', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar4Desc || 'إمكانية إنشاء وإدارة حملات التبرع لتمويل المشاريع الخيرية وجمع المساهمات الداعمة بكل سهولة وشفافية من خلال لوحة التحكم الخاصة بكل جمعية.', lang)}
                </p>
              </div>

              {/* Feature 5: عرض جميع الأعمال والأنشطة */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-indigo-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center">
                  <FolderKanban className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar5Title || 'عرض جميع الأعمال والأنشطة', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar5Desc || 'قسم مخصص لعرض وتوثيق كافة الأعمال والأنشطة الخيرية والتنموية بالصور والتفاصيل أمام الزوار والمنخرطين بطريقة منظمة واحترافية تعزز الثقة.', lang)}
                </p>
              </div>

              {/* Feature 6: إستفادة من تبرعات مالية */}
              <div className="p-6 bg-slate-800/60 rounded-3xl border border-slate-700/80 space-y-3 hover:border-emerald-500/30 transition-colors">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
                  <Coins className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white">{tr(texts.pillar6Title || 'إستفادة من تبرعات مالية', lang)}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {tr(texts.pillar6Desc || 'استفد من تبرعات مالية ومساهمات المنخرطين الجدد والمحسنين، واستقطب دعم القطاع الخاص والجالية المقيمة بالخارج، لبناء شراكات وتمويل مشاريعك الخيرية والتنموية وتحقيق أثر أكبر في المجتمع.', lang)}
                </p>
              </div>
            </div>

            {/* Support platform banner */}
            <div className="mt-8 p-6 bg-gradient-to-r from-orange-500/15 via-amber-500/10 to-orange-500/5 rounded-3xl border border-orange-500/30 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3 text-start">
                <div className="w-12 h-12 rounded-2xl bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0 border border-orange-500/30 shadow-inner">
                  <Heart className="w-6 h-6 fill-orange-500/30 text-orange-400 animate-pulse" />
                </div>
                <div>
                  <h4 className="text-base font-black text-white">{tr('هل ترغب في المساهمة في تطوير ودعم المنصة؟', lang)}</h4>
                  <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                    {tr('مساهمتكم الكريمة تساعدنا على تطوير المنصة وتحسين خدماتها لخدمة الجمعيات والمجتمع بشكل أفضل.', lang)}
                  </p>
                </div>
              </div>

              <button
                id="btn-support-platform-pillar-banner"
                type="button"
                onClick={() => setIsSupportModalOpen(true)}
                className="shrink-0 px-8 py-3.5 bg-orange-500 hover:bg-orange-600 active:scale-95 text-white font-black text-sm rounded-2xl shadow-xl shadow-orange-500/30 hover:shadow-orange-500/50 transition-all flex items-center justify-center gap-2.5 cursor-pointer border border-orange-400/40"
              >
                <Heart className="w-5 h-5 fill-white/20 text-white animate-pulse" />
                <span>{tr('دعم المنصة', lang)}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ================= PLATFORM FOOTER ================= */}
      {visibility.footerSection && (
        <footer className="bg-slate-950 text-slate-400 text-xs py-8 px-4 border-t border-slate-800/80">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
            <div
              onClick={handleBrandSecretClick}
              className="flex items-center gap-2.5 cursor-pointer select-none group touch-manipulation active:scale-[0.98] transition-transform"
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  handleBrandSecretClick();
                }
              }}
              title=""
            >
              {(platformIdentity?.platformLogo || portalSettings.logoUrl || texts.platformLogoUrl) ? (
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-white border border-emerald-500/40 p-0.5 flex items-center justify-center overflow-hidden shrink-0 shadow-sm group-hover:border-emerald-400 transition-colors">
                  <img
                    src={platformIdentity?.platformLogo || portalSettings.logoUrl || texts.platformLogoUrl || '/syomax-logo.jpg'}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-contain rounded-full pointer-events-none"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      if (!e.currentTarget.src.endsWith('/syomax-logo.jpg')) {
                        e.currentTarget.src = '/syomax-logo.jpg';
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="w-8 h-8 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center overflow-hidden shrink-0 group-hover:bg-emerald-500/30 transition-colors">
                  <Building2 className="w-4 h-4" />
                </div>
              )}
              <span className="font-bold text-slate-300 group-hover:text-emerald-400 transition-colors">
                {platformIdentity?.platformName
                  ? `${tr(platformIdentity.platformName, lang)} - Smart Multi-Association Platform`
                  : tr(texts.footerBrandName || 'SYOMAX منصة العمل الجمعوي - Smart Multi-Association Platform', lang)}
              </span>
            </div>

            <nav aria-label={tr('روابط تعريفية بالمنصة', lang)} className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] font-semibold">
              {(() => {
                const seoL = normalizeSeoLang(lang);
                const links: Array<{ key: PublicPageKey; href: string; label: string }> = [
                  { key: 'about', href: '/about', label: getPageSeoMetadata('about', seoL).breadcrumbLabel },
                  { key: 'features', href: '/features', label: getPageSeoMetadata('features', seoL).breadcrumbLabel },
                  { key: 'associations', href: '/associations', label: getPageSeoMetadata('associations', seoL).breadcrumbLabel },
                  { key: 'donations', href: '/donations', label: getPageSeoMetadata('donations', seoL).breadcrumbLabel },
                  { key: 'faq', href: '/faq', label: getPageSeoMetadata('faq', seoL).breadcrumbLabel },
                  { key: 'contact', href: '/contact', label: getPageSeoMetadata('contact', seoL).breadcrumbLabel },
                  { key: 'association_template', href: '/association/nour', label: getPageSeoMetadata('association_template', seoL).breadcrumbLabel },
                ];
                return links.map((lnk) => (
                  <a
                    key={lnk.key}
                    href={lnk.href}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      if (lnk.key === 'donations') {
                        handleOpenDonations();
                      } else if (lnk.key === 'association_template') {
                        onSelectTenant(MASTER_TEMPLATE_TENANT_ID);
                      } else {
                        onNavigatePublicPage?.(lnk.key);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }
                    }}
                    className="text-slate-400 hover:text-emerald-400 transition-colors"
                  >
                    {lnk.label}
                  </a>
                ));
              })()}
            </nav>

            <div className="flex flex-col sm:flex-row items-center gap-3">
              {showMasterAdminEntry && (
                <button
                  id="btn-portal-footer-master-admin"
                  type="button"
                  onClick={onOpenMasterAdmin}
                  className="text-xs text-emerald-400 hover:text-emerald-300 transition-colors flex items-center gap-1.5 cursor-pointer font-bold animate-fade-in"
                  title={tr('دخول إلى لوحة الإدارة', lang)}
                >
                  <Lock className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{tr('دخول إلى لوحة الإدارة', lang)}</span>
                </button>
              )}
              <div className="text-slate-500 text-[11px]">
                {tr(
                  texts.footerCopyrightText ||
                    `جميع الحقوق محفوظة © ${new Date().getFullYear()} • القالب المعتمد: جمعية النور للتنمية والتضامن`,
                  lang
                )}
              </div>
            </div>
          </div>
        </footer>
      )}

      {/* Platform Support Modal (lazy-loaded on demand) */}
      {isSupportModalOpen && (
        <SafeBoundary silent label="PlatformSupportModal">
          <Suspense fallback={null}>
            <PlatformSupportModal
              isOpen={isSupportModalOpen}
              onClose={() => setIsSupportModalOpen(false)}
            />
          </Suspense>
        </SafeBoundary>
      )}
    </div>
  );
};
