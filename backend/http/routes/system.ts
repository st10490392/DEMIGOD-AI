import { Router } from 'express';
import { sql } from 'kysely';
import type { SystemStatusDTO } from '../../../shared/api-types';
import { APP_VERSION, FEATURE_FLAGS, PRODUCER_NAME, PRODUCT_NAME, type FeatureFlag } from '../../../shared/domain';
import type { AppContext } from '../../context';
import { requireAuth } from '../middleware';

export async function systemStatus(ctx: AppContext): Promise<SystemStatusDTO> {
  const flags = Object.fromEntries(await Promise.all(FEATURE_FLAGS.map(async (f) => [f, await ctx.flags.isEnabled(f)] as const))) as Record<FeatureFlag, boolean>;
  const s = ctx.strategies.active;
  return {
    product: PRODUCT_NAME,
    producer: PRODUCER_NAME,
    version: APP_VERSION,
    environment: ctx.config.NODE_ENV,
    marketData: { configured: ctx.marketData.configured, provider: ctx.marketData.provider.id },
    ai: { configured: ctx.ai.configured, provider: ctx.ai.id, model: ctx.ai.model },
    strategy: { id: s.id, version: s.version, name: s.name, placeholder: s.placeholder },
    execution: {
      halted: await ctx.flags.isExecutionHalted(),
      paperEnabled: flags.PAPER_EXECUTION_ENABLED,
      liveEnabled: flags.LIVE_EXECUTION_ENABLED,
      autoEnabled: flags.AUTO_MODE_ENABLED,
    },
    push: { configured: ctx.pushChannel.configured && flags.PUSH_NOTIFICATIONS_ENABLED, publicKey: ctx.pushChannel.configured ? ctx.config.VAPID_PUBLIC_KEY : null },
    scanner: { schedulerRunning: ctx.scheduler.active, lastRunAt: ctx.scheduler.lastRunAt, lastError: ctx.scheduler.lastError },
    flags,
  };
}

export function systemRoutes(ctx: AppContext) {
  const r = Router();

  /** Liveness/readiness probe. Reveals nothing sensitive. */
  r.get('/health', async (_req, res) => {
    try {
      await sql`select 1`.execute(ctx.db);
      const redisOk = ctx.redisPing ? await ctx.redisPing() : null;
      res.status(redisOk === false ? 503 : 200).json({ ok: redisOk !== false, service: PRODUCT_NAME, version: APP_VERSION, ...(redisOk !== null ? { redis: redisOk } : {}) });
    } catch {
      res.status(503).json({ ok: false, service: PRODUCT_NAME });
    }
  });
  // Backwards-compatible path from the original prototype.
  r.get('/_healthcheck', (_req, res) => res.json({ ok: true, service: PRODUCT_NAME }));

  /** Public, unauthenticated product info used by the login screen. */
  r.get('/system/public', async (_req, res) => {
    res.json({
      product: PRODUCT_NAME,
      producer: PRODUCER_NAME,
      version: APP_VERSION,
      registrationEnabled: await ctx.flags.isEnabled('REGISTRATION_ENABLED'),
    });
  });

  r.get('/system/status', requireAuth, async (_req, res) => res.json(await systemStatus(ctx)));

  return r;
}
