import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { AppConfig } from '../config';
import { AppError } from '../errors';

export function limiter(config: AppConfig, opts: { windowMinutes: number; limit: number; perUser?: boolean }) {
  return rateLimit({
    windowMs: opts.windowMinutes * 60_000,
    limit: opts.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => config.NODE_ENV === 'test',
    keyGenerator: (req: Request) => (opts.perUser && req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip ?? '0.0.0.0')),
    handler: (_req, _res, next) => next(new AppError('RATE_LIMITED', 'Too many requests. Please slow down.')),
  });
}
