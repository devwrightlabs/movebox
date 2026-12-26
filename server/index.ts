import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { LocalDatabase } from './db.js';
import { createApiRouter } from './routes.js';
import {
  DEFAULT_PUBLIC_ORIGIN,
  SECURITY_HEADERS,
  applyNotFoundSeo,
  applyRouteSeo,
  buildRobotsTxt,
  buildSitemapXml,
  isValidStaticAppRoute,
  matchGuestShareRoute,
  matchPeekRoute,
} from '../shared/routes.js';

export interface ServerOptions {
  dbPath?: string;
  photosDir?: string;
  distDir?: string;
  schemaPath?: string;
}

export function createApp(opts: ServerOptions = {}) {
  const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  const dbPath = opts.dbPath || path.join(dataDir, 'movebox.db');
  const photosDir = opts.photosDir || path.join(dataDir, 'photos');
  const distDir = opts.distDir || path.resolve(process.cwd(), 'dist');

  const store = new LocalDatabase(dbPath, photosDir, opts.schemaPath);
  const app = express();

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(k, v);
    }
    // Intentionally omit X-Frame-Options so PiNet / sandbox.minepi.com iframe embedding works via CSP frame-ancestors
    next();
  });

  app.use(cookieParser());
  app.use(express.json({ limit: '4mb' }));

  const getOrigin = (req: express.Request) =>
    (process.env.PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

  app.get('/robots.txt', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(buildRobotsTxt(getOrigin(req)));
  });

  app.get('/sitemap.xml', (req, res) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(buildSitemapXml(getOrigin(req)));
  });

  app.get('/manifest.json', (_req, res) => {
    const manifestPath = path.join(distDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.send(fs.readFileSync(manifestPath, 'utf8'));
      return;
    }
    res.status(404).json({ error: 'manifest.json not found' });
  });

  app.get('/validation-key.txt', (_req, res) => {
    const key = (process.env.VALADATIONKEYTXT || '').trim();
    if (!key) {
      res.status(404).type('text/plain').send('Validation key not configured');
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(key);
  });

  app.use('/api', createApiRouter(store));

  // Static built assets
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
  }

  // SPA fallback with real HTTP 404 + X-Robots-Tag: noindex, nofollow on unknown routes & missing share/peek tokens
  app.get('*', (req, res) => {
    const indexPath = path.join(distDir, 'index.html');
    const rawHtml = fs.existsSync(indexPath)
      ? fs.readFileSync(indexPath, 'utf8')
      : '<!doctype html><html><head><title>MoveBox</title><meta name="robots" content="index, follow" /><link rel="canonical" href="https://movebox.devwrightlabs.workers.dev/" /></head><body><div id="root"></div></body></html>';

    const pathname = req.path;
    let isFound = false;

    if (isValidStaticAppRoute(pathname)) {
      isFound = true;
    } else {
      const guestMatch = matchGuestShareRoute(pathname);
      if (guestMatch) {
        const link = store.getActiveShareLinkByToken(guestMatch.token);
        if (link) isFound = true;
      } else {
        const peekMatch = matchPeekRoute(pathname);
        if (peekMatch) {
          const peek = store.getPeekBox(peekMatch.token, peekMatch.boxCode);
          if (peek) isFound = true;
        }
      }
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!isFound) {
      res.status(404);
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.send(applyNotFoundSeo(rawHtml));
      return;
    }

    res.status(200).send(applyRouteSeo(rawHtml, pathname, getOrigin(req)));
  });

  return { app, store };
}

// Run when invoked directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { app } = createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`MoveBox server listening on http://127.0.0.1:${port}`);
  });
}
