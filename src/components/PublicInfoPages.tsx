import React from 'react';
import {
  ArrowRight,
  Award,
  Building2,
  CheckCircle2,
  Globe,
  HeartHandshake,
  HelpCircle,
  LayoutDashboard,
  MapPin,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import type { AssociationTenant } from '../types';
import { getLocalizedAssociationName, getLocalizedAssociationTagline, getLocalizedCityName, getLocalizedCountryName } from '../utils/languageEngine';
import { useLanguage } from '../context/LanguageContext';
import { LanguageSwitcher } from './LanguageSwitcher';
import { tr } from '../i18n/tr';
import {
  FAQ_ITEMS,
  FEATURES_DATA,
  getPageSeoMetadata,
  normalizeSeoLang,
  PLATFORM_WHATSAPP_RAW,
  type PublicPageKey,
} from '../seo/seoRegistry';

export type PublicInfoPageKey = 'about' | 'features' | 'associations' | 'faq' | 'contact';

interface PublicInfoPagesProps {
  page: PublicInfoPageKey;
  onNavigatePage: (page: PublicPageKey | 'home') => void;
  onOpenCreateWizard: () => void;
  onOpenCertifiedTemplate: () => void;
  onSelectTenant?: (tenantId: string) => void;
  publicTenants?: AssociationTenant[];
  whatsappNumber?: string;
}

export const PublicInfoPages: React.FC<PublicInfoPagesProps> = ({
  page,
  onNavigatePage,
  onOpenCreateWizard,
  onOpenCertifiedTemplate,
  onSelectTenant,
  publicTenants = [],
  whatsappNumber,
}) => {
  const { lang, dir } = useLanguage();
  const normLang = normalizeSeoLang(lang);
  const pageMeta = getPageSeoMetadata(page, normLang);
  const features = FEATURES_DATA[normLang];
  const faqs = FAQ_ITEMS[normLang];

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    target: PublicPageKey | 'home'
  ) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (target === 'association_template') {
      onOpenCertifiedTemplate();
    } else {
      onNavigatePage(target);
    }
  };

  const handleOpenWhatsApp = () => {
    const raw = whatsappNumber || PLATFORM_WHATSAPP_RAW;
    const digits = raw.replace(/[\s\-\(\)\.]/g, '').replace(/^\+|^00/, '');
    const msg = encodeURIComponent(
      'السلام عليكم ورحمة الله، أتواصل معكم بخصوص منصة SYOMAX لإدارة الجمعيات.'
    );
    window.open(`https://wa.me/${digits}?text=${msg}`, '_blank', 'noopener,noreferrer');
  };

  const navItems: Array<{ key: PublicPageKey; href: string; label: string }> = [
    { key: 'home', href: '/', label: getPageSeoMetadata('home', normLang).breadcrumbLabel },
    { key: 'about', href: '/about', label: getPageSeoMetadata('about', normLang).breadcrumbLabel },
    {
      key: 'features',
      href: '/features',
      label: getPageSeoMetadata('features', normLang).breadcrumbLabel,
    },
    {
      key: 'associations',
      href: '/associations',
      label: getPageSeoMetadata('associations', normLang).breadcrumbLabel,
    },
    {
      key: 'donations',
      href: '/donations',
      label: getPageSeoMetadata('donations', normLang).breadcrumbLabel,
    },
    { key: 'faq', href: '/faq', label: getPageSeoMetadata('faq', normLang).breadcrumbLabel },
    {
      key: 'contact',
      href: '/contact',
      label: getPageSeoMetadata('contact', normLang).breadcrumbLabel,
    },
  ];

  const copy = {
    aboutSections:
      normLang === 'fr'
        ? [
            {
              title: 'Notre mission pour le secteur associatif',
              body: 'SYOMAX fournit aux associations caritatives, culturelles, sociales et sportives au Maroc et à l’international un logiciel de gestion associative complet, fiable et simple d’utilisation.',
            },
            {
              title: 'Architecture multi-tenant et gouvernance',
              body: 'Chaque organisation dispose d’un espace cloud isolé : membres, cotisations, activités de terrain, cartes QR et campagnes de dons restent strictement séparés entre associations.',
            },
            {
              title: 'Engagement pour la confidentialité',
              body: 'Les tableaux de bord internes, pièces justificatives, factures et espaces adhérents sont protégés par contrôle d’accès basé sur les rôles (RBAC) et exclus des moteurs de recherche.',
            },
          ]
        : normLang === 'en'
          ? [
              {
                title: 'Our Mission for Modern Nonprofits',
                body: 'SYOMAX delivers an accessible, dependable Association Management Platform built for charitable, social, cultural, and community nonprofits in Morocco and across the globe.',
              },
              {
                title: 'True Multi-Tenant Isolation',
                body: 'Every association receives a dedicated cloud workspace derived from our certified template with isolated member records, financial ledgers, activity galleries, and donation campaigns.',
              },
              {
                title: 'Privacy & Transparency by Design',
                body: 'Public pages showcase verified activities and fundraising goals cleanly, while admin dashboards, member accounts, and financial proof invoices remain protected by RBAC and noindex rules.',
              },
            ]
          : normLang === 'es'
            ? [
                {
                  title: 'Nuestra misión para asociaciones modernas',
                  body: 'SYOMAX ofrece una plataforma cloud de gestión de asociaciones y ONG accesible y confiable para entidades benéficas, culturales y sociales en Marruecos y todo el mundo.',
                },
                {
                  title: 'Aislamiento Multi-Tenant real',
                  body: 'Cada asociación recibe un espacio cloud independiente basado en nuestro modelo certificado, con socios, registros financieros, actividades y campañas completamente aislados.',
                },
                {
                  title: 'Privacidad y transparencia por diseño',
                  body: 'Las páginas públicas presentan actividades y proyectos solidarios con claridad, mientras que los paneles administrativos, cuentas de socios y facturas permanecen protegidos por RBAC y noindex.',
                },
              ]
            : [
                {
                  title: 'رؤيتنا في تمكين العمل الجمعوي الرقمي',
                  body: 'توفر منصة SYOMAX برنامج تسيير الجمعيات بالمغرب والعالم بصيغة سحابية متكاملة، تساعد الجمعيات الخيرية والتنموية والثقافية والرياضية على التحول الرقمي خلال دقائق.',
                },
                {
                  title: 'استقلالية تامة لكل جمعية (Multi-Tenant)',
                  body: 'تحصل كل جمعية عند تسجيلها على مساحة رقمية مستقلة تماماً تنطلق من القالب الأساسي المعتمد، مع عزل تام لسجلات المنخرطين، الدفتر المالي، حملات التبرع، والإعدادات.',
                },
                {
                  title: 'توازن دقيق بين الشفافية والخصوصية',
                  body: 'تعرض الواجهة العامة للجمعية أنشطتها الميدانية ومشاريعها التنموية بكل وضوح، بينما تظل لوحات الإدارة وحسابات المنخرطين وفواتير الإثبات محمية بصلاحيات دخول صارمة وبعيدة عن فهرسة محركات البحث.',
                },
              ],
    contactCards:
      normLang === 'fr'
        ? {
            whatsappTitle: 'Support direct via WhatsApp',
            whatsappDesc:
              'Échangez directement avec notre équipe technique pour créer ou activer la plateforme de votre association.',
            whatsappCta: 'Contacter sur WhatsApp',
            hoursTitle: 'Accompagnement des associations',
            hoursDesc:
              'Support multilingue en arabe, français et anglais pour les associations au Maroc, en Europe, dans le Golfe et à l’international.',
            demoTitle: 'Découvrir le modèle officiel',
            demoDesc:
              'Explorez en direct la structure de démonstration basée sur l’Association An-Nour avant de lancer votre propre espace.',
            demoCta: 'Voir le modèle officiel',
          }
        : normLang === 'en'
          ? {
              whatsappTitle: 'Direct WhatsApp Support',
              whatsappDesc:
                'Connect directly with the SYOMAX onboarding and technical team to launch or customize your association workspace.',
              whatsappCta: 'Message on WhatsApp',
              hoursTitle: 'Global & Regional Onboarding',
              hoursDesc:
                'Multilingual assistance in Arabic, French, English, and Spanish serving associations across Morocco, MENA, Europe, and worldwide.',
              demoTitle: 'Preview the Certified Template',
              demoDesc:
                'Explore the live An-Nour reference template to inspect public activities and donation campaigns first-hand.',
              demoCta: 'Preview Certified Template',
            }
          : normLang === 'es'
            ? {
                whatsappTitle: 'Soporte directo por WhatsApp',
                whatsappDesc:
                  'Comunícate directamente con el equipo de SYOMAX para crear, activar o configurar la plataforma digital de tu asociación.',
                whatsappCta: 'Escribir por WhatsApp',
                hoursTitle: 'Acompañamiento internacional',
                hoursDesc:
                  'Soporte multilingüe en árabe, francés, inglés y español para asociaciones en Marruecos, Europa, Latinoamérica y todo el mundo.',
                demoTitle: 'Explorar el modelo oficial',
                demoDesc:
                  'Descubre en vivo el modelo de referencia Asociación An-Nour antes de lanzar el espacio digital de tu entidad.',
                demoCta: 'Ver modelo certificado',
              }
            : {
                whatsappTitle: 'التواصل المباشر عبر واتساب',
                whatsappDesc:
                  'تواصل مباشرة مع فريق منصة SYOMAX للاستفسار عن إنشاء منصة رقمية لجمعيتك أو تفعيل الخدمات والإعدادات.',
                whatsappCta: 'مراسلة الدعم عبر واتساب',
                hoursTitle: 'مواكبة الجمعيات في المغرب والعالم',
                hoursDesc:
                  'دعم تقني وتنظيمي متواصل باللغات العربية والفرنسية والإنجليزية والإسبانية للجمعيات داخل المغرب والوطن العربي وأوروبا والجالية.',
                demoTitle: 'معاينة النموذج المعتمد للجمعيات',
                demoDesc:
                  'اطّلع مباشرة على هيكل واجهة جمعية النور للتنمية والتضامن لتتعرّف على تجربة الزائر والأنشطة وحملات التبرع.',
                demoCta: 'استعراض النموذج المعتمد',
              },
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col" dir={dir}>
      {/* Sticky Top Header */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 sticky top-0 z-40 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <a
              href="/"
              onClick={(e) => handleLinkClick(e, 'home')}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 border border-slate-200 hover:border-emerald-300 text-xs font-bold transition-all"
            >
              <ArrowRight className="w-4 h-4 text-emerald-600 ltr:rotate-180 shrink-0" />
              <span>{tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}</span>
            </a>

            <a
              href="/"
              onClick={(e) => handleLinkClick(e, 'home')}
              className="hidden sm:flex items-center gap-2 font-black text-slate-900 text-sm hover:text-emerald-700 transition-colors"
            >
              <Building2 className="w-5 h-5 text-emerald-600" />
              <span>SYOMAX</span>
            </a>
          </div>

          <nav aria-label="SYOMAX Navigation" className="hidden lg:flex items-center gap-1.5">
            {navItems.map((item) => {
              const isActive = item.key === page;
              return (
                <a
                  key={item.key}
                  href={item.href}
                  onClick={(e) => handleLinkClick(e, item.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    isActive
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-emerald-800 hover:bg-emerald-50'
                  }`}
                >
                  {item.label}
                </a>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            <LanguageSwitcher variant="light" compact />
            <button
              type="button"
              onClick={onOpenCreateWizard}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{tr('إنشاء منصة للجمعية', lang)}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Dark Hero Header consistent with SYOMAX Home */}
      <section className="relative overflow-hidden bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950 text-white py-12 sm:py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-5xl mx-auto space-y-4">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-400">
            <a
              href="/"
              onClick={(e) => handleLinkClick(e, 'home')}
              className="hover:text-emerald-400 transition-colors font-semibold"
            >
              {getPageSeoMetadata('home', normLang).breadcrumbLabel}
            </a>
            <span>/</span>
            <span className="text-emerald-400 font-bold">{pageMeta.breadcrumbLabel}</span>
          </nav>

          <h1 className="text-2xl sm:text-4xl font-black text-white leading-tight">
            {pageMeta.h1}
          </h1>
          <p className="text-sm sm:text-base text-slate-300 max-w-3xl leading-relaxed">
            {pageMeta.lead}
          </p>
        </div>
      </section>

      {/* Main Page Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-10">
        {page === 'about' && (
          <article className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {copy.aboutSections.map((sec, idx) => (
                <section
                  key={idx}
                  className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-3"
                >
                  <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    {idx === 0 ? (
                      <Globe className="w-5 h-5" />
                    ) : idx === 1 ? (
                      <Building2 className="w-5 h-5" />
                    ) : (
                      <ShieldCheck className="w-5 h-5" />
                    )}
                  </div>
                  <h2 className="text-lg font-black text-slate-900">{sec.title}</h2>
                  <p className="text-sm text-slate-600 leading-relaxed">{sec.body}</p>
                </section>
              ))}
            </div>

            <div className="bg-white rounded-3xl border border-emerald-200 p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
              <div className="space-y-1">
                <h2 className="text-lg font-black text-slate-900">
                  {tr('تصفح النموذج الأساسي المعتمد', lang)}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600">
                  {getPageSeoMetadata('association_template', normLang).lead}
                </p>
              </div>
              <a
                href="/association/nour"
                onClick={(e) => handleLinkClick(e, 'association_template')}
                className="shrink-0 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-black rounded-2xl shadow-md transition-all flex items-center gap-2"
              >
                <LayoutDashboard className="w-4 h-4" />
                <span>{getPageSeoMetadata('association_template', normLang).breadcrumbLabel}</span>
              </a>
            </div>
          </article>
        )}

        {page === 'features' && (
          <article className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {features.map((feat) => (
              <section
                key={feat.id}
                className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-7 shadow-sm space-y-4"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <h2 className="text-lg font-black text-slate-900">{feat.title}</h2>
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">{feat.description}</p>
                <ul className="space-y-2 pt-1">
                  {feat.highlights.map((hl, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-xs sm:text-sm text-slate-700 font-medium"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-2 shrink-0" />
                      <span>{hl}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </article>
        )}

        {page === 'associations' && (
          <article className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {publicTenants.map((assoc) => {
                const isTemplate = assoc.isTemplate || assoc.id === 'tenant_nour';
                const assocHref = assoc.slug
                  ? `/association/${encodeURIComponent(assoc.slug)}`
                  : '/association/nour';
                const displayName = getLocalizedAssociationName(assoc, lang);
                const displayTagline = getLocalizedAssociationTagline(assoc, lang);
                const displayCity = getLocalizedCityName(assoc.city, assoc.country, lang);
                const displayCountry = getLocalizedCountryName(assoc.country, lang);

                return (
                  <section
                    key={assoc.id}
                    className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-md transition-all flex flex-col justify-between"
                  >
                    <div>
                      <div className="h-44 bg-slate-900 relative overflow-hidden">
                        <img
                          src={
                            assoc.bannerImageUrl ||
                            'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1200&q=80'
                          }
                          alt={displayName}
                          loading="lazy"
                          className="w-full h-full object-cover opacity-85"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/25 to-transparent" />
                        {isTemplate && (
                          <span className="absolute top-3 end-3 px-2.5 py-1 rounded-full text-xs font-black bg-amber-500 text-white shadow-sm flex items-center gap-1">
                            <Award className="w-3.5 h-3.5" />
                            <span>{tr('النموذج الأساسي المعتمد', lang)}</span>
                          </span>
                        )}
                        <div className="absolute bottom-3 start-3 text-white text-xs font-semibold flex items-center gap-1 bg-slate-900/75 px-2.5 py-1 rounded-lg">
                          <MapPin className="w-3.5 h-3.5 text-emerald-400" />
                          <span>
                            {displayCity}, {displayCountry}
                          </span>
                        </div>
                      </div>
                      <div className="p-6 space-y-2">
                        <h2 className="text-lg font-black text-slate-900">{displayName}</h2>
                        {displayTagline && (
                          <p className="text-sm text-slate-600 leading-relaxed">
                            {tr(displayTagline, lang)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="px-6 pb-6 pt-2 flex flex-wrap items-center gap-2.5">
                      <a
                        href={assocHref}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                          e.preventDefault();
                          if (onSelectTenant) {
                            onSelectTenant(assoc.id);
                          } else {
                            onOpenCertifiedTemplate();
                          }
                        }}
                        className="flex-1 min-w-[160px] py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-black rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2"
                      >
                        <LayoutDashboard className="w-4 h-4" />
                        <span>{tr('تصفح منصة الجمعية', lang)}</span>
                      </a>
                      <a
                        href="/donations"
                        onClick={(e) => handleLinkClick(e, 'donations')}
                        className="py-2.5 px-4 bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 border border-slate-200 text-xs sm:text-sm font-bold rounded-2xl transition-all flex items-center justify-center gap-1.5"
                      >
                        <HeartHandshake className="w-4 h-4 text-emerald-600" />
                        <span>{getPageSeoMetadata('donations', normLang).breadcrumbLabel}</span>
                      </a>
                    </div>
                  </section>
                );
              })}
            </div>

            <div className="bg-white rounded-3xl border border-emerald-200 p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
              <div className="space-y-1">
                <h2 className="text-lg font-black text-slate-900">
                  {tr('أنشئ منصة رقمية مستقلة لجمعيتك', lang)}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600">
                  {getPageSeoMetadata('about', normLang).lead}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenCreateWizard}
                className="shrink-0 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-black rounded-2xl shadow-md transition-all flex items-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                <span>{tr('إنشاء منصة للجمعية', lang)}</span>
              </button>
            </div>
          </article>
        )}

        {page === 'faq' && (
          <article className="space-y-4">
            {faqs.map((item, idx) => (
              <section
                key={idx}
                className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-2.5"
              >
                <h2 className="text-base sm:text-lg font-black text-slate-900 flex items-start gap-2.5">
                  <HelpCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{item.question}</span>
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed ps-7">{item.answer}</p>
              </section>
            ))}
          </article>
        )}

        {page === 'contact' && (
          <article className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <section className="bg-white rounded-3xl border border-emerald-200 p-6 shadow-sm space-y-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                  <MessageCircle className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {copy.contactCards.whatsappTitle}
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {copy.contactCards.whatsappDesc}
                </p>
                <p className="text-xs font-mono font-bold text-emerald-700" dir="ltr">
                  {whatsappNumber || PLATFORM_WHATSAPP_RAW}
                </p>
              </div>
              <button
                type="button"
                onClick={handleOpenWhatsApp}
                className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs sm:text-sm rounded-2xl shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                <MessageCircle className="w-4 h-4" />
                <span>{copy.contactCards.whatsappCta}</span>
              </button>
            </section>

            <section className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-700 flex items-center justify-center">
                  <Users className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {copy.contactCards.hoursTitle}
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {copy.contactCards.hoursDesc}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenCreateWizard}
                className="w-full py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white font-black text-xs sm:text-sm rounded-2xl shadow-sm transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 text-emerald-400" />
                <span>{tr('إنشاء منصة للجمعية', lang)}</span>
              </button>
            </section>

            <section className="bg-white rounded-3xl border border-slate-200 p-6 shadow-sm space-y-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="w-11 h-11 rounded-2xl bg-amber-500/10 text-amber-600 flex items-center justify-center">
                  <HeartHandshake className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-black text-slate-900">
                  {copy.contactCards.demoTitle}
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {copy.contactCards.demoDesc}
                </p>
              </div>
              <a
                href="/association/nour"
                onClick={(e) => handleLinkClick(e, 'association_template')}
                className="w-full py-3 px-4 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-black text-xs sm:text-sm rounded-2xl transition-all flex items-center justify-center gap-2"
              >
                <LayoutDashboard className="w-4 h-4" />
                <span>{copy.contactCards.demoCta}</span>
              </a>
            </section>
          </article>
        )}
      </main>

      {/* Clean Crawl-Friendly Footer */}
      <footer className="bg-slate-950 text-slate-400 text-xs py-6 px-4 border-t border-slate-800">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <span className="font-bold text-slate-300">SYOMAX © {new Date().getFullYear()}</span>
          <nav aria-label="Footer Navigation" className="flex flex-wrap items-center justify-center gap-4">
            {navItems.map((item) => (
              <a
                key={item.key}
                href={item.href}
                onClick={(e) => handleLinkClick(e, item.key)}
                className="hover:text-emerald-400 transition-colors"
              >
                {item.label}
              </a>
            ))}
            <a
              href="/association/nour"
              onClick={(e) => handleLinkClick(e, 'association_template')}
              className="hover:text-emerald-400 transition-colors"
            >
              {getPageSeoMetadata('association_template', normLang).breadcrumbLabel}
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
};
