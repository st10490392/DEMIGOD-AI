// DEMIGOD Fund — hard-coded limits and instrument assumptions.
//
// These numbers are the owner's rules. They live in CODE on purpose: no agent,
// prompt or AI response can change them at run time. Changing a limit means
// editing this file and committing it. fund/playbook.md mirrors these values
// in plain English.

export interface FundLimits {
  startBalance: number;
  riskPerTradePct: number;
  maxDailyLossPct: number;
  maxTotalDrawdownPct: number;
  maxOpenTrades: number;
  maxTradesPerWindow: number;
  takeProfitR: number;
  rTolerance: number;
  newsBlackoutBeforeMin: number;
  newsBlackoutAfterMin: number;
  minScore: number;
  dayBoundary: 'UTC' | 'SAST';
  liveUnlocked: boolean;
}

export const FUND_LIMITS: Readonly<FundLimits> = {
  /** Baseline account the dollar limits are quoted against. */
  startBalance: 5000,
  /** Risk per trade, % of the baseline account ($12.50 at $5,000). */
  riskPerTradePct: 0.25,
  /** No new entries once the day's loss reaches this % of baseline ($50). */
  maxDailyLossPct: 1.0,
  /** Kill switch: stop everything at this total drawdown % of baseline ($250). */
  maxTotalDrawdownPct: 5.0,
  maxOpenTrades: 1,
  maxTradesPerWindow: 1,
  /** Every trade carries a resting 2.0R take-profit. */
  takeProfitR: 2.0,
  /** Allowed deviation of the take-profit from exactly 2.0R. */
  rTolerance: 0.05,
  /** Block entries this many minutes before and after a red-folder release. */
  newsBlackoutBeforeMin: 30,
  newsBlackoutAfterMin: 30,
  /** Setup score (0-10) needed to reach the morning brief. */
  minScore: 8,
  /** Day boundary for the daily loss limit. */
  dayBoundary: 'UTC',
  /** Real-money orders are refused unless the owner flips this by editing code. */
  liveUnlocked: false,
};

export interface InstrumentAssumption {
  /** Typical spread in price units. */
  spread: number;
  /** Typical slippage in price units. */
  slippage: number;
  /** Account-currency P&L for a 1.0 price-unit move on 1.0 lot. */
  valuePerPriceUnitPerLot: number;
  minLot: number;
  lotStep: number;
  /** false until the owner copies the numbers from MT5 symbol specification. */
  verified: boolean;
  /** Currencies whose red-folder news affects this symbol. */
  currencies: string[];
}

// ASSUMPTIONS — NOT VERIFIED. Replace with your real Headway / funded-account
// numbers from MT5 (Market Watch → Symbol → Specification) and set verified: true.
// Costs at the real tier decide whether gate 2 means anything.
export const INSTRUMENTS: Record<string, InstrumentAssumption> = {
  EURUSD: { spread: 0.00012, slippage: 0.00003, valuePerPriceUnitPerLot: 100_000, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['EUR', 'USD'] },
  GBPUSD: { spread: 0.00015, slippage: 0.00004, valuePerPriceUnitPerLot: 100_000, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['GBP', 'USD'] },
  XAUUSD: { spread: 0.25, slippage: 0.08, valuePerPriceUnitPerLot: 100, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['USD'] },
  NAS100: { spread: 1.5, slippage: 0.5, valuePerPriceUnitPerLot: 1, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['USD'] },
  US30: { spread: 3, slippage: 1, valuePerPriceUnitPerLot: 1, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['USD'] },
  SPX500: { spread: 0.6, slippage: 0.2, valuePerPriceUnitPerLot: 1, minLot: 0.01, lotStep: 0.01, verified: false, currencies: ['USD'] },
};

/** Correlated groups used for SMT divergence. */
export const SMT_GROUPS: string[][] = [
  ['EURUSD', 'GBPUSD'],
  ['NAS100', 'SPX500', 'US30'],
];

export function smtPeers(symbol: string): string[] {
  const g = SMT_GROUPS.find((grp) => grp.includes(symbol));
  return g ? g.filter((s) => s !== symbol) : [];
}
