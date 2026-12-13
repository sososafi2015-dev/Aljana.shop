import { useEffect, useRef } from 'react';
import type { AssociationSettings, AssociationTenant, DonationCampaign, Language, UserRole } from '../types';
import {
  buildCanonicalUrl,
  buildSchemaGraph,
  CANONICAL_ORIGIN,
  getPageSeoMetadata,
  normalizeSeoLang,
  OG_IMAGE_URL,
  type PublicPageKey,
} from './seoRegistry';
import { getLocalizedAssociationName, getLocalizedText } from '../utils/languageEngine';

export interface UseSeoManagerParams {
  activeTenantId: string;
  activePublicPage: PublicPageKey;
  activeTab: string;
  role: UserRole;
  isMasterAdminOpen: boolean;
  isMasterAdminAuthModalOpen: boolean;
  isAssociationLoginOpen: boolean;
  isCreateWizardOpen: boolean;
  isMemberAuthOpen: boolean;
  isMemberRegistrationOpen: boolean;
  isAdminAuthOpen: boolean;
  hasLoggedInMember: boolean;
  lang: Language;
  currentTenant?: AssociationTenant;
  settings?: AssociationSettings;
  highlightedCampaign?: DonationCampaign | null;
}

const PRIVATE_TENANT_TABS = new Set([
  'admin',
  'my-account',
  'ledger',
  'operations',
  'members',
  'board-members',
  'contributions',
]);

function upsertMetaTag(
  attrName: 'name' | 'property',
  attrValue: string,
  content: string
): void {
  if (typeof document === 'undefined' || !document.head) return;
  let el = document.head.querySelector<HTMLMetaElement>(
    `meta[${attrName}="${attrValue}"]`
  );
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertLinkTag(
  rel: string,
  href: string,
  extraAttrs?: Record<string, string>
): void {
  if (typeof document === 'undefined' || !document.head) return;
  let selector = `link[rel="${rel}"]`;
  if (extraAttrs?.hreflang) {
    selector += `[hreflang="${extraAttrs.hreflang}"]`;
  }
  let el = document.head.querySelector<HTMLLinkElement>(selector);
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    if (extraAttrs) {
      for (const [k, v] of Object.entries(extraAttrs)) {
        el.setAttribute(k, v);
      }
    }
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertJsonLd(data: Record<string, any> | null): void {
  if (typeof document === 'undefined' || !document.head) return;
  const existing = document.getElementById('syomax-seo-jsonld');
  if (!data) {
    if (existing) existing.remove();
    return;
  }
  const script =
    (existing as HTMLScriptElement | null) || document.createElement('script');
  script.id = 'syomax-seo-jsonld';
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(data);
  if (!existing) {
    document.head.appendChild(script);
  }
}

function removeCanonicalAndHreflang(): void {
  if (typeof document === 'undefined' || !document.head) return;
  document.head
    .querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang]')
    .forEach((node) => node.remove());
}

function emitAnalyticsPageView(pagePath: string, pageTitle: string): void {
  if (typeof window === 'undefined') return;
  try {
    const cleanPath = pagePath.startsWith('/') ? pagePath : `/${pagePath}`;
    const pageLocation = `${window.location.origin}${cleanPath}`;
    const w = window as unknown as {
      dataLayer?: Array<Record<string, any>>;
      gtag?: (...args: any[]) => void;
    };
    if (Array.isArray(w.dataLayer)) {
      w.dataLayer.push({
        event: 'virtual_page_view',
        page_path: cleanPath,
        page_location: pageLocation,
        page_title: pageTitle,
      });
    }
    if (typeof w.gtag === 'function') {
      w.gtag('event', 'page_view', {
        page_path: cleanPath,
        page_location: pageLocation,
        page_title: pageTitle,
      });
    }
  } catch {}
}

export function useSeoManager(params: UseSeoManagerParams): void {
  const {
    activeTenantId,
    activePublicPage,
    activeTab,
    role,
    isMasterAdminOpen,
    isMasterAdminAuthModalOpen,
    isAssociationLoginOpen,
    isCreateWizardOpen,
    isMemberAuthOpen,
    isMemberRegistrationOpen,
    isAdminAuthOpen,
    hasLoggedInMember,
    lang,
    currentTenant,
    settings,
    highlightedCampaign,
  } = params;

  const lastTrackedPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const seoLang = normalizeSeoLang(lang);
    const isPortal = !activeTenantId || activeTenantId === 'portal';
    const isCertifiedTemplate =
      activeTenantId === 'tenant_nour' || currentTenant?.isTemplate === true;
    const isPublicShowcaseTenant =
      isCertifiedTemplate || currentTenant?.isVisibleOnPublicPortal === true;

    const hasPrivateModalOpen =
      isMasterAdminOpen ||
      isMasterAdminAuthModalOpen ||
      isAssociationLoginOpen ||
      isMemberAuthOpen ||
      isAdminAuthOpen;

    const isPrivateTenantTab = !isPortal && PRIVATE_TENANT_TABS.has(activeTab);

    // Strictly block search indexing for admin dashboards, member accounts, auth modals,
    // internal ledgers/operations, and private non-public association tenants.
    const isPrivateView =
      hasPrivateModalOpen ||
      isMasterAdminOpen ||
      (!isPortal &&
        (isPrivateTenantTab ||
          hasLoggedInMember ||
          role === 'admin' ||
          (!isPublicShowcaseTenant && !highlightedCampaign)));

    if (isPrivateView) {
      const privateLabel =
        seoLang === 'fr'
          ? 'Espace privé | SYOMAX'
          : seoLang === 'en'
            ? 'Private Workspace | SYOMAX'
            : seoLang === 'es'
              ? 'Espacio privado | SYOMAX'
              : 'مساحة عمل خاصة | SYOMAX';
      document.title = privateLabel;
      upsertMetaTag('name', 'robots', 'noindex, nofollow, noarchive');
      upsertMetaTag('name', 'googlebot', 'noindex, nofollow, noarchive');
      upsertMetaTag(
        'name',
        'description',
        seoLang === 'ar'
          ? 'قسم خاص محمي بنظام الصلاحيات داخل منصة SYOMAX.'
          : seoLang === 'es'
            ? 'Espacio privado protegido dentro de la plataforma SYOMAX.'
            : 'Protected private workspace within SYOMAX.'
      );
      removeCanonicalAndHreflang();
      upsertJsonLd(null);
      return;
    }

    // Resolve public page key
    let resolvedKey: PublicPageKey = activePublicPage;
    if (!isPortal) {
      resolvedKey = 'association_template';
    }

    const baseMeta = getPageSeoMetadata(resolvedKey, seoLang);
    let pageTitle = baseMeta.title;
    let pageDescription = baseMeta.description;
    let canonicalUrl = buildCanonicalUrl(baseMeta.canonicalPath);
    let ogImage = OG_IMAGE_URL;

    if (!isPortal && highlightedCampaign) {
      const assocName =
        getLocalizedAssociationName(settings || currentTenant, lang) ||
        currentTenant?.name ||
        'SYOMAX';
      const campTitle = getLocalizedText(
        lang,
        highlightedCampaign.title,
        (highlightedCampaign as any).titleFr,
        (highlightedCampaign as any).titleEn
      );
      const campDesc = getLocalizedText(
        lang,
        highlightedCampaign.description,
        (highlightedCampaign as any).descriptionFr,
        (highlightedCampaign as any).descriptionEn
      );
      if (campTitle) {
        pageTitle = `${campTitle} | ${assocName}`;
      }
      if (campDesc) {
        pageDescription = campDesc.slice(0, 158);
      }
      if (
        highlightedCampaign.coverImage &&
        !highlightedCampaign.coverImage.startsWith('data:') &&
        /^https?:\/\//i.test(highlightedCampaign.coverImage)
      ) {
        ogImage = highlightedCampaign.coverImage;
      }
      canonicalUrl = `${CANONICAL_ORIGIN}/association/${encodeURIComponent(
        currentTenant?.slug || 'nour'
      )}`;
    } else if (!isPortal && isPublicShowcaseTenant && !isCertifiedTemplate && currentTenant?.slug) {
      const assocName =
        getLocalizedAssociationName(settings || currentTenant, lang) || currentTenant.name;
      pageTitle = `${assocName} | SYOMAX`;
      if (currentTenant.tagline) {
        pageDescription = currentTenant.tagline.slice(0, 158);
      }
      canonicalUrl = buildCanonicalUrl(`/association/${encodeURIComponent(currentTenant.slug)}`);
    } else if (!isPortal && isCertifiedTemplate && activeTab === 'activities') {
      pageTitle =
        seoLang === 'fr'
          ? 'Activités caritatives | Association An-Nour - SYOMAX'
          : seoLang === 'en'
            ? 'Charitable Activities | An-Nour Template - SYOMAX'
            : seoLang === 'es'
              ? 'Actividades benéficas | Asociación An-Nour - SYOMAX'
              : 'الأعمال والأنشطة الخيرية | النموذج المعتمد SYOMAX';
      canonicalUrl = buildCanonicalUrl('/association/nour');
    } else if (isCreateWizardOpen && isPortal) {
      pageTitle =
        seoLang === 'fr'
          ? 'Créer une plateforme associative | SYOMAX'
          : seoLang === 'en'
            ? 'Create Association Platform | SYOMAX'
            : seoLang === 'es'
              ? 'Crear plataforma asociativa | SYOMAX'
              : 'إنشاء منصة رقمية للجمعية | SYOMAX';
    }

    document.title = pageTitle;

    upsertMetaTag(
      'name',
      'robots',
      'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1'
    );
    upsertMetaTag(
      'name',
      'googlebot',
      'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1'
    );
    upsertMetaTag('name', 'description', pageDescription);
    upsertMetaTag('name', 'keywords', baseMeta.keywords.join(', '));

    upsertMetaTag('property', 'og:type', baseMeta.ogType);
    upsertMetaTag('property', 'og:site_name', 'SYOMAX');
    upsertMetaTag('property', 'og:title', pageTitle);
    upsertMetaTag('property', 'og:description', pageDescription);
    upsertMetaTag('property', 'og:url', canonicalUrl);
    upsertMetaTag('property', 'og:image', ogImage);
    upsertMetaTag('property', 'og:image:alt', pageTitle);
    upsertMetaTag(
      'property',
      'og:locale',
      seoLang === 'fr'
        ? 'fr_FR'
        : seoLang === 'en'
          ? 'en_US'
          : seoLang === 'es'
            ? 'es_ES'
            : 'ar_MA'
    );

    upsertMetaTag('name', 'twitter:card', 'summary_large_image');
    upsertMetaTag('name', 'twitter:title', pageTitle);
    upsertMetaTag('name', 'twitter:description', pageDescription);
    upsertMetaTag('name', 'twitter:image', ogImage);
    upsertMetaTag('name', 'twitter:image:alt', pageTitle);

    upsertLinkTag('canonical', canonicalUrl);
    upsertLinkTag('alternate', canonicalUrl, { hreflang: 'ar' });
    upsertLinkTag('alternate', canonicalUrl, { hreflang: 'fr' });
    upsertLinkTag('alternate', canonicalUrl, { hreflang: 'en' });
    upsertLinkTag('alternate', canonicalUrl, { hreflang: 'es' });
    upsertLinkTag('alternate', canonicalUrl, { hreflang: 'x-default' });

    const schemaGraph = buildSchemaGraph(resolvedKey, seoLang, canonicalUrl);
    upsertJsonLd(schemaGraph);

    // Emit SPA virtual pageview for Google Analytics / GTM on route transitions (skip initial load to prevent double-counting)
    if (typeof window !== 'undefined') {
      const currentPath = window.location.pathname || '/';
      if (lastTrackedPathRef.current === null) {
        lastTrackedPathRef.current = currentPath;
      } else if (lastTrackedPathRef.current !== currentPath) {
        lastTrackedPathRef.current = currentPath;
        emitAnalyticsPageView(currentPath, pageTitle);
      }
    }
  }, [
    activeTenantId,
    activePublicPage,
    activeTab,
    role,
    isMasterAdminOpen,
    isMasterAdminAuthModalOpen,
    isAssociationLoginOpen,
    isCreateWizardOpen,
    isMemberAuthOpen,
    isMemberRegistrationOpen,
    isAdminAuthOpen,
    hasLoggedInMember,
    lang,
    currentTenant?.id,
    currentTenant?.slug,
    currentTenant?.name,
    currentTenant?.isTemplate,
    currentTenant?.isVisibleOnPublicPortal,
    settings?.name,
    highlightedCampaign?.id,
    highlightedCampaign?.title,
    highlightedCampaign?.description,
    highlightedCampaign?.coverImage,
  ]);
}
