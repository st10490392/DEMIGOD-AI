import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { permissionsFor, isStaff } from '../../auth/permissions';
import { toUserDTO } from '../../auth/service';
import type { AppContext } from '../../context';
import { INSTALLATION_HEADER, SESSION_COOKIE, actorOf, parse, requireAuth } from '../middleware';
import { limiter } from '../rate-limit';

const password = z.string().min(10, 'Password must be at least 10 characters.').max(200);

export function authRoutes(ctx: AppContext) {
  const r = Router();
  const authLimit = limiter(ctx, { name: 'auth', windowMinutes: 15, limit: 20 });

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
    await ctx.accounts.sendVerificationAfterRegister(user.id);
    res.status(201).json({ user: toUserDTO(user) });
  });

  const meta = (req: Request) => ({
    installationId: req.header(INSTALLATION_HEADER) ?? undefined,
    userAgent: req.header('user-agent') ?? undefined,
    ip: req.ip ?? null,
  });

  r.post('/login', authLimit, async (req, res) => {
    const body = parse(z.object({ email: z.string().max(200), password: z.string().max(200), tokenMode: z.enum(['cookie', 'bearer']).default('cookie') }).strict(), req.body);
    const result = await ctx.auth.login(body.email, body.password, meta(req));
    if (result.mfaRequired) {
      // Password accepted; no session exists until the TOTP code is verified.
      return res.json({ mfaRequired: true, challengeToken: result.challengeToken });
    }
    setCookie(res, result.token, result.expiresAt);
    // Bearer tokens are only returned to clients that explicitly ask (native wrappers); browsers use the HttpOnly cookie.
    res.json({ mfaRequired: false, user: toUserDTO(result.user), permissions: permissionsFor(result.user.role), expiresAt: result.expiresAt, ...(body.tokenMode === 'bearer' ? { token: result.token } : {}) });
  });

  r.post('/mfa/verify', authLimit, async (req, res) => {
    const body = parse(z.object({ challengeToken: z.string().min(10).max(500), code: z.string().trim().regex(/^(\d{6}|[A-Za-z0-9]{5}-?[A-Za-z0-9]{5})$/, 'Enter the 6-digit code or a recovery code.'), tokenMode: z.enum(['cookie', 'bearer']).default('cookie') }).strict(), req.body);
    const { token, expiresAt, user } = await ctx.auth.completeMfaLogin(body.challengeToken, body.code, meta(req));
    setCookie(res, token, expiresAt);
    res.json({ mfaRequired: false, user: toUserDTO(user), permissions: permissionsFor(user.role), expiresAt, ...(body.tokenMode === 'bearer' ? { token } : {}) });
  });

  r.post('/mfa/setup', requireAuth, authLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await ctx.auth.beginMfaSetup(req.user!));
  });

  r.post('/mfa/enable', requireAuth, authLimit, async (req, res) => {
    const body = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }).strict(), req.body);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...(await ctx.auth.enableMfa(req.user!, body.code, req.ip ?? null)) });
  });

  r.post('/mfa/recovery-codes', requireAuth, authLimit, async (req, res) => {
    const body = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }).strict(), req.body);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await ctx.auth.regenerateRecoveryCodes(req.user!, body.code, req.ip ?? null));
  });

  // ---------------------------------------------------------------- account recovery
  r.post('/password/forgot', authLimit, async (req, res) => {
    const body = parse(z.object({ email: z.string().trim().max(200) }).strict(), req.body);
    await ctx.accounts.requestPasswordReset(body.email, req.ip ?? null);
    // Same response whether or not the account exists (no enumeration).
    res.json({ ok: true, message: 'If an account exists for that email, a reset link has been sent.' });
  });

  r.post('/password/reset', authLimit, async (req, res) => {
    const body = parse(z.object({ token: z.string().min(20).max(200), newPassword: password }).strict(), req.body);
    await ctx.accounts.resetPassword(body.token, body.newPassword, req.ip ?? null);
    res.clearCookie(SESSION_COOKIE, { path: '/api' });
    res.json({ ok: true });
  });

  r.post('/email/verify', authLimit, async (req, res) => {
    const body = parse(z.object({ token: z.string().min(20).max(200) }).strict(), req.body);
    await ctx.accounts.verifyEmail(body.token, req.ip ?? null);
    res.json({ ok: true });
  });

  r.post('/email/resend', requireAuth, authLimit, async (req, res) => {
    await ctx.accounts.sendVerification(req.user!.id);
    res.json({ ok: true });
  });

  r.post('/mfa/disable', requireAuth, authLimit, async (req, res) => {
    const body = parse(z.object({ password: z.string().max(200), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }).strict(), req.body);
    await ctx.auth.disableMfa(req.user!, body.password, body.code, req.ip ?? null);
    res.json({ ok: true });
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
    res.json({
      user: { id: u.id, email: u.email, displayName: u.displayName, role: u.role },
      permissions: permissionsFor(u.role),
      licence,
      mfa: {
        enabled: u.mfaEnabled,
        verified: u.mfaVerified,
        requiredForStaff: isStaff(u.role) && ctx.config.requireStaffMfa,
        recoveryCodesRemaining: u.mfaEnabled ? await ctx.auth.recoveryCodesRemaining(u.id) : 0,
      },
      email: { verified: u.emailVerified, verificationAvailable: ctx.accounts.emailConfigured, verificationRequired: ctx.config.REQUIRE_EMAIL_VERIFICATION },
    });
  });

  r.post('/change-password', requireAuth, authLimit, async (req, res) => {
    const body = parse(z.object({ currentPassword: z.string().max(200), newPassword: password }).strict(), req.body);
    await ctx.auth.changePassword(req.user!, body.currentPassword, body.newPassword, req.ip ?? null);
    res.json({ ok: true });
  });

  return r;
}
