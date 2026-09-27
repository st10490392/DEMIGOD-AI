import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, registerAndLogin, staffLogin, type TestApp } from './helpers';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => t.close());

describe('admin authorisation (server-side)', () => {
  it('normal users cannot reach any admin endpoint', async () => {
    const { c } = await registerAndLogin(t);
    for (const [method, url] of [
      ['get', '/api/admin/overview'],
      ['get', '/api/admin/users'],
      ['get', '/api/admin/licences'],
      ['get', '/api/admin/audit'],
      ['get', '/api/admin/flags'],
    ] as const) {
      const res = await c[method](url);
      expect(res.status, url).toBe(403);
    }
    expect((await c.post('/api/admin/licences', { type: 'STANDARD' })).status).toBe(403);
    expect((await c.post('/api/admin/execution/kill-switch', { halted: false, reason: 'nope' })).status).toBe(403);
  });

  it('ADMIN can read and issue standard licences but not change flags, roles or the kill switch', async () => {
    const admin = await staffLogin(t, 'ADMIN');
    const user = await registerAndLogin(t);
    expect((await admin.c.get('/api/admin/overview')).status).toBe(200);
    expect((await admin.c.get('/api/admin/users')).body.items.length).toBeGreaterThan(0);
    expect((await admin.c.put('/api/admin/flags/DEMI_ENABLED', { enabled: false })).status).toBe(403);
    expect((await admin.c.post('/api/admin/execution/kill-switch', { halted: true, reason: 'test' })).status).toBe(403);
    expect((await admin.c.patch(`/api/admin/users/${user.userId}`, { role: 'ADMIN' })).status).toBe(403);
  });

  it('CODEPHANTOM_ADMIN can promote users, and nobody can change their own role', async () => {
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const user = await registerAndLogin(t);
    const res = await cp.c.patch(`/api/admin/users/${user.userId}`, { role: 'ADMIN' });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('ADMIN');
    expect((await cp.c.patch(`/api/admin/users/${cp.userId}`, { role: 'USER' })).status).toBe(403);
    const audit = await t.ctx.db.selectFrom('audit_events').selectAll().where('action', '=', 'admin.user_role_changed').execute();
    expect(audit).toHaveLength(1);
  });

  it('overview reports system, scanner, strategy and licence health', async () => {
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const res = await cp.c.get('/api/admin/overview');
    expect(res.body.status.strategy.placeholder).toBe(true);
    expect(res.body.status.marketData.configured).toBe(false);
    expect(res.body.status.ai.configured).toBe(false);
    expect(res.body.status.execution.liveEnabled).toBe(false);
    expect(res.body.status.execution.autoEnabled).toBe(false);
    expect(res.body.counts.users).toBeGreaterThan(0);
    // No secrets in status output
    expect(JSON.stringify(res.body)).not.toMatch(/test-secret|test-pepper|password/i);
  });

  it('strategy selection is audited', async () => {
    const cp = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    expect((await cp.c.post('/api/admin/strategies/active', { strategyId: 'does-not-exist' })).status).toBe(404);
    expect((await cp.c.post('/api/admin/strategies/active', { strategyId: 'demigod-placeholder' })).status).toBe(200);
    const audit = await cp.c.get('/api/admin/audit?action=strategy.version_changed');
    expect(audit.body.items).toHaveLength(1);
  });
});
