import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, FakeAIProvider, FixtureMarketDataProvider, licensedUser, makeTestStrategy, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

const REVIEW = JSON.stringify({ verdict: 'CAUTION', summary: 'Price is extended into the prior high.', risks: ['Nearby resistance'] });

async function manualSignal(c: Awaited<ReturnType<typeof licensedUser>>['c']) {
  const s = await c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.095, takeProfits: [1.11] });
  return s.body;
}

describe('hybrid AI review (advisory only)', () => {
  it('stores a validated review and never changes the signal', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push(REVIEW);
    t = await createTestApp({}, { aiProvider: ai, marketDataProvider: new FixtureMarketDataProvider() });
    const u = await licensedUser(t);
    const before = await manualSignal(u.c);
    const res = await u.c.post(`/api/signals/${before.id}/reviews`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ verdict: 'CAUTION', dataUsed: 'CANDLES', trigger: 'USER', model: 'fake-model-1', promptVersion: 'signal-review-v1' });
    expect(ai.lastMessages[0].content).toContain('CLOSED H1 candles');
    expect(ai.lastSystem).toMatch(/cannot change the direction, entry, stop loss/);
    const after = (await u.c.get(`/api/signals/${before.id}`)).body;
    for (const k of ['direction', 'entry', 'stopLoss', 'takeProfits', 'status', 'riskReward'] as const) expect(after[k]).toEqual(before[k]);
    expect((await u.c.get(`/api/signals/${before.id}/reviews`)).body.items).toHaveLength(1);
  });

  it('rejects AI output that tries to add fields (e.g. new levels) or is malformed', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push(JSON.stringify({ verdict: 'SUPPORTS', summary: 'ok', risks: [], entry: 1.2 }), 'looks fine');
    t = await createTestApp({}, { aiProvider: ai });
    const u = await licensedUser(t);
    const s = await manualSignal(u.c);
    expect((await u.c.post(`/api/signals/${s.id}/reviews`)).body.error.code).toBe('AI_OUTPUT_INVALID');
    expect((await u.c.post(`/api/signals/${s.id}/reviews`)).body.error.code).toBe('AI_OUTPUT_INVALID');
    expect((await u.c.get(`/api/signals/${s.id}/reviews`)).body.items).toHaveLength(0);
  });

  it('states when no market data was used', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push(JSON.stringify({ verdict: 'INSUFFICIENT_DATA', summary: 'No candles provided.', risks: [] }));
    t = await createTestApp({}, { aiProvider: ai });
    const u = await licensedUser(t);
    const s = await manualSignal(u.c);
    const res = await u.c.post(`/api/signals/${s.id}/reviews`);
    expect(res.body.dataUsed).toBe('SIGNAL_ONLY');
    expect(ai.lastMessages[0].content).toMatch(/No market data was provided/);
  });

  it('reports AI_PROVIDER_UNAVAILABLE without a provider and refuses other users', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const s = await manualSignal(u.c);
    expect((await u.c.post(`/api/signals/${s.id}/reviews`)).body.error.code).toBe('AI_PROVIDER_UNAVAILABLE');
    const other = await licensedUser(t);
    expect((await other.c.get(`/api/signals/${s.id}/reviews`)).status).toBe(404);
  });

  it('HYBRID_AI_REVIEW attaches an automatic review to new strategy signals', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push(REVIEW);
    t = await createTestApp({ STRATEGY_ID: 'test-strategy', HYBRID_AI_REVIEW: 'true' }, { aiProvider: ai, marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy({ value: 'buy' })] });
    const u = await licensedUser(t);
    const scan = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    const reviews = (await u.c.get(`/api/signals/${scan.body.signal.id}/reviews`)).body.items;
    expect(reviews).toHaveLength(1);
    expect(reviews[0].trigger).toBe('AUTO');
    expect(scan.body.signal.status).toBe('PENDING_REVIEW'); // unchanged by the review
  });

  it('a failing auto review never blocks signal creation', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push('not json');
    t = await createTestApp({ STRATEGY_ID: 'test-strategy', HYBRID_AI_REVIEW: 'true' }, { aiProvider: ai, marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy({ value: 'buy' })] });
    const u = await licensedUser(t);
    const scan = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(scan.status).toBe(200);
    expect(scan.body.signal.direction).toBe('BUY');
  });
});
