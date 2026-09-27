import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppContext } from './context';
import { authenticate, csrfGuard, errorHandler, notFoundApi } from './http/middleware';
import { limiter } from './http/rate-limit';
import { adminRoutes } from './http/routes/admin';
import { analysisRoutes } from './http/routes/analysis';
import { authRoutes } from './http/routes/auth';
import { licenceRoutes } from './http/routes/licence';
import { systemRoutes } from './http/routes/system';
import { userRoutes } from './http/routes/user';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'"],
          'font-src': ["'self'", 'data:'],
          'worker-src': ["'self'"],
          'manifest-src': ["'self'"],
          'frame-ancestors': ["'none'"],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      strictTransportSecurity: ctx.config.isProduction ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );

  // Same-origin by default. Extra origins (e.g. a separately hosted web client) must be allow-listed.
  app.use(
    '/api',
    cors({
      origin: (origin, cb) => cb(null, !origin || ctx.config.corsOrigins.includes(origin)),
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-DEMIGOD-Client', 'X-DEMIGOD-Installation'],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      maxAge: 600,
    }),
  );

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); // never cache API/trading data in browsers or proxies
    next();
  });
  app.use('/api', limiter(ctx.config, { windowMinutes: 1, limit: 300 }));
  app.use('/api', cookieParser());
  // Small JSON bodies everywhere; the chart-scan route installs its own larger parser.
  const smallJson = express.json({ limit: '100kb' });
  app.use('/api', (req, res, next) => (req.path === '/scanner/chart' ? next() : smallJson(req, res, next)));
  app.use('/api', authenticate(ctx));
  app.use('/api', csrfGuard);

  app.use('/api', systemRoutes(ctx));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api/licence', licenceRoutes(ctx));
  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api', userRoutes(ctx));
  app.use('/api', analysisRoutes(ctx));
  app.use('/api', notFoundApi);

  if (ctx.config.SERVE_CLIENT) {
    const dir = resolve(ctx.config.CLIENT_DIST_DIR);
    if (!existsSync(dir)) ctx.logger.warn('client.dist_missing', { dir });
    app.use(
      express.static(dir, {
        index: false,
        setHeaders(res, path) {
          if (/[\\/]assets[\\/]/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'no-cache');
        },
      }),
    );
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(resolve(dir, 'index.html'));
    });
  }

  app.use(errorHandler(ctx));
  return app;
}
