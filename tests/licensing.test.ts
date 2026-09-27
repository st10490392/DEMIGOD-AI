import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateLicenceKey, normaliseLicenceKey } from '../backend/licensing/keys';
import { client, createTestApp, licensedUser, registerAndLogin, staffLogin, TEST_PASSWORD, type TestApp } from './helpers';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => t.close());

const SYSTEM = { userId: null, role: 'TEST' };

describe('licence keys', () => {
  it('generates well-formed keys and normalises user input', () => {
    const key = generateLicenceKey();
    expect(key).toMatch(/^DMG(-[0-9A-HJKMNP-TV-Z]{5}){4}$/);
    const n = normaliseLicenceKey(key)!;
    expect(normaliseLicenceKey(key.toLowerCase().replace(/-/g, ' '))).toBe(n);
    expect(normaliseLicenceKey('DMG-12345')).toBeNull();
  });

  it('never stores the plaintext key', async () => {
    const { key, licence } = await t.ctx.licensing.issue(SYSTEM, { type: 'STANDARD' });
    const row = await t.ctx.db.selectFrom('licences').selectAll().where('id', '=', licence.id).executeTakeFirstOrThrow();
    const normalised = normaliseLicenceKey(key)!;
    expect(JSON.stringify(row)).not.toContain(normalised);
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.key_hint).toBe(normalised.slice(-4));
  });
});

describe('licence activation & entitlement enforcement', () => {
  it('blocks protected features without a licence (LICENCE_REQUIRED, not NO TRADE)', async () => {
    const { c } = await registerAndLogin(t);
    const res = await c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('LICENCE_REQUIRED');
  });

  it('activates a device, then enforces the device limit', async () => {
    const u = await licensedUser(t, { maxDevices: 1 });
    const status = await u.c.get('/api/licence/status');
    expect(status.body.state).toBe('ACTIVE');
    expect(status.body.activations).toHaveLength(1);
    expect(status.body.activations[0].current).toBe(true);

    // Same account, second installation → limit reached
    const second = client(t.app);
    await second.post('/api/auth/login', { email: u.email, password: TEST_PASSWORD });
    const denied = await second.post('/api/licence/activate', { licenceKey: u.key });
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe('DEVICE_LIMIT_REACHED');
    // The unactivated installation cannot use features even though the account is licensed
    expect((await second.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' })).body.error.code).toBe('DEVICE_NOT_ACTIVATED');

    // Re-activating the same installation is idempotent
    expect((await u.c.post('/api/licence/activate', { licenceKey: u.key })).status).toBe(200);

    // User frees the slot → second device can activate
    const actId = status.body.activations[0].id;
    expect((await u.c.post(`/api/licence/activations/${actId}/deactivate`)).status).toBe(200);
    expect((await second.post('/api/licence/activate', { licenceKey: u.key })).status).toBe(200);
  });

  it('requires an installation identifier; public IP is not identity', async () => {
    const { c, userId } = await registerAndLogin(t);
    const { key } = await t.ctx.licensing.issue(SYSTEM, { type: 'STANDARD', assignToUserId: userId });
    const res = await c.agent.post('/api/licence/activate').set('X-DEMIGOD-Client', 'web').send({ licenceKey: key });
    expect(res.body.error.code).toBe('INSTALLATION_REQUIRED');
    const bad = await c.agent.post('/api/licence/activate').set({ 'X-DEMIGOD-Client': 'web', 'X-DEMIGOD-Installation': 'not-a-uuid' }).send({ licenceKey: key });
    expect(bad.body.error.code).toBe('INSTALLATION_REQUIRED');
  });

  it('binds an unassigned licence to the first account and rejects others', async () => {
    const { key } = await t.ctx.licensing.issue(SYSTEM, { type: 'STANDARD' });
    const a = await registerAndLogin(t);
    expect((await a.c.post('/api/licence/activate', { licenceKey: key })).status).toBe(200);
    const b = await registerAndLogin(t);
    const res = await b.c.post('/api/licence/activate', { licenceKey: key });
    expect(res.body.error.code).toBe('LICENCE_ASSIGNED_TO_OTHER');
  });

  it('honours issued-to-email restrictions', async () => {
    const { key } = await t.ctx.licensing.issue(SYSTEM, { type: 'STANDARD', issuedToEmail: 'owner@example.com' });
    const other = await registerAndLogin(t);
    expect((await other.c.post('/api/licence/activate', { licenceKey: key })).body.error.code).toBe('LICENCE_ASSIGNED_TO_OTHER');
    const owner = await registerAndLogin(t, 'owner@example.com');
    expect((await owner.c.post('/api/licence/activate', { licenceKey: key })).status).toBe(200);
  });

  it('rejects unknown and malformed keys', async () => {
    const { c } = await registerAndLogin(t);
    expect((await c.post('/api/licence/activate', { licenceKey: generateLicenceKey() })).body.error.code).toBe('LICENCE_INVALID');
    expect((await c.post('/api/licence/activate', { licenceKey: 'DMG-XXXX-not-valid' })).body.error.code).toBe('LICENCE_INVALID');
  });

  it('revocation, suspension and expiry cut off access immediately', async () => {
    const u = await licensedUser(t);
    const scan = () => u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    const lic = (await u.c.get('/api/licence/status')).body.licence;
    await t.ctx.licensing.setStatus(SYSTEM, lic.id, 'SUSPENDED', 'payment review');
    expect((await scan()).body.error.code).toBe('LICENCE_SUSPENDED');
    await t.ctx.licensing.setStatus(SYSTEM, lic.id, 'ACTIVE', 'resolved');
    await t.ctx.db.updateTable('licences').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where('id', '=', lic.id).execute();
    expect((await scan()).body.error.code).toBe('LICENCE_EXPIRED');
    await t.ctx.db.updateTable('licences').set({ expires_at: null }).where('id', '=', lic.id).execute();
    await t.ctx.licensing.setStatus(SYSTEM, lic.id, 'REVOKED', 'chargeback');
    expect((await scan()).body.error.code).toBe('LICENCE_REVOKED');
    await expect(t.ctx.licensing.setStatus(SYSTEM, lic.id, 'ACTIVE', 'undo')).rejects.toThrow(/cannot be reinstated/);
  });

  it('enforces per-licence entitlements', async () => {
    const u = await registerAndLogin(t);
    const { key } = await t.ctx.licensing.issue(SYSTEM, { type: 'TRIAL', entitlements: ['scanner'], assignToUserId: u.userId });
    await u.c.post('/api/licence/activate', { licenceKey: key });
    const res = await u.c.post('/api/demi/messages', { content: 'hi' });
    expect(res.body.error.code).toBe('ENTITLEMENT_MISSING');
  });
});

describe('founder lifetime licence', () => {
  it('is lifetime, never expires, carries no redistribution rights, and is issued by CodePhantom', async () => {
    const admin = await staffLogin(t, 'CODEPHANTOM_ADMIN');
    const res = await admin.c.post('/api/admin/licences', { type: 'FOUNDER', issuedToEmail: 'founder@example.com', maxDevices: 4, notes: 'DEMIGOD FOUNDER LICENCE' });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const l = res.body.licence;
    expect(l.type).toBe('FOUNDER');
    expect(l.plan).toBe('LIFETIME');
    expect(l.expiresAt).toBeNull();
    expect(l.commercialRedistribution).toBe(false);
    expect(l.maxDevices).toBe(4);
    expect(l.issuer).toBe('CodePhantom Technologies');

    const founder = await registerAndLogin(t, 'founder@example.com');
    const act = await founder.c.post('/api/licence/activate', { licenceKey: res.body.key });
    expect(act.body.state).toBe('ACTIVE');
    // cannot be given an expiry
    await expect(t.ctx.licensing.update(SYSTEM, l.id, { expiresAt: new Date(Date.now() + 1e9).toISOString() })).rejects.toThrow(/Lifetime/);
    const audit = await t.ctx.db.selectFrom('audit_events').select('action').where('action', '=', 'licence.issued_founder').execute();
    expect(audit).toHaveLength(1);
  });

  it('cannot be issued by a regular ADMIN', async () => {
    const admin = await staffLogin(t, 'ADMIN');
    const res = await admin.c.post('/api/admin/licences', { type: 'FOUNDER', issuedToEmail: 'x@example.com' });
    expect(res.status).toBe(403);
    const ok = await admin.c.post('/api/admin/licences', { type: 'STANDARD', durationDays: 30 });
    expect(ok.status).toBe(201);
  });

  it('admin can reset activations for a licence', async () => {
    const u = await licensedUser(t, { maxDevices: 1 });
    const lic = (await u.c.get('/api/licence/status')).body.licence;
    const admin = await staffLogin(t, 'ADMIN');
    const res = await admin.c.post(`/api/admin/licences/${lic.id}/reset-activations`, { reason: 'user replaced phone' });
    expect(res.status).toBe(200);
    expect(res.body.licence.activeDevices).toBe(0);
    const again = client(t.app, randomUUID());
    await again.post('/api/auth/login', { email: u.email, password: TEST_PASSWORD });
    expect((await again.post('/api/licence/activate', { licenceKey: u.key })).status).toBe(200);
  });
});
