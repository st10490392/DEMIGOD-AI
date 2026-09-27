// ============================================================================
// DEMIGOD STRATEGY ENGINE CONTRACT
// ============================================================================
// Every DEMIGOD strategy implements `StrategyEngine`. The scanner, risk engine,
// signal service, notifications, history and execution all depend ONLY on this
// contract, so the final DEMIGOD-SDCRT strategy can be dropped in without
// application changes. See docs/STRATEGY_ENGINE.md.
// ============================================================================

import type { Direction, Timeframe } from '../../shared/domain';
import type { Candle } from '../market-data/types';

export interface StrategyContext {
  symbol: string;
  timeframe: Timeframe;
  /** Closed candles only, oldest first. The forming bar is never included. */
  candles: readonly Candle[];
  /**
   * Optional higher-timeframe series requested via `StrategyEngine.higherTimeframes`
   * (e.g. H4 structure for an M15 entry model). Closed candles only.
   */
  higherTimeframes: Readonly<Partial<Record<Timeframe, readonly Candle[]>>>;
  /** Evaluation time (UTC). Use this instead of Date.now() so evaluations are reproducible in backtests. */
  now: Date;
}

/** Status of a single evaluation, distinct from the lifecycle status of a stored signal. */
export type StrategyResultStatus = 'CANDIDATE' | 'NO_SETUP';

export interface StrategyResult {
  strategyId: string;
  strategyVersion: string;
  symbol: string;
  timeframe: Timeframe;
  direction: Direction;
  entry: number | null;
  stopLoss: number | null;
  takeProfits: number[];
  /** Computed by the risk engine after validation; strategies may leave null. */
  riskReward: number | null;
  /** 0–100 setup quality score as defined by the strategy, or null if the strategy does not grade setups. */
  confidence: number | null;
  /** Human-readable, deterministic reasons (e.g. "H4 demand zone 1.0820–1.0835 respected"). */
  setupReasons: string[];
  /** Condition that would invalidate the setup (e.g. "H1 close below 1.0815"). */
  invalidationReason: string | null;
  /** Open time of the closed candle the setup was detected on. Used for de-duplication. */
  candleTime: string | null;
  detectedAt: string;
  status: StrategyResultStatus;
  /** Optional machine-readable evidence (zones, levels) for charts/DEMI explanations. */
  evidence?: Record<string, unknown>;
}

export interface StrategyDescriptor {
  id: string;
  version: string;
  name: string;
  description: string;
  /** True for any implementation that does not contain real trading rules. */
  placeholder: boolean;
  supportedTimeframes: readonly Timeframe[];
  /** Minimum closed candles the engine needs on the primary timeframe. */
  minCandles: number;
  /** Additional timeframes to load (e.g. ['H4']) and pass as `higherTimeframes`. */
  higherTimeframes: readonly Timeframe[];
}

export interface StrategyEngine extends StrategyDescriptor {
  /**
   * Pure, deterministic evaluation. MUST NOT perform I/O, read the clock
   * (use ctx.now) or use randomness. Throw to signal an internal failure —
   * the scanner reports that as STRATEGY_FAILED, never as NO_TRADE.
   */
  evaluate(ctx: StrategyContext): StrategyResult | Promise<StrategyResult>;
}

/** Helper for implementations: a NO_TRADE result with the required metadata. */
export function noTrade(engine: StrategyDescriptor, ctx: StrategyContext, reasons: string[]): StrategyResult {
  return {
    strategyId: engine.id,
    strategyVersion: engine.version,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction: 'NO_TRADE',
    entry: null,
    stopLoss: null,
    takeProfits: [],
    riskReward: null,
    confidence: null,
    setupReasons: reasons,
    invalidationReason: null,
    candleTime: ctx.candles.at(-1)?.time ?? null,
    detectedAt: ctx.now.toISOString(),
    status: 'NO_SETUP',
  };
}
