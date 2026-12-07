import { describe, expect, it } from 'vitest';
import type { StrategyContext, StrategyResult } from '../backend/strategy/contract';
import { createLsdfStrategy, lsdfV1Strategy } from '../backend/strategy/lsdf-v1';
import { validateStrategyResult } from '../backend/strategy/validation';
import { buildScenario, closeOf, trendSeries } from './fund-helpers';

const ctxFor = (candles = buildScenario(), now?: Date, htf: StrategyContext['higherTimeframes'] = {}): StrategyContext => ({
  symbol: 'EURUSD',
  timeframe: 'M15',
  candles,
  higherTimeframes: htf,
  now: now ?? closeOf(candles[candles.length - 1]!),
});

const run = (ctx: StrategyContext): StrategyResult => lsdfV1Strategy.evaluate(ctx) as StrategyResult;

describe('LSDF-v1.0 strategy engine', () => {
  it('is a real (non-placeholder) engine with the documented identity', () => {
    expect(lsdfV1Strategy.id).toBe('demigod-lsdf');
    expect(lsdfV1Strategy.version).toBe('DEMIGOD-LSDF-v1.0');
    expect(lsdfV1Strategy.placeholder).toBe(false);
    expect(lsdfV1Strategy.supportedTimeframes).toEqual(['M5', 'M15']);
    expect(lsdfV1Strategy.higherTimeframes).toEqual(['D1', 'H4', 'H1']);
  });

  it('finds a BUY: sell-side sweep → bullish displacement → FVG, limit at the midpoint, stop past the sweep, 2R target', () => {
    const r = run(ctxFor());
    expect(r.direction).toBe('BUY');
    expect(r.status).toBe('CANDIDATE');
    const ev = r.evidence as { fvg: { low: number; high: number; mid: number }; orderType: string; sweepExtreme: number; windowId: string };
    expect(ev.orderType).toBe('LIMIT');
    expect(ev.windowId).toBe('LONDON_KZ');
    expect(ev.fvg).toEqual({ low: 1.1, high: 1.1005, mid: 1.10025 });
    expect(r.entry).toBe(1.10025);
    expect(ev.sweepExtreme).toBe(1.0985);
    // Stop sits beyond the sweep extreme, by the ATR buffer.
    expect(r.stopLoss!).toBeLessThan(1.0985);
    expect(r.stopLoss!).toBeGreaterThan(1.0975);
    // Exactly 2.0R.
    const risk = r.entry! - r.stopLoss!;
    expect(r.takeProfits[0]! - r.entry!).toBeCloseTo(2 * risk, 6);
    expect(r.riskReward).toBe(2);
    expect(r.candleTime).toBe(new Date(Date.UTC(2026, 11, 7, 8, 30)).toISOString());
    expect(r.invalidationReason).toMatch(/1\.5R/);
  });

  it('passes the platform validation that no strategy can bypass', () => {
    const r = run(ctxFor());
    const v = validateStrategyResult(lsdfV1Strategy, r, { symbol: 'EURUSD', timeframe: 'M15' });
    expect(v.issues).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it('finds the mirrored SELL: buy-side sweep → bearish displacement → bearish FVG', () => {
    const r = run(ctxFor(buildScenario({ mirror: true })));
    expect(r.direction).toBe('SELL');
    expect(r.stopLoss!).toBeGreaterThan(r.entry!);
    expect(r.takeProfits[0]!).toBeLessThan(r.entry!);
    expect(validateStrategyResult(lsdfV1Strategy, r, { symbol: 'EURUSD', timeframe: 'M15' }).ok).toBe(true);
  });

  it('scores higher when D1/H4/H1 bias agrees with the trade', () => {
    const aligned = run(ctxFor(buildScenario(), undefined, { D1: trendSeries('up'), H4: trendSeries('up'), H1: trendSeries('up') }));
    const against = run(ctxFor(buildScenario(), undefined, { D1: trendSeries('down'), H4: trendSeries('down'), H1: trendSeries('down') }));
    const none = run(ctxFor());
    expect(aligned.confidence! - against.confidence!).toBe(40); // D1 2 + H4 1 + H1 1 points × 10
    expect(against.confidence).toBe(none.confidence);
    expect(aligned.confidence!).toBeLessThanOrEqual(80);
  });

  it('blocks new entries outside the execution windows (midday dead zone)', () => {
    const candles = buildScenario();
    const r = run(ctxFor(candles, new Date(Date.UTC(2026, 11, 7, 11, 0)))); // 13:00 SAST
    expect(r.direction).toBe('NO_TRADE');
    expect(r.setupReasons[0]).toMatch(/Outside the execution windows/);
  });

  it('drops the setup once price runs 1.5R without pulling back', () => {
    const tail = [{ open: 1.102, high: 1.1075, low: 1.1018, close: 1.107 }];
    const candles = buildScenario({ tail });
    const r = run(ctxFor(candles));
    expect(r.direction).toBe('NO_TRADE');
  });

  it('drops the setup once the entry has already been retested (order filled)', () => {
    const tail = [{ open: 1.102, high: 1.1021, low: 1.1, close: 1.1012 }];
    const r = run(ctxFor(buildScenario({ tail })));
    expect(r.direction).toBe('NO_TRADE');
    expect(r.setupReasons[0]).toMatch(/already filled\/ran 1/);
  });

  it('returns NO_TRADE on a market with no sweep', () => {
    const quiet = buildScenario().map((k, i) => ({ ...k, ...(i >= 690 ? { open: 1.1, high: 1.1003, low: 1.0997, close: 1.1 } : {}) }));
    const r = run(ctxFor(quiet));
    expect(r.direction).toBe('NO_TRADE');
  });

  it('is deterministic: same input, same output', () => {
    expect(run(ctxFor())).toEqual(run(ctxFor()));
  });

  it('throws on too little history instead of returning NO_TRADE', () => {
    const short = buildScenario().slice(-100);
    expect(() => run(ctxFor(short))).toThrow(/600 closed candles/);
  });

  it('PROXIMAL entry mode places the limit at the near edge of the gap', () => {
    const proximal = createLsdfStrategy({ entryMode: 'PROXIMAL' });
    const r = proximal.evaluate(ctxFor()) as StrategyResult;
    expect(r.direction).toBe('BUY');
    expect(r.entry).toBe(1.1005);
  });
});
