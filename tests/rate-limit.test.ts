import { createClient } from 'redis';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { client, createTestApp, type TestApp } from './helpers';

const apps: TestApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function app(env: Record<string, string>) {
  const t = await createTestApp({ RATE_LIMIT_ENABLED: 'true', ...env });
  apps.push(t);
  return t;
}

const badLogin = (t: TestApp) => client(t.app).post('/api/auth/login', { email: 'x@example.com', password: 'wrong-password-x' });

describe('rate limiting', () => {
  it('limits sign-in attempts per IP (in-memory store)', async () => {
    const t = await app({});
    for (let i = 0; i < 20; i++) expect((await badLogin(t)).status).toBe(401);
    const limited = await badLogin(t);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.headers['ratelimit-policy']).toBeDefined();
  });

  it('is disabled in the test environment unless explicitly enabled', async () => {
    const t = await createTestApp();
    apps.push(t);
    for (let i = 0; i < 25; i++) expect((await badLogin(t)).status).toBe(401);
  });
});

describe.skipIf(!process.env.TEST_REDIS_URL)('shared rate limiting via Redis', () => {
  it('shares counters across instances and reports Redis in the health check', async () => {
    const url = process.env.TEST_REDIS_URL!;
    const r = createClient({ url });
    await r.connect();
    await r.flushDb();
    await r.quit();

    const a = await app({ REDIS_URL: url });
    const b = await app({ REDIS_URL: url });
    for (let i = 0; i < 10; i++) expect((await badLogin(a)).status).toBe(401);
    for (let i = 0; i < 10; i++) expect((await badLogin(b)).status).toBe(401);
    expect((await badLogin(a)).status).toBe(429); // 21st attempt across both instances
    expect((await badLogin(b)).status).toBe(429);

    const health = await request(a.app).get('/api/health');
    expect(health.body).toMatchObject({ ok: true, redis: true });
  });
});
