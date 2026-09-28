import { afterEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../backend/auth/mfa';
import { loadConfig } from '../backend/config';
import type { EmailMessage, EmailSender } from '../backend/email/service';
import { client, createTestApp, registerAndLogin, TEST_PASSWORD, type TestApp } from './helpers';

/** Captures outbound email in memory (test-only). */
class OutboxEmailSender implements EmailSender {
  readonly id = 'outbox';
  readonly configured = true;
  readonly sent: EmailMessage[] = [];
  async send(m: EmailMessage) {
    this.sent.push(m);
  }
  lastTokenFor(to: string, path: string): string {
    const m = [...this.sent].reverse().find((x) => x.to === to && x.text.includes(path));
    const match = m?.text.match(new RegExp(`${path}\\?token=([^\\s]+)`));
    if (!match) throw new Error(`no ${path} email for ${to}`);
    return decodeURIComponent(match[1]);
  }
}

let t: TestApp;
afterEach(async () => t?.close());

async function withEmail(env: Record<string, string> = {}) {
  const outbox = new OutboxEmailSender();
  t = await createTestApp({ EMAIL_PROVIDER: 'log', PUBLIC_APP_URL: 'https://app.demigod.test', ...env }, { emailSender: outbox });
  return outbox;
}

describe('configuration', () => {
  it('refuses the log email provider in production and verification without a provider', () => {
    const secrets = { SESSION_SECRET: 'a'.repeat(40), LICENCE_KEY_PEPPER: 'b'.repeat(40) };
    expect(() => loadConfig({ NODE_ENV: 'production', EMAIL_PROVIDER: 'log', ...secrets })).toThrow(/not allowed in production/);
    expect(() => loadConfig({ REQUIRE_EMAIL_VERIFICATION: 'true' })).toThrow(/needs an EMAIL_PROVIDER/);
    expect(() => loadConfig({ EMAIL_PROVIDER: 'smtp' })).toThrow(/SMTP_HOST/);
  });
});

describe('without an email provider', () => {
  it('reports EMAIL_NOT_CONFIGURED for password reset and still allows registration', async () => {
    t = await createTestApp();
    const { c } = await registerAndLogin(t);
    const res = await client(t.app).post('/api/auth/password/forgot', { email: 'someone@example.com' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('EMAIL_NOT_CONFIGURED');
    const me = await c.get('/api/auth/me');
    expect(me.body.email).toMatchObject({ verified: false, verificationAvailable: false });
  });
});

describe('email verification', () => {
  it('sends a single-use verification link on registration', async () => {
    const outbox = await withEmail();
    const { c, email } = await registerAndLogin(t);
    expect(outbox.sent[0].subject).toMatch(/Verify your DEMIGOD AI email/);
    expect(outbox.sent[0].text).toContain('https://app.demigod.test/verify-email?token=');
    const token = outbox.lastTokenFor(email, '/verify-email');
    expect((await client(t.app).post('/api/auth/email/verify', { token })).status).toBe(200);
    expect((await c.get('/api/auth/me')).body.email.verified).toBe(true);
    expect((await client(t.app).post('/api/auth/email/verify', { token })).body.error.code).toBe('TOKEN_INVALID');
    expect((await c.post('/api/auth/email/resend')).body.error.code).toBe('CONFLICT');
  });

  it('stores verification tokens hashed and only honours the newest one', async () => {
    const outbox = await withEmail();
    const { c, email, userId } = await registerAndLogin(t);
    const first = outbox.lastTokenFor(email, '/verify-email');
    await c.post('/api/auth/email/resend');
    const second = outbox.lastTokenFor(email, '/verify-email');
    const rows = await t.ctx.db.selectFrom('auth_tokens').selectAll().where('user_id', '=', userId).execute();
    expect(JSON.stringify(rows)).not.toContain(first);
    expect((await client(t.app).post('/api/auth/email/verify', { token: first })).body.error.code).toBe('TOKEN_INVALID');
    expect((await client(t.app).post('/api/auth/email/verify', { token: second })).status).toBe(200);
  });
});

describe('password reset', () => {
  it('does not reveal whether an account exists', async () => {
    const outbox = await withEmail();
    const res = await client(t.app).post('/api/auth/password/forgot', { email: 'nobody@example.com' });
    expect(res.status).toBe(200);
    expect(outbox.sent).toHaveLength(0);
  });

  it('resets the password once, revokes sessions and clears lockout', async () => {
    const outbox = await withEmail({ LOGIN_MAX_FAILURES: '2' });
    const { c, email } = await registerAndLogin(t);
    const other = client(t.app);
    await other.post('/api/auth/login', { email, password: 'wrong-password-x' });
    await other.post('/api/auth/login', { email, password: 'wrong-password-x' });
    expect((await other.post('/api/auth/login', { email, password: TEST_PASSWORD })).body.error.code).toBe('ACCOUNT_LOCKED');

    expect((await client(t.app).post('/api/auth/password/forgot', { email })).status).toBe(200);
    const token = outbox.lastTokenFor(email, '/reset-password');
    expect((await client(t.app).post('/api/auth/password/reset', { token, newPassword: 'short' })).body.error.code).toBe('VALIDATION_FAILED');
    expect((await client(t.app).post('/api/auth/password/reset', { token, newPassword: 'brand-new-password-1' })).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401); // existing session revoked
    expect((await client(t.app).post('/api/auth/password/reset', { token, newPassword: 'another-password-22' })).body.error.code).toBe('TOKEN_INVALID');
    expect((await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD })).status).toBe(401);
    expect((await client(t.app).post('/api/auth/login', { email, password: 'brand-new-password-1' })).status).toBe(200);
    const actions = (await t.ctx.audit.list({ limit: 50 })).map((a) => a.action);
    expect(actions).toContain('auth.password_reset_requested');
    expect(actions).toContain('auth.password_reset');
  });

  it('rejects expired reset tokens', async () => {
    const outbox = await withEmail();
    const { email } = await registerAndLogin(t);
    await client(t.app).post('/api/auth/password/forgot', { email });
    const token = outbox.lastTokenFor(email, '/reset-password');
    await t.ctx.db.updateTable('auth_tokens').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    expect((await client(t.app).post('/api/auth/password/reset', { token, newPassword: 'brand-new-password-1' })).body.error.code).toBe('TOKEN_INVALID');
  });
});

describe('two-factor recovery codes', () => {
  it('issues 10 single-use codes that can replace a TOTP code, and regenerating invalidates old codes', async () => {
    t = await createTestApp();
    const { c, email, userId } = await registerAndLogin(t);
    const setup = await c.post('/api/auth/mfa/setup');
    const secret = setup.body.secret as string;
    const enabled = await c.post('/api/auth/mfa/enable', { code: totpAt(secret, currentStep()) });
    const codes = enabled.body.recoveryCodes as string[];
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    const stored = await t.ctx.db.selectFrom('mfa_recovery_codes').selectAll().where('user_id', '=', userId).execute();
    expect(JSON.stringify(stored)).not.toContain(codes[0].replace('-', ''));

    const login = async () => (await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD })).body.challengeToken as string;
    const fresh = client(t.app);
    const ok = await fresh.post('/api/auth/mfa/verify', { challengeToken: await login(), code: codes[0].toLowerCase() });
    expect(ok.status).toBe(200);
    expect((await fresh.get('/api/auth/me')).body.mfa).toMatchObject({ verified: true, recoveryCodesRemaining: 9 });
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: await login(), code: codes[0] })).body.error.code).toBe('MFA_INVALID');

    const regen = await c.post('/api/auth/mfa/recovery-codes', { code: totpAt(secret, currentStep() + 1) });
    expect(regen.body.recoveryCodes).toHaveLength(10);
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: await login(), code: codes[1] })).body.error.code).toBe('MFA_INVALID');
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: await login(), code: regen.body.recoveryCodes[0] })).status).toBe(200);
  });
});

describe('licence binding requires email ownership', () => {
  it('blocks an unverified account that registered the licensee email first (squatting)', async () => {
    const outbox = await withEmail();
    const { c, email } = await registerAndLogin(t, 'owner@example.com');
    const { key, licence } = await t.ctx.licensing.issue({ userId: null, role: 'TEST' }, { type: 'FOUNDER', issuedToEmail: email });
    expect(licence.userId).toBeNull(); // unverified accounts are never auto-bound
    const res = await c.post('/api/licence/activate', { licenceKey: key });
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    await client(t.app).post('/api/auth/email/verify', { token: outbox.lastTokenFor(email, '/verify-email') });
    const ok = await c.post('/api/licence/activate', { licenceKey: key });
    expect(ok.body.state).toBe('ACTIVE');
  });

  it('binds directly to an existing verified account when issued by email', async () => {
    const outbox = await withEmail();
    const { email, userId } = await registerAndLogin(t, 'verified@example.com');
    await client(t.app).post('/api/auth/email/verify', { token: outbox.lastTokenFor(email, '/verify-email') });
    const { licence } = await t.ctx.licensing.issue({ userId: null, role: 'TEST' }, { type: 'STANDARD', issuedToEmail: email });
    expect(licence.userId).toBe(userId);
  });

  it('REQUIRE_EMAIL_VERIFICATION applies to every activation', async () => {
    await withEmail({ REQUIRE_EMAIL_VERIFICATION: 'true' });
    const { c, userId } = await registerAndLogin(t);
    const { key } = await t.ctx.licensing.issue({ userId: null, role: 'TEST' }, { type: 'STANDARD', assignToUserId: userId });
    expect((await c.post('/api/licence/activate', { licenceKey: key })).body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('operators can verify an email manually after an out-of-band identity check', async () => {
    t = await createTestApp();
    const { userId } = await registerAndLogin(t);
    const { staffLogin } = await import('./helpers');
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const res = await cp.c.post(`/api/admin/users/${userId}/verify-email`);
    expect(res.status).toBe(200);
    expect(res.body.emailVerified).toBe(true);
    const admin = await staffLogin(t, 'ADMIN');
    expect((await admin.c.post(`/api/admin/users/${userId}/verify-email`)).status).toBe(403);
  });
});

describe('email notification channel', () => {
  it('emails only opted-in users with a verified address', async () => {
    const outbox = await withEmail();
    const { c, email, userId } = await registerAndLogin(t);
    const notify = () => t.ctx.notifications.notify(userId, { type: 'SYSTEM', title: 'DEMIGOD TEST', body: 'hello', url: '/notifications' });
    await c.put('/api/settings', { notifications: { email: true } });
    await notify();
    expect(outbox.sent.filter((m) => m.subject === 'DEMIGOD TEST')).toHaveLength(0); // not verified yet
    await client(t.app).post('/api/auth/email/verify', { token: outbox.lastTokenFor(email, '/verify-email') });
    await notify();
    const sent = outbox.sent.filter((m) => m.subject === 'DEMIGOD TEST');
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('https://app.demigod.test/notifications');
    await c.put('/api/settings', { notifications: { email: false } });
    await notify();
    expect(outbox.sent.filter((m) => m.subject === 'DEMIGOD TEST')).toHaveLength(1);
  });
});
