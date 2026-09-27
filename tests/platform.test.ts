import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../backend/config';
import { TwelveDataProvider } from '../backend/market-data/providers';
import { failureKindFor } from '../shared/errors';
import { createTestApp, registerAndLogin, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

describe('configuration safety', () => {
  it('defaults live execution and auto mode to OFF', () => {
    const c = loadConfig({ NODE_ENV: 'development' });
    expect(c.flagCeilings.LIVE_EXECUTION_ENABLED).toBe(false);
    expect(c.flagCeilings.AUTO_MODE_ENABLED).toBe(false);
    expect(c.EXECUTION_HALTED).toBe(false);
  });

  it('refuses to start in production without strong secrets', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: 'short', LICENCE_KEY_PEPPER: 'x'.repeat(40) })).toThrow(/at least 32/);
  });
});

describe('HTTP hardening', () => {
  it('sets security headers and no-store on API responses', async () => {
    t = await createTestApp();
    const res = await request(t.app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects disallowed CORS origins', async () => {
    t = await createTestApp({ CORS_ORIGINS: 'https://app.demigod.example' });
    const ok = await request(t.app).get('/api/health').set('Origin', 'https://app.demigod.example');
    expect(ok.headers['access-control-allow-origin']).toBe('https://app.demigod.example');
    const bad = await request(t.app).get('/api/health').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns safe error bodies for malformed JSON and unknown routes', async () => {
    t = await createTestApp();
    const { c } = await registerAndLogin(t);
    const bad = await c.agent.post('/api/settings').set({ 'X-DEMIGOD-Client': 'web', 'Content-Type': 'application/json' }).send('{bad');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    const nf = await c.get('/api/does-not-exist');
    expect(nf.status).toBe(404);
    expect(JSON.stringify(nf.body)).not.toMatch(/stack|at /);
  });

  it('public status exposes no secrets', async () => {
    t = await createTestApp();
    const res = await request(t.app).get('/api/system/public');
    expect(res.body.producer).toBe('CodePhantom Technologies');
    expect(JSON.stringify(res.body)).not.toMatch(/secret|pepper|key/i);
  });
});

describe('failure-state mapping', () => {
  it('keeps NO TRADE distinct from every failure category', () => {
    expect(failureKindFor('MARKET_DATA_NOT_CONFIGURED')).toBe('MARKET_DATA_UNAVAILABLE');
    expect(failureKindFor('AI_PROVIDER_UNAVAILABLE')).toBe('AI_PROVIDER_UNAVAILABLE');
    expect(failureKindFor('AI_OUTPUT_INVALID')).toBe('ANALYSIS_FAILED');
    expect(failureKindFor('LICENCE_EXPIRED')).toBe('LICENCE_INVALID');
    expect(failureKindFor('INTERNAL_ERROR')).toBe('SERVICE_UNAVAILABLE');
    expect(failureKindFor('NETWORK_ERROR')).toBe('SERVICE_UNAVAILABLE');
  });
});

describe('Twelve Data adapter', () => {
  const fetchOk = (body: unknown, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

  it('parses candles oldest-first in UTC', async () => {
    const p = new TwelveDataProvider('k', fetchOk({ status: 'ok', values: [
      { datetime: '2026-01-01 00:15:00', open: '1.1', high: '1.2', low: '1.0', close: '1.15', volume: '10' },
      { datetime: '2026-01-01 00:00:00', open: '1.0', high: '1.1', low: '0.9', close: '1.05' },
    ] }));
    const c = await p.fetchCandles('EUR/USD', 'M15', 2);
    expect(c.map((x) => x.time)).toEqual(['2026-01-01T00:00:00.000Z', '2026-01-01T00:15:00.000Z']);
    expect(c[0].volume).toBeNull();
  });

  it('maps provider errors and rejects malformed candles', async () => {
    await expect(new TwelveDataProvider('k', fetchOk({ status: 'error', code: 404, message: 'symbol not found' })).fetchCandles('X', 'H1', 1)).rejects.toMatchObject({ code: 'UNSUPPORTED_SYMBOL' });
    await expect(new TwelveDataProvider('k', fetchOk({ status: 'error', code: 429, message: 'limit' })).fetchCandles('X', 'H1', 1)).rejects.toMatchObject({ code: 'MARKET_DATA_UNAVAILABLE' });
    await expect(new TwelveDataProvider('k', fetchOk({ values: [{ datetime: '2026-01-01', open: 'x', high: '1', low: '1', close: '1' }] })).fetchCandles('X', 'D1', 1)).rejects.toMatchObject({ code: 'MARKET_DATA_UNAVAILABLE' });
    await expect(new TwelveDataProvider('', fetchOk({})).fetchCandles('X', 'D1', 1)).rejects.toMatchObject({ code: 'MARKET_DATA_NOT_CONFIGURED' });
    const unreachable = new TwelveDataProvider('k', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(unreachable.fetchQuote('X')).rejects.toMatchObject({ code: 'MARKET_DATA_UNAVAILABLE' });
  });
});

describe('MetaTrader bridge', () => {
  it('authenticates heartbeats with a hashed per-terminal token and never sends commands', async () => {
    t = await createTestApp();
    const { c } = await registerAndLogin(t);
    const tok = await c.post('/api/bridge/tokens', { label: 'VPS MT5' });
    expect(tok.body.token).toMatch(/^dgb_/);
    const hb = await request(t.app)
      .post('/api/bridge/heartbeat')
      .set('Authorization', `Bearer ${tok.body.token}`)
      .send({ platform: 'MT5', eaVersion: '0.2.0', accountMode: 'DEMO' });
    expect(hb.status).toBe(200);
    expect(hb.body.liveExecutionEnabled).toBe(false);
    expect(hb.body.commands).toEqual([]);
    const list = await c.get('/api/bridge/tokens');
    expect(list.body.items[0].online).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain(tok.body.token);
    await c.post(`/api/bridge/tokens/${tok.body.id}/revoke`);
    const denied = await request(t.app).post('/api/bridge/heartbeat').set('Authorization', `Bearer ${tok.body.token}`).send({ platform: 'MT5', eaVersion: '0.2.0' });
    expect(denied.status).toBe(401);
  });
});
