import { Router } from 'express';
import { z } from 'zod';
import { isStaff } from '../../auth/permissions';
import type { AppContext } from '../../context';
import { actorOf, parse, requireAuth } from '../middleware';
import { limiter } from '../rate-limit';

export function licenceRoutes(ctx: AppContext) {
  const r = Router();
  r.use(requireAuth);

  r.get('/status', async (req, res) => {
    res.json(await ctx.licensing.statusFor(req.user!.id, req.user!.installationHash, isStaff(req.user!.role)));
  });

  r.post('/activate', limiter(ctx, { name: 'licence-activate', windowMinutes: 15, limit: 10, perUser: true }), async (req, res) => {
    const body = parse(
      z
        .object({
          licenceKey: z.string().trim().min(10).max(64),
          deviceLabel: z.string().trim().min(1).max(80).optional(),
          platform: z.string().trim().max(40).optional(),
        })
        .strict(),
      req.body,
    );
    const ua = req.header('user-agent') ?? '';
    const label = body.deviceLabel ?? (/iPhone|iPad/.test(ua) ? 'iOS device' : /Android/.test(ua) ? 'Android device' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Browser');
    res.json(await ctx.licensing.activate(actorOf(req), req.user!.email, req.user!.emailVerified, body.licenceKey, req.user!.installationHash, { label, platform: body.platform ?? null }));
  });

  r.post('/activations/:id/deactivate', async (req, res) => {
    await ctx.licensing.deactivateActivation(actorOf(req), String(req.params.id), req.user!.id);
    res.json(await ctx.licensing.statusFor(req.user!.id, req.user!.installationHash, isStaff(req.user!.role)));
  });

  return r;
}
