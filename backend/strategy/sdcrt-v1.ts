// ============================================================================
// DEMIGOD-SDCRT-v1.0 — INTEGRATION POINT (NOT IMPLEMENTED)
// ============================================================================
// This is where the strategy owner's validated Supply & Demand + CRT + Price
// Action rules will be implemented. It is intentionally NOT registered in
// `registry.ts` until the rules are supplied, backtested and signed off.
//
// Integration checklist (see docs/STRATEGY_ENGINE.md):
//   1. Implement `evaluate()` below as a pure function of ctx (no I/O, no clock, no randomness).
//   2. Set `minCandles`, `supportedTimeframes`, `higherTimeframes` to what the rules need.
//   3. Add golden-file tests in tests/strategy-sdcrt.test.ts from the owner's backtest cases.
//   4. Register it in backend/strategy/registry.ts (`ENGINES`).
//   5. Select it with STRATEGY_ID=demigod-sdcrt (or from the admin console).
//   6. Bump `version` for ANY rule change — every signal records the version that produced it.
// ============================================================================

import { TIMEFRAMES } from '../../shared/domain';
import type { StrategyContext, StrategyEngine, StrategyResult } from './contract';

export class StrategyNotImplementedError extends Error {
  constructor() {
    super('DEMIGOD-SDCRT-v1.0 rules have not been supplied yet.');
  }
}

export const sdcrtV1Strategy: StrategyEngine = {
  id: 'demigod-sdcrt',
  version: 'DEMIGOD-SDCRT-v1.0',
  name: 'DEMIGOD Supply & Demand + CRT + Price Action',
  description: 'Awaiting the strategy owner’s final deterministic rules.',
  placeholder: true,
  supportedTimeframes: TIMEFRAMES,
  minCandles: 200,
  higherTimeframes: [],
  evaluate(_ctx: StrategyContext): StrategyResult {
    // Expected shape of the future implementation (pseudocode — NOT rules):
    //   const zones   = detectSupplyDemandZones(ctx.higherTimeframes.H4 ?? ctx.candles)
    //   const crt     = detectCandleRangeTheory(ctx.candles)
    //   const trigger = confirmPriceAction(ctx.candles, zones, crt)
    //   if (!trigger) return noTrade(this, ctx, [...reasons])
    //   return { direction, entry, stopLoss, takeProfits, setupReasons, invalidationReason, ... }
    throw new StrategyNotImplementedError();
  },
};
