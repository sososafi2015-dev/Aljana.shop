import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { loadServerEnvOnce } from './src/server/persistentSecretsVault';
import {
  hydrateAssistantApiKeyFromCloudVaultIfMissing,
  hydrateAssistantApiKeyIntoEnv,
} from './src/server/assistantSecretsVault';
import {
  hydratePayPalSecretsFromCloudVaultIfMissing,
  readPayPalConfig,
} from './src/server/paypalApiHandler';
import { hydrateMasterCredentialsFromCloudIfMissing } from './src/server/platformIdentityApiHandler';
import { applyCorsAndSecurityHeaders } from './src/server/securityMiddleware';
import {
  applySeoRobotsHeader,
  handleSeoEndpoints,
  injectSeoIntoHtml,
} from './src/server/seoHandler';

loadServerEnvOnce();
hydrateAssistantApiKeyIntoEnv();
readPayPalConfig();
void hydrateAssistantApiKeyFromCloudVaultIfMissing().catch(() => {});
void hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => {});
void hydrateMasterCredentialsFromCloudIfMissing().catch(() => {});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  const port = Number(process.env.PORT) || 3000;
  const distPath = path.resolve(__dirname, 'dist');
  const indexHtmlPath = path.join(distPath, 'index.html');

  const CANONICAL_HOST = 'syomax.com';
  const LEGACY_REDIRECT_HOSTS = new Set([
    'youx.ai.studio',
    'www.youx.ai.studio',
    'syomax.ai.studio',
    'www.syomax.ai.studio',
    'al-shaif-association.ai.studio',
    'www.syomax.com',
  ]);

  // Automatic 301 redirect from legacy domains, www.syomax.com, and plain HTTP to https://syomax.com
  // Exempts /.well-known/ (ACME SSL verification) and /api/ routes
  app.use((req, res, next) => {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, '');

    const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();

    const isAcmeChallenge = req.url.startsWith('/.well-known/');
    const isApiRoute = req.url.startsWith('/api/');

    if (!isAcmeChallenge && !isApiRoute && rawHost) {
      const isLegacyOrWww =
        LEGACY_REDIRECT_HOSTS.has(rawHost) || rawHost.endsWith('.ai.studio');
      const isPlainHttpOnCanonical =
        rawHost === CANONICAL_HOST && forwardedProto === 'http';

      if (isLegacyOrWww || isPlainHttpOnCanonical) {
        const targetUrl = `https://${CANONICAL_HOST}${req.originalUrl || '/'}`;
        res.redirect(301, targetUrl);
        return;
      }
    }

    const isApi = isApiRoute;
    const isBinaryAsset =
      req.url.startsWith('/api/images/') || req.url.startsWith('/api/videos/stream/');
    applyCorsAndSecurityHeaders(req, res, { isApi, isBinaryAsset });
    applySeoRobotsHeader(req, res);

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }
    next();
  });

  // Dynamic SEO endpoints (/robots.txt, /sitemap.xml, /llms.txt) before static files
  app.use((req, res, next) => {
    if (handleSeoEndpoints(req, res)) {
      return;
    }
    next();
  });

  // Mount backend API middleware compiled during build (dist/apiPlugin.mjs)
  const compiledPluginPath = path.join(distPath, 'apiPlugin.mjs');
  if (fs.existsSync(compiledPluginPath)) {
    try {
      const pluginModule = await import(compiledPluginPath);
      const pluginFactory = pluginModule.apiPlugin || pluginModule.associationApiPlugin;
      if (typeof pluginFactory === 'function') {
        const plugin = pluginFactory();
        if (plugin && typeof plugin.configureServer === 'function') {
          plugin.configureServer({
            middlewares: {
              use: (fn: any) => {
                app.use(fn);
              },
            },
          });
        }
      }
    } catch (err) {
      console.error('[Server] Failed to load compiled API plugin:', err);
    }
  }

  // Prevent direct static HTTP access to compiled server-side bundle inside dist/
  app.use((req, res, next) => {
    if (req.path === '/apiPlugin.mjs' || req.path.endsWith('/apiPlugin.mjs')) {
      res.status(404).end();
      return;
    }
    next();
  });

  // Serve static production assets from dist
  if (fs.existsSync(distPath)) {
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
            res.setHeader('Surrogate-Control', 'no-store');
          } else if (filePath.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
  }

  // SPA fallback with server-side SEO meta, JSON-LD & semantic crawler HTML injection
  app.use((req, res, next) => {
    if (req.url.startsWith('/api/')) {
      next();
      return;
    }
    if (fs.existsSync(indexHtmlPath)) {
      try {
        const rawHtml = fs.readFileSync(indexHtmlPath, 'utf8');
        const seoHtml = injectSeoIntoHtml(rawHtml, req.originalUrl || req.url, req);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('Surrogate-Control', 'no-store');
        res.status(200).send(seoHtml);
      } catch {
        res.status(200).sendFile(indexHtmlPath);
      }
    } else {
      res.status(404).send('Application build not found. Please run npm run build.');
    }
  });

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
