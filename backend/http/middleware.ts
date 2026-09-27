import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import type { Entitlement } from '../../shared/domain';
import type { AuditActor } from '../audit/service';
import type { AuthenticatedUser } from '../auth/service';
import { hasPermission, isStaff, type Permission } from '../auth/permissions';
import type { AppContext } from '../context';
import { AppError } from '../errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      authVia?: 'cookie' | 'bearer';
    }
  }
}

export const SESSION_COOKIE = 'dg_session';
export const CLIENT_HEADER = 'x-demigod-client';
export const INSTALLATION_HEADER = 'x-demigod-installation';

export const actorOf = (req: Request): AuditActor & { userId: string } => ({ userId: req.user!.id, role: req.user!.role, ip: req.ip ?? null });

/** Resolves the session from the HttpOnly cookie or an Authorization bearer token. Never rejects. */
export function authenticate(ctx: AppContext): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    const token = bearer && !bearer.startsWith('dgb_') ? bearer : (req.cookies?.[SESSION_COOKIE] as string | undefined);
    if (token) {
      const installation = req.header(INSTALLATION_HEADER) ?? undefined;
      const user = await ctx.auth.authenticate(token, installation);
      if (user) {
        req.user = user;
        req.authVia = bearer && !bearer.startsWith('dgb_') ? 'bearer' : 'cookie';
      }
    }
    next();
  };
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests: require a custom header.
 * Browsers cannot send custom headers cross-origin without a CORS preflight, which our
 * allow-list rejects. Bearer-token clients are not exposed to CSRF.
 */
export const csrfGuard: RequestHandler = (req, _res, next) => {
  const safe = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (!safe && req.cookies?.[SESSION_COOKIE] && req.authVia !== 'bearer' && !req.header(CLIENT_HEADER)) {
    return next(new AppError('CSRF_REJECTED', 'Missing client header.'));
  }
  next();
};

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(new AppError('UNAUTHENTICATED', 'Sign in to continue.'));
  next();
};

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError('UNAUTHENTICATED', 'Sign in to continue.'));
    if (!hasPermission(req.user.role, permission)) return next(new AppError('FORBIDDEN', 'You do not have permission to perform this action.'));
    next();
  };
}

export function requireEntitlement(ctx: AppContext, feature: Entitlement): RequestHandler {
  return async (req, _res, next) => {
    if (!req.user) return next(new AppError('UNAUTHENTICATED', 'Sign in to continue.'));
    await ctx.licensing.assertEntitled(req.user.id, req.user.installationHash, feature, isStaff(req.user.role));
    next();
  };
}

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new AppError('VALIDATION_FAILED', 'Request validation failed.', r.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

export const notFoundApi: RequestHandler = (_req, _res, next) => next(new AppError('NOT_FOUND', 'Endpoint not found.'));

export function errorHandler(ctx: AppContext) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      if (err.status >= 500) ctx.logger.warn('request.app_error', { path: req.path, code: err.code });
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'VALIDATION_FAILED', message: 'Request body too large.' } });
      return;
    }
    if (e?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Malformed JSON body.' } });
      return;
    }
    ctx.logger.error('request.unhandled', { path: req.path, method: req.method, error: (err as Error)?.message, stack: ctx.config.isProduction ? undefined : (err as Error)?.stack });
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.' } });
  };
}
