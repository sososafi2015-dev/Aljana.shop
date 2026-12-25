import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const REQUIRED_DIST_FILES = [
  'dist/index.html',
  'dist/server.mjs',
  'dist/apiPlugin.mjs',
  'dist/.htaccess',
  'dist/robots.txt',
  'dist/sitemap.xml',
  'dist/llms.txt',
  'dist/llms-full.txt',
  'dist/_seo/about.html',
  'dist/_seo/features.html',
  'dist/_seo/associations.html',
  'dist/_seo/donations.html',
  'dist/_seo/faq.html',
  'dist/_seo/contact.html',
  'dist/_seo/association-nour.html',
];

function getMissingArtifacts() {
  const missing = [];
  for (const relPath of REQUIRED_DIST_FILES) {
    const absPath = path.join(ROOT_DIR, relPath);
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size === 0) {
        missing.push(relPath);
      }
    } catch {
      missing.push(relPath);
    }
  }
  return missing;
}

const missing = getMissingArtifacts();
if (missing.length === 0) {
  process.exit(0);
}

console.log(
  `[SYOMAX] Missing build artifacts (${missing.length}: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '...' : ''}). Running "npm run build" automatically...`
);

try {
  execSync('npm run build', {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: process.env,
  });
} catch (err) {
  console.error('[SYOMAX] Automatic dist/ generation failed:', err?.message || err);
  process.exit(1);
}

const stillMissing = getMissingArtifacts();
if (stillMissing.length > 0) {
  console.error(`[SYOMAX] Build completed but required dist/ artifacts are still missing: ${stillMissing.join(', ')}`);
  process.exit(1);
}

console.log('[SYOMAX] dist/ artifacts generated and verified successfully.');
