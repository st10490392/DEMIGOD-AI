import { TIMEFRAME_MINUTES, type Timeframe } from '../../shared/domain';
import type { Candle } from '../market-data/types';
import type { StrategyEngine, StrategyResult } from './contract';
import { validateStrategyResult } from './validation';

export class StrategyReplayError extends Error {}

export interface StrategyReplayInput {
  symbol: string;
  timeframe: Timeframe;
  candles: readonly Candle[];
  higherTimeframes?: Readonly<Partial<Record<Timeframe, readonly Candle[]>>>;
}

export interface StrategyReplayReport {
  strategyId: string;
  strategyVersion: string;
  symbol: string;
  timeframe: Timeframe;
  evaluations: number;
  candidates: StrategyResult[];
  noSetupCount: number;
}

/**
 * Deterministically replays a real, non-placeholder strategy over closed bars.
 *
 * This is candidate replay only. It deliberately does not invent fill/SL/TP
 * execution semantics. Outcome simulation must be added only after the
 * strategy owner's entry/execution rules are frozen.
 */
export async function replayStrategyCandidates(
  engine: StrategyEngine,
  input: StrategyReplayInput,
): Promise<StrategyReplayReport> {
  if (engine.placeholder) {
    throw new StrategyReplayError(`Refusing to replay placeholder strategy ${engine.id}@${engine.version}.`);
  }
  if (!engine.supportedTimeframes.includes(input.timeframe)) {
    throw new StrategyReplayError(`Strategy ${engine.id} does not support ${input.timeframe}.`);
  }
  if (input.candles.length < engine.minCandles) {
    throw new StrategyReplayError(
      `Need at least ${engine.minCandles} ${input.timeframe} candles; got ${input.candles.length}.`,
    );
  }

  const higher = input.higherTimeframes ?? {};
  const candidates: StrategyResult[] = [];
  let noSetupCount = 0;
  let evaluations = 0;
  const primaryMs = TIMEFRAME_MINUTES[input.timeframe] * 60_000;

  for (let index = engine.minCandles - 1; index < input.candles.length; index += 1) {
    const visible = input.candles.slice(0, index + 1);
    const current = visible.at(-1)!;
    const asOf = new Date(new Date(current.time).getTime() + primaryMs);

    const visibleHigher: Partial<Record<Timeframe, readonly Candle[]>> = {};
    for (const timeframe of engine.higherTimeframes) {
      const series = higher[timeframe] ?? [];
      const barMs = TIMEFRAME_MINUTES[timeframe] * 60_000;
      visibleHigher[timeframe] = series.filter(
        (bar) => new Date(bar.time).getTime() + barMs <= asOf.getTime(),
      );
    }

    const result = await engine.evaluate({
      symbol: input.symbol,
      timeframe: input.timeframe,
      candles: visible,
      higherTimeframes: visibleHigher,
      now: asOf,
    });
    const validation = validateStrategyResult(engine, result, {
      symbol: input.symbol,
      timeframe: input.timeframe,
    });
    if (!validation.ok || !validation.result) {
      throw new StrategyReplayError(
        `Invalid strategy result at ${current.time}: ${validation.issues.join('; ')}`,
      );
    }

    evaluations += 1;
    if (validation.result.status === 'CANDIDATE') candidates.push(validation.result);
    else noSetupCount += 1;
  }

  return {
    strategyId: engine.id,
    strategyVersion: engine.version,
    symbol: input.symbol,
    timeframe: input.timeframe,
    evaluations,
    candidates,
    noSetupCount,
  };
}
