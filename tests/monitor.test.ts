import { afterEach, describe, expect, it } from 'vitest';
import type { Candle } from '../backend/market-data/types';
import { firstHit } from '../backend/monitor/service';
import { createTestApp, FixtureMarketDataProvider, idem, licensedUser, nowIso, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const candle = (msAgo: number, low: number, high: number): Candle => ({ time: ago(msAgo), open: (low + high) / 2, high, low, close: (low + high) / 2, volume: 1 });

async function setupPosition(withMarketData = true) {
  const md = new FixtureMarketDataProvider();
  t = await createTestApp({}, withMarketData ? { marketDataProvider: md } : {});
  const u = await licensedUser(t);
  const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.095, takeProfits: [1.11] });
  const open = await u.c.post('/api/execution', { idempotencyKey: idem(), command: 'OPEN_TRADE', venue: 'PAPER', signalId: s.body.id, requestedAt: nowIso() });
  expect(open.status).toBe(200);
  const positionId = open.body.position.id as string;
  // Pretend the trade was opened 5 hours ago so later closed H1 candles exist.
  await t.ctx.db.updateTable('positions').set({ opened_at: ago(5 * HOUR) }).where('id', '=', positionId).execute();
  return { md, u, signalId: s.body.id as string, positionId };
}

describe('paper position monitoring', () => {
  it('closes at take profit from real candles, completes the signal and records the outcome', async () => {
    const { md, u, signalId, positionId } = await setupPosition();
    md.override = [candle(4 * HOUR, 1.098, 1.104), candle(3 * HOUR, 1.1, 1.1105)];
    const r = await t.ctx.monitor.run();
    expect(r).toMatchObject({ positionsClosed: 1, errors: 0 });
    const pos = (await u.c.get('/api/positions')).body.items.find((p: { id: string }) => p.id === positionId);
    expect(pos).toMatchObject({ status: 'CLOSED', exitPrice: 1.11, exitSource: 'MARKET_DATA_TARGET', realizedR: 2, closeReason: 'TAKE_PROFIT_HIT' });
    const sig = (await u.c.get(`/api/signals/${signalId}`)).body;
    expect(sig).toMatchObject({ status: 'COMPLETED', outcome: 'WIN', outcomeSource: 'PAPER_POSITION' });
    expect((await u.c.get('/api/notifications')).body.items[0].title).toBe('DEMIGOD PAPER TAKE PROFIT');
  });

  it('assumes the stop first when one candle touches both levels', async () => {
    const { md, u, positionId } = await setupPosition();
    md.override = [candle(3 * HOUR, 1.09, 1.12)];
    await t.ctx.monitor.run();
    const pos = (await u.c.get('/api/positions')).body.items.find((p: { id: string }) => p.id === positionId);
    expect(pos).toMatchObject({ status: 'CLOSED', exitPrice: 1.095, closeReason: 'STOP_LOSS_HIT', realizedR: -1 });
  });

  it('ignores price action before the fill and leaves untouched positions open', async () => {
    const { md, u, positionId } = await setupPosition();
    md.override = [candle(6 * HOUR, 1.0, 1.2), candle(3 * HOUR, 1.099, 1.101)];
    expect((await t.ctx.monitor.run()).positionsClosed).toBe(0);
    const pos = (await u.c.get('/api/positions')).body.items.find((p: { id: string }) => p.id === positionId);
    expect(pos.status).toBe('OPEN');
  });

  it('measures realised R against the initial stop after the stop is moved', async () => {
    const { md, u, positionId } = await setupPosition();
    const mod = await u.c.post('/api/execution', { idempotencyKey: idem(), command: 'MODIFY_STOP', venue: 'PAPER', positionId, stopLoss: 1.0999, requestedAt: nowIso() });
    expect(mod.status).toBe(200);
    md.override = [candle(3 * HOUR, 1.0995, 1.1005)];
    await t.ctx.monitor.run();
    const pos = (await u.c.get('/api/positions')).body.items.find((p: { id: string }) => p.id === positionId);
    expect(pos.initialStopLoss).toBe(1.095);
    expect(pos.exitPrice).toBe(1.0999);
    expect(pos.realizedR).toBe(-0.02); // (1.0999 - 1.1) / (1.1 - 1.095), not -1
  });

  it('does nothing without a market-data provider (never infers outcomes)', async () => {
    t = await createTestApp();
    expect(await t.ctx.monitor.run()).toMatchObject({ skipped: 'market data not configured', positionsClosed: 0 });
  });
});

describe('signal invalidation', () => {
  it('invalidates an open signal when price trades through its stop before execution', async () => {
    const md = new FixtureMarketDataProvider();
    t = await createTestApp({}, { marketDataProvider: md });
    const u = await licensedUser(t);
    const s = await u.c.post('/api/signals/manual', { symbol: 'GBPUSD', timeframe: 'H1', direction: 'SELL', entry: 1.3, stopLoss: 1.31, takeProfits: [1.28] });
    await t.ctx.db.updateTable('signals').set({ detected_at: ago(4 * HOUR), expires_at: new Date(Date.now() + HOUR).toISOString() }).where('id', '=', s.body.id).execute();
    md.override = [candle(3 * HOUR, 1.299, 1.305), candle(2 * HOUR, 1.302, 1.3105)];
    const r = await t.ctx.monitor.run();
    expect(r.signalsInvalidated).toBe(1);
    const sig = (await u.c.get(`/api/signals/${s.body.id}`)).body;
    expect(sig.status).toBe('INVALIDATED');
    expect(sig.invalidationReason).toMatch(/traded through the stop loss \(1\.31\)/);
    expect(sig.executable).toBe(false);
    expect((await u.c.get('/api/notifications')).body.items[0].title).toBe('DEMIGOD SIGNAL INVALIDATED');
  });

  it('runs as part of the background scheduler tick', async () => {
    const { md } = await setupPosition();
    md.override = [candle(3 * HOUR, 1.1, 1.2)];
    const tick = await t.ctx.scheduler.tick();
    expect(tick.monitor?.positionsClosed).toBe(1);
  });
});

describe('hit detection', () => {
  it('handles SELL positions and missing targets', () => {
    const c = (low: number, high: number) => ({ time: 'x', open: 0, close: 0, volume: null, low, high });
    expect(firstHit('SELL', 1.31, 1.28, [c(1.279, 1.3)])).toMatchObject({ kind: 'TARGET', price: 1.28 });
    expect(firstHit('SELL', 1.31, null, [c(1.2, 1.3)])).toBeNull();
    expect(firstHit('SELL', 1.31, null, [c(1.2, 1.311)])).toMatchObject({ kind: 'STOP' });
  });
});
