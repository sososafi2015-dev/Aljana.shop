import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const errors = [];

function fail(message) {
  errors.push(message);
}

function readText(relPath) {
  const absPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(absPath)) {
    fail(`Missing required file: ${relPath}`);
    return null;
  }
  return fs.readFileSync(absPath, 'utf8');
}

function checkFileExistsNonEmpty(relPath) {
  const absPath = path.join(ROOT_DIR, relPath);
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size === 0) {
      fail(`Required build artifact is empty or not a file: ${relPath}`);
    }
  } catch {
    fail(`Missing required build artifact: ${relPath}`);
  }
}

// 1. Guard server.js against regressing to legacy child_process/spawn implementation
const serverJs = readText('server.js');
if (serverJs !== null) {
  if (!serverJs.includes('tsImport')) {
    fail('server.js must use "tsImport" from "tsx/esm/api" for in-process TypeScript loading.');
  }
  if (!serverJs.includes('tsx/esm/api')) {
    fail('server.js must import "tsImport" from "tsx/esm/api".');
  }
  if (/\bchild_process\b/.test(serverJs)) {
    fail('server.js must NOT reference "child_process" (must stay strictly in-process).');
  }
  if (/\bspawn\b/.test(serverJs)) {
    fail('server.js must NOT use "spawn" (legacy implementation forbidden).');
  }
  if (/\bfork\s*\(/.test(serverJs) || /\bexec(File|Sync)?\s*\(/.test(serverJs)) {
    fail('server.js must NOT launch child processes.');
  }
}

// 2. Verify package.json scripts and tsx runtime availability
const packageJsonRaw = readText('package.json');
if (packageJsonRaw !== null) {
  try {
    const pkg = JSON.parse(packageJsonRaw);
    const scripts = pkg.scripts || {};
    if (scripts.start !== 'node server.js') {
      fail(`package.json "start" must be "node server.js" (found: ${JSON.stringify(scripts.start)}).`);
    }
    if (!String(scripts.prestart || '').includes('ensureDist.mjs')) {
      fail('package.json must define "prestart": "node scripts/ensureDist.mjs" to guarantee dist/ exists on every deploy.');
    }
    if (String(scripts.clean || '').includes('server.js')) {
      fail('package.json "clean" must NOT delete server.js.');
    }
    if (!String(scripts.build || '').includes('vite build') || !String(scripts.build || '').includes('dist/server.mjs')) {
      fail('package.json "build" must run vite build and produce dist/server.mjs.');
    }
    if (!pkg.dependencies?.tsx) {
      fail('package.json must include "tsx" in "dependencies" so in-process tsImport works in production installs.');
    }
  } catch (err) {
    fail(`Invalid package.json: ${err?.message || err}`);
  }
}

// 3. Confirm dist/ remains cleanly ignored in .gitignore while auto-built on every release
const gitignore = readText('.gitignore');
if (gitignore !== null && !/^dist\/?\s*$/m.test(gitignore)) {
  fail('.gitignore must keep "dist/" ignored (dist/ is generated automatically on every build/deploy).');
}

// 4. Confirm GitHub Actions deployment workflow runs full build & verification
const pagesWorkflow = readText('.github/workflows/generator-generic-ossf-slsa3-publish.yml');
if (pagesWorkflow !== null) {
  if (!pagesWorkflow.includes('npm run build')) {
    fail('.github/workflows/generator-generic-ossf-slsa3-publish.yml must run "npm run build" (not bare "npx vite build").');
  }
  if (!pagesWorkflow.includes('verifyDeployment.mjs')) {
    fail('.github/workflows/generator-generic-ossf-slsa3-publish.yml must run scripts/verifyDeployment.mjs.');
  }
}

// 5. Verify all generated dist/ artifacts (unless --skip-dist is passed)
if (!process.argv.includes('--skip-dist')) {
  const requiredArtifacts = [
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
  for (const relPath of requiredArtifacts) {
    checkFileExistsNonEmpty(relPath);
  }
}

if (errors.length > 0) {
  console.error('[SYOMAX Deploy Guard] Verification FAILED:');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log('[SYOMAX Deploy Guard] PASSED: server.js uses in-process tsImport (zero child processes), GitHub workflows verified, and dist/ artifacts are complete.');
