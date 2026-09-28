import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, FixtureMarketDataProvider, idem, licensedUser, nowIso, type TestApp } from './helpers';

let t: TestApp;
afterEach(async () => t?.close());

describe('instrument specifications for position sizing', () => {
  it('uses the standard point value when the quote currency equals the account currency', async () => {
    t = await createTestApp();
    const r = await t.ctx.instruments.resolve('EURUSD', 'USD');
    expect(r.spec).toMatchObject({ pointSize: 0.0001, valuePerPointPerLot: 10 });
    expect(r.conversionSource).toBe('SAME_CURRENCY');
    expect(r.notes.join(' ')).toMatch(/verify against your broker/);
  });

  it('converts through a REAL quote when currencies differ, and refuses to guess without market data', async () => {
    const md = new FixtureMarketDataProvider();
    md.price = 150; // USDJPY quote
    t = await createTestApp({}, { marketDataProvider: md });
    const r = await t.ctx.instruments.resolve('USDJPY', 'USD');
    expect(r.conversionSource).toBe('MARKET_QUOTE');
    expect(r.conversionRate).toBeCloseTo(1 / 150, 10);
    expect(r.spec?.valuePerPointPerLot).toBeCloseTo((100_000 * 0.01) / 150, 5);
    await t.close();

    t = await createTestApp();
    const none = await t.ctx.instruments.resolve('USDJPY', 'USD');
    expect(none.spec?.valuePerPointPerLot).toBeUndefined();
    expect(none.notes.join(' ')).toMatch(/needs live market data/);
  });

  it('has no default for broker-specific instruments', async () => {
    t = await createTestApp();
    const r = await t.ctx.instruments.resolve('NAS100', 'USD');
    expect(r.spec).toBeNull();
    expect(r.notes[0]).toMatch(/No standard contract specification/);
  });

  it('sizes signals and paper positions from the account settings', async () => {
    t = await createTestApp();
    const u = await licensedUser(t);
    await u.c.put('/api/settings', { risk: { accountBalance: 10_000, riskPercent: 1, accountCurrency: 'USD' } });
    const s = await u.c.post('/api/signals/manual', { symbol: 'EURUSD', timeframe: 'H1', direction: 'BUY', entry: 1.1, stopLoss: 1.095, takeProfits: [1.11] });
    // $100 risk / (50 pips * $10) = 0.2 lots
    expect(s.body.risk.positionSizeLots).toBe(0.2);
    const open = await u.c.post('/api/execution', { idempotencyKey: idem(), command: 'OPEN_TRADE', venue: 'PAPER', signalId: s.body.id, requestedAt: nowIso() });
    expect(open.body.position.volumeLots).toBe(0.2);

    const assess = await u.c.post('/api/risk/assess', { direction: 'SELL', entry: 2400, stopLoss: 2410, takeProfits: [2380], symbol: 'XAUUSD', accountBalance: 10_000, riskPercent: 1 });
    // $100 / (1000 points * $1 per point per lot) = 0.1 lots
    expect(assess.body.positionSizeLots).toBe(0.1);
    expect(assess.body.instrument.symbol).toBe('XAUUSD');
    expect((await u.c.get('/api/risk/instrument?symbol=GBPUSD')).body.spec.valuePerPointPerLot).toBe(10);
  });
});
