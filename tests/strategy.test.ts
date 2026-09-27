import { describe, expect, it } from 'vitest';
import type { StrategyContext } from '../backend/strategy/contract';
import { placeholderStrategy } from '../backend/strategy/placeholder';
import { ENGINES } from '../backend/strategy/registry';
import { sdcrtV1Strategy, StrategyNotImplementedError } from '../backend/strategy/sdcrt-v1';
import { validateStrategyResult } from '../backend/strategy/validation';
import { makeTestStrategy } from './helpers';

const ctx = (): StrategyContext => ({
  symbol: 'EURUSD',
  timeframe: 'M15',
  candles: Array.from({ length: 30 }, (_, i) => ({ time: new Date(Date.UTC(2026, 0, 1, 0, i * 15)).toISOString(), open: 1.1, high: 1.101, low: 1.099, close: 1.1, volume: 1 })),
  higherTimeframes: {},
  now: new Date(Date.UTC(2026, 0, 1, 12)),
});

describe('strategy engine contract', () => {
  it('placeholder always returns a flagged NO_TRADE with version metadata', () => {
    const r = placeholderStrategy.evaluate(ctx()) as ReturnType<typeof placeholderStrategy.evaluate> & { direction: string };
    expect(placeholderStrategy.placeholder).toBe(true);
    expect(r.direction).toBe('NO_TRADE');
    expect(r.strategyVersion).toBe('0.0.0-placeholder');
    expect(r.setupReasons[0]).toMatch(/PLACEHOLDER/);
    expect(validateStrategyResult(placeholderStrategy, r, { symbol: 'EURUSD', timeframe: 'M15' }).ok).toBe(true);
  });

  it('only the placeholder is registered — no invented strategy ships', () => {
    expect(ENGINES.map((e) => e.id)).toEqual(['demigod-placeholder']);
  });

  it('SDCRT v1 integration stub refuses to evaluate until rules are supplied', () => {
    expect(sdcrtV1Strategy.version).toBe('DEMIGOD-SDCRT-v1.0');
    expect(() => sdcrtV1Strategy.evaluate(ctx())).toThrow(StrategyNotImplementedError);
  });

  it('validates a correct candidate', async () => {
    const s = makeTestStrategy({ value: 'buy' });
    const v = validateStrategyResult(s, await s.evaluate(ctx()), { symbol: 'EURUSD', timeframe: 'M15' });
    expect(v.issues).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it('rejects incoherent geometry, identity mismatch and malformed output', async () => {
    const bad = makeTestStrategy({ value: 'invalid' });
    const v1 = validateStrategyResult(bad, await bad.evaluate(ctx()), { symbol: 'EURUSD', timeframe: 'M15' });
    expect(v1.ok).toBe(false);
    expect(v1.issues.join(' ')).toMatch(/stop loss must be below entry/);

    const good = makeTestStrategy({ value: 'buy' });
    const r = await good.evaluate(ctx());
    expect(validateStrategyResult({ ...good, version: 'OTHER' }, r, { symbol: 'EURUSD', timeframe: 'M15' }).ok).toBe(false);
    expect(validateStrategyResult(good, r, { symbol: 'GBPUSD', timeframe: 'M15' }).ok).toBe(false);
    expect(validateStrategyResult(good, { direction: 'BUY' }, { symbol: 'EURUSD', timeframe: 'M15' }).ok).toBe(false);
  });

  it('blocks BUY/SELL output from any engine flagged as placeholder', async () => {
    const s = { ...makeTestStrategy({ value: 'buy' }), placeholder: true };
    const v = validateStrategyResult(s, await s.evaluate(ctx()), { symbol: 'EURUSD', timeframe: 'M15' });
    expect(v.ok).toBe(false);
    expect(v.issues.join(' ')).toMatch(/Placeholder strategies may not emit/);
  });
});
