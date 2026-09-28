import type { Request } from 'express';
import { ipKeyGenerator, rateLimit, type Store } from 'express-rate-limit';
import type { AppContext } from '../context';
import { AppError } from '../errors';

export interface LimiterOptions {
  /** Stable name; used as the shared-store key prefix so limiters never share counters. */
  name: string;
  windowMinutes: number;
  limit: number;
  perUser?: boolean;
}

/**
 * Rate limiter. With REDIS_URL set, counters live in Redis and are shared by every instance;
 * otherwise they are per-process. If Redis is unreachable the limiter fails open (logged)
 * rather than taking the API down.
 */
export function limiter(ctx: Pick<AppContext, 'config' | 'rateLimitStore'>, opts: LimiterOptions) {
  const store: Store | undefined = ctx.rateLimitStore?.(`dg-rl:${opts.name}:`);
  return rateLimit({
    windowMs: opts.windowMinutes * 60_000,
    limit: opts.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => !ctx.config.rateLimitEnabled,
    passOnStoreError: true,
    ...(store ? { store } : {}),
    keyGenerator: (req: Request) => (opts.perUser && req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip ?? '0.0.0.0')),
    handler: (_req, _res, next) => next(new AppError('RATE_LIMITED', 'Too many requests. Please slow down.')),
  });
}
