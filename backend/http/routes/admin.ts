import { Router } from 'express';
import { z } from 'zod';
import { ENTITLEMENTS, FEATURE_FLAGS, LICENCE_PLANS, LICENCE_TYPES, ROLES } from '../../../shared/domain';
import { hasPermission, isStaff } from '../../auth/permissions';
import { toUserDTO } from '../../auth/service';
import type { AppContext } from '../../context';
import { AppError } from '../../errors';
import { nowIso } from '../../util';
import { actorOf, parse, requireAuth, requirePermission } from '../middleware';
import { systemStatus } from './system';

const reason = z.string().trim().min(3).max(500);

/** CodePhantom administration API. Every route is authorised server-side by permission. */
export function adminRoutes(ctx: AppContext) {
  const r = Router();
  r.use(requireAuth, (req, _res, next) => {
    if (!isStaff(req.user!.role)) return next(new AppError('FORBIDDEN', 'Administrator access required.'));
    if (ctx.config.requireStaffMfa && !req.user!.mfaVerified) {
      return next(new AppError('MFA_REQUIRED', 'Administrator access requires two-factor authentication. Enable it in Settings → Security, then sign in again with your code.'));
    }
    next();
  });

  // ---------------------------------------------------------------- overview
  r.get('/overview', requirePermission('system:read'), async (_req, res) => {
    const count = async (table: 'users' | 'signals' | 'scans' | 'positions') =>
      Number((await ctx.db.selectFrom(table).select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n);
    const activeDevices = await ctx.db
      .selectFrom('licence_activations')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('deactivated_at', 'is', null)
      .executeTakeFirstOrThrow();
    const failedScans = await ctx.db
      .selectFrom('scans')
      .select(['failure_code', (eb) => eb.fn.countAll<number>().as('n')])
      .where('outcome', '=', 'FAILED')
      .where('created_at', '>', new Date(Date.now() - 86_400_000).toISOString())
      .groupBy('failure_code')
      .execute();
    res.json({
      status: await systemStatus(ctx),
      counts: { users: await count('users'), signals: await count('signals'), scans: await count('scans'), positions: await count('positions'), activeDevices: Number(activeDevices.n) },
      licences: await ctx.licensing.counts(),
      failedScans24h: failedScans.map((f) => ({ code: f.failure_code, count: Number(f.n) })),
      notificationChannels: ctx.notifications.channelStatus(),
    });
  });

  // ---------------------------------------------------------------- users
  r.get('/users', requirePermission('users:read'), async (req, res) => {
    const q = parse(z.object({ q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    let query = ctx.db.selectFrom('users').selectAll().orderBy('created_at', 'desc').limit(q.limit).offset(q.offset);
    if (q.q) query = query.where((eb) => eb.or([eb('email', 'like', `%${q.q!.toLowerCase()}%`), eb('display_name', 'like', `%${q.q}%`)]));
    const rows = await query.execute();
    res.json({ items: rows.map(toUserDTO) });
  });

  r.patch('/users/:id', requirePermission('users:read'), async (req, res) => {
    const body = parse(z.object({ role: z.enum(ROLES).optional(), disabled: z.boolean().optional() }).strict(), req.body);
    const id = String(req.params.id);
    const target = await ctx.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (!target) throw new AppError('NOT_FOUND', 'User not found.');
    if (id === req.user!.id) throw new AppError('FORBIDDEN', 'You cannot change your own role or status.');
    const staffChange = body.role !== undefined && (body.role !== 'USER' || isStaff(target.role));
    if (staffChange && !hasPermission(req.user!.role, 'users:assign_staff_role')) throw new AppError('FORBIDDEN', 'Only CodePhantom administrators can grant or remove staff roles.');
    if (body.disabled !== undefined && !hasPermission(req.user!.role, 'users:manage') && isStaff(target.role)) throw new AppError('FORBIDDEN', 'Only CodePhantom administrators can disable staff accounts.');
    if (body.role === undefined && body.disabled === undefined) throw new AppError('VALIDATION_FAILED', 'Nothing to update.');
    await ctx.db
      .updateTable('users')
      .set({ ...(body.role ? { role: body.role } : {}), ...(body.disabled !== undefined ? { disabled: body.disabled ? 1 : 0 } : {}), updated_at: nowIso() })
      .where('id', '=', id)
      .execute();
    if (body.disabled) await ctx.auth.revokeAllSessions(id);
    await ctx.audit.record(actorOf(req), { action: body.role ? 'admin.user_role_changed' : 'admin.user_status_changed', targetType: 'user', targetId: id, metadata: { ...body, previousRole: target.role } });
    res.json(toUserDTO((await ctx.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow())));
  });

  r.post('/users/:id/verify-email', requirePermission('users:manage'), async (req, res) => {
    const id = String(req.params.id);
    const res1 = await ctx.db.updateTable('users').set({ email_verified_at: nowIso() }).where('id', '=', id).where('email_verified_at', 'is', null).executeTakeFirst();
    if (Number(res1.numUpdatedRows) === 0) throw new AppError('CONFLICT', 'User not found or email already verified.');
    await ctx.audit.record(actorOf(req), { action: 'admin.email_verified_manually', targetType: 'user', targetId: id });
    res.json(toUserDTO(await ctx.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow()));
  });

  // ---------------------------------------------------------------- licences
  r.get('/licences', requirePermission('licences:read'), async (req, res) => {
    const q = parse(
      z.object({
        status: z.enum(['ACTIVE', 'SUSPENDED', 'REVOKED']).optional(),
        type: z.enum(LICENCE_TYPES).optional(),
        q: z.string().max(100).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    res.json({ items: await ctx.licensing.list(q) });
  });

  r.get('/licences/:id', requirePermission('licences:read'), async (req, res) => res.json(await ctx.licensing.get(String(req.params.id))));

  r.post('/licences', requirePermission('licences:issue'), async (req, res) => {
    const body = parse(
      z
        .object({
          type: z.enum(LICENCE_TYPES),
          plan: z.enum(LICENCE_PLANS).optional(),
          maxDevices: z.number().int().min(1).max(50).optional(),
          expiresAt: z.string().datetime().nullable().optional(),
          durationDays: z.number().int().min(1).max(3650).optional(),
          entitlements: z.array(z.enum(ENTITLEMENTS)).max(ENTITLEMENTS.length).optional(),
          issuedToEmail: z.email().max(200).nullable().optional(),
          assignToUserId: z.string().uuid().nullable().optional(),
          notes: z.string().max(1000).nullable().optional(),
        })
        .strict(),
      req.body,
    );
    if ((body.type === 'FOUNDER' || body.plan === 'LIFETIME') && !hasPermission(req.user!.role, 'licences:issue_founder')) {
      throw new AppError('FORBIDDEN', 'Only CodePhantom administrators can issue lifetime/founder licences.');
    }
    const issued = await ctx.licensing.issue(actorOf(req), body);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ ...issued, notice: 'Store this licence key securely now. It cannot be shown again.' });
  });

  r.patch('/licences/:id', requirePermission('licences:manage'), async (req, res) => {
    const body = parse(
      z
        .object({
          maxDevices: z.number().int().min(1).max(50).optional(),
          expiresAt: z.string().datetime().nullable().optional(),
          notes: z.string().max(1000).nullable().optional(),
          entitlements: z.array(z.enum(ENTITLEMENTS)).optional(),
          assignToUserId: z.string().uuid().nullable().optional(),
        })
        .strict(),
      req.body,
    );
    res.json(await ctx.licensing.update(actorOf(req), String(req.params.id), body));
  });

  for (const [action, status] of [
    ['revoke', 'REVOKED'],
    ['suspend', 'SUSPENDED'],
    ['reinstate', 'ACTIVE'],
  ] as const) {
    r.post(`/licences/:id/${action}`, requirePermission('licences:manage'), async (req, res) => {
      const body = parse(z.object({ reason }).strict(), req.body);
      res.json(await ctx.licensing.setStatus(actorOf(req), String(req.params.id), status, body.reason));
    });
  }

  r.post('/licences/:id/reset-activations', requirePermission('licences:manage'), async (req, res) => {
    const body = parse(z.object({ reason }).strict(), req.body);
    res.json(await ctx.licensing.resetActivations(actorOf(req), String(req.params.id), body.reason));
  });

  r.post('/activations/:id/deactivate', requirePermission('licences:manage'), async (req, res) => {
    await ctx.licensing.deactivateActivation(actorOf(req), String(req.params.id));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- flags & kill switch
  r.get('/flags', requirePermission('system:read'), async (_req, res) => res.json(await ctx.flags.list()));

  r.put('/flags/:key', requirePermission('flags:write'), async (req, res) => {
    const key = parse(z.enum(FEATURE_FLAGS), req.params.key);
    const body = parse(z.object({ enabled: z.boolean() }).strict(), req.body);
    await ctx.flags.set(actorOf(req), key, body.enabled);
    res.json(await ctx.flags.list());
  });

  r.post('/execution/kill-switch', requirePermission('execution:kill_switch'), async (req, res) => {
    const body = parse(z.object({ halted: z.boolean(), reason }).strict(), req.body);
    await ctx.flags.setExecutionHalted(actorOf(req), body.halted, body.reason);
    res.json(await ctx.flags.list());
  });

  // ---------------------------------------------------------------- strategies & scanner
  r.get('/strategies', requirePermission('system:read'), async (_req, res) => {
    res.json({ active: ctx.strategies.active.id, registered: ctx.strategies.list(), versions: await ctx.strategies.versions() });
  });

  r.post('/strategies/active', requirePermission('strategy:manage'), async (req, res) => {
    const body = parse(z.object({ strategyId: z.string().min(1).max(100) }).strict(), req.body);
    await ctx.strategies.setActive(actorOf(req), body.strategyId);
    res.json({ active: ctx.strategies.active.id });
  });

  r.post('/scanner/run', requirePermission('strategy:manage'), async (req, res) => {
    const result = await ctx.scheduler.tick();
    await ctx.audit.record(actorOf(req), { action: 'admin.scanner_run', metadata: result });
    res.json(result);
  });

  // ---------------------------------------------------------------- audit
  r.get('/audit', requirePermission('audit:read'), async (req, res) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), before: z.string().datetime().optional(), action: z.string().max(80).optional() }), req.query);
    res.json({ items: await ctx.audit.list(q) });
  });

  return r;
}
