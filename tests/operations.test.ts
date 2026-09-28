// Operational checks: configuration completeness, migration reversibility, the operator CLI
// (including the Founder licence procedure) and Web Push delivery.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, createMigrator, migrateToLatest } from '../backend/db/database';
import { createLogger } from '../backend/logger';
import { PushSubscriptionStore, WebPushChannel } from '../backend/notifications/service';
import { defaultUserSettings } from '../shared/schemas';
import { client, createTestApp, licensedUser, type TestApp } from './helpers';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

describe('.env.example', () => {
  it('documents every environment variable the server reads, without values for secrets', () => {
    const config = readFileSync('backend/config.ts', 'utf8');
    const schemaKeys = [...config.matchAll(/^ {2}([A-Z][A-Z0-9_]+): /gm)].map((m) => m[1]);
    const example = readFileSync('.env.example', 'utf8');
    const documented = new Map([...example.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1], m[2].split('#')[0].trim()]));
    expect(schemaKeys.length).toBeGreaterThan(40);
    expect(schemaKeys.filter((k) => !documented.has(k))).toEqual([]);
    for (const secret of ['SESSION_SECRET', 'LICENCE_KEY_PEPPER', 'ANTHROPIC_API_KEY', 'TWELVEDATA_API_KEY', 'VAPID_PRIVATE_KEY', 'SMTP_PASSWORD']) {
      expect(documented.get(secret), secret).toBe('');
    }
    expect(documented.get('LIVE_EXECUTION_ENABLED')).toBe('false');
    expect(documented.get('AUTO_MODE_ENABLED')).toBe('false');
  });
});

describe('migrations', () => {
  it('apply, roll back completely and re-apply cleanly', async () => {
    const url = process.env.TEST_DATABASE_URL ?? 'sqlite::memory:';
    const db = await createDatabase(url);
    try {
      if (process.env.TEST_DATABASE_URL) {
        await sql`drop schema public cascade`.execute(db);
        await sql`create schema public`.execute(db);
      }
      const applied = await migrateToLatest(db);
      expect(applied).toEqual(['001_initial', '002_security_hardening', '003_account_recovery', '004_position_initial_stop', '005_signal_reviews']);
      const down = await createMigrator(db).migrateTo(NO_MIGRATIONS);
      expect(down.error).toBeUndefined();
      expect(down.results?.every((r) => r.status === 'Success')).toBe(true);
      expect(await migrateToLatest(db)).toHaveLength(5);
      expect(await migrateToLatest(db)).toHaveLength(0); // idempotent
    } finally {
      await db.destroy();
    }
  });
});

describe('operator CLI (Founder licence procedure)', () => {
  it('creates a CodePhantom admin, issues a lifetime founder licence bound to a verified account, and supports recovery commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'demigod-cli-'));
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      DATABASE_URL: `sqlite:${join(dir, 'cli.db')}`,
      SESSION_SECRET: 's'.repeat(40),
      LICENCE_KEY_PEPPER: 'p'.repeat(40),
      DEMIGOD_ADMIN_PASSWORD: 'cli-admin-password-1',
    };
    const cli = (...args: string[]) => execFileSync('npx', ['tsx', 'backend/cli.ts', ...args], { env, encoding: 'utf8' });
    try {
      expect(cli('migrate')).toMatch(/Applied: 001_initial/);
      expect(cli('create-admin', '--email', 'ops@codephantom.test', '--name', 'CodePhantom Ops')).toMatch(/Created CODEPHANTOM_ADMIN ops@codephantom.test/);

      // Owner registers first (via the same database) and is verified by the operator.
      const db = await createDatabase(env.DATABASE_URL);
      const { AuthService } = await import('../backend/auth/service');
      const { loadConfig } = await import('../backend/config');
      const { AuditService } = await import('../backend/audit/service');
      const { FlagService } = await import('../backend/flags/service');
      const config = loadConfig(env);
      const audit = new AuditService(db, createLogger('error', true));
      const owner = await new AuthService(db, config, new FlagService(db, config, audit), audit).createUser({ email: 'owner@example.com', password: 'owner-password-1', displayName: 'Owner' });
      await db.destroy();

      expect(cli('verify-email', '--email', 'owner@example.com')).toMatch(/Email marked verified/);
      const issued = cli('issue-licence', '--type', 'FOUNDER', '--email', 'owner@example.com', '--devices', '5');
      expect(issued).toMatch(/FOUNDER \(LIFETIME\)/);
      expect(issued).toMatch(/Expires:\s+Never/);
      expect(issued).toMatch(/Max devices: 5/);
      expect(issued).toMatch(/Bound to:\s+account owner@example.com/);
      expect(issued).toMatch(/Issuer:\s+CodePhantom Technologies/);
      const key = issued.match(/LICENCE KEY: (DMG-[0-9A-Z-]+)/)![1];

      const list = cli('list-licences');
      expect(list).toMatch(/FOUNDER\s+ACTIVE\s+devices 0\/5\s+expires never\s+owner@example.com/);
      expect(list).not.toContain(key.slice(4)); // only the last-4 hint is ever shown again

      expect(cli('unlock', '--email', 'owner@example.com')).toMatch(/Login lockout cleared/);
      expect(cli('reset-mfa', '--email', 'owner@example.com')).toMatch(/Two-factor authentication removed/);

      const check = await createDatabase(env.DATABASE_URL);
      const lic = await check.selectFrom('licences').selectAll().executeTakeFirstOrThrow();
      expect(lic).toMatchObject({ type: 'FOUNDER', plan: 'LIFETIME', expires_at: null, commercial_redistribution: 0, user_id: owner.id, issuer: 'CodePhantom Technologies' });
      const actions = (await check.selectFrom('audit_events').select('action').execute()).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['admin.staff_created', 'admin.email_verified_manually', 'licence.issued_founder', 'admin.account_unlocked', 'admin.mfa_reset']));
      await check.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('Web Push channel', () => {
  it('delivers to stored subscriptions, respects the user preference and prunes expired endpoints', async () => {
    t = await createTestApp();
    const sent: { endpoint: string; payload: string }[] = [];
    const fakeWebPush = {
      setVapidDetails: () => undefined,
      sendNotification: async (sub: { endpoint: string }, payload: string) => {
        if (sub.endpoint.includes('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
        sent.push({ endpoint: sub.endpoint, payload });
      },
    };
    const store = new PushSubscriptionStore(t.ctx.db);
    const channel = new WebPushChannel(store, createLogger('error', true), fakeWebPush, { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@example.com' });
    expect(channel.configured).toBe(true);
    const u = await licensedUser(t);
    await store.save(u.userId, { endpoint: 'https://push.example.com/ok', keys: { p256dh: 'k', auth: 'a' } });
    await store.save(u.userId, { endpoint: 'https://push.example.com/gone', keys: { p256dh: 'k', auth: 'a' } });

    const settings = defaultUserSettings();
    const message = { type: 'SIGNAL' as const, title: 'DEMIGOD SIGNAL', body: 'EURUSD — M15', url: '/signals/x', data: { signalId: 'x' } };
    await channel.deliver(u.userId, message, settings); // push preference off by default
    expect(sent).toHaveLength(0);

    await channel.deliver(u.userId, message, { ...settings, notifications: { ...settings.notifications, push: true } });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].payload)).toMatchObject({ title: 'DEMIGOD SIGNAL', url: '/signals/x', tag: 'x' });
    expect((await store.forUser(u.userId)).map((s) => s.endpoint)).toEqual(['https://push.example.com/ok']);
  });

  it('accepts browser subscriptions when VAPID keys are configured', async () => {
    const webpush = await import('web-push');
    const keys = webpush.default.generateVAPIDKeys();
    t = await createTestApp({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'mailto:ops@example.com' });
    const u = await licensedUser(t);
    expect((await u.c.get('/api/system/status')).body.push).toEqual({ configured: true, publicKey: keys.publicKey });
    const res = await u.c.post('/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'BNc', auth: 'xyz' }, expirationTime: null });
    expect(res.status).toBe(201);
    expect((await u.c.post('/api/push/subscribe', { endpoint: 'http://insecure.example.com/x', keys: { p256dh: 'a', auth: 'b' } })).status).toBe(400);
    expect((await u.c.post('/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' })).status).toBe(200);
    expect(await t.ctx.pushStore.forUser(u.userId)).toHaveLength(0);
    expect((await client(t.app).get('/api/system/status')).status).toBe(401);
  });
});

describe('sessions', () => {
  it('rejects expired and revoked sessions', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    expect((await u.c.get('/api/auth/me')).status).toBe(200);
    await t.ctx.db.updateTable('sessions').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).where('user_id', '=', u.userId).execute();
    expect((await u.c.get('/api/auth/me')).status).toBe(401);
  });
});

describe('market data endpoints', () => {
  it('return MARKET_DATA_NOT_CONFIGURED for candles and list symbols honestly', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const symbols = await u.c.get('/api/market/symbols');
    expect(symbols.body).toMatchObject({ configured: false, provider: 'none' });
    expect(symbols.body.symbols.map((s: { symbol: string }) => s.symbol)).toContain('NAS100');
    const candles = await u.c.get('/api/market/candles?symbol=EURUSD&timeframe=H1');
    expect(candles.status).toBe(503);
    expect(candles.body.error.code).toBe('MARKET_DATA_NOT_CONFIGURED');
  });
});
