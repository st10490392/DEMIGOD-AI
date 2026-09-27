import { afterEach, describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, currentStep, decryptSecret, encryptSecret, totpAt, verifyTotp } from '../backend/auth/mfa';
import { client, createTestApp, registerAndLogin, staffLogin, TEST_PASSWORD, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

// RFC 6238 appendix B secret ("12345678901234567890", SHA-1)
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 test vectors (6-digit truncation)', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
  });

  it('accepts ±1 step and rejects malformed or wrong codes', () => {
    const now = 1_700_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step + 2), now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', now)).toBeNull();
  });

  it('round-trips base32 and encrypts secrets with authenticated encryption', () => {
    const buf = Buffer.from('demigod-secret-bytes');
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
    const enc = encryptSecret('s'.repeat(40), RFC_SECRET);
    expect(enc).not.toContain(RFC_SECRET);
    expect(decryptSecret('s'.repeat(40), enc)).toBe(RFC_SECRET);
    expect(() => decryptSecret('x'.repeat(40), enc)).toThrow();
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret('s'.repeat(40), parts.join('.'))).toThrow();
  });
});

describe('per-account login lockout', () => {
  it('locks after repeated failures, even for the correct password, and can be unlocked', async () => {
    t = await createTestApp({ LOGIN_MAX_FAILURES: '3', LOGIN_LOCKOUT_MINUTES: '15' });
    const { email } = await registerAndLogin(t);
    const c = client(t.app);
    for (let i = 0; i < 3; i++) expect((await c.post('/api/auth/login', { email, password: 'wrong-password-x' })).body.error.code).toBe('INVALID_CREDENTIALS');
    const locked = await c.post('/api/auth/login', { email, password: TEST_PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    const actions = (await t.ctx.audit.list({ limit: 50 })).map((a) => a.action);
    expect(actions).toContain('auth.account_locked');
    await t.ctx.auth.unlock({ userId: null, role: 'TEST' }, email);
    expect((await c.post('/api/auth/login', { email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('resets the failure counter after a successful login', async () => {
    t = await createTestApp({ LOGIN_MAX_FAILURES: '3' });
    const { email } = await registerAndLogin(t);
    const c = client(t.app);
    await c.post('/api/auth/login', { email, password: 'wrong-password-x' });
    await c.post('/api/auth/login', { email, password: 'wrong-password-x' });
    expect((await c.post('/api/auth/login', { email, password: TEST_PASSWORD })).status).toBe(200);
    await c.post('/api/auth/login', { email, password: 'wrong-password-x' });
    expect((await c.post('/api/auth/login', { email, password: TEST_PASSWORD })).status).toBe(200);
  });
});

async function enrol(c: ReturnType<typeof client>) {
  const setup = await c.post('/api/auth/mfa/setup');
  expect(setup.status).toBe(200);
  expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
  const secret = setup.body.secret as string;
  const res = await c.post('/api/auth/mfa/enable', { code: totpAt(secret, currentStep()) });
  expect(res.status).toBe(200);
  return secret;
}

describe('two-factor authentication', () => {
  it('requires a TOTP code after the password, blocks replays and never stores the secret in plaintext', async () => {
    t = await createTestApp();
    const { c, email, userId } = await registerAndLogin(t);
    const secret = await enrol(c);
    const row = await t.ctx.db.selectFrom('users').select(['mfa_secret', 'mfa_enabled']).where('id', '=', userId).executeTakeFirstOrThrow();
    expect(row.mfa_enabled).toBe(1);
    expect(row.mfa_secret).not.toContain(secret);

    const fresh = client(t.app);
    const step1 = await fresh.post('/api/auth/login', { email, password: TEST_PASSWORD });
    expect(step1.body.mfaRequired).toBe(true);
    expect(step1.headers['set-cookie']).toBeUndefined(); // no session before the second factor
    expect((await fresh.get('/api/auth/me')).status).toBe(401);

    expect((await fresh.post('/api/auth/mfa/verify', { challengeToken: step1.body.challengeToken, code: '000000' })).body.error.code).toBe('MFA_INVALID');
    const code = totpAt(secret, currentStep() + 1);
    const ok = await fresh.post('/api/auth/mfa/verify', { challengeToken: step1.body.challengeToken, code });
    expect(ok.status).toBe(200);
    const me = await fresh.get('/api/auth/me');
    expect(me.body.mfa).toMatchObject({ enabled: true, verified: true });

    // Same code cannot be replayed on a new challenge
    const again = await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD });
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: again.body.challengeToken, code })).body.error.code).toBe('MFA_INVALID');
  });

  it('rejects forged or tampered challenge tokens', async () => {
    t = await createTestApp();
    const { c, email } = await registerAndLogin(t);
    await enrol(c);
    const step1 = await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD });
    const [payload, sig] = String(step1.body.challengeToken).split('.');
    const forged = `${Buffer.from(JSON.stringify({ u: 'someone-else', exp: Date.now() + 60_000, n: 'x' })).toString('base64url')}.${sig}`;
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: forged, code: '123456' })).body.error.code).toBe('UNAUTHENTICATED');
    expect((await client(t.app).post('/api/auth/mfa/verify', { challengeToken: `${payload}.${'0'.repeat(64)}`, code: '123456' })).body.error.code).toBe('UNAUTHENTICATED');
  });

  it('can be disabled with password + code, and reset by the operator (revoking sessions)', async () => {
    t = await createTestApp();
    const { c, email } = await registerAndLogin(t);
    const secret = await enrol(c);
    expect((await c.post('/api/auth/mfa/disable', { password: 'wrong-password-x', code: totpAt(secret, currentStep() + 1) })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await c.post('/api/auth/mfa/disable', { password: TEST_PASSWORD, code: totpAt(secret, currentStep() + 1) })).status).toBe(200);
    expect((await c.get('/api/auth/me')).body.mfa.enabled).toBe(false);

    await enrol(c);
    await t.ctx.auth.resetMfa({ userId: null, role: 'CLI' }, email);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    const login = await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD });
    expect(login.body.mfaRequired).toBe(false);
  });

  it('staff cannot use admin APIs without MFA when REQUIRE_STAFF_MFA is on', async () => {
    t = await createTestApp({ REQUIRE_STAFF_MFA: 'true' });
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const denied = await cp.c.get('/api/admin/overview');
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('MFA_REQUIRED');
    expect((await cp.c.get('/api/auth/me')).body.mfa.requiredForStaff).toBe(true);
    await enrol(cp.c); // enabling upgrades the current session
    expect((await cp.c.get('/api/admin/overview')).status).toBe(200);
  });

  it('defaults REQUIRE_STAFF_MFA to on in production', async () => {
    const { loadConfig } = await import('../backend/config');
    const secrets = { SESSION_SECRET: 'a'.repeat(40), LICENCE_KEY_PEPPER: 'b'.repeat(40) };
    expect(loadConfig({ NODE_ENV: 'production', ...secrets }).requireStaffMfa).toBe(true);
    expect(loadConfig({ NODE_ENV: 'development' }).requireStaffMfa).toBe(false);
    expect(loadConfig({ NODE_ENV: 'production', REQUIRE_STAFF_MFA: 'false', ...secrets }).requireStaffMfa).toBe(false);
  });
});

describe('audit log immutability', () => {
  it('rejects UPDATE and DELETE on audit_events at the database level', async () => {
    t = await createTestApp();
    await registerAndLogin(t);
    await expect(t.ctx.db.updateTable('audit_events').set({ action: 'tampered' }).execute()).rejects.toThrow(/append-only/);
    await expect(t.ctx.db.deleteFrom('audit_events').execute()).rejects.toThrow(/append-only/);
    expect((await t.ctx.audit.list({ limit: 10 })).length).toBeGreaterThan(0);
  });
});
