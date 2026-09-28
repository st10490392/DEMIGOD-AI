import { Router } from 'express';
import { z } from 'zod';
import { terminalInfoSchema } from '../../bridge/service';
import type { AppContext } from '../../context';
import { AppError } from '../../errors';
import { actorOf, parse, requireAuth, requireEntitlement } from '../middleware';
import { limiter } from '../rate-limit';

export function userRoutes(ctx: AppContext) {
  const r = Router();

  // -------------------------------------------------- MetaTrader bridge (bearer dgb_ token, no user session)
  r.post('/bridge/heartbeat', limiter(ctx, { name: 'bridge-heartbeat', windowMinutes: 1, limit: 12 }), async (req, res) => {
    const auth = req.header('authorization');
    const token = await ctx.bridge.authenticate(auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined);
    if (!token) throw new AppError('UNAUTHENTICATED', 'Invalid bridge token.');
    const info = parse(terminalInfoSchema, req.body);
    await ctx.bridge.heartbeat(token.id, info);
    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      liveExecutionEnabled: await ctx.flags.isEnabled('LIVE_EXECUTION_ENABLED'),
      executionHalted: await ctx.flags.isExecutionHalted(),
      // The command channel stays closed until a reviewed live bridge exists (docs/EXECUTION_ARCHITECTURE.md).
      commands: [],
    });
  });

  r.use(requireAuth);

  r.get('/bridge/tokens', async (req, res) => res.json({ items: await ctx.bridge.list(req.user!.id) }));
  r.post('/bridge/tokens', async (req, res) => {
    const body = parse(z.object({ label: z.string().trim().min(1).max(60) }).strict(), req.body);
    res.status(201).json(await ctx.bridge.createToken(actorOf(req), body.label));
  });
  r.post('/bridge/tokens/:id/revoke', async (req, res) => {
    await ctx.bridge.revoke(actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });

  // -------------------------------------------------- settings
  r.get('/settings', async (req, res) => res.json(await ctx.settings.get(req.user!.id)));
  r.put('/settings', async (req, res) => {
    const updated = await ctx.settings.update(req.user!.id, req.body);
    await ctx.audit.record(actorOf(req), { action: 'settings.updated', targetType: 'user', targetId: req.user!.id, metadata: { analysisMode: updated.analysisMode, autoScan: updated.autoScan } });
    res.json(updated);
  });

  // -------------------------------------------------- notifications
  r.get('/notifications', async (req, res) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), unread: z.enum(['true', 'false']).optional() }), req.query);
    res.json(await ctx.notifications.list(req.user!.id, { limit: q.limit, unreadOnly: q.unread === 'true' }));
  });
  r.post('/notifications/read', async (req, res) => {
    const body = parse(z.object({ ids: z.union([z.literal('all'), z.array(z.string().uuid()).max(200)]) }).strict(), req.body);
    await ctx.notifications.markRead(req.user!.id, body.ids);
    res.json({ ok: true });
  });

  r.post('/push/subscribe', requireEntitlement(ctx, 'notifications'), async (req, res) => {
    if (!(await ctx.flags.isEnabled('PUSH_NOTIFICATIONS_ENABLED')) || !ctx.pushChannel.configured) {
      throw new AppError('FEATURE_DISABLED', 'Push notifications are not configured on this server.');
    }
    const body = parse(
      z.object({ endpoint: z.url().max(1000).startsWith('https://'), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }), expirationTime: z.number().nullable().optional() }),
      req.body,
    );
    await ctx.pushStore.save(req.user!.id, body);
    res.status(201).json({ ok: true });
  });
  r.post('/push/unsubscribe', async (req, res) => {
    const body = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    await ctx.pushStore.remove(req.user!.id, body.endpoint);
    res.json({ ok: true });
  });

  // -------------------------------------------------- DEMI
  r.get('/demi/conversations', async (req, res) => res.json({ items: await ctx.demi.listConversations(req.user!.id) }));
  r.get('/demi/conversations/:id', async (req, res) => res.json(await ctx.demi.getConversation(req.user!.id, String(req.params.id))));
  r.delete('/demi/conversations/:id', async (req, res) => {
    await ctx.demi.deleteConversation(req.user!.id, String(req.params.id));
    res.json({ ok: true });
  });
  r.post('/demi/messages', requireEntitlement(ctx, 'demi'), limiter(ctx, { name: 'demi', windowMinutes: 1, limit: 15, perUser: true }), async (req, res) => {
    const body = parse(
      z.object({ conversationId: z.string().uuid().optional(), content: z.string().trim().min(1).max(4000), signalId: z.string().uuid().optional() }).strict(),
      req.body,
    );
    res.json(await ctx.demi.send(req.user!.id, body));
  });

  return r;
}
