import { describe, expect, it } from 'vitest';
import type { StrategyEngine } from '../backend/strategy/contract';
import { noTrade } from '../backend/strategy/contract';
import { replayStrategyCandidates, StrategyReplayError } from '../backend/strategy/replay';
import { placeholderStrategy } from '../backend/strategy/placeholder';

const candles = Array.from({ length: 5 }, (_, i) => ({
  time: new Date(Date.UTC(2026, 0, 1, 0, i * 15)).toISOString(),
  open: 1.1,
  high: 1.101,
  low: 1.099,
  close: 1.1,
  volume: 1,
}));

function engine(): StrategyEngine {
  const e: StrategyEngine = {
    id: 'test-replay',
    version: '1',
    name: 'test',
    description: 'test',
    placeholder: false,
    supportedTimeframes: ['M15'],
    minCandles: 3,
    higherTimeframes: ['H1'],
    evaluate(ctx) {
      if (ctx.candles.length === 4) {
        return {
          strategyId: e.id,
          strategyVersion: e.version,
          symbol: ctx.symbol,
          timeframe: ctx.timeframe,
          direction: 'BUY',
          entry: 1.1,
          stopLoss: 1.09,
          takeProfits: [1.12],
          riskReward: null,
          confidence: 70,
          setupReasons: ['fixture'],
          invalidationReason: 'fixture',
          candleTime: ctx.candles.at(-1)!.time,
          detectedAt: ctx.now.toISOString(),
          status: 'CANDIDATE',
        };
      }
      return noTrade(e, ctx, ['no fixture']);
    },
  };
  return e;
}

describe('strategy candidate replay', () => {
  it('fails closed for placeholder strategies', async () => {
    await expect(
      replayStrategyCandidates(placeholderStrategy, {
        symbol: 'EURUSD',
        timeframe: 'M15',
        candles,
      }),
    ).rejects.toBeInstanceOf(StrategyReplayError);
  });

  it('replays only visible candles and emits validated candidates', async () => {
    const report = await replayStrategyCandidates(engine(), {
      symbol: 'EURUSD',
      timeframe: 'M15',
      candles,
      higherTimeframes: {
        H1: [
          { time: '2026-01-01T00:00:00.000Z', open: 1, high: 2, low: 0.5, close: 1, volume: 1 },
          { time: '2026-01-01T01:00:00.000Z', open: 1, high: 2, low: 0.5, close: 1, volume: 1 },
        ],
      },
    });
    expect(report.evaluations).toBe(3);
    expect(report.candidates).toHaveLength(1);
    expect(report.noSetupCount).toBe(2);
    expect(report.candidates[0].candleTime).toBe(candles[3].time);
  });
});
