import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {
  buildCanonicalUrl,
  buildCrawlerSemanticHtml,
  buildLlmsFullTxtContent,
  buildLlmsTxtContent,
  buildSchemaGraph,
  CANONICAL_ORIGIN,
  getPageSeoMetadata,
  OG_IMAGE_URL,
  PUBLIC_SITEMAP_PATHS,
  resolveRouteInfoFromUrl,
  type SeoLang,
} from '../seo/seoRegistry';
import { BoundedLruCache, getGlobalProjectionVersion } from './concurrencyEngine';

const TENANTS_DB_FILE = path.resolve(process.cwd(), 'data', 'tenants_database.json');

interface CachedHtmlEntry {
  utf8: Buffer;
  gzip: Buffer;
  html: string;
}

const seoHtmlCache = new BoundedLruCache<CachedHtmlEntry>({
  maxEntries: 256,
  maxBytes: 16 * 1024 * 1024, // 16 MB cap
});
let cachedShowcaseTenants: PublicShowcaseTenantEntry[] = [];
let cachedShowcaseTenantsAt = 0;
let cachedShowcaseTenantsVer = -1;
const SHOWCASE_TENANTS_TTL_MS = 15_000;

interface PublicShowcaseTenantEntry {
  slug: string;
  name?: string;
  nameFr?: string;
  nameEn?: string;
  tagline?: string;
  updatedAt?: string;
}

function getSafePublicShowcaseTenants(): PublicShowcaseTenantEntry[] {
  const now = Date.now();
  const ver = getGlobalProjectionVersion();
  if (cachedShowcaseTenantsVer === ver && now - cachedShowcaseTenantsAt < SHOWCASE_TENANTS_TTL_MS) {
    return cachedShowcaseTenants;
  }
  try {
    if (!fs.existsSync(TENANTS_DB_FILE)) {
      cachedShowcaseTenants = [];
      cachedShowcaseTenantsAt = now;
      cachedShowcaseTenantsVer = ver;
      return [];
    }
    const raw = fs.readFileSync(TENANTS_DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const list: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.tenants)
        ? parsed.tenants
        : [];
    const out: PublicShowcaseTenantEntry[] = [];
    for (const t of list) {
      if (!t || t.status !== 'active' || t.isVisibleOnPublicPortal !== true) continue;
      const slug = typeof t.slug === 'string' ? t.slug.trim() : '';
      if (!slug || slug.toLowerCase() === 'nour') continue;
      if (!/^[a-zA-Z0-9_-]{2,64}$/.test(slug)) continue;
      out.push({
        slug,
        name: typeof t.name === 'string' ? t.name.trim() : undefined,
        nameFr: typeof t.nameFr === 'string' ? t.nameFr.trim() : undefined,
        nameEn: typeof t.nameEn === 'string' ? t.nameEn.trim() : undefined,
        tagline: typeof t.tagline === 'string' ? t.tagline.trim() : undefined,
        updatedAt: typeof t.updatedAt === 'string' ? t.updatedAt : undefined,
      });
    }
    cachedShowcaseTenants = out;
    cachedShowcaseTenantsAt = now;
    cachedShowcaseTenantsVer = ver;
    return out;
  } catch {
    return cachedShowcaseTenants;
  }
}

export function buildRobotsTxt(): string {
  const disallowCommon = [
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /master-admin',
    'Disallow: /master_admin',
    'Disallow: /login',
    'Disallow: /auth',
    'Disallow: /my-account',
    'Disallow: /account',
    'Disallow: /dashboard',
    'Disallow: /documents',
    'Disallow: /invoices',
    'Disallow: /proofs',
    'Disallow: /finance',
    'Disallow: /ledger',
    'Disallow: /operations',
    'Disallow: /members',
    'Disallow: /board-members',
    'Disallow: /*?tab=admin*',
    'Disallow: /*?tab=my-account*',
    'Disallow: /*?tab=operations*',
    'Disallow: /*?tab=ledger*',
    'Disallow: /*?tab=members*',
    'Disallow: /*?tab=board*',
    'Disallow: /*?tab=contributions*',
    'Disallow: /*?tab=documents*',
    'Disallow: /*?tab=invoices*',
    'Disallow: /*?admin=*',
    'Disallow: /*?adminTab=*',
    'Disallow: /*?memberLogin=*',
    'Disallow: /*?invoice=*',
    'Disallow: /*?proof=*',
  ].join('\n');

  const allowPublic = [
    'Allow: /',
    'Allow: /about',
    'Allow: /features',
    'Allow: /associations',
    'Allow: /donations',
    'Allow: /faq',
    'Allow: /contact',
    'Allow: /association/nour',
    'Allow: /llms.txt',
    'Allow: /llms-full.txt',
  ].join('\n');

  const botAgents = [
    'Googlebot',
    'Google-Extended',
    'Bingbot',
    'OAI-SearchBot',
    'ChatGPT-User',
    'PerplexityBot',
    'Claude-SearchBot',
    '*',
  ];

  const blocks = botAgents.map((agent) =>
    [`User-agent: ${agent}`, allowPublic, disallowCommon, ''].join('\n')
  );

  return [
    '# SYOMAX Official Robots Directives (https://syomax.com)',
    ...blocks,
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildDynamicSitemapXml(): string {
  const todayIso = new Date().toISOString().slice(0, 10);
  const dynamicTenants = getSafePublicShowcaseTenants();

  const urlEntries: Array<{
    loc: string;
    lastmod: string;
    changefreq: string;
    priority: string;
  }> = PUBLIC_SITEMAP_PATHS.map((entry) => ({
    loc: buildCanonicalUrl(entry.path),
    lastmod: todayIso,
    changefreq: entry.changefreq,
    priority: entry.priority,
  }));

  for (const t of dynamicTenants) {
    const loc = buildCanonicalUrl(`/association/${encodeURIComponent(t.slug)}`);
    if (!urlEntries.some((u) => u.loc === loc)) {
      urlEntries.push({
        loc,
        lastmod: t.updatedAt ? t.updatedAt.slice(0, 10) : todayIso,
        changefreq: 'weekly',
        priority: '0.7',
      });
    }
  }

  const urlsXml = urlEntries
    .map((u) => {
      const escapedLoc = escapeXml(u.loc);
      return [
        '  <url>',
        `    <loc>${escapedLoc}</loc>`,
        `    <lastmod>${escapeXml(u.lastmod)}</lastmod>`,
        `    <changefreq>${u.changefreq}</changefreq>`,
        `    <priority>${u.priority}</priority>`,
        `    <xhtml:link rel="alternate" hreflang="ar" href="${escapedLoc}" />`,
        `    <xhtml:link rel="alternate" hreflang="fr" href="${escapedLoc}" />`,
        `    <xhtml:link rel="alternate" hreflang="en" href="${escapedLoc}" />`,
        `    <xhtml:link rel="alternate" hreflang="es" href="${escapedLoc}" />`,
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapedLoc}" />`,
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    urlsXml,
    '</urlset>',
    '',
  ].join('\n');
}

function escapeHtmlAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function detectSeoLanguageFromRequest(
  req?: IncomingMessage,
  rawSearch = ''
): SeoLang {
  try {
    const params = new URLSearchParams(
      rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch
    );
    const qLang = (params.get('lang') || '').trim().toLowerCase();
    if (qLang === 'fr' || qLang === 'en' || qLang === 'ar' || qLang === 'es') {
      return qLang;
    }
  } catch {}

  const acceptLang = String(req?.headers?.['accept-language'] || '').toLowerCase();
  if (acceptLang.startsWith('fr')) return 'fr';
  if (acceptLang.startsWith('es')) return 'es';
  if (acceptLang.startsWith('en')) return 'en';
  return 'ar';
}

function isUrlPrivateForRobots(rawUrl: string): boolean {
  const [rawPath = '/', rawSearch = ''] = String(rawUrl || '/').split('?');
  if (rawPath.startsWith('/api/')) return true;
  const resolved = resolveRouteInfoFromUrl(rawPath, rawSearch);
  if (!resolved.isPrivate) return false;

  // Check if explicitly marked public showcase tenant
  if (resolved.tenantSlug) {
    const showcases = getSafePublicShowcaseTenants();
    if (
      showcases.some(
        (s) => s.slug.toLowerCase() === resolved.tenantSlug?.toLowerCase()
      )
    ) {
      return false;
    }
  }
  return true;
}

export function applySeoRobotsHeader(
  req: IncomingMessage,
  res: ServerResponse
): void {
  const rawUrl = (req as any).originalUrl || req.url || '/';
  const [rawPath = '/'] = String(rawUrl).split('?');

  // Never overwrite static asset headers
  if (
    rawPath.startsWith('/assets/') ||
    /\.(js|css|png|jpg|jpeg|webp|svg|ico|woff2?|ttf|map)$/i.test(rawPath)
  ) {
    return;
  }

  if (isUrlPrivateForRobots(rawUrl)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  } else {
    res.setHeader(
      'X-Robots-Tag',
      'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1'
    );
  }
}

export function renderCachedSeoHtmlBuffers(
  baseHtml: string,
  rawUrl = '/',
  req?: IncomingMessage
): CachedHtmlEntry {
  const [rawPath = '/', rawSearch = ''] = String(rawUrl || '/').split('?');
  const lang = detectSeoLanguageFromRequest(req, rawSearch);
  const isPrivate = isUrlPrivateForRobots(rawUrl);
  const resolved = resolveRouteInfoFromUrl(rawPath, rawSearch);
  const ver = getGlobalProjectionVersion();
  const routeKey = resolved.tenantSlug
    ? `t:${resolved.tenantSlug.toLowerCase()}`
    : `p:${resolved.publicPage}`;
  const cacheKey = `${baseHtml.length}:${lang}:${isPrivate ? 1 : 0}:${routeKey}:${ver}`;
  const cached = seoHtmlCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const rendered = computeSeoInjectedHtml(baseHtml, rawUrl, lang, isPrivate, resolved);
  const utf8 = Buffer.from(rendered, 'utf8');
  const gzip = zlib.gzipSync(utf8, { level: 6 });
  const entry: CachedHtmlEntry = { utf8, gzip, html: rendered };
  seoHtmlCache.set(cacheKey, entry, { ttlMs: 30_000, bytes: utf8.length + gzip.length });
  return entry;
}

export function injectSeoIntoHtml(
  baseHtml: string,
  rawUrl = '/',
  req?: IncomingMessage
): string {
  return renderCachedSeoHtmlBuffers(baseHtml, rawUrl, req).html;
}

function computeSeoInjectedHtml(
  baseHtml: string,
  rawUrl: string,
  lang: SeoLang,
  isPrivate: boolean,
  resolved: ReturnType<typeof resolveRouteInfoFromUrl>
): string {
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  let html = baseHtml;

  // 1. Sync <html lang="..." dir="...">
  html = html.replace(
    /<html[^>]*>/i,
    `<html lang="${lang}" dir="${dir}">`
  );

  if (isPrivate) {
    const privateTitle =
      lang === 'fr'
        ? 'Espace privé | SYOMAX'
        : lang === 'en'
          ? 'Private Workspace | SYOMAX'
          : lang === 'es'
            ? 'Espacio privado | SYOMAX'
            : 'مساحة عمل خاصة | SYOMAX';
    const privateDesc =
      lang === 'ar'
        ? 'قسم خاص محمي بنظام الصلاحيات داخل منصة SYOMAX.'
        : lang === 'es'
          ? 'Espacio privado protegido dentro de la plataforma SYOMAX.'
          : 'Protected private workspace within SYOMAX.';

    html = html
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(privateTitle)}</title>`)
      .replace(
        /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
        '<meta name="robots" content="noindex, nofollow, noarchive" />'
      )
      .replace(
        /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
        `<meta name="description" content="${escapeHtmlAttr(privateDesc)}" />`
      )
      .replace(/<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>\s*/gi, '')
      .replace(/<link\s+rel="alternate"\s+hreflang="[^"]*"\s+href="[^"]*"\s*\/?>\s*/gi, '')
      .replace(/<script\s+id="syomax-seo-jsonld"[\s\S]*?<\/script>/i, '')
      .replace(/<div\s+id="root">[\s\S]*?<\/div>/i, '<div id="root"></div>');
    return html;
  }

  const baseMeta = getPageSeoMetadata(resolved.publicPage, lang);
  let meta = baseMeta;
  let canonicalUrl = buildCanonicalUrl(baseMeta.canonicalPath);

  if (resolved.tenantSlug && resolved.tenantSlug.toLowerCase() !== 'nour') {
    const matchedShowcase = getSafePublicShowcaseTenants().find(
      (s) => s.slug.toLowerCase() === resolved.tenantSlug?.toLowerCase()
    );
    if (matchedShowcase) {
      const displayName =
        (lang === 'fr'
          ? matchedShowcase.nameFr || matchedShowcase.name
          : lang === 'en'
            ? matchedShowcase.nameEn || matchedShowcase.name
            : matchedShowcase.name) || matchedShowcase.slug;
      const assocCanonicalPath = `/association/${encodeURIComponent(matchedShowcase.slug)}`;
      canonicalUrl = buildCanonicalUrl(assocCanonicalPath);
      meta = {
        ...baseMeta,
        title: `${displayName} | SYOMAX`,
        description: (matchedShowcase.tagline || baseMeta.description).slice(0, 158),
        canonicalPath: assocCanonicalPath,
        breadcrumbLabel: displayName,
        h1: displayName,
        lead: matchedShowcase.tagline || baseMeta.lead,
      };
    }
  }

  const ogLocale =
    lang === 'fr'
      ? 'fr_FR'
      : lang === 'en'
        ? 'en_US'
        : lang === 'es'
          ? 'es_ES'
          : 'ar_MA';
  const schemaJson = JSON.stringify(
    buildSchemaGraph(
      resolved.tenantSlug ? 'association_template' : resolved.publicPage,
      lang,
      canonicalUrl
    )
  ).replace(/</g, '\\u003c');
  const crawlerHtml = buildCrawlerSemanticHtml(
    resolved.tenantSlug ? 'association_template' : resolved.publicPage,
    lang
  );

  html = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(meta.title)}</title>`)
    .replace(
      /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i,
      '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1" />'
    )
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${escapeHtmlAttr(meta.description)}" />`
    )
    .replace(
      /<meta\s+name="keywords"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="keywords" content="${escapeHtmlAttr(meta.keywords.join(', '))}" />`
    )
    .replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<link\s+rel="alternate"\s+hreflang="ar"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="alternate" hreflang="ar" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<link\s+rel="alternate"\s+hreflang="fr"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="alternate" hreflang="fr" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<link\s+rel="alternate"\s+hreflang="en"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="alternate" hreflang="en" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<link\s+rel="alternate"\s+hreflang="es"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="alternate" hreflang="es" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<link\s+rel="alternate"\s+hreflang="x-default"\s+href="[^"]*"\s*\/?>/i,
      `<link rel="alternate" hreflang="x-default" href="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<meta\s+property="og:type"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:type" content="${meta.ogType}" />`
    )
    .replace(
      /<meta\s+property="og:locale"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:locale" content="${ogLocale}" />`
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:title" content="${escapeHtmlAttr(meta.title)}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${escapeHtmlAttr(meta.description)}" />`
    )
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}" />`
    )
    .replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:image" content="${escapeHtmlAttr(OG_IMAGE_URL)}" />`
    )
    .replace(
      /<meta\s+property="og:image:alt"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:image:alt" content="${escapeHtmlAttr(meta.title)}" />`
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:title" content="${escapeHtmlAttr(meta.title)}" />`
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:description" content="${escapeHtmlAttr(meta.description)}" />`
    )
    .replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:image" content="${escapeHtmlAttr(OG_IMAGE_URL)}" />`
    )
    .replace(
      /<meta\s+name="twitter:image:alt"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:image:alt" content="${escapeHtmlAttr(meta.title)}" />`
    )
    .replace(
      /<script\s+id="syomax-seo-jsonld"\s+type="application\/ld\+json">[\s\S]*?<\/script>/i,
      `<script id="syomax-seo-jsonld" type="application/ld+json">${schemaJson}</script>`
    )
    .replace(
      /<div\s+id="root">[\s\S]*?<\/div>/i,
      `<div id="root">${crawlerHtml}</div>`
    );

  return html;
}

export function handleSeoEndpoints(
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const rawUrl = (req as any).originalUrl || req.url || '/';
  const pathname = rawUrl.split('?')[0].toLowerCase();
  const method = (req.method || 'GET').toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    return false;
  }

  if (pathname === '/robots.txt') {
    const body = buildRobotsTxt();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.end(method === 'HEAD' ? undefined : body);
    return true;
  }

  if (pathname === '/sitemap.xml') {
    const xml = buildDynamicSitemapXml();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.end(method === 'HEAD' ? undefined : xml);
    return true;
  }

  if (pathname === '/llms.txt') {
    const txt = buildLlmsTxtContent();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(method === 'HEAD' ? undefined : txt);
    return true;
  }

  if (pathname === '/llms-full.txt') {
    const txt = buildLlmsFullTxtContent();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(method === 'HEAD' ? undefined : txt);
    return true;
  }

  return false;
}
