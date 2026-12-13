import fs from 'fs';
import path from 'path';
import {
  buildDynamicSitemapXml,
  buildRobotsTxt,
  injectSeoIntoHtml,
} from '../src/server/seoHandler';
import {
  buildLlmsFullTxtContent,
  buildLlmsTxtContent,
} from '../src/seo/seoRegistry';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');
const SEO_SNAPSHOT_DIR = path.join(DIST_DIR, '_seo');

const PRERENDER_ROUTES: Array<{ route: string; filename: string }> = [
  { route: '/about', filename: 'about.html' },
  { route: '/features', filename: 'features.html' },
  { route: '/associations', filename: 'associations.html' },
  { route: '/donations', filename: 'donations.html' },
  { route: '/faq', filename: 'faq.html' },
  { route: '/contact', filename: 'contact.html' },
  { route: '/association/nour', filename: 'association-nour.html' },
];

function writeFileSafe(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function main() {
  const robotsTxt = buildRobotsTxt();
  const sitemapXml = buildDynamicSitemapXml();
  const llmsTxt = buildLlmsTxtContent();
  const llmsFullTxt = buildLlmsFullTxtContent();

  // Keep static public/ SEO artifacts synchronized with the single source of truth
  if (fs.existsSync(PUBLIC_DIR)) {
    writeFileSafe(path.join(PUBLIC_DIR, 'robots.txt'), robotsTxt);
    writeFileSafe(path.join(PUBLIC_DIR, 'sitemap.xml'), sitemapXml);
    writeFileSafe(path.join(PUBLIC_DIR, 'llms.txt'), llmsTxt);
    writeFileSafe(path.join(PUBLIC_DIR, 'llms-full.txt'), llmsFullTxt);
  }

  // Write fresh SEO artifacts directly into dist/ for static & hybrid deployments (Hostinger, Vercel, Netlify)
  if (!fs.existsSync(DIST_DIR)) {
    console.warn('[SEO Build] dist/ directory not found; skipped dist SEO artifact generation.');
    return;
  }

  writeFileSafe(path.join(DIST_DIR, 'robots.txt'), robotsTxt);
  writeFileSafe(path.join(DIST_DIR, 'sitemap.xml'), sitemapXml);
  writeFileSafe(path.join(DIST_DIR, 'llms.txt'), llmsTxt);
  writeFileSafe(path.join(DIST_DIR, 'llms-full.txt'), llmsFullTxt);

  const distIndexPath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(distIndexPath)) {
    console.warn('[SEO Build] dist/index.html not found; skipped HTML snapshot pre-rendering.');
    return;
  }

  const baseHtml = fs.readFileSync(distIndexPath, 'utf8');

  // Ensure root dist/index.html also has enriched crawler semantic HTML & current JSON-LD
  const enrichedHomeHtml = injectSeoIntoHtml(baseHtml, '/');
  writeFileSafe(distIndexPath, enrichedHomeHtml);

  // Pre-render dedicated SEO HTML snapshots for every public route (served by Apache .htaccess / CDN without 301 trailing-slash loops)
  fs.mkdirSync(SEO_SNAPSHOT_DIR, { recursive: true });
  for (const item of PRERENDER_ROUTES) {
    const rendered = injectSeoIntoHtml(baseHtml, item.route);
    writeFileSafe(path.join(SEO_SNAPSHOT_DIR, item.filename), rendered);
  }

  console.log(
    `[SEO Build] Generated robots.txt, sitemap.xml, llms.txt, llms-full.txt, and ${PRERENDER_ROUTES.length} pre-rendered SEO route snapshots.`
  );
}

main();
