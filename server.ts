import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { associationApiPlugin } from './src/server/apiPlugin';
import { loadServerEnvOnce } from './src/server/persistentSecretsVault';
import { applyCorsAndSecurityHeaders } from './src/server/securityMiddleware';
import {
  applySeoRobotsHeader,
  handleSeoEndpoints,
  renderCachedSeoHtmlBuffers,
} from './src/server/seoHandler';

loadServerEnvOnce();

// Prevent transient async errors from crashing the Node process (causing 503s on Hostinger)
process.on('unhandledRejection', (reason) => {
  console.error('[SYOMAX Server] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[SYOMAX Server] Uncaught exception:', err);
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  const rawPort = String(process.env.PORT || '').trim();
  const isSocketPath = rawPort.startsWith('/') || rawPort.startsWith('\\\\.\\pipe\\');
  const parsedPort = Number(rawPort);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  // Works identically whether executed from repo root (server.ts) or bundled inside dist/ (dist/server.mjs)
  const distPath =
    path.basename(__dirname) === 'dist' ? __dirname : path.resolve(__dirname, 'dist');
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

  // Lightweight health check endpoint for uptime monitoring & load balancers
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      status: 'healthy',
      domain: CANONICAL_HOST,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Dynamic SEO endpoints (/robots.txt, /sitemap.xml, /llms.txt) before static files
  app.use((req, res, next) => {
    if (handleSeoEndpoints(req, res)) {
      return;
    }
    next();
  });

  // Mount backend API middleware directly (bundled cleanly in dist/server.mjs — no duplicate init or dynamic import failure)
  try {
    const plugin = associationApiPlugin();
    if (plugin && typeof plugin.configureServer === 'function') {
      plugin.configureServer({
        middlewares: {
          use: (fn: any) => {
            app.use(fn);
          },
        },
      } as any);
    }
  } catch (err) {
    console.error('[Server] Failed to mount API middleware:', err);
  }

  // Prevent direct static HTTP access to compiled server-side bundles inside dist/
  app.use((req, res, next) => {
    const lowerPath = req.path.toLowerCase();
    if (
      lowerPath === '/apiplugin.mjs' ||
      lowerPath.endsWith('/apiplugin.mjs') ||
      lowerPath === '/server.mjs' ||
      lowerPath.endsWith('/server.mjs') ||
      lowerPath === '/.generateseoartifacts.mjs'
    ) {
      res.status(404).end();
      return;
    }
    next();
  });

  // Serve static production assets from dist with cached gzip/brotli compression for JS/CSS/SVG
  if (fs.existsSync(distPath)) {
    const compressedAssetCache = new Map<string, { br: Buffer; gz: Buffer; contentType: string }>();
    const mimeByExt: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
    };

    app.use('/assets', (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      let cleanReqPath = '';
      try {
        cleanReqPath = decodeURIComponent(String(req.path || '')).replace(/^\/+/, '');
      } catch {
        next();
        return;
      }
      if (!cleanReqPath || cleanReqPath.includes('..')) {
        next();
        return;
      }
      const ext = path.extname(cleanReqPath).toLowerCase();
      const contentType = mimeByExt[ext];
      if (!contentType) {
        next();
        return;
      }
      const absPath = path.join(distPath, 'assets', cleanReqPath);
      if (!absPath.startsWith(path.join(distPath, 'assets')) || !fs.existsSync(absPath)) {
        next();
        return;
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (!acceptEnc.includes('br') && !acceptEnc.includes('gzip')) {
        next();
        return;
      }
      try {
        let entry = compressedAssetCache.get(absPath);
        if (!entry) {
          const raw = fs.readFileSync(absPath);
          entry = {
            br: zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
            }),
            gz: zlib.gzipSync(raw, { level: 6 }),
            contentType,
          };
          if (compressedAssetCache.size < 80) {
            compressedAssetCache.set(absPath, entry);
          }
        }
        res.setHeader('Content-Type', entry.contentType);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Vary', 'Accept-Encoding');
        if (acceptEnc.includes('br')) {
          res.setHeader('Content-Encoding', 'br');
          res.setHeader('Content-Length', entry.br.length);
          res.statusCode = 200;
          res.end(req.method === 'HEAD' ? undefined : entry.br);
        } else {
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', entry.gz.length);
          res.statusCode = 200;
          res.end(req.method === 'HEAD' ? undefined : entry.gz);
        }
        return;
      } catch {
        next();
      }
    });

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

  // SPA fallback with cached index.html + pre-gzipped SEO meta, JSON-LD & semantic crawler HTML injection
  let cachedIndexHtml: string | null = null;
  let cachedIndexMtime = 0;
  let cachedIndexCheckedAt = 0;
  let cachedIndexExists = false;

  const loadCachedIndexHtml = (): string | null => {
    const now = Date.now();
    const ttlMs = cachedIndexExists ? 5000 : 1000;
    if (cachedIndexCheckedAt > 0 && now - cachedIndexCheckedAt < ttlMs) {
      return cachedIndexExists ? cachedIndexHtml : null;
    }
    cachedIndexCheckedAt = now;
    try {
      if (!fs.existsSync(indexHtmlPath)) {
        cachedIndexExists = false;
        cachedIndexHtml = null;
        return null;
      }
      const st = fs.statSync(indexHtmlPath);
      if (!cachedIndexHtml || st.mtimeMs !== cachedIndexMtime) {
        cachedIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
        cachedIndexMtime = st.mtimeMs;
      }
      cachedIndexExists = Boolean(cachedIndexHtml);
      return cachedIndexHtml;
    } catch {
      // Protect against transient ENOENT race conditions while Hostinger replaces dist/ during redeploy
      cachedIndexExists = Boolean(cachedIndexHtml);
      return cachedIndexHtml;
    }
  };

  app.use((req, res, next) => {
    if (req.url.startsWith('/api/')) {
      next();
      return;
    }
    const rawHtml = loadCachedIndexHtml();
    if (rawHtml) {
      try {
        const rendered = renderCachedSeoHtmlBuffers(rawHtml, req.originalUrl || req.url, req);
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('Surrogate-Control', 'no-store');
        res.setHeader('Vary', 'Accept-Encoding, Accept-Language');
        res.statusCode = 200;
        if (acceptEncoding.includes('gzip')) {
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', rendered.gzip.length);
          res.end(req.method === 'HEAD' ? undefined : rendered.gzip);
        } else {
          res.setHeader('Content-Length', rendered.utf8.length);
          res.end(req.method === 'HEAD' ? undefined : rendered.utf8);
        }
      } catch {
        res.status(200).sendFile(indexHtmlPath);
      }
    } else {
      res.status(404).send('Application build not found. Please run npm run build.');
    }
  });

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;
  server.maxConnections = 25_000;

  let isShuttingDown = false;
  let retryCount = 0;
  const MAX_BIND_RETRIES = 6;

  const listenNow = () => {
    if (isSocketPath) {
      server.listen(rawPort, () => {
        console.log(`Server listening on socket ${rawPort}`);
      });
    } else {
      server.listen(port, '0.0.0.0', 2048, () => {
        console.log(`Server listening on http://0.0.0.0:${port}`);
      });
    }
  };

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && !isShuttingDown && retryCount < MAX_BIND_RETRIES) {
      retryCount += 1;
      console.warn(
        `[SYOMAX Server] Port ${isSocketPath ? rawPort : port} busy during restart; retrying (${retryCount}/${MAX_BIND_RETRIES})...`
      );
      setTimeout(listenNow, 1000).unref();
      return;
    }
    console.error('[SYOMAX Server] Fatal HTTP server error:', err);
    process.exit(1);
  });

  const gracefulShutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[SYOMAX Server] Received ${signal}, shutting down gracefully...`);
    const forceExitTimer = setTimeout(() => {
      process.exit(0);
    }, 8000);
    forceExitTimer.unref();

    if (typeof (server as any).closeIdleConnections === 'function') {
      (server as any).closeIdleConnections();
    }
    server.close(() => {
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  listenNow();
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
