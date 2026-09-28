import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../backend/errors';
import { createTestApp, FakeAIProvider, FixtureMarketDataProvider, licensedUser, makeTestStrategy, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('deterministic scanner', () => {
  it('reports MARKET_DATA_NOT_CONFIGURED — never a fabricated price or NO TRADE', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('MARKET_DATA_NOT_CONFIGURED');
    expect(res.body.error.message).toMatch(/MARKET DATA NOT CONFIGURED/);
    const scans = await u.c.get('/api/scans');
    expect(scans.body.items[0].outcome).toBe('FAILED');
    expect(scans.body.items[0].failureCode).toBe('MARKET_DATA_NOT_CONFIGURED');
  });

  it('runs the placeholder strategy end-to-end and records a flagged NO_TRADE', async () => {
    t = await createTestApp({}, { marketDataProvider: new FixtureMarketDataProvider() });
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.status).toBe(200);
    expect(res.body.scan.outcome).toBe('NO_TRADE');
    expect(res.body.signal).toBeNull();
    expect(res.body.strategy.placeholder).toBe(true);
    expect(res.body.scan.strategyVersion).toBe('0.0.0-placeholder');
    expect(res.body.scan.result.setupReasons[0]).toMatch(/PLACEHOLDER/);
  });

  it('excludes the forming candle and detects stale data', async () => {
    const md = new FixtureMarketDataProvider();
    t = await createTestApp({}, { marketDataProvider: md });
    const series = await t.ctx.marketData.getCandles('EURUSD', 'M15', 50);
    const last = Date.parse(series.lastCandleTime!);
    expect(last + 15 * 60_000).toBeLessThanOrEqual(Date.now());
    expect(series.stale).toBe(false);

    md.lagCandles = 10;
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.body.error.code).toBe('MARKET_DATA_STALE');
  });

  it('surfaces provider failures and unsupported symbols distinctly', async () => {
    const md = new FixtureMarketDataProvider();
    t = await createTestApp({}, { marketDataProvider: md });
    const u = await licensedUser(t);
    expect((await u.c.post('/api/scanner/scan', { symbol: 'FAKEPAIR', timeframe: 'M15' })).body.error.code).toBe('UNSUPPORTED_SYMBOL');
    md.failWith = new AppError('MARKET_DATA_UNAVAILABLE', 'provider down');
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('MARKET_DATA_UNAVAILABLE');
  });

  it('turns a validated candidate into a versioned signal, risk profile and notification, de-duplicated per candle', async () => {
    t = await createTestApp({ STRATEGY_ID: 'test-strategy' }, { marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy({ value: 'buy' })] });
    const u = await licensedUser(t);
    await u.c.put('/api/settings', { risk: { accountBalance: 10000, riskPercent: 1 } });
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(res.status).toBe(200);
    const s = res.body.signal;
    expect(s.direction).toBe('BUY');
    expect(s.strategyVersion).toBe('TEST-1.0');
    expect(s.source).toBe('STRATEGY');
    expect(s.status).toBe('PENDING_REVIEW');
    expect(s.riskReward).toBe(2);
    expect(s.risk.riskAmount).toBe(100);
    expect(s.analysisMode).toBe('ANALYSIS');
    expect(s.executable).toBe(true);

    const notes = await u.c.get('/api/notifications');
    expect(notes.body.items[0].title).toBe('DEMIGOD SIGNAL');
    expect(notes.body.items[0].body).toContain('EURUSD — M15');
    expect(notes.body.items[0].body).toContain('Strategy: TEST-1.0');

    const again = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' });
    expect(again.body.signal.id).toBe(s.id);
    expect((await u.c.get('/api/signals')).body.items).toHaveLength(1);
  });

  it('reports strategy exceptions and invalid output as STRATEGY_FAILED, not NO_TRADE', async () => {
    const mode = { value: 'throw' as 'buy' | 'none' | 'throw' | 'invalid' };
    t = await createTestApp({ STRATEGY_ID: 'test-strategy' }, { marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy(mode)] });
    const u = await licensedUser(t);
    expect((await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' })).body.error.code).toBe('STRATEGY_FAILED');
    mode.value = 'invalid';
    const res = await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'H1' });
    expect(res.body.error.code).toBe('STRATEGY_FAILED');
    expect(res.body.error.details.join(' ')).toMatch(/stop loss/);
    expect((await u.c.get('/api/signals')).body.items).toHaveLength(0);
  });

  it('can be disabled with the SCANNER_ENABLED flag', async () => {
    t = await createTestApp({ SCANNER_ENABLED: 'false' }, { marketDataProvider: new FixtureMarketDataProvider() });
    const u = await licensedUser(t);
    expect((await u.c.post('/api/scanner/scan', { symbol: 'EURUSD', timeframe: 'M15' })).body.error.code).toBe('FEATURE_DISABLED');
  });

  it('background scheduler scans auto-scan users server-side', async () => {
    t = await createTestApp({ STRATEGY_ID: 'test-strategy' }, { marketDataProvider: new FixtureMarketDataProvider(), strategies: [makeTestStrategy({ value: 'buy' })] });
    const u = await licensedUser(t);
    await u.c.put('/api/settings', { autoScan: true, defaultSymbols: ['EURUSD', 'XAUUSD'], defaultTimeframes: ['H1'] });
    const result = await t.ctx.scheduler.tick();
    expect(result).toMatchObject({ scanned: 2, failed: 0, skipped: null });
    const scans = (await u.c.get('/api/scans')).body.items;
    expect(scans.every((s: { trigger: string }) => s.trigger === 'SCHEDULER')).toBe(true);
    expect((await u.c.get('/api/notifications')).body.unread).toBe(2);
  });
});

describe('AI chart scanner', () => {
  it('reports AI_PROVIDER_UNAVAILABLE when no provider is configured', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/chart', { image: PNG });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_PROVIDER_UNAVAILABLE');
  });

  it('rejects malformed AI output as ANALYSIS failure and records it', async () => {
    const ai = new FakeAIProvider();
    ai.replies.push('Looks bullish to me!');
    t = await createTestApp({}, { aiProvider: ai });
    const u = await licensedUser(t);
    const res = await u.c.post('/api/scanner/chart', { image: PNG });
    expect(res.body.error.code).toBe('AI_OUTPUT_INVALID');
    expect((await u.c.get('/api/scans')).body.items[0].failureCode).toBe('AI_OUTPUT_INVALID');
    expect((await u.c.get('/api/signals')).body.items).toHaveLength(0);
  });

  it('returns validated analysis; only tradeable results can be saved as AI_CHART signals', async () => {
    const ai = new FakeAIProvider();
    const answer = { chartReadable: true, priceScaleReadable: true, instrument: 'XAUUSD', timeframe: 'H1', direction: 'SELL', entry: 2400, stopLoss: 2410, takeProfits: [2380], confidence: 55, reasoning: ['Rejection wick at resistance'], warnings: [] };
    ai.replies.push(JSON.stringify(answer), JSON.stringify({ ...answer, stopLoss: 2390 }));
    t = await createTestApp({}, { aiProvider: ai });
    const u = await licensedUser(t);
    const ok = await u.c.post('/api/scanner/chart', { image: PNG, saveAsSignal: true });
    expect(ok.status).toBe(200);
    expect(ok.body.tradeable).toBe(true);
    expect(ok.body.signal.source).toBe('AI_CHART');
    expect(ok.body.signal.aiModel).toBe('fake-model-1');
    expect(ok.body.signal.strategyVersion).toBeNull();

    const bad = await u.c.post('/api/scanner/chart', { image: PNG, saveAsSignal: true });
    expect(bad.body.tradeable).toBe(false);
    expect(bad.body.scan.outcome).toBe('NOT_TRADEABLE');
    expect(bad.body.signal).toBeNull();
    expect(ai.lastSystem).toMatch(/Never invent prices/);
  });
});
