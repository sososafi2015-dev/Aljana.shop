import type { Language } from '../types';

export const CANONICAL_ORIGIN = 'https://syomax.com';
export const OG_IMAGE_URL = `${CANONICAL_ORIGIN}/og-syomax.jpg`;
export const PLATFORM_WHATSAPP_RAW = '00212718861646';
export const PLATFORM_WHATSAPP_E164 = '+212718861646';

export type PublicPageKey =
  | 'home'
  | 'about'
  | 'features'
  | 'associations'
  | 'donations'
  | 'faq'
  | 'contact'
  | 'association_template';

export interface FaqEntry {
  question: string;
  answer: string;
}

export interface FeatureEntry {
  id: string;
  title: string;
  description: string;
  highlights: string[];
}

export interface PageSeoMetadata {
  title: string;
  description: string;
  keywords: string[];
  canonicalPath: string;
  ogType: 'website' | 'article';
  breadcrumbLabel: string;
  h1: string;
  lead: string;
}

export interface ResolvedRouteInfo {
  isPrivate: boolean;
  publicPage: PublicPageKey;
  canonicalPath: string;
  tenantSlug?: string;
}

export const PUBLIC_SITEMAP_PATHS: Array<{
  path: string;
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: string;
}> = [
  { path: '/', changefreq: 'daily', priority: '1.0' },
  { path: '/about', changefreq: 'monthly', priority: '0.8' },
  { path: '/features', changefreq: 'weekly', priority: '0.9' },
  { path: '/associations', changefreq: 'daily', priority: '0.9' },
  { path: '/donations', changefreq: 'daily', priority: '0.9' },
  { path: '/faq', changefreq: 'weekly', priority: '0.8' },
  { path: '/contact', changefreq: 'monthly', priority: '0.7' },
  { path: '/association/nour', changefreq: 'weekly', priority: '0.8' },
];

const PRIVATE_PATH_PREFIXES = [
  '/admin',
  '/master-admin',
  '/master_admin',
  '/login',
  '/auth',
  '/my-account',
  '/account',
  '/dashboard',
  '/documents',
  '/invoices',
  '/proofs',
  '/finance',
  '/ledger',
  '/operations',
  '/members',
  '/board-members',
  '/api',
  '/payment-confirmation',
  '/payment-success',
  '/payment-thank-you',
];

const PRIVATE_QUERY_TABS = new Set([
  'admin',
  'my-account',
  'operations',
  'ledger',
  'members',
  'board-members',
  'contributions',
  'documents',
  'invoices',
]);

/**
 * Normalizes a requested pathname & query string into a strict allowlisted route context.
 * Never reflects unvalidated user input into canonical URLs or schema metadata.
 */
export function resolveRouteInfoFromUrl(
  rawPathname = '/',
  rawSearch = ''
): ResolvedRouteInfo {
  const cleanPath = (rawPathname || '/').split('?')[0].split('#')[0].trim() || '/';
  const normalizedPath = cleanPath !== '/' ? cleanPath.replace(/\/+$/, '') : '/';
  const lowerPath = normalizedPath.toLowerCase();

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
  } catch {
    params = new URLSearchParams();
  }

  // 1. Strictly detect private/sensitive paths
  if (
    PRIVATE_PATH_PREFIXES.some(
      (prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`)
    )
  ) {
    return {
      isPrivate: true,
      publicPage: 'home',
      canonicalPath: '/',
    };
  }

  // 2. Strictly detect private/admin/member/document query parameters
  const tab = (params.get('tab') || '').trim().toLowerCase();
  if (
    PRIVATE_QUERY_TABS.has(tab) ||
    params.get('admin') === 'true' ||
    params.has('adminTab') ||
    params.has('memberLogin') ||
    params.has('invoice') ||
    params.has('proof')
  ) {
    return {
      isPrivate: true,
      publicPage: 'home',
      canonicalPath: '/',
    };
  }

  // 3. Dedicated public informational pages
  if (lowerPath === '/about') {
    return { isPrivate: false, publicPage: 'about', canonicalPath: '/about' };
  }
  if (lowerPath === '/features') {
    return { isPrivate: false, publicPage: 'features', canonicalPath: '/features' };
  }
  if (lowerPath === '/associations') {
    return { isPrivate: false, publicPage: 'associations', canonicalPath: '/associations' };
  }
  if (lowerPath === '/donations' || params.get('donations') === 'true') {
    return { isPrivate: false, publicPage: 'donations', canonicalPath: '/donations' };
  }
  if (lowerPath === '/faq') {
    return { isPrivate: false, publicPage: 'faq', canonicalPath: '/faq' };
  }
  if (lowerPath === '/contact') {
    return { isPrivate: false, publicPage: 'contact', canonicalPath: '/contact' };
  }

  // 4. Public Certified Template Association (/association/nour or ?tenant=tenant_nour)
  const assocMatch = normalizedPath.match(/^\/(?:association|tenant|a)\/([^/?#]+)$/i);
  const queryTenant = (params.get('tenant') || params.get('association') || '').trim();
  const candidateTenant = (assocMatch?.[1] || queryTenant || '').trim().toLowerCase();

  if (candidateTenant === 'nour' || candidateTenant === 'tenant_nour') {
    return {
      isPrivate: false,
      publicPage: 'association_template',
      canonicalPath: '/association/nour',
      tenantSlug: 'nour',
    };
  }

  // User-created private tenants (?tenant=... or /association/:other) default to non-indexable unless explicitly flagged public
  if (candidateTenant && candidateTenant !== 'portal') {
    return {
      isPrivate: true,
      publicPage: 'home',
      canonicalPath: '/',
      tenantSlug: candidateTenant,
    };
  }

  // 5. Root homepage
  if (lowerPath === '/') {
    return { isPrivate: false, publicPage: 'home', canonicalPath: '/' };
  }

  // Any unknown route defaults cleanly to portal homepage canonical
  return { isPrivate: false, publicPage: 'home', canonicalPath: '/' };
}

export type SeoLang = 'ar' | 'fr' | 'en' | 'es';

export function normalizeSeoLang(lang?: Language | string): SeoLang {
  if (lang === 'fr') return 'fr';
  if (lang === 'en') return 'en';
  if (lang === 'es') return 'es';
  if (lang === 'ar') return 'ar';
  // For other international languages (de, it, tr, pt, zh, ja), serve English search metadata
  return lang ? 'en' : 'ar';
}

const SEO_PAGE_COPY: Record<SeoLang, Record<PublicPageKey, PageSeoMetadata>> = {
  ar: {
    home: {
      title: 'SYOMAX | منصة إدارة الجمعيات والتبرعات الرقمية',
      description:
        'منصة إدارة الجمعيات SYOMAX وبرنامج تسيير الجمعيات بالمغرب والعالم: منصة رقمية للجمعيات توفر إدارة المنخرطين، سجل الشفافية، وحملات التبرعات.',
      keywords: [
        'منصة إدارة الجمعيات',
        'برنامج تسيير الجمعيات بالمغرب',
        'منصة رقمية للجمعيات',
        'تمويل الجمعيات والتبرعات',
        'إدارة المنخرطين والجمعيات',
        'SYOMAX',
      ],
      canonicalPath: '/',
      ogType: 'website',
      breadcrumbLabel: 'الرئيسية',
      h1: 'منصة SYOMAX السحابية لإدارة الجمعيات والعمل الخيري',
      lead: 'منصة رقمية متكاملة للجمعيات تمنح كل جمعية فضاءً مستقلاً لإدارة المنخرطين والاشتراكات والمالية الشفافة وحملات التبرع.',
    },
    about: {
      title: 'من نحن | SYOMAX منصة إدارة الجمعيات السحابية',
      description:
        'تعرّف على SYOMAX: منصة رقمية للجمعيات في المغرب والعالم لتمكين الجمعيات الخيرية والتنموية من الحكامة الرقمية، إدارة المنخرطين، وتمويل المشاريع.',
      keywords: [
        'منصة إدارة الجمعيات',
        'منصة رقمية للجمعيات',
        'برنامج تسيير الجمعيات بالمغرب',
        'SYOMAX منصة العمل الجمعوي',
      ],
      canonicalPath: '/about',
      ogType: 'article',
      breadcrumbLabel: 'من نحن',
      h1: 'عن منصة SYOMAX للعمل الجمعوي والحكامة الرقمية',
      lead: 'نوفّر بنية سحابية مستقلة لكل جمعية لتعزيز الشفافية المالية وتبسيط تسيير المنخرطين وتوثيق الأنشطة الميدانية.',
    },
    features: {
      title: 'مميزات برنامج تسيير الجمعيات بالمغرب | SYOMAX',
      description:
        'اكتشف مميزات برنامج تسيير الجمعيات SYOMAX: إدارة المنخرطين وبطاقات QR، سجل مالي شفاف، حملات تمويل الجمعيات والتبرعات، وصلاحيات إدارية دقيقة.',
      keywords: [
        'برنامج تسيير الجمعيات بالمغرب',
        'إدارة المنخرطين والجمعيات',
        'منصة إدارة الجمعيات',
        'تمويل الجمعيات والتبرعات',
      ],
      canonicalPath: '/features',
      ogType: 'website',
      breadcrumbLabel: 'المميزات والخدمات',
      h1: 'مميزات وخدمات منصة إدارة الجمعيات SYOMAX',
      lead: 'أدوات عملية شاملة لتسيير الجمعيات: السجلات المالية، الاشتراكات، بطاقات العضوية، الأنشطة الخيرية، وحملات التبرع.',
    },
    associations: {
      title: 'دليل الجمعيات والنماذج المعتمدة | SYOMAX',
      description:
        'استعرض دليل الجمعيات والنماذج الرقمية المعتمدة على منصة SYOMAX، وتعرّف على كيفية حصول كل جمعية على منصة مستقلة للأنشطة والتبرعات.',
      keywords: [
        'دليل الجمعيات بالمغرب',
        'منصة إدارة الجمعيات',
        'منصة رقمية للجمعيات',
        'قالب جمعية النور',
        'SYOMAX',
      ],
      canonicalPath: '/associations',
      ogType: 'website',
      breadcrumbLabel: 'الجمعيات',
      h1: 'دليل الجمعيات والنماذج المعتمدة في منصة SYOMAX',
      lead: 'استكشف النماذج العامة والجمعيات المعلنة على المنصة، واطّلع على هيكل الأنشطة الخيرية وحملات التبرع المعتمدة.',
    },
    donations: {
      title: 'تمويل الجمعيات والتبرعات ومشاريع التنمية | SYOMAX',
      description:
        'استكشف مشاريع التنمية وحملات تمويل الجمعيات والتبرعات عبر منصة SYOMAX، وساهم في دعم المبادرات الخيرية والاجتماعية المعتمدة بشفافية تامة.',
      keywords: [
        'تمويل الجمعيات والتبرعات',
        'منصة رقمية للجمعيات',
        'تبرع وشارك في مشاريع التنمية',
        'SYOMAX',
      ],
      canonicalPath: '/donations',
      ogType: 'website',
      breadcrumbLabel: 'التبرعات ومشاريع التنمية',
      h1: 'بوابة مشاريع التنمية وتمويل الجمعيات والتبرعات',
      lead: 'تعرّف على الحملات التنموية والإنسانية المنشورة من الجمعيات الفعّالة وساهم في دعم مشاريع الأثر الاجتماعي.',
    },
    faq: {
      title: 'الأسئلة الشائعة حول إدارة الجمعيات | SYOMAX',
      description:
        'إجابات واضحة ومباشرة حول استخدام منصة إدارة الجمعيات SYOMAX، الخصوصية، عزل البيانات، الاشتراكات، تمويل الجمعيات والتبرعات، وتسيير المنخرطين.',
      keywords: [
        'منصة إدارة الجمعيات',
        'برنامج تسيير الجمعيات بالمغرب',
        'إدارة المنخرطين والجمعيات',
        'أسئلة شائعة SYOMAX',
      ],
      canonicalPath: '/faq',
      ogType: 'website',
      breadcrumbLabel: 'الأسئلة الشائعة',
      h1: 'الأسئلة الشائعة حول منصة SYOMAX للجمعيات',
      lead: 'معلومات دقيقة ومختصرة تشرح آلية عمل المنصة، استقلال قواعد البيانات، وأنظمة الحماية والخصوصية.',
    },
    contact: {
      title: 'تواصل معنا | SYOMAX منصة العمل الجمعوي',
      description:
        'تواصل مباشرة مع فريق دعم منصة SYOMAX لإنشاء منصة رقمية لجمعيتك، الاستفسار عن تفعيل الحسابات، أو طلب المساعدة التقنية.',
      keywords: [
        'تواصل مع SYOMAX',
        'منصة رقمية للجمعيات',
        'منصة إدارة الجمعيات',
      ],
      canonicalPath: '/contact',
      ogType: 'website',
      breadcrumbLabel: 'تواصل معنا',
      h1: 'التواصل والدعم الفني لمنصة SYOMAX',
      lead: 'فريق الدعم جاهز لمساعدة الجمعيات والمؤسسات التنموية في تفعيل منصاتها وتخصيص احتياجاتها.',
    },
    association_template: {
      title: 'النموذج المعتمد للجمعيات | جمعية النور - SYOMAX',
      description:
        'استعرض النموذج المعتمد لعمل منصة إدارة الجمعيات SYOMAX عبر نموذج جمعية النور للتنمية والتضامن: الأنشطة الخيرية، التصويت، وحملات التبرع.',
      keywords: [
        'قالب جمعية النور',
        'منصة إدارة الجمعيات',
        'برنامج تسيير الجمعيات بالمغرب',
        'منصة رقمية للجمعيات',
      ],
      canonicalPath: '/association/nour',
      ogType: 'website',
      breadcrumbLabel: 'النموذج المعتمد',
      h1: 'القالب الأساسي المعتمد لإدارة الجمعيات — جمعية النور للتنمية والتضامن',
      lead: 'نموذج تفاعلي حي يوضح بنية الصفحات العامة، الأنشطة الخيرية، وحملات التبرع التي تحصل عليها كل جمعية عند الانضمام.',
    },
  },
  fr: {
    home: {
      title: 'SYOMAX | Gestion des associations au Maroc & Dons',
      description:
        'SYOMAX est un logiciel de gestion associative cloud au Maroc et à l’international : gestion des adhérents, transparence financière et campagnes de dons.',
      keywords: [
        'Gestion des associations au Maroc',
        'Logiciel de gestion associative',
        'Plateforme associative Maroc',
        'Gestion des dons et adhérents',
        'SYOMAX',
      ],
      canonicalPath: '/',
      ogType: 'website',
      breadcrumbLabel: 'Accueil',
      h1: 'SYOMAX : Plateforme cloud de gestion des associations au Maroc',
      lead: 'Un logiciel de gestion associative tout-en-un offrant à chaque association son espace isolé pour gérer adhérents, transparence financière et dons.',
    },
    about: {
      title: 'À propos | SYOMAX Logiciel de gestion associative',
      description:
        'Découvrez SYOMAX, la plateforme numérique dédiée à la gestion des associations au Maroc et dans le monde avec gouvernance transparente et isolation des données.',
      keywords: [
        'Logiciel de gestion associative',
        'Gestion des associations au Maroc',
        'SYOMAX',
      ],
      canonicalPath: '/about',
      ogType: 'article',
      breadcrumbLabel: 'À propos',
      h1: 'À propos de la plateforme associative SYOMAX',
      lead: 'SYOMAX digitalise le secteur associatif grâce à une architecture multi-tenant sécurisée et conforme aux standards de transparence.',
    },
    features: {
      title: 'Fonctionnalités | Logiciel de gestion associative SYOMAX',
      description:
        'Explorez les modules du logiciel de gestion associative SYOMAX : registre des adhérents et cartes QR, suivi financier, campagnes de dons et gouvernance multi-rôles.',
      keywords: [
        'Logiciel de gestion associative',
        'Gestion des associations au Maroc',
        'Cartes membres QR association',
      ],
      canonicalPath: '/features',
      ogType: 'website',
      breadcrumbLabel: 'Fonctionnalités',
      h1: 'Fonctionnalités complètes pour la gestion des associations',
      lead: 'Des outils pratiques conçus pour les associations caritatives, sociales, culturelles et sportives.',
    },
    associations: {
      title: 'Associations & Modèles certifiés | SYOMAX',
      description:
        'Consultez les associations publiques et le modèle officiel de la plateforme SYOMAX pour découvrir les activités solidaires et campagnes de dons.',
      keywords: [
        'Annuaire associations Maroc',
        'Gestion des associations au Maroc',
        'Logiciel de gestion associative',
        'SYOMAX',
      ],
      canonicalPath: '/associations',
      ogType: 'website',
      breadcrumbLabel: 'Associations',
      h1: 'Associations publiques et modèle certifié SYOMAX',
      lead: 'Découvrez le modèle associatif officiel ainsi que les associations publiées sur le portail public SYOMAX.',
    },
    donations: {
      title: 'Campagnes de dons et projets solidaires | SYOMAX',
      description:
        'Soutenez des projets de développement et campagnes de financement associatif vérifiées sur SYOMAX en toute transparence.',
      keywords: [
        'Dons associations Maroc',
        'Campagnes solidaires',
        'Gestion des associations au Maroc',
      ],
      canonicalPath: '/donations',
      ogType: 'website',
      breadcrumbLabel: 'Projets & Dons',
      h1: 'Portail des projets de développement et campagnes de dons',
      lead: 'Découvrez les initiatives solidaires portées par les associations actives et contribuez directement à leurs projets.',
    },
    faq: {
      title: 'FAQ | Gestion des associations au Maroc - SYOMAX',
      description:
        'Réponses claires sur le fonctionnement du logiciel de gestion associative SYOMAX, la confidentialité des données, les adhésions et les dons.',
      keywords: [
        'FAQ gestion associative',
        'Logiciel de gestion associative',
        'Gestion des associations au Maroc',
      ],
      canonicalPath: '/faq',
      ogType: 'website',
      breadcrumbLabel: 'FAQ',
      h1: 'Questions fréquentes sur la plateforme SYOMAX',
      lead: 'Informations vérifiées sur la création d’espace associatif, la confidentialité des documents et les modes de contribution.',
    },
    contact: {
      title: 'Contact | SYOMAX Gestion des associations au Maroc',
      description:
        'Contactez l’équipe SYOMAX via WhatsApp ou le portail officiel pour lancer ou configurer la plateforme numérique de votre association.',
      keywords: ['Contact SYOMAX', 'Gestion des associations au Maroc'],
      canonicalPath: '/contact',
      ogType: 'website',
      breadcrumbLabel: 'Contact',
      h1: 'Contacter l’équipe SYOMAX',
      lead: 'Notre équipe accompagne les dirigeants associatifs dans le déploiement et l’activation de leur espace dédié.',
    },
    association_template: {
      title: 'Modèle officiel | Association An-Nour - SYOMAX',
      description:
        'Consultez le modèle de référence SYOMAX via l’Association An-Nour : activités humanitaires, gouvernance transparente et campagnes de dons.',
      keywords: [
        'Modèle association SYOMAX',
        'Logiciel de gestion associative',
        'Association An-Nour',
      ],
      canonicalPath: '/association/nour',
      ogType: 'website',
      breadcrumbLabel: 'Modèle officiel',
      h1: 'Modèle officiel de plateforme associative — Association An-Nour',
      lead: 'Démonstration publique illustrant la structure des activités, sondages et projets de financement d’une association sur SYOMAX.',
    },
  },
  en: {
    home: {
      title: 'SYOMAX | Association & Nonprofit Management Platform',
      description:
        'SYOMAX is a multi-tenant Association Management Platform and Nonprofit Management Software for member registries, transparent accounting, and donation campaigns.',
      keywords: [
        'Association Management Platform',
        'Nonprofit Management Software',
        'Donation Management Platform',
        'SYOMAX',
      ],
      canonicalPath: '/',
      ogType: 'website',
      breadcrumbLabel: 'Home',
      h1: 'SYOMAX Cloud Association & Nonprofit Management Platform',
      lead: 'An isolated, multilingual digital workspace for nonprofits and associations to manage members, transparent financials, activities, and donations.',
    },
    about: {
      title: 'About SYOMAX | Association Management Platform',
      description:
        'Learn how SYOMAX empowers nonprofits in Morocco and worldwide with dedicated cloud workspaces, strict data isolation, and transparent donation tracking.',
      keywords: [
        'Association Management Platform',
        'Nonprofit Management Software',
        'SYOMAX',
      ],
      canonicalPath: '/about',
      ogType: 'article',
      breadcrumbLabel: 'About',
      h1: 'About the SYOMAX Nonprofit Management Platform',
      lead: 'Built to modernize charitable, social, and community organizations through transparent digital governance.',
    },
    features: {
      title: 'Features | Nonprofit Management Software - SYOMAX',
      description:
        'Explore SYOMAX features: QR membership cards, financial transparency ledger, role-based sub-admins, field activity galleries, and a Donation Management Platform.',
      keywords: [
        'Nonprofit Management Software',
        'Association Management Platform',
        'Donation Management Platform',
      ],
      canonicalPath: '/features',
      ogType: 'website',
      breadcrumbLabel: 'Features',
      h1: 'Features of the SYOMAX Nonprofit Management Software',
      lead: 'Comprehensive digital tools tailored to modern association governance, fundraising, and community engagement.',
    },
    associations: {
      title: 'Associations & Certified Models | SYOMAX',
      description:
        'Browse public showcase associations and the certified SYOMAX association template to explore field activities, polls, and transparent donation campaigns.',
      keywords: [
        'Nonprofit directory',
        'Association Management Platform',
        'Nonprofit Management Software',
        'SYOMAX',
      ],
      canonicalPath: '/associations',
      ogType: 'website',
      breadcrumbLabel: 'Associations',
      h1: 'Public Associations & Certified Models on SYOMAX',
      lead: 'Explore the certified reference association template and publicly listed organizations powered by SYOMAX.',
    },
    donations: {
      title: 'Donation Management Platform & Campaigns | SYOMAX',
      description:
        'Discover verified community development projects and charity campaigns on the SYOMAX Donation Management Platform and contribute directly with transparency.',
      keywords: [
        'Donation Management Platform',
        'Nonprofit Management Software',
        'Charity fundraising platform',
      ],
      canonicalPath: '/donations',
      ogType: 'website',
      breadcrumbLabel: 'Donations & Projects',
      h1: 'Community Development Projects & Donation Campaigns',
      lead: 'Browse verified social and humanitarian campaigns launched by active associations on SYOMAX.',
    },
    faq: {
      title: 'FAQ | Association & Nonprofit Management - SYOMAX',
      description:
        'Frequently asked questions about SYOMAX Association Management Platform, multi-tenant privacy, member accounts, proof security, and donation workflows.',
      keywords: [
        'Association Management Platform FAQ',
        'Nonprofit Management Software',
        'Donation Management Platform',
      ],
      canonicalPath: '/faq',
      ogType: 'website',
      breadcrumbLabel: 'FAQ',
      h1: 'Frequently Asked Questions about SYOMAX',
      lead: 'Clear answers regarding platform architecture, strict privacy controls, multilingual support, and association onboarding.',
    },
    contact: {
      title: 'Contact SYOMAX | Association Management Platform',
      description:
        'Reach the SYOMAX team for association onboarding, technical support, and multi-tenant nonprofit platform activation.',
      keywords: [
        'Contact SYOMAX',
        'Association Management Platform',
        'Nonprofit Management Software',
      ],
      canonicalPath: '/contact',
      ogType: 'website',
      breadcrumbLabel: 'Contact',
      h1: 'Contact SYOMAX Platform Support',
      lead: 'Get direct assistance to launch your association platform or learn more about SYOMAX.',
    },
    association_template: {
      title: 'Certified Association Template | An-Nour - SYOMAX',
      description:
        'Preview the certified SYOMAX Nonprofit Management Software template via An-Nour Association: public activities, community polls, and fundraising campaigns.',
      keywords: [
        'Nonprofit Management Software demo',
        'Association Management Platform',
        'An-Nour template',
      ],
      canonicalPath: '/association/nour',
      ogType: 'website',
      breadcrumbLabel: 'Certified Template',
      h1: 'Certified Association Template — An-Nour Association for Development',
      lead: 'Live reference showcase demonstrating the public structure cloned for every new organization on SYOMAX.',
    },
  },
  es: {
    home: {
      title: 'SYOMAX | Plataforma de Gestión de Asociaciones y ONG',
      description:
        'SYOMAX es una plataforma cloud multi-tenant para la gestión de asociaciones y ONG: registro de socios, carnets QR, finanzas transparentes y campañas de donaciones.',
      keywords: [
        'Plataforma de gestión de asociaciones',
        'Software para ONG y asociaciones',
        'Gestión de socios y cuotas',
        'Plataforma de donaciones',
        'SYOMAX',
      ],
      canonicalPath: '/',
      ogType: 'website',
      breadcrumbLabel: 'Inicio',
      h1: 'SYOMAX: Plataforma Cloud de Gestión de Asociaciones y ONG',
      lead: 'Espacio digital independiente y multilingüe para que cada asociación gestione socios, transparencia financiera, actividades solidarias y donaciones.',
    },
    about: {
      title: 'Acerca de SYOMAX | Software de Gestión Asociativa',
      description:
        'Conoce SYOMAX, la plataforma digital diseñada para asociaciones benéficas, culturales y sociales en Marruecos y el mundo con aislamiento total de datos.',
      keywords: [
        'Plataforma de gestión de asociaciones',
        'Software para ONG',
        'Gobernanza asociativa digital',
        'SYOMAX',
      ],
      canonicalPath: '/about',
      ogType: 'article',
      breadcrumbLabel: 'Quiénes somos',
      h1: 'Sobre la plataforma asociativa SYOMAX',
      lead: 'Impulsamos la transformación digital de asociaciones y organizaciones sin fines de lucro con arquitectura multi-tenant y transparencia financiera.',
    },
    features: {
      title: 'Funciones | Software de Gestión de Asociaciones SYOMAX',
      description:
        'Explora las funciones de SYOMAX: registro de socios con tarjetas QR, libro financiero transparente, subadministradores con permisos RBAC y campañas de donaciones.',
      keywords: [
        'Software para ONG',
        'Gestión de socios y cuotas',
        'Tarjetas QR para socios',
        'Plataforma de donaciones',
      ],
      canonicalPath: '/features',
      ogType: 'website',
      breadcrumbLabel: 'Funciones',
      h1: 'Funciones completas para la gestión de asociaciones',
      lead: 'Herramientas prácticas creadas para asociaciones solidarias, culturales, deportivas y comunitarias.',
    },
    associations: {
      title: 'Asociaciones y Modelos Certificados | SYOMAX',
      description:
        'Explora las asociaciones públicas y el modelo oficial certificado de SYOMAX para conocer la estructura de actividades y campañas solidarias.',
      keywords: [
        'Directorio de asociaciones',
        'Plataforma de gestión de asociaciones',
        'Modelo oficial SYOMAX',
        'SYOMAX',
      ],
      canonicalPath: '/associations',
      ogType: 'website',
      breadcrumbLabel: 'Asociaciones',
      h1: 'Asociaciones públicas y modelo certificado en SYOMAX',
      lead: 'Descubre el modelo oficial de referencia y las organizaciones publicadas en el portal público de SYOMAX.',
    },
    donations: {
      title: 'Campañas de Donaciones y Proyectos Solidarios | SYOMAX',
      description:
        'Descubre proyectos de desarrollo y campañas benéficas verificadas en la plataforma SYOMAX y colabora con transparencia y soporte multidivisa.',
      keywords: [
        'Plataforma de donaciones',
        'Campañas solidarias',
        'Donaciones para asociaciones',
        'SYOMAX',
      ],
      canonicalPath: '/donations',
      ogType: 'website',
      breadcrumbLabel: 'Donaciones y Proyectos',
      h1: 'Portal de proyectos de desarrollo y campañas de donaciones',
      lead: 'Explora iniciativas sociales y humanitarias impulsadas por asociaciones activas en SYOMAX.',
    },
    faq: {
      title: 'Preguntas Frecuentes | Gestión de Asociaciones SYOMAX',
      description:
        'Respuestas claras sobre la plataforma de gestión de asociaciones SYOMAX, privacidad de datos, aislamiento multi-tenant, socios y donaciones.',
      keywords: [
        'Preguntas frecuentes SYOMAX',
        'Software para ONG',
        'Plataforma de gestión de asociaciones',
      ],
      canonicalPath: '/faq',
      ogType: 'website',
      breadcrumbLabel: 'Preguntas frecuentes',
      h1: 'Preguntas frecuentes sobre la plataforma SYOMAX',
      lead: 'Información directa sobre la arquitectura, seguridad, idiomas compatibles y creación de espacios asociativos.',
    },
    contact: {
      title: 'Contacto | SYOMAX Plataforma de Asociaciones',
      description:
        'Contacta con el equipo de SYOMAX por WhatsApp para lanzar, activar o configurar la plataforma digital de tu asociación.',
      keywords: [
        'Contacto SYOMAX',
        'Soporte plataforma asociativa',
        'Plataforma de gestión de asociaciones',
      ],
      canonicalPath: '/contact',
      ogType: 'website',
      breadcrumbLabel: 'Contacto',
      h1: 'Contacto y soporte técnico de SYOMAX',
      lead: 'Asistencia directa en árabe, francés, inglés y español para organizaciones y asociaciones.',
    },
    association_template: {
      title: 'Modelo Certificado de Asociación | An-Nour - SYOMAX',
      description:
        'Explora en vivo el modelo oficial de SYOMAX a través de la Asociación An-Nour: actividades benéficas, encuestas comunitarias y campañas de donación.',
      keywords: [
        'Modelo asociación SYOMAX',
        'Software para ONG demo',
        'Asociación An-Nour',
      ],
      canonicalPath: '/association/nour',
      ogType: 'website',
      breadcrumbLabel: 'Modelo certificado',
      h1: 'Modelo oficial de plataforma asociativa — Asociación An-Nour',
      lead: 'Demostración pública interactiva que muestra la estructura clonada para cada nueva asociación en SYOMAX.',
    },
  },
};

export const FEATURES_DATA: Record<SeoLang, FeatureEntry[]> = {
  ar: [
    {
      id: 'financial-transparency',
      title: 'الإدارة المالية وسجل الشفافية',
      description:
        'تتبع المداخيل والمصاريف والرصيد الفعلي للجمعية بشكل منظم مع فصل تام بين البيانات المالية الخاصة والسجلات العامة المصرح بها.',
      highlights: [
        'إصدار إيصالات العمليات وكشوف الحسابات المالية بصلاحيات مضبوطة',
        'ربط اشتراكات المنخرطين وتبرعات الحملات بالدفتر المالي بدقة',
        'حفظ الوثائق وفواتير الإثبات للمنخرطين والإداريين المصرح لهم فقط',
      ],
    },
    {
      id: 'members-management',
      title: 'إدارة المنخرطين وبطاقات العضوية QR',
      description:
        'نظام متكامل لتسجيل الأعضاء وتتبع انخراطهم السنوي أو الشهري وتزويدهم ببطاقة عضوية رقمية احترافية تحمل رمز التحقق QR.',
      highlights: [
        'حقول تسجيل قابلة للتخصيص حسب نظام كل جمعية',
        'حساب خاص لكل منخرط لمتابعة اشتراكاته وأنشطة الجمعية',
        'تصويت رقمي آمن للأعضاء على قرارات ومشاريع الجمعية',
      ],
    },
    {
      id: 'donations-fundraising',
      title: 'تمويل الجمعيات وحملات التبرع',
      description:
        'إطلاق حملات تبرع موثقة للمشاريع الخيرية والتنموية مع مؤشرات التقدم والهدف المالي ودعم تعدد العملات الدولية.',
      highlights: [
        'عرض الحملات النشطة على واجهة الجمعية وبوابة «تبرع وشارك»',
        'تحويل تلقائي لعملات الزوار من الجالية والمحسنين حول العالم',
        'دعم التحويل البنكي ووسائل الدفع الإلكتروني المعتمدة',
      ],
    },
    {
      id: 'rbac-isolation',
      title: 'عزل قواعد البيانات وصلاحيات الإدارة',
      description:
        'تحصل كل جمعية على نسخة مستقلة تماماً (Multi-Tenant Isolation) مع إدارة مركزية لصلاحيات المشرفين الثانويين لكل قسم.',
      highlights: [
        'تحديد صلاحيات العرض والإضافة والتعديل والحذف لكل مسؤول',
        'منع أي تداخل في البيانات أو الملفات بين جمعية وأخرى',
        'حماية الوثائق الداخلية والفواتير من الوصول غير المصرح به',
      ],
    },
  ],
  fr: [
    {
      id: 'financial-transparency',
      title: 'Gestion financière et transparence',
      description:
        'Suivez les recettes, dépenses et soldes en temps réel tout en gardant les pièces justificatives protégées pour les membres et administrateurs autorisés.',
      highlights: [
        'Génération de reçus d’opérations et rapports financiers contrôlés',
        'Synchronisation directe des cotisations et campagnes de dons',
        'Protection stricte des factures et justificatifs internes',
      ],
    },
    {
      id: 'members-management',
      title: 'Registre des adhérents & Cartes QR',
      description:
        'Centralisez les inscriptions, suivez les cotisations périodiques et délivrez des cartes d’adhérent numériques dotées d’un QR code de vérification.',
      highlights: [
        'Formulaire d’adhésion personnalisable par association',
        'Espace membre personnel et vote électronique sécurisé',
        'Gestion des statuts actifs et historiques de renouvellement',
      ],
    },
    {
      id: 'donations-fundraising',
      title: 'Campagnes de dons multi-devises',
      description:
        'Créez des campagnes solidaires transparentes avec objectifs, barres de progression et conversion automatique de devises pour les donateurs internationaux.',
      highlights: [
        'Publication sur le portail public Projets & Dons',
        'Support des virements bancaires et paiements en ligne configurés',
        'Suivi clair des contributions par projet',
      ],
    },
    {
      id: 'rbac-isolation',
      title: 'Isolation multi-tenant & Droits d’accès',
      description:
        'Chaque association dispose d’un environnement indépendant avec contrôle granulaire des permissions pour les administrateurs secondaires.',
      highlights: [
        'Permissions distinctes par module (voir, ajouter, modifier, supprimer)',
        'Séparation totale des bases de données entre associations',
        'Aucune indexation publique des tableaux de bord ou documents privés',
      ],
    },
  ],
  en: [
    {
      id: 'financial-transparency',
      title: 'Financial Ledger & Controlled Transparency',
      description:
        'Track association income, expenses, and live balances with automated reconciliation while keeping internal invoices and proofs restricted to authorized members and admins.',
      highlights: [
        'Controlled generation of financial receipts and audit statements',
        'Unified tracking across member dues and fundraising campaigns',
        'Strict RBAC protection for sensitive documents and proofs',
      ],
    },
    {
      id: 'members-management',
      title: 'Member Registry & Smart QR Membership Cards',
      description:
        'Streamline member onboarding, renewal tracking, and digital QR-verified membership cards in a single cloud registry.',
      highlights: [
        'Customizable registration fields per association',
        'Dedicated member portal for dues tracking and community voting',
        'Instant active/inactive status management',
      ],
    },
    {
      id: 'donations-fundraising',
      title: 'Donation Campaigns & Multi-Currency Support',
      description:
        'Launch verifiable fundraising projects with live progress tracking and automatic visitor currency display for diaspora and global supporters.',
      highlights: [
        'Opt-in listing on the SYOMAX public Donations & Projects showcase',
        'Direct sharing links per fundraising campaign',
        'Transparent donor tracking and project allocation',
      ],
    },
    {
      id: 'rbac-isolation',
      title: 'Multi-Tenant Isolation & Granular RBAC',
      description:
        'Every organization operates in an isolated tenant workspace with granular section-level permissions for secondary administrators.',
      highlights: [
        'Per-section view, create, edit, and delete access controls',
        'Complete isolation of records, media, and settings across tenants',
        'Private portals excluded from public search engine indexing',
      ],
    },
  ],
  es: [
    {
      id: 'financial-transparency',
      title: 'Contabilidad Transparente y Control Financiero',
      description:
        'Registra ingresos, gastos y saldos en tiempo real manteniendo los comprobantes y facturas internas restringidos a miembros y administradores autorizados.',
      highlights: [
        'Emisión controlada de recibos y estados financieros verificables',
        'Integración directa entre cuotas de socios y campañas de donación',
        'Protección RBAC estricta para documentos y comprobantes privados',
      ],
    },
    {
      id: 'members-management',
      title: 'Gestión de Socios y Tarjetas Digitales QR',
      description:
        'Centraliza altas de socios, seguimiento de cuotas y emisión de carnets digitales con código QR de verificación en un entorno cloud.',
      highlights: [
        'Formulario de inscripción personalizable para cada asociación',
        'Portal privado para socios con historial de pagos y votaciones',
        'Seguimiento instantáneo de renovaciones y estados activos',
      ],
    },
    {
      id: 'donations-fundraising',
      title: 'Campañas de Donaciones Multidivisa',
      description:
        'Lanza proyectos solidarios con metas claras, barras de progreso en vivo y visualización automática en la divisa del visitante.',
      highlights: [
        'Publicación opcional en el portal público de Donaciones y Proyectos',
        'Enlaces directos para compartir cada campaña benéfica',
        'Soporte de pagos digitales y transferencias configurables',
      ],
    },
    {
      id: 'rbac-isolation',
      title: 'Aislamiento Multi-Tenant y Permisos RBAC',
      description:
        'Cada organización opera en un espacio independiente con permisos granulares por sección para administradores secundarios.',
      highlights: [
        'Control detallado por módulo: ver, añadir, editar y eliminar',
        'Separación completa de bases de datos entre asociaciones',
        'Paneles privados y documentos bloqueados para motores de búsqueda',
      ],
    },
  ],
};

export const FAQ_ITEMS: Record<SeoLang, FaqEntry[]> = {
  ar: [
    {
      question: 'ما هي منصة SYOMAX وكيف تساعد الجمعيات؟',
      answer:
        'SYOMAX هي منصة سحابية متكاملة لإدارة الجمعيات تتيح لكل جمعية في المغرب أو العالم إنشاء فضاء رقمي مستقل خلال دقائق، يشمل إدارة المنخرطين وبطاقات العضوية برمز QR، السجل المالي، توثيق الأنشطة الميدانية، وحملات التبرعات.',
    },
    {
      question: 'هل بيانات كل جمعية معزولة ومحمية عن الجمعيات الأخرى؟',
      answer:
        'نعم، تعتمد SYOMAX على بنية Multi-Tenant تعزل قاعدة بيانات كل جمعية (المنخرطين، العمليات المالية، الإعدادات، وحملات التبرع) بشكل تام عن باقي الجمعيات.',
    },
    {
      question: 'هل تظهر الحسابات الداخلية أو فواتير الإثبات للزوار ومحركات البحث؟',
      answer:
        'لا، تلتزم المنصة بسياسة خصوصية صارمة: لوحات الإدارة، حسابات المنخرطين، العمليات المالية الداخلية، ووثائق وفواتير الإثبات محمية بصلاحيات دخول مزدوجة ولا تُفهرس في محركات البحث.',
    },
    {
      question: 'ما اللغات والعملات التي تدعمها منصة SYOMAX؟',
      answer:
        'تدعم المنصة العربية (مع اتجاه RTL تلقائي للدول العربية)، الفرنسية، الإنجليزية، و7 لغات عالمية إضافية، مع كشف تلقائي لدولة الزائر وعرض العملات المحلية والدولية في حملات التبرع.',
    },
    {
      question: 'كيف يمكن للجمعية استقبال التبرعات وعرض مشاريعها التنموية؟',
      answer:
        'يمكن لكل جمعية مفعّلة إنشاء حملات تبرع من لوحة التحكم الخاصة بها وإظهارها اختيارياً في بوابة «مشاريع التنمية والتبرع» على SYOMAX لجذب دعم المحسنين والجالية.',
    },
    {
      question: 'هل يمكن تجربة شكل المنصة قبل إنشاء حساب جمعية؟',
      answer:
        'نعم، توفر المنصة «النموذج المعتمد» عبر واجهة جمعية النور للتنمية والتضامن (/association/nour) لاستعراض الأقسام العامة وطريقة عرض الأنشطة وحملات التبرع بشكل مباشر.',
    },
  ],
  fr: [
    {
      question: 'Qu’est-ce que la plateforme SYOMAX ?',
      answer:
        'SYOMAX est un logiciel de gestion associative en ligne permettant aux associations au Maroc et à l’international de disposer d’un espace numérique autonome : gestion des adhérents, cartes QR, suivi financier transparent, activités et campagnes de dons.',
    },
    {
      question: 'Les données de chaque association sont-elles isolées ?',
      answer:
        'Oui. L’architecture multi-tenant de SYOMAX garantit une séparation complète des membres, finances, documents et paramètres de chaque association.',
    },
    {
      question: 'Les tableaux de bord, factures et espaces membres sont-ils indexés sur Google ?',
      answer:
        'Non. Toutes les pages d’administration, comptes membres, documents justificatifs, factures et opérations internes sont protégés par contrôle d’accès et bloqués de l’indexation via noindex et robots.txt.',
    },
    {
      question: 'Quelles langues et devises sont prises en charge ?',
      answer:
        'SYOMAX détecte automatiquement la langue du visiteur (arabe RTL, français, anglais et 7 autres langues) et affiche les montants de dons dans la devise locale ou internationale.',
    },
    {
      question: 'Comment tester l’interface avant de créer un espace associatif ?',
      answer:
        'Vous pouvez consulter publiquement le modèle officiel (Association An-Nour sur /association/nour) pour découvrir la structure des activités et des campagnes de financement.',
    },
  ],
  en: [
    {
      question: 'What is SYOMAX?',
      answer:
        'SYOMAX is a multi-tenant Association Management Platform and Nonprofit Management Software that gives every organization an isolated digital portal for member management, QR cards, transparent financial tracking, activities, and donation campaigns.',
    },
    {
      question: 'Is each association database completely isolated?',
      answer:
        'Yes. Every tenant organization maintains separated member rosters, financial ledgers, sub-admin permissions, and fundraising records.',
    },
    {
      question: 'Are private dashboards, member accounts, or proof invoices indexed by search engines?',
      answer:
        'No. Admin panels, member portals, internal financial operations, login screens, and invoice/proof documents are protected by both server/client authorization and strict noindex / robots.txt directives.',
    },
    {
      question: 'Which languages and currencies does SYOMAX support?',
      answer:
        'SYOMAX supports Arabic (auto RTL), French, English, and seven additional international languages with geo-aware currency display for global donors.',
    },
    {
      question: 'Can we preview the platform structure before registering?',
      answer:
        'Yes. You can explore the live certified template showcase (/association/nour) to inspect public sections, charitable activities, and fundraising pages.',
    },
  ],
  es: [
    {
      question: '¿Qué es SYOMAX y cómo ayuda a las asociaciones?',
      answer:
        'SYOMAX es una plataforma cloud multi-tenant de gestión de asociaciones y ONG que ofrece a cada entidad un espacio digital propio con gestión de socios, carnets QR, registro financiero transparente, actividades y campañas de donaciones.',
    },
    {
      question: '¿Los datos de cada asociación están completamente aislados?',
      answer:
        'Sí. Cada asociación cuenta con un entorno aislado donde sus socios, operaciones financieras, configuraciones y campañas están separados de otras organizaciones.',
    },
    {
      question: '¿Google indexa los paneles administrativos, facturas o cuentas de socios?',
      answer:
        'No. Todos los paneles de administración, cuentas de socios, operaciones financieras internas, facturas y pantallas de inicio de sesión están protegidos con control de acceso y bloqueados mediante noindex y robots.txt.',
    },
    {
      question: '¿Qué idiomas y divisas admite la plataforma SYOMAX?',
      answer:
        'SYOMAX admite árabe (RTL automático), francés, inglés, español y seis idiomas internacionales adicionales, con conversión automática de divisas para donantes globales.',
    },
    {
      question: '¿Se puede probar la interfaz antes de registrar una asociación?',
      answer:
        'Sí. El modelo certificado público (Asociación An-Nour en /association/nour) permite explorar en directo las secciones de actividades y campañas solidarias.',
    },
  ],
};

export function getPageSeoMetadata(
  pageKey: PublicPageKey,
  lang?: Language | string
): PageSeoMetadata {
  const norm = normalizeSeoLang(lang);
  return SEO_PAGE_COPY[norm][pageKey] || SEO_PAGE_COPY.ar.home;
}

export function buildCanonicalUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return normalized === '/' ? `${CANONICAL_ORIGIN}/` : `${CANONICAL_ORIGIN}${normalized}`;
}

export function buildSchemaGraph(
  pageKey: PublicPageKey,
  lang?: Language | string,
  overrideUrl?: string
): Record<string, any> {
  const norm = normalizeSeoLang(lang);
  const meta = getPageSeoMetadata(pageKey, norm);
  const canonicalUrl = overrideUrl || buildCanonicalUrl(meta.canonicalPath);
  const homeLabel = SEO_PAGE_COPY[norm].home.breadcrumbLabel;

  const orgName =
    norm === 'fr'
      ? 'SYOMAX Plateforme Associative'
      : norm === 'en'
        ? 'SYOMAX Association Management Platform'
        : norm === 'es'
          ? 'SYOMAX Plataforma de Gestión de Asociaciones'
          : 'SYOMAX منصة العمل الجمعوي';

  const appDesc = SEO_PAGE_COPY[norm].home.description;

  const organizationSchema = {
    '@type': 'Organization',
    '@id': `${CANONICAL_ORIGIN}/#organization`,
    name: orgName,
    alternateName: ['SYOMAX', 'SYOMAX Platform', 'SYOMAX منصة العمل الجمعوي'],
    url: `${CANONICAL_ORIGIN}/`,
    description: appDesc,
    logo: {
      '@type': 'ImageObject',
      url: `${CANONICAL_ORIGIN}/syomax-logo.jpg`,
    },
    image: OG_IMAGE_URL,
    knowsAbout: [
      'منصة إدارة الجمعيات',
      'برنامج تسيير الجمعيات بالمغرب',
      'Gestion des associations',
      'Logiciel de gestion associative',
      'Association Management Platform',
      'Nonprofit Management Software',
      'Plataforma de gestión de asociaciones',
      'Donation Management Platform',
    ],
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        telephone: PLATFORM_WHATSAPP_E164,
        availableLanguage: ['Arabic', 'French', 'English', 'Spanish'],
      },
    ],
    areaServed: ['Morocco', 'Middle East', 'North Africa', 'Europe', 'Latin America', 'Worldwide'],
  };

  const websiteSchema = {
    '@type': 'WebSite',
    '@id': `${CANONICAL_ORIGIN}/#website`,
    url: `${CANONICAL_ORIGIN}/`,
    name: orgName,
    description: appDesc,
    inLanguage: ['ar', 'fr', 'en', 'es'],
    publisher: {
      '@id': `${CANONICAL_ORIGIN}/#organization`,
    },
  };

  const softwareSchema = {
    '@type': 'SoftwareApplication',
    '@id': `${CANONICAL_ORIGIN}/#software`,
    name: 'SYOMAX',
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: 'Nonprofit & Association Management Software',
    operatingSystem: 'Web, Android, iOS',
    inLanguage: ['ar', 'fr', 'en', 'es'],
    url: `${CANONICAL_ORIGIN}/`,
    image: OG_IMAGE_URL,
    description: appDesc,
    featureList: FEATURES_DATA[norm].map((f) => f.title),
    offers: {
      '@type': 'Offer',
      priceCurrency: 'MAD',
      price: '180',
      availability: 'https://schema.org/InStock',
    },
    provider: {
      '@id': `${CANONICAL_ORIGIN}/#organization`,
    },
  };

  const breadcrumbItems = [
    {
      '@type': 'ListItem',
      position: 1,
      name: homeLabel,
      item: `${CANONICAL_ORIGIN}/`,
    },
  ];

  if (pageKey !== 'home') {
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: 2,
      name: meta.breadcrumbLabel,
      item: canonicalUrl,
    });
  }

  const breadcrumbSchema = {
    '@type': 'BreadcrumbList',
    '@id': `${canonicalUrl}#breadcrumb`,
    itemListElement: breadcrumbItems,
  };

  const webPageType =
    pageKey === 'about'
      ? 'AboutPage'
      : pageKey === 'contact'
        ? 'ContactPage'
        : pageKey === 'donations' || pageKey === 'associations'
          ? 'CollectionPage'
          : 'WebPage';

  const webPageSchema = {
    '@type': webPageType,
    '@id': `${canonicalUrl}#webpage`,
    url: canonicalUrl,
    name: meta.title,
    description: meta.description,
    inLanguage: norm,
    isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
    about: { '@id': `${CANONICAL_ORIGIN}/#organization` },
    breadcrumb: { '@id': `${canonicalUrl}#breadcrumb` },
  };

  const graph: Record<string, any>[] = [
    organizationSchema,
    websiteSchema,
    softwareSchema,
    breadcrumbSchema,
    webPageSchema,
  ];

  if (pageKey === 'faq') {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${canonicalUrl}#faq`,
      mainEntity: FAQ_ITEMS[norm].map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

function escapeHtmlText(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates clean, crawler-readable semantic HTML placed inside <div id="root">
 * so Googlebot, Bingbot, and AI search bots (OAI-SearchBot / Gemini) receive
 * structured H1/H2/article/FAQ content immediately on initial HTTP GET before React mounts.
 * Strictly excludes any private tenant, member, or financial document data.
 */
export function buildCrawlerSemanticHtml(
  pageKey: PublicPageKey,
  lang?: Language | string
): string {
  const norm = normalizeSeoLang(lang);
  const meta = getPageSeoMetadata(pageKey, norm);
  const dir = norm === 'ar' ? 'rtl' : 'ltr';
  const features = FEATURES_DATA[norm];
  const faqs = FAQ_ITEMS[norm];

  const navLinks = [
    { href: '/', label: SEO_PAGE_COPY[norm].home.breadcrumbLabel },
    { href: '/about', label: SEO_PAGE_COPY[norm].about.breadcrumbLabel },
    { href: '/features', label: SEO_PAGE_COPY[norm].features.breadcrumbLabel },
    { href: '/associations', label: SEO_PAGE_COPY[norm].associations.breadcrumbLabel },
    { href: '/donations', label: SEO_PAGE_COPY[norm].donations.breadcrumbLabel },
    { href: '/faq', label: SEO_PAGE_COPY[norm].faq.breadcrumbLabel },
    { href: '/contact', label: SEO_PAGE_COPY[norm].contact.breadcrumbLabel },
    {
      href: '/association/nour',
      label: SEO_PAGE_COPY[norm].association_template.breadcrumbLabel,
    },
  ];

  const navHtml = navLinks
    .map((l) => `<a href="${l.href}">${escapeHtmlText(l.label)}</a>`)
    .join(' | ');

  let extraSectionHtml = '';

  if (pageKey === 'faq') {
    extraSectionHtml = `<section aria-label="FAQ">${faqs
      .map(
        (f) =>
          `<article><h2>${escapeHtmlText(f.question)}</h2><p>${escapeHtmlText(f.answer)}</p></article>`
      )
      .join('')}</section>`;
  } else if (pageKey === 'home') {
    extraSectionHtml = `<section>${features
      .map(
        (f) =>
          `<article><h2>${escapeHtmlText(f.title)}</h2><p>${escapeHtmlText(f.description)}</p><ul>${f.highlights
            .map((h) => `<li>${escapeHtmlText(h)}</li>`)
            .join('')}</ul></article>`
      )
      .join('')}</section><section aria-label="FAQ">${faqs
      .slice(0, 3)
      .map(
        (f) =>
          `<article><h3>${escapeHtmlText(f.question)}</h3><p>${escapeHtmlText(f.answer)}</p></article>`
      )
      .join('')}</section>`;
  } else if (pageKey === 'features' || pageKey === 'about') {
    extraSectionHtml = `<section>${features
      .map(
        (f) =>
          `<article><h2>${escapeHtmlText(f.title)}</h2><p>${escapeHtmlText(f.description)}</p><ul>${f.highlights
            .map((h) => `<li>${escapeHtmlText(h)}</li>`)
            .join('')}</ul></article>`
      )
      .join('')}</section>`;
  } else if (pageKey === 'contact') {
    extraSectionHtml = `<section><h2>${escapeHtmlText(SEO_PAGE_COPY[norm].contact.breadcrumbLabel)}</h2><p>WhatsApp: ${PLATFORM_WHATSAPP_E164}</p><p>${escapeHtmlText(meta.description)}</p></section>`;
  } else if (pageKey === 'associations') {
    extraSectionHtml = `<section><h2>${escapeHtmlText(SEO_PAGE_COPY[norm].associations.breadcrumbLabel)}</h2><p>${escapeHtmlText(meta.description)}</p><p><a href="/association/nour">${escapeHtmlText(SEO_PAGE_COPY[norm].association_template.breadcrumbLabel)}</a> | <a href="/donations">${escapeHtmlText(SEO_PAGE_COPY[norm].donations.breadcrumbLabel)}</a></p></section>`;
  } else if (pageKey === 'donations') {
    extraSectionHtml = `<section><h2>${escapeHtmlText(SEO_PAGE_COPY[norm].donations.breadcrumbLabel)}</h2><p>${escapeHtmlText(meta.description)}</p><p><a href="/associations">${escapeHtmlText(SEO_PAGE_COPY[norm].associations.breadcrumbLabel)}</a> | <a href="/association/nour">${escapeHtmlText(SEO_PAGE_COPY[norm].association_template.breadcrumbLabel)}</a></p></section>`;
  } else if (pageKey === 'association_template') {
    extraSectionHtml = `<section><h2>${escapeHtmlText(SEO_PAGE_COPY[norm].association_template.breadcrumbLabel)}</h2><p>${escapeHtmlText(meta.description)}</p><ul>${features
      .map((f) => `<li><strong>${escapeHtmlText(f.title)}</strong>: ${escapeHtmlText(f.description)}</li>`)
      .join('')}</ul></section>`;
  }

  return `<main dir="${dir}" lang="${norm}" style="max-width:960px;margin:0 auto;padding:32px 16px;font-family:Cairo,sans-serif;color:#0f172a"><header><nav aria-label="SYOMAX Navigation">${navHtml}</nav></header><article><h1>${escapeHtmlText(meta.h1)}</h1><p>${escapeHtmlText(meta.lead)}</p>${extraSectionHtml}</article></main>`;
}

export function buildLlmsTxtContent(): string {
  return `# SYOMAX (https://syomax.com)

> SYOMAX is a cloud-based Multi-Tenant Association & Nonprofit Management Platform (منصة إدارة الجمعيات / برنامج تسيير الجمعيات بالمغرب / Logiciel de gestion associative / Plataforma de gestión de asociaciones) built for charitable, cultural, social, and community organizations in Morocco and worldwide.

## Key Capabilities
- Isolated Multi-Tenant Workspaces: Each association gets an independent cloud environment with separate member rosters, financial ledgers, settings, and role-based sub-admin permissions.
- Financial Transparency Ledger: Structured income and expense tracking, official receipt generation, and protected access to proof invoices strictly for registered members and authorized administrators.
- Member Management & Smart QR Cards: Customizable membership forms, remote member registration, dues tracking, community voting polls, and printable QR membership cards.
- Donation Management Platform: Verified fundraising campaigns with real-time progress tracking, PayPal & bank card integration, and multi-currency display across international visitor regions.
- Multilingual Auto-Detection: Supports Arabic (auto RTL), French, English, Spanish, German, Italian, Turkish, Portuguese, Chinese, and Japanese.

## Authoritative Public Pages
- [Home & Portal](https://syomax.com/): Overview of SYOMAX, certified showcase template, and platform capabilities.
- [About SYOMAX](https://syomax.com/about): Platform mission, governance model, and multi-tenant isolation standards.
- [Features](https://syomax.com/features): Detailed breakdown of financial management, QR member cards, RBAC, and fundraising tools.
- [Associations & Certified Models](https://syomax.com/associations): Public directory of showcase associations and the certified reference model.
- [Donations & Development Projects](https://syomax.com/donations): Public directory of active fundraising campaigns by participating associations.
- [FAQ](https://syomax.com/faq): Factual answers about onboarding, privacy, data isolation, and donation workflows.
- [Contact & Support](https://syomax.com/contact): Official WhatsApp support (+212 718-861646) and onboarding inquiries.
- [Certified Association Template](https://syomax.com/association/nour): Live interactive reference model (An-Nour Association for Development and Solidarity).
- [Full Knowledge Guide](https://syomax.com/llms-full.txt): Extended multilingual reference in Arabic, French, English, and Spanish.

## Privacy & Access Boundary
Admin panels, member accounts, internal financial operations, login portals, and verification invoices/proofs are private by design, protected with RBAC authorization, and marked noindex.
`;
}

export function buildLlmsFullTxtContent(): string {
  const formatFaqBlock = (lang: SeoLang, heading: string) =>
    [
      `### ${heading}`,
      ...FAQ_ITEMS[lang].map((f) => `- **${f.question}**\n  ${f.answer}`),
    ].join('\n');

  const formatFeaturesBlock = (lang: SeoLang, heading: string) =>
    [
      `### ${heading}`,
      ...FEATURES_DATA[lang].map(
        (f) => `- **${f.title}**: ${f.description}\n  - ${f.highlights.join('\n  - ')}`
      ),
    ].join('\n');

  return [
    buildLlmsTxtContent().trim(),
    '',
    '## Multilingual Platform Summary (AR / FR / EN / ES)',
    `- **العربية**: ${SEO_PAGE_COPY.ar.home.description}`,
    `- **Français**: ${SEO_PAGE_COPY.fr.home.description}`,
    `- **English**: ${SEO_PAGE_COPY.en.home.description}`,
    `- **Español**: ${SEO_PAGE_COPY.es.home.description}`,
    '',
    '## Core Platform Features',
    formatFeaturesBlock('ar', 'المميزات الأساسية (العربية)'),
    '',
    formatFeaturesBlock('fr', 'Fonctionnalités principales (Français)'),
    '',
    formatFeaturesBlock('en', 'Core Capabilities (English)'),
    '',
    formatFeaturesBlock('es', 'Funciones principales (Español)'),
    '',
    '## Verified Frequently Asked Questions',
    formatFaqBlock('ar', 'الأسئلة الشائعة (العربية)'),
    '',
    formatFaqBlock('fr', 'Questions fréquentes (Français)'),
    '',
    formatFaqBlock('en', 'FAQ (English)'),
    '',
    formatFaqBlock('es', 'Preguntas frecuentes (Español)'),
    '',
  ].join('\n');
}
