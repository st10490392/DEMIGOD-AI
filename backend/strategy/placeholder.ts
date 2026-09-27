import { TIMEFRAMES } from '../../shared/domain';
import { noTrade, type StrategyContext, type StrategyEngine, type StrategyResult } from './contract';

/**
 * ⚠️ PLACEHOLDER STRATEGY — CONTAINS NO TRADING RULES.
 *
 * The final DEMIGOD Supply & Demand + CRT + Price Action methodology has not been
 * supplied. This engine exists only so the full pipeline (market data → scanner →
 * validation → risk → signals → history → notifications) can run end-to-end.
 *
 * It ALWAYS returns NO_TRADE with an explicit "strategy not integrated" reason and
 * is flagged `placeholder: true`, which the UI surfaces as a banner and which the
 * validator uses to block any BUY/SELL output from it.
 */
export const placeholderStrategy: StrategyEngine = {
  id: 'demigod-placeholder',
  version: '0.0.0-placeholder',
  name: 'DEMIGOD placeholder (no strategy integrated)',
  description: 'Pipeline placeholder. Always returns NO_TRADE. Replace with DEMIGOD-SDCRT-v1.0.',
  placeholder: true,
  supportedTimeframes: TIMEFRAMES,
  minCandles: 1,
  higherTimeframes: [],
  evaluate(ctx: StrategyContext): StrategyResult {
    return noTrade(this, ctx, [
      'PLACEHOLDER: the final DEMIGOD strategy (DEMIGOD-SDCRT-v1.0) has not been integrated yet.',
      `Market data received: ${ctx.candles.length} closed ${ctx.timeframe} candles for ${ctx.symbol}. No rules were evaluated.`,
    ]);
  },
};
