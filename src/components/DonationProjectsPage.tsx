import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  HeartHandshake,
  Search,
  MapPin,
  Globe,
  Building2,
  ArrowLeft,
  ArrowRight,
  Filter,
  CheckCircle2,
  RotateCcw,
  FolderHeart,
  Award,
  ChevronDown,
  Sparkles,
  Tag,
  Check,
  X
} from 'lucide-react';
import { AssociationTenant, DonationCampaign } from '../types';
import { getAllTenants } from '../tenantStorage';
import { getStoredCampaigns, getStoredSettings } from '../storage';
import { campaignsApi } from '../api/campaignsApi';
import { DEFAULT_DONATIONS_COVER_IMAGE } from '../portalSettingsStorage';
import {
  ASSOCIATION_DOMAIN_OPTIONS,
  normalizeAssociationDomains,
} from '../utils/associationDomains';
import {
  applyAdCampaignPriorityToTenants,
  getAdCampaignForTenant,
  AD_CAMPAIGNS_EVENT,
  fetchAdCampaignsFromServer,
} from '../adCampaignStorage';
import { SmartAmount, VisitorCurrencySelector } from './SmartAmount';
import { useCurrency } from '../context/CurrencyContext';
import {
  getCurrencyFullName,
  getCurrencyLabel,
  resolveAssociationCurrency,
  resolveCountryIsoCode,
} from '../utils/currencyEngine';
import { useLanguage } from '../context/LanguageContext';
import { LanguageSwitcher } from './LanguageSwitcher';
import { tr } from '../i18n/tr';
import {
  getLocalizedAssociationName,
  getLocalizedAssociationTagline,
  getLocalizedCityName,
  getLocalizedCountryName,
} from '../utils/languageEngine';

interface DonationProjectsPageProps {
  onBackToHome: () => void;
  onSelectTenant: (tenantId: string, fromDonations?: boolean) => void;
  onDirectDonate?: (assoc: AssociationTenant) => void;
  customTitle?: string;
  customDescription?: string;
  coverImage?: string;
  coverOverlayOpacity?: number;
}

/**
 * Normalizes Arabic text for flexible, diacritic-tolerant and letter-variant partial search.
 */
function normalizeArabic(text: string): string {
  if (!text) return '';
  return text
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F]/g, '');
}

/**
 * Resolves the canonical ISO-3166-1 alpha-2 country code for an association tenant.
 */
export function getAssociationCountryIso(assoc: Partial<AssociationTenant>): string {
  const raw = (assoc.countryCode || assoc.country || '').trim();
  return raw ? resolveCountryIsoCode(raw) : 'MA';
}

/**
 * Deduplicates active associations' countries into canonical ISO codes, always keeping the visitor's detected country.
 */
export function buildAvailableCountryCodes(
  tenants: AssociationTenant[],
  visitorCountryCode?: string | null
): string[] {
  const codes = new Set<string>();
  const cleanVisitorIso = visitorCountryCode ? resolveCountryIsoCode(visitorCountryCode) : '';
  if (cleanVisitorIso) {
    codes.add(cleanVisitorIso);
  }
  tenants.forEach((t) => {
    if (t.countryCode || (t.country && t.country.trim())) {
      codes.add(getAssociationCountryIso(t));
    }
  });
  const list = Array.from(codes);
  list.sort((a, b) => {
    if (cleanVisitorIso && a === cleanVisitorIso) return -1;
    if (cleanVisitorIso && b === cleanVisitorIso) return 1;
    if (a === 'MA') return -1;
    if (b === 'MA') return 1;
    return a.localeCompare(b);
  });
  return list;
}

/**
 * Strictly filters public-donations associations to those matching the target visitor country ISO code.
 */
export function filterPublicAssociationsByCountry(
  tenants: AssociationTenant[],
  countryCodeOrName?: string | null
): AssociationTenant[] {
  const activePublic = tenants.filter(
    (t) => t && t.status === 'active' && t.enablePublicDonations !== false
  );
  if (!countryCodeOrName || !countryCodeOrName.trim()) {
    return activePublic;
  }
  const targetIso = resolveCountryIsoCode(countryCodeOrName);
  return activePublic.filter((assoc) => getAssociationCountryIso(assoc) === targetIso);
}

export const DonationProjectsPage: React.FC<DonationProjectsPageProps> = ({
  onBackToHome,
  onSelectTenant,
  onDirectDonate,
  customTitle,
  customDescription,
  coverImage,
  coverOverlayOpacity,
}) => {
  const hydrateTenantDomainsFromLocal = (list: AssociationTenant[]): AssociationTenant[] =>
    list
      .filter((t) => t.status === 'active' && t.enablePublicDonations !== false)
      .map((t) => {
        if (Array.isArray(t.associationDomains) && t.associationDomains.length > 0) {
          return {
            ...t,
            associationDomains: normalizeAssociationDomains(t.associationDomains),
          };
        }
        try {
          const localSettings = getStoredSettings(t.id);
          return {
            ...t,
            associationDomains: normalizeAssociationDomains(localSettings?.associationDomains),
          };
        } catch {
          return {
            ...t,
            associationDomains: normalizeAssociationDomains(t.associationDomains),
          };
        }
      });

  const [tenants, setTenants] = useState<AssociationTenant[]>(() => {
    try {
      return hydrateTenantDomainsFromLocal(getAllTenants());
    } catch {
      return [];
    }
  });
  const [isLoading, setIsLoading] = useState<boolean>(() => tenants.length === 0);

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

  const { visitorCurrency, visitorCountryCode } = useCurrency();
  const { lang, dir, detectedCountryCode } = useLanguage();
  const effectiveVisitorCountryIso = useMemo(
    () => resolveCountryIsoCode(visitorCountryCode || detectedCountryCode || 'MA'),
    [visitorCountryCode, detectedCountryCode]
  );
  const localizedCurrencyName = getCurrencyFullName(visitorCurrency, lang);
  const [assocCampaignsMap, setAssocCampaignsMap] = useState<Record<string, DonationCampaign[]>>(() => {
    const map: Record<string, DonationCampaign[]> = {};
    for (const t of tenants) {
      map[t.id] = getStoredCampaigns(t.id);
    }
    return map;
  });

  // Filter States (selectedCountry stores canonical ISO-2 code e.g. 'ES', 'SA', 'MA')
  const [selectedCountry, setSelectedCountry] = useState<string>(() => effectiveVisitorCountryIso);
  const [hasManualCountrySelection, setHasManualCountrySelection] = useState<boolean>(false);
  const [selectedCity, setSelectedCity] = useState<string>('all');
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [isDomainsDropdownOpen, setIsDomainsDropdownOpen] = useState<boolean>(false);
  const [domainsSearchQuery, setDomainsSearchQuery] = useState<string>('');
  const domainsDropdownRef = useRef<HTMLDivElement | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [campaignsVersion, setCampaignsVersion] = useState<number>(0);

  // Sync campaigns on mount and when campaigns change or time passes
  useEffect(() => {
    fetchAdCampaignsFromServer().then(() => {
      setCampaignsVersion((v) => v + 1);
    });

    const handleCampaignsEvent = () => {
      setCampaignsVersion((v) => v + 1);
    };

    window.addEventListener(AD_CAMPAIGNS_EVENT, handleCampaignsEvent);
    // 30s timer to re-evaluate active campaign validity in real time
    const timer = setInterval(() => {
      setCampaignsVersion((v) => v + 1);
    }, 30000);

    return () => {
      window.removeEventListener(AD_CAMPAIGNS_EVENT, handleCampaignsEvent);
      clearInterval(timer);
    };
  }, []);

  // Scroll to top on mount
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Close domains dropdown on click outside or Escape
  useEffect(() => {
    if (!isDomainsDropdownOpen) return;

    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (
        domainsDropdownRef.current &&
        !domainsDropdownRef.current.contains(event.target as Node)
      ) {
        setIsDomainsDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDomainsDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDomainsDropdownOpen]);

  // Fetch active associations from live database and keep synchronized with settings updates
  useEffect(() => {
    let isMounted = true;

    const fetchTenants = async (showLoadingSpinner = false) => {
      try {
        if (showLoadingSpinner && isMounted) {
          setIsLoading(true);
        }
        const res = await fetch(`/api/tenants?force=true&_t=${Date.now()}`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json();
          if (isMounted) {
            if (data.success && Array.isArray(data.tenants)) {
              const activeOnly = data.tenants
                .filter(
                  (t: AssociationTenant) =>
                    t.status === 'active' && t.enablePublicDonations !== false
                )
                .map((t: AssociationTenant) => ({
                  ...t,
                  associationDomains: normalizeAssociationDomains(t.associationDomains),
                }));
              setTenants(activeOnly);
            } else {
              setTenants(hydrateTenantDomainsFromLocal(getAllTenants()));
            }
          }
        } else if (isMounted) {
          setTenants(hydrateTenantDomainsFromLocal(getAllTenants()));
        }
      } catch (err) {
        console.warn('[DonationProjectsPage] Error loading tenants from server:', err);
        if (isMounted) {
          setTenants(hydrateTenantDomainsFromLocal(getAllTenants()));
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    fetchTenants(tenants.length === 0);

    const handleTenantsChange = (event: Event) => {
      const customEvent = event as CustomEvent;
      if (Array.isArray(customEvent?.detail)) {
        const activeFromRealtime = customEvent.detail
          .filter(
            (t: AssociationTenant) =>
              t && t.status === 'active' && t.enablePublicDonations !== false
          )
          .map((t: AssociationTenant) => ({
            ...t,
            associationDomains: normalizeAssociationDomains(t.associationDomains),
          }));
        if (isMounted) {
          setTenants(activeFromRealtime);
        }
        return;
      }
      fetchTenants(false);
    };

    const handleWindowFocus = () => {
      fetchTenants(false);
    };

    window.addEventListener('chayef-tenants-changed', handleTenantsChange);
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      isMounted = false;
      window.removeEventListener('chayef-tenants-changed', handleTenantsChange);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, []);

  // Hydrate campaigns for loaded tenants so funding goals & collected figures stay fresh
  useEffect(() => {
    if (tenants.length === 0) return;
    let cancelled = false;
    Promise.all(
      tenants.map(async (t) => {
        try {
          const list = await campaignsApi.getCampaigns(t.id);
          return [t.id, list] as const;
        } catch {
          return [t.id, getStoredCampaigns(t.id)] as const;
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, DonationCampaign[]> = {};
      for (const [tid, list] of entries) {
        next[tid] = list;
      }
      setAssocCampaignsMap(next);
    });
    return () => {
      cancelled = true;
    };
  }, [tenants]);

  // Available countries derived from active associations (deduplicated strictly by ISO code) + visitor's detected country
  const availableCountries = useMemo(
    () => buildAvailableCountryCodes(tenants, effectiveVisitorCountryIso),
    [tenants, effectiveVisitorCountryIso]
  );

  // Keep selectedCountry synchronized automatically with the visitor's detected country unless user explicitly picked another country
  useEffect(() => {
    if (!hasManualCountrySelection && effectiveVisitorCountryIso) {
      setSelectedCountry(effectiveVisitorCountryIso);
      setSelectedCity('all');
    }
  }, [effectiveVisitorCountryIso, hasManualCountrySelection]);

  // Available cities in the chosen country (matched by canonical ISO code)
  const availableCities = useMemo(() => {
    if (!selectedCountry) return [];
    const targetIso = resolveCountryIsoCode(selectedCountry);
    const citiesSet = new Set<string>();
    tenants
      .filter((t) => getAssociationCountryIso(t) === targetIso)
      .forEach((t) => {
        if (t.city && t.city.trim()) {
          citiesSet.add(t.city.trim());
        }
      });
    return Array.from(citiesSet).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [tenants, selectedCountry]);

  // Available association domains sourced dynamically from canonical definitions and live DB associations
  const availableDomainOptions = useMemo(() => {
    const ordered: string[] = [...ASSOCIATION_DOMAIN_OPTIONS];
    const seen = new Set<string>(ordered);
    tenants.forEach((assoc) => {
      const assocDomains = normalizeAssociationDomains(assoc.associationDomains);
      assocDomains.forEach((d) => {
        if (d && !seen.has(d)) {
          seen.add(d);
          ordered.push(d);
        }
      });
    });
    return ordered;
  }, [tenants]);

  const filteredDomainOptions = useMemo(() => {
    const normQuery = normalizeArabic(domainsSearchQuery);
    if (!normQuery) return availableDomainOptions;
    return availableDomainOptions.filter(
      (domain) =>
        normalizeArabic(domain).includes(normQuery) ||
        normalizeArabic(tr(domain, lang)).includes(normQuery)
    );
  }, [availableDomainOptions, domainsSearchQuery, lang]);

  const handleToggleDomain = (domain: string) => {
    setSelectedDomains((prev) =>
      prev.includes(domain) ? prev.filter((item) => item !== domain) : [...prev, domain]
    );
  };

  // Country change handler: marks manual selection & resets city to 'all'
  const handleCountryChange = (countryCode: string) => {
    setHasManualCountrySelection(true);
    setSelectedCountry(resolveCountryIsoCode(countryCode));
    setSelectedCity('all');
  };

  // Reset filters back to visitor's automatically detected country
  const handleResetFilters = () => {
    setHasManualCountrySelection(false);
    setSelectedCountry(effectiveVisitorCountryIso);
    setSelectedCity('all');
    setSelectedDomains([]);
    setDomainsSearchQuery('');
    setIsDomainsDropdownOpen(false);
    setSearchQuery('');
  };

  // Combined Filtering: Strict ISO Country + City + Association Domains + Search Query + Advertising Campaign Priority Sorting
  const filteredAssociations = useMemo(() => {
    const normalizedQuery = normalizeArabic(searchQuery);
    const targetIso = selectedCountry ? resolveCountryIsoCode(selectedCountry) : '';

    const filtered = tenants.filter((assoc) => {
      // 1. Strict Country Filter by canonical ISO code (defaults to visitor's detected country)
      if (targetIso && getAssociationCountryIso(assoc) !== targetIso) {
        return false;
      }

      // 2. City Filter
      if (selectedCity !== 'all' && assoc.city !== selectedCity) {
        return false;
      }

      // 3. Association Domains Filter (Multi-select OR logic; empty selection shows all)
      if (selectedDomains.length > 0) {
        const assocDomains = normalizeAssociationDomains(assoc.associationDomains);
        const matchesAnySelectedDomain = selectedDomains.some((domain) =>
          assocDomains.includes(domain)
        );
        if (!matchesAnySelectedDomain) {
          return false;
        }
      }

      // 4. Name Search Filter (partial match)
      if (normalizedQuery) {
        const nameArNorm = normalizeArabic(assoc.name || '');
        const nameFrNorm = (assoc.nameFr || '').toLowerCase();
        const nameEnNorm = (assoc.nameEn || '').toLowerCase();
        const taglineNorm = normalizeArabic(assoc.tagline || '');
        const cityNorm = normalizeArabic(assoc.city || '');

        const matches =
          nameArNorm.includes(normalizedQuery) ||
          nameFrNorm.includes(normalizedQuery) ||
          nameEnNorm.includes(normalizedQuery) ||
          taglineNorm.includes(normalizedQuery) ||
          cityNorm.includes(normalizedQuery);

        if (!matches) {
          return false;
        }
      }

      return true;
    });

    // Apply ad campaign priority (1, 2, 3...) to promote sponsored associations to the top
    return applyAdCampaignPriorityToTenants(filtered);
  }, [tenants, selectedCountry, selectedCity, selectedDomains, searchQuery, campaignsVersion]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col" dir={dir}>
      {/* ================= STICKY TOP NAVIGATION BAR ================= */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 sticky top-0 z-40 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between gap-4">
          {/* Brand & Page Context */}
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-600 text-white flex items-center justify-center font-black shadow-md shadow-emerald-600/20 shrink-0">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <div>
              <div className="text-base font-black text-slate-900 flex items-center gap-2">
                <span>{tr('تبرع وشارك في مشاريع التنمية', lang)}</span>
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-full text-[10px] font-black">
                  {tr('بوابة النفع العام', lang)}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 font-medium hidden sm:block">
                {tr('استكشف مبادرات ومشاريع الجمعيات المعتمدة وساهم في صناعة الأثر الإيجابي', lang)}
              </p>
            </div>
          </div>

          {/* Language Switcher, Currency Switcher & Return to Main Portal Button */}
          <div className="flex items-center gap-2 shrink-0">
            <LanguageSwitcher variant="light" compact id="btn-donations-language-switcher" />
            <VisitorCurrencySelector lang={lang} variant="light" compact />
            <button
              id="btn-back-to-home-portal"
              onClick={onBackToHome}
              className="px-4 py-2 sm:py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 text-xs sm:text-sm font-bold rounded-xl border border-slate-200 transition-all flex items-center gap-2 cursor-pointer active:scale-95 shadow-xs shrink-0"
              title={tr('العودة إلى الواجهة الرئيسية للمنصة', lang)}
            >
              <ArrowRight className="w-4 h-4 text-slate-600 ltr:rotate-180" />
              <span>{tr('العودة للواجهة الرئيسية', lang)}</span>
            </button>
          </div>
        </div>
      </header>

      {/* ================= PAGE BODY CONTENT ================= */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-8">
        {/* ================= HERO HEADER BANNER ================= */}
        <div
          id="donations-page-banner"
          className="relative rounded-3xl overflow-hidden shadow-xl border border-emerald-900/10 bg-slate-950 text-white"
        >
          <div className="absolute inset-0 z-0">
            <img
              src={currentImgSrc}
              alt={tr('التبرع والمساهمة في مشاريع الجمعيات التنموية', lang)}
              referrerPolicy="no-referrer"
              onError={() => {
                if (currentImgSrc !== DEFAULT_DONATIONS_COVER_IMAGE) {
                  setCurrentImgSrc(DEFAULT_DONATIONS_COVER_IMAGE);
                }
              }}
              className="w-full h-full object-cover object-center scale-100 transition-transform duration-700"
            />
            {/* Dynamic Gradient Overlay */}
            <div
              className="absolute inset-0 transition-opacity duration-300 pointer-events-none"
              style={{
                background: `linear-gradient(to right, rgba(2, 44, 34, ${Math.min(0.98, overlayAlpha * 1.05)}), rgba(4, 47, 46, ${overlayAlpha * 0.85}), rgba(2, 6, 23, ${overlayAlpha * 0.65}))`,
              }}
            />
            <div className="absolute -right-20 -bottom-20 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute -left-20 -top-20 w-80 h-80 bg-teal-400/10 rounded-full blur-3xl pointer-events-none" />
          </div>

          <div className="relative z-10 p-6 sm:p-10 lg:p-12 flex flex-col md:flex-row items-start md:items-center justify-between gap-8">
            <div className="max-w-3xl space-y-4">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-xs font-black shadow-sm backdrop-blur-md">
                <Sparkles className="w-4 h-4 text-emerald-300" />
                <span>{tr('دليل الجمعيات المعتمدة • التبرع والمساهمة المباشرة', lang)}</span>
              </div>

              <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight text-white leading-tight">
                {tr(customTitle || 'تبرع وشارك في مشاريع التنمية', lang)}
              </h1>

              <p className="text-sm sm:text-base text-slate-200 leading-relaxed max-w-2xl font-medium">
                {tr(
                  customDescription ||
                    'ساهم وشارك في الخير. تبرع وساهم في دعم مشاريع الجمعيات ومبادراتها الخيرية والتنموية، وكن جزءًا من صناعة أثر إيجابي في المجتمع.',
                  lang
                )}
              </p>

              <div className="pt-2 flex items-center flex-wrap gap-4 sm:gap-6 text-xs text-emerald-200">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>{tr('تحويل مباشر لمشاريع الجمعيات', lang)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>{tr('شفافية رقمية وتوثيق ميداني', lang)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>{tr('تصفية ذكية حسب دولتك ومدينتك', lang)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ================= SMART FILTER BAR ================= */}
        <div
          id="donations-smart-filters-bar"
          className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/90 p-4 sm:p-6 shadow-xs space-y-4"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold">
                <Filter className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-black text-slate-900">
                  {tr('البحث والتصفية الذكية للجمعيات والمشاريع', lang)}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {tr('تم تحديد دولتك تلقائيًا لتسهيل الوصول للمبادرات والجمعيات الأقرب إليك', lang)}
                </p>
              </div>
            </div>

            <div className="flex items-center flex-wrap gap-2 self-end lg:self-auto">
              {(selectedCity !== 'all' || selectedDomains.length > 0 || searchQuery.trim() !== '') && (
                <button
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-600 hover:text-emerald-700 bg-slate-100 hover:bg-emerald-50 transition-colors cursor-pointer"
                  title={tr('إعادة ضبط الفلاتر', lang)}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{tr('إعادة ضبط', lang)}</span>
                </button>
              )}
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                {tr('عملة العرض:', lang)} {localizedCurrencyName} ({visitorCurrency.code})
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                {filteredAssociations.length} {tr('جمعية متاحة', lang)}
              </span>
            </div>
          </div>

          {/* Filters Controls Grid: Country + City + Association Domains + Search Name */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 pt-2">
            {/* 1. Country Filter */}
            <div className="sm:col-span-1 lg:col-span-3">
              <label htmlFor="donations-country-select" className="block text-[11px] font-black text-slate-700 mb-1.5">
                <span className="flex items-center gap-1">
                  <Globe className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{tr('فلتر الدولة (تحديد تلقائي):', lang)}</span>
                </span>
              </label>
              <div className="relative">
                <select
                  id="donations-country-select"
                  value={selectedCountry}
                  onChange={(e) => handleCountryChange(e.target.value)}
                  className="w-full pe-3 ps-9 py-2.5 text-xs font-bold bg-slate-50 hover:bg-white focus:bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-slate-800 transition-all cursor-pointer shadow-xs appearance-none"
                >
                  {availableCountries.map((c) => (
                    <option key={c} value={c}>
                      {getLocalizedCountryName(c, lang)} {c === selectedCountry ? `📍 ${tr('(الدولة المحددة)', lang)}` : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* 2. City Filter */}
            <div className="sm:col-span-1 lg:col-span-3">
              <label htmlFor="donations-city-select" className="block text-[11px] font-black text-slate-700 mb-1.5">
                <span className="flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{tr('فلتر المدينة:', lang)}</span>
                </span>
              </label>
              <div className="relative">
                <select
                  id="donations-city-select"
                  value={selectedCity}
                  onChange={(e) => setSelectedCity(e.target.value)}
                  className="w-full pe-3 ps-9 py-2.5 text-xs font-bold bg-slate-50 hover:bg-white focus:bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-slate-800 transition-all cursor-pointer shadow-xs appearance-none"
                >
                  <option value="all">
                    {tr('كل المدن', lang)} ({availableCities.length})
                  </option>
                  {availableCities.map((city) => (
                    <option key={city} value={city}>
                      {getLocalizedCityName(city, selectedCountry, lang)}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* 3. Association Domains Filter */}
            <div className="sm:col-span-1 lg:col-span-3 relative" ref={domainsDropdownRef}>
              <label htmlFor="donations-domains-filter-btn" className="block text-[11px] font-black text-slate-700 mb-1.5">
                <span className="flex items-center gap-1">
                  <Tag className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{tr('مجالات الجمعية:', lang)}</span>
                </span>
              </label>
              <div className="relative">
                <button
                  id="donations-domains-filter-btn"
                  type="button"
                  onClick={() => setIsDomainsDropdownOpen((prev) => !prev)}
                  aria-expanded={isDomainsDropdownOpen}
                  aria-haspopup="listbox"
                  className={`w-full py-2.5 ps-3.5 ${
                    selectedDomains.length > 0 ? 'pe-14' : 'pe-9'
                  } text-xs font-bold border rounded-xl outline-none transition-all cursor-pointer shadow-xs text-start flex items-center justify-between gap-2 ${
                    isDomainsDropdownOpen || selectedDomains.length > 0
                      ? 'bg-white border-emerald-500 ring-2 ring-emerald-500/15 text-slate-900'
                      : 'bg-slate-50 hover:bg-white border-slate-200 text-slate-800'
                  }`}
                >
                  <span className="truncate">
                    {selectedDomains.length === 0
                      ? `${tr('كل مجالات الجمعية', lang)} (${availableDomainOptions.length})`
                      : selectedDomains.length === 1
                      ? tr(selectedDomains[0], lang)
                      : tr('تم تحديد {count} مجالات', lang, { count: selectedDomains.length })}
                  </span>
                </button>

                {selectedDomains.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedDomains([]);
                    }}
                    className="absolute end-8 top-1/2 -translate-y-1/2 text-slate-400 hover:text-rose-600 p-0.5 rounded cursor-pointer transition-colors"
                    title={tr('إلغاء تحديد مجالات الجمعية', lang)}
                    aria-label={tr('إلغاء تحديد مجالات الجمعية', lang)}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                <ChevronDown
                  className={`w-4 h-4 text-slate-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none transition-transform duration-200 ${
                    isDomainsDropdownOpen ? 'rotate-180 text-emerald-600' : ''
                  }`}
                />

                {isDomainsDropdownOpen && (
                  <div
                    id="donations-domains-dropdown-panel"
                    role="listbox"
                    aria-multiselectable="true"
                    className="absolute top-full start-0 mt-2 w-full sm:min-w-[310px] max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-2xl shadow-xl z-50 overflow-hidden"
                  >
                    <div className="p-2.5 border-b border-slate-100 bg-slate-50/80 space-y-2">
                      <div className="flex items-center justify-between gap-2 px-1">
                        <span className="text-[11px] font-black text-slate-700">
                          {selectedDomains.length === 0
                            ? tr('اختر مجالاً أو أكثر للتصفية', lang)
                            : tr('{count} محدد', lang, { count: selectedDomains.length })}
                        </span>
                        {selectedDomains.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedDomains([])}
                            className="text-[11px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                          >
                            {tr('عرض الكل', lang)}
                          </button>
                        )}
                      </div>

                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={domainsSearchQuery}
                          onChange={(e) => setDomainsSearchQuery(e.target.value)}
                          placeholder={tr('ابحث داخل مجالات الجمعية...', lang)}
                          className="w-full bg-white border border-slate-200 rounded-xl py-1.5 ps-8 pe-7 text-xs text-slate-800 focus:border-emerald-500 outline-none placeholder:text-slate-400"
                        />
                        {domainsSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setDomainsSearchQuery('')}
                            className="absolute end-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                            aria-label={tr('مسح بحث المجالات', lang)}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
                      {filteredDomainOptions.length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-400 font-medium">
                          {tr('لا توجد مجالات مطابقة لبحثك', lang)}
                        </div>
                      ) : (
                        filteredDomainOptions.map((domain) => {
                          const isChecked = selectedDomains.includes(domain);
                          return (
                            <button
                              key={domain}
                              type="button"
                              role="option"
                              aria-selected={isChecked}
                              onClick={() => handleToggleDomain(domain)}
                              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-start text-xs transition-colors cursor-pointer ${
                                isChecked
                                  ? 'bg-emerald-50 text-emerald-900 font-bold'
                                  : 'hover:bg-slate-50 text-slate-700 font-medium'
                              }`}
                            >
                              <span
                                className={`w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                                  isChecked
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : 'bg-white border-slate-300'
                                }`}
                              >
                                {isChecked && <Check className="w-3 h-3" />}
                              </span>
                              <span className="flex-1 leading-snug">{tr(domain, lang)}</span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 4. Search by Association Name */}
            <div className="sm:col-span-1 lg:col-span-3">
              <label htmlFor="donations-search-name-input" className="block text-[11px] font-black text-slate-700 mb-1.5">
                <span className="flex items-center gap-1">
                  <Search className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{tr('البحث باسم الجمعية (بحث فوري جزئي):', lang)}</span>
                </span>
              </label>
              <div className="relative">
                <input
                  id="donations-search-name-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('اكتب اسم الجمعية (مثال: النور، الأمل، أطلس، البر...)', lang)}
                  className="w-full pe-9 ps-9 py-2.5 text-xs font-medium bg-slate-50 hover:bg-white focus:bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-slate-900 transition-all shadow-xs placeholder:text-slate-400"
                />
                <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold px-1 py-0.5 rounded cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Active Selected Domains Pills */}
          {selectedDomains.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
              <span className="text-[11px] font-bold text-slate-500 me-1">
                {tr('المجالات المحددة:', lang)}
              </span>
              {selectedDomains.map((domain) => (
                <span
                  key={domain}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold"
                >
                  <span>{tr(domain, lang)}</span>
                  <button
                    type="button"
                    onClick={() => handleToggleDomain(domain)}
                    className="text-emerald-600 hover:text-rose-600 transition-colors cursor-pointer"
                    aria-label={tr(domain, lang)}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* ================= ASSOCIATIONS CARDS LIST ================= */}
        <div id="donations-active-associations-container">
          {isLoading ? (
            <div className="py-20 text-center bg-white rounded-3xl border border-slate-200 p-8 space-y-3">
              <div className="w-10 h-10 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs font-bold text-slate-500">{tr('جاري تحميل الجمعيات والمشاريع التنموية المعتمدة...', lang)}</p>
            </div>
          ) : filteredAssociations.length === 0 ? (
            /* ================= EMPTY STATE ================= */
            <div
              id="donations-no-results-state"
              className="py-16 text-center bg-white rounded-3xl border border-slate-200/90 p-8 shadow-xs space-y-4"
            >
              <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto text-slate-400">
                <Building2 className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base sm:text-lg font-black text-slate-800">
                  {tr('لم يتم العثور على جمعيات مطابقة لبحثك.', lang)}
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                  {selectedCountry ? `${getLocalizedCountryName(selectedCountry, lang)}` : ''}
                  {selectedCity !== 'all' ? ` • ${getLocalizedCityName(selectedCity, selectedCountry, lang)}` : ''}
                  {selectedDomains.length > 0 ? ` • ${selectedDomains.map((d) => tr(d, lang)).join(', ')}` : ''}
                  {searchQuery ? ` • "${searchQuery}"` : ''}
                </p>
              </div>
              <div className="pt-2">
                <button
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>{tr('إعادة ضبط معايير البحث', lang)}</span>
                </button>
              </div>
            </div>
          ) : (
            /* ================= ASSOCIATION CARDS GRID ================= */
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredAssociations.map((assoc) => {
                const isTemplate = assoc.isTemplate || assoc.id === 'tenant_nour';
                const activeCampaign = getAdCampaignForTenant(assoc.id);
                const localizedAssocName = getLocalizedAssociationName(assoc, lang);
                const localizedTagline = getLocalizedAssociationTagline(assoc, lang);
                const localizedCity = getLocalizedCityName(assoc.city, assoc.country, lang);
                const localizedCountry = getLocalizedCountryName(assoc.country, lang);
                const stats = assoc.stats || {
                  membersCount: 0,
                  activitiesCount: 0,
                  totalBalance: 0,
                  campaignsCount: 0,
                };

                return (
                  <div
                    key={assoc.id}
                    id={`donation-card-${assoc.id}`}
                    className={`bg-white rounded-3xl border overflow-hidden shadow-xs hover:shadow-xl transition-all duration-300 flex flex-col group ${
                      activeCampaign
                        ? 'border-amber-400 ring-2 ring-amber-400/30'
                        : isTemplate
                        ? 'border-amber-300/80 ring-2 ring-amber-400/20'
                        : 'border-slate-200/90 hover:border-emerald-300'
                    }`}
                  >
                    {/* Card Banner Image Header */}
                    <div className="h-36 bg-slate-900 relative overflow-hidden">
                      <img
                        src={
                          assoc.bannerImageUrl ||
                          'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=800&q=80'
                        }
                        alt={localizedAssocName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover opacity-75 group-hover:scale-105 transition-transform duration-500"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/30 to-transparent" />

                      {/* Top Badges */}
                      <div className="absolute top-3 end-3 flex flex-wrap items-center gap-1.5 z-10">
                        {activeCampaign && (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-sm flex items-center gap-1 animate-in fade-in">
                            <Sparkles className="w-3 h-3 text-amber-200" />
                            <span>{tr(activeCampaign.title || 'مبادرة متميزة', lang)}</span>
                          </span>
                        )}
                        {isTemplate && !activeCampaign && (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-500 text-white shadow-sm flex items-center gap-1">
                            <Award className="w-3 h-3" />
                            <span>{tr('النموذج الأساسي', lang)}</span>
                          </span>
                        )}
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 shadow-sm bg-emerald-600 text-white">
                          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                          <span>{tr('جمعية نشطة', lang)}</span>
                        </span>
                      </div>

                      {/* Location Badge */}
                      <div className="absolute bottom-3 start-3 text-white text-xs font-bold flex items-center gap-1.5 z-10 bg-black/40 backdrop-blur-sm px-2.5 py-1 rounded-lg">
                        <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>
                          {localizedCity}, {localizedCountry}
                        </span>
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                      <div className="space-y-2">
                        {/* Name */}
                        <h3 className="text-base font-black text-slate-900 leading-snug group-hover:text-emerald-700 transition-colors">
                          {localizedAssocName}
                        </h3>

                        {/* Tagline / Mission */}
                        <p className="text-xs text-slate-500 leading-relaxed line-clamp-2 min-h-[36px]">
                          {tr(
                            localizedTagline ||
                              'مبادرات خيرية، دعم الأسر المعوزة، وتنفيذ مشاريع تنموية مستدامة بالمنطقة.',
                            lang
                          )}
                        </p>
                      </div>

                      {/* Stats Ribbon */}
                      <div className="grid grid-cols-3 gap-2 py-2.5 px-3 bg-slate-50 rounded-2xl border border-slate-100 text-center">
                        <div>
                          <span className="text-[10px] text-slate-400 block font-medium">
                            {tr('حملات التبرع', lang)}
                          </span>
                          <span className="text-xs font-black text-emerald-700">
                            {stats.campaignsCount ?? 2}
                          </span>
                        </div>
                        <div className="border-x border-slate-200/80">
                          <span className="text-[10px] text-slate-400 block font-medium">
                            {tr('الأنشطة', lang)}
                          </span>
                          <span className="text-xs font-black text-slate-700">
                            {stats.activitiesCount ?? 5}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block font-medium">
                            {tr('الأعضاء', lang)}
                          </span>
                          <span className="text-xs font-black text-slate-700">
                            {stats.membersCount ?? 14}
                          </span>
                        </div>
                      </div>

                      {/* Reactive Financial & Campaign Targets Ribbon */}
                      {(() => {
                        const assocCurr = resolveAssociationCurrency(null, assoc);
                        const assocCampaigns = (assocCampaignsMap[assoc.id] || getStoredCampaigns(assoc.id)).filter(
                          (c) => c.isVisibleOnStore !== false && c.status !== 'paused'
                        );
                        const totalTarget = assocCampaigns.reduce((acc, c) => acc + (Number(c.targetAmount) || 0), 0);
                        const totalCollected = assocCampaigns.reduce((acc, c) => acc + (Number(c.collectedAmount) || 0), 0);
                        const hasAuthorizedBalance = typeof stats.totalBalance === 'number' && Number.isFinite(stats.totalBalance);
                        const totalBalance = hasAuthorizedBalance ? stats.totalBalance : 0;
                        const hasCampaigns = totalTarget > 0 || totalCollected > 0;
                        const pct = totalTarget > 0 ? Math.min(100, Math.round((totalCollected / totalTarget) * 100)) : 0;
                        return (
                          <div className="p-3 bg-emerald-50/40 rounded-2xl border border-emerald-200/70 space-y-2">
                            <div className={`grid ${hasAuthorizedBalance ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 text-center`}>
                              {hasAuthorizedBalance && (
                                <div>
                                  <span className="text-[10px] text-slate-500 block font-medium">{tr('الرصيد', lang)}</span>
                                  <span className="text-[11px] font-black text-slate-900">
                                    <SmartAmount
                                      amount={totalBalance}
                                      baseCurrencyCode={assocCurr.code}
                                      lang={lang}
                                      displayMode="visitor"
                                      layout="stacked"
                                      equivalentClassName="text-[9px] text-slate-500 mt-0.5"
                                    />
                                  </span>
                                </div>
                              )}
                              <div className={hasAuthorizedBalance ? 'border-x border-emerald-200/70 px-1' : 'border-e border-emerald-200/70 px-1'}>
                                <span className="text-[10px] text-slate-500 block font-medium">{tr('تم جمع', lang)}</span>
                                <span className="text-[11px] font-black text-emerald-700">
                                  <SmartAmount
                                    amount={totalCollected}
                                    baseCurrencyCode={assocCurr.code}
                                    lang={lang}
                                    displayMode="visitor"
                                    layout="stacked"
                                    equivalentClassName="text-[9px] text-emerald-700/75 mt-0.5"
                                  />
                                </span>
                              </div>
                              <div>
                                <span className="text-[10px] text-slate-500 block font-medium">{tr('هدف التمويل', lang)}</span>
                                <span className="text-[11px] font-black text-amber-700">
                                  <SmartAmount
                                    amount={totalTarget}
                                    baseCurrencyCode={assocCurr.code}
                                    lang={lang}
                                    displayMode="visitor"
                                    layout="stacked"
                                    equivalentClassName="text-[9px] text-amber-700/75 mt-0.5"
                                  />
                                </span>
                              </div>
                            </div>

                            {hasCampaigns && (
                              <div className="space-y-1">
                                <div className="w-full h-1.5 bg-white rounded-full overflow-hidden border border-emerald-200/70">
                                  <div
                                    className="h-full bg-gradient-to-r from-emerald-600 to-teal-500 rounded-full transition-all duration-500"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Owner & Official Currency Info */}
                      <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-100 gap-2">
                        <span className="font-bold text-slate-700 truncate max-w-[160px]">
                          {tr('المسؤول:', lang)} {assoc.ownerName || tr('إدارة الجمعية', lang)}
                        </span>
                        {(() => {
                          const assocCurr = resolveAssociationCurrency(null, assoc);
                          return (
                            <span className="px-2 py-0.5 rounded-md font-bold bg-emerald-50 text-emerald-800 border border-emerald-200/70 text-[10px] shrink-0">
                              {tr('عملة الجمعية:', lang)} {getCurrencyLabel(assocCurr, lang)} ({assocCurr.code})
                            </span>
                          );
                        })()}
                      </div>

                      {/* Action CTA Buttons */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          id={`donate-direct-btn-${assoc.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (onDirectDonate) {
                              onDirectDonate(assoc);
                            } else {
                              onSelectTenant(assoc.id, true);
                            }
                          }}
                          className="w-full py-2.5 px-3 rounded-xl font-black text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20 shadow-xs active:scale-[0.98] select-none touch-manipulation"
                          title={`${tr('تبرع الآن', lang)} — ${localizedAssocName}`}
                          aria-label={`${tr('تبرع الآن', lang)} — ${localizedAssocName}`}
                        >
                          <HeartHandshake className="w-3.5 h-3.5 text-amber-300" />
                          <span>{tr('تبرع الآن', lang)}</span>
                        </button>

                        <button
                          type="button"
                          id={`visit-association-btn-${assoc.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectTenant(assoc.id, true);
                          }}
                          className={`w-full py-2.5 px-3 rounded-xl font-bold text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer border active:scale-[0.98] select-none touch-manipulation ${
                            isTemplate
                              ? 'border-amber-200 text-amber-800 bg-amber-50 hover:bg-amber-100'
                              : 'border-slate-200 text-slate-700 bg-slate-50 hover:bg-slate-100'
                          }`}
                          title={`${tr('تصفح المشاريع', lang)} — ${localizedAssocName}`}
                          aria-label={`${tr('تصفح المشاريع', lang)} — ${localizedAssocName}`}
                        >
                          <FolderHeart className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{tr('تصفح المشاريع', lang)}</span>
                          <ArrowLeft className="w-3 h-3 ltr:rotate-180" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Back to Home Portal Bottom Banner */}
        <div className="pt-6 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>{tr('SYOMAX منصة العمل الجمعوي • منظومة موحدة للتنمية والتضامن', lang)}</span>
          <button
            onClick={onBackToHome}
            className="inline-flex items-center gap-2 text-emerald-700 hover:text-emerald-800 font-bold cursor-pointer"
          >
            <ArrowRight className="w-4 h-4 ltr:rotate-180" />
            <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}</span>
          </button>
        </div>
      </main>
    </div>
  );
};

export default DonationProjectsPage;
