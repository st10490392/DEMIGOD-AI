import { Router, type Response } from 'express';
import { z } from 'zod';
import { permissionsFor, isStaff } from '../../auth/permissions';
import { toUserDTO } from '../../auth/service';
import type { AppContext } from '../../context';
import { INSTALLATION_HEADER, SESSION_COOKIE, actorOf, parse, requireAuth } from '../middleware';
import { limiter } from '../rate-limit';

const password = z.string().min(10, 'Password must be at least 10 characters.').max(200);

export function authRoutes(ctx: AppContext) {
  const r = Router();
  const authLimit = limiter(ctx.config, { windowMinutes: 15, limit: 20 });

  const setCookie = (res: Response, token: string, expiresAt: string) =>
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: ctx.config.cookieSecure,
      sameSite: 'strict',
      path: '/api',
      expires: new Date(expiresAt),
    });

  r.post('/register', authLimit, async (req, res) => {
    const body = parse(
      z.object({ email: z.email().max(200), password, displayName: z.string().trim().min(1).max(80) }).strict(),
      req.body,
    );
    const user = await ctx.auth.register(body, { userId: null, role: null, ip: req.ip ?? null });
    res.status(201).json({ user: toUserDTO(user) });
  });

  r.post('/login', authLimit, async (req, res) => {
    const body = parse(z.object({ email: z.string().max(200), password: z.string().max(200), tokenMode: z.enum(['cookie', 'bearer']).default('cookie') }).strict(), req.body);
    const { token, user, expiresAt } = await ctx.auth.login(body.email, body.password, {
      installationId: req.header(INSTALLATION_HEADER) ?? undefined,
      userAgent: req.header('user-agent') ?? undefined,
      ip: req.ip ?? null,
    });
    setCookie(res, token, expiresAt);
    // Bearer tokens are only returned to clients that explicitly ask (native wrappers); browsers use the HttpOnly cookie.
    res.json({ user: toUserDTO(user), permissions: permissionsFor(user.role), expiresAt, ...(body.tokenMode === 'bearer' ? { token } : {}) });
  });

  r.post('/logout', async (req, res) => {
    if (req.user) {
      await ctx.auth.logout(req.user.sessionId);
      await ctx.audit.record(actorOf(req), { action: 'auth.logout', targetType: 'session', targetId: req.user.sessionId });
    }
    res.clearCookie(SESSION_COOKIE, { path: '/api' });
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, async (req, res) => {
    const u = req.user!;
    const licence = await ctx.licensing.statusFor(u.id, u.installationHash, isStaff(u.role));
    res.json({ user: { id: u.id, email: u.email, displayName: u.displayName, role: u.role }, permissions: permissionsFor(u.role), licence });
  });

  r.post('/change-password', requireAuth, authLimit, async (req, res) => {
    const body = parse(z.object({ currentPassword: z.string().max(200), newPassword: password }).strict(), req.body);
    await ctx.auth.changePassword(req.user!, body.currentPassword, body.newPassword, req.ip ?? null);
    res.json({ ok: true });
  });

  return r;
}
