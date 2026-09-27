import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { client, createTestApp, registerAndLogin, staffLogin, TEST_PASSWORD, type TestApp } from './helpers';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => t.close());

describe('authentication', () => {
  it('registers, logs in with an HttpOnly cookie, reads /me and logs out', async () => {
    const { c, email } = await registerAndLogin(t);
    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.role).toBe('USER');
    expect(me.body.licence.state).toBe('NO_LICENCE');

    const login = await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD });
    const cookie = String(login.headers['set-cookie']);
    expect(cookie).toMatch(/dg_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(login.body.token).toBeUndefined(); // browsers never receive the raw token in JSON

    expect((await c.post('/api/auth/logout')).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('stores passwords hashed, never in plaintext', async () => {
    const { email } = await registerAndLogin(t);
    const row = await t.ctx.db.selectFrom('users').select('password_hash').where('email', '=', email).executeTakeFirstOrThrow();
    expect(row.password_hash).toMatch(/^scrypt\$/);
    expect(row.password_hash).not.toContain(TEST_PASSWORD);
  });

  it('rejects bad credentials with a generic error and audits the failure', async () => {
    const { email } = await registerAndLogin(t);
    const res = await client(t.app).post('/api/auth/login', { email, password: 'wrong-password-123' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    const unknown = await client(t.app).post('/api/auth/login', { email: 'nobody@example.com', password: 'wrong-password-123' });
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
    const audit = await t.ctx.db.selectFrom('audit_events').select('action').where('action', '=', 'auth.login_failed').execute();
    expect(audit.length).toBe(2);
  });

  it('rejects duplicate emails, weak passwords and unknown fields', async () => {
    const { email } = await registerAndLogin(t);
    const c = client(t.app);
    expect((await c.post('/api/auth/register', { email, password: TEST_PASSWORD, displayName: 'x' })).body.error.code).toBe('CONFLICT');
    expect((await c.post('/api/auth/register', { email: 'a@b.co', password: 'short', displayName: 'x' })).body.error.code).toBe('VALIDATION_FAILED');
    // role escalation attempt through registration is rejected by the strict schema
    expect((await c.post('/api/auth/register', { email: 'c@d.co', password: TEST_PASSWORD, displayName: 'x', role: 'CODEPHANTOM_ADMIN' })).status).toBe(400);
  });

  it('protects routes and enforces the CSRF header for cookie sessions', async () => {
    expect((await request(t.app).get('/api/signals')).status).toBe(401);
    const { c } = await registerAndLogin(t);
    const noHeader = await c.agent.put('/api/settings').send({ autoScan: true });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF_REJECTED');
    expect((await c.put('/api/settings', { autoScan: true })).status).toBe(200);
  });

  it('supports bearer tokens for native clients and revokes sessions on disable', async () => {
    const { email, userId } = await registerAndLogin(t);
    const login = await client(t.app).post('/api/auth/login', { email, password: TEST_PASSWORD, tokenMode: 'bearer' });
    const token = login.body.token as string;
    expect(token).toBeTruthy();
    expect((await request(t.app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    const admin = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    expect((await admin.c.patch(`/api/admin/users/${userId}`, { disabled: true })).status).toBe(200);
    expect((await request(t.app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });

  it('honours REGISTRATION_ENABLED=false', async () => {
    const t2 = await createTestApp({ REGISTRATION_ENABLED: 'false' });
    const res = await client(t2.app).post('/api/auth/register', { email: 'x@y.co', password: TEST_PASSWORD, displayName: 'x' });
    expect(res.body.error.code).toBe('REGISTRATION_DISABLED');
    await t2.close();
  });

  it('changes password and revokes other sessions', async () => {
    const { c, email } = await registerAndLogin(t);
    const other = client(t.app);
    await other.post('/api/auth/login', { email, password: TEST_PASSWORD });
    expect((await c.post('/api/auth/change-password', { currentPassword: TEST_PASSWORD, newPassword: 'another-strong-pass' })).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });
});
