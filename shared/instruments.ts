// Typical contract specifications used for position sizing.
// Brokers differ (contract size, lot limits, point conventions). These are defaults that
// the user can override; indices and crypto are intentionally absent because their
// contract specifications vary too much between brokers to assume.

export interface InstrumentProfile {
  symbol: string;
  quoteCurrency: string;
  /** Price increment that defines one "point" for stop-distance maths (pip for FX). */
  pointSize: number;
  /** Units of the base asset per 1.0 lot. */
  contractSize: number;
  minLot: number;
  lotStep: number;
  maxLot: number;
}

const fx = (symbol: string, quote: string, pointSize = 0.0001): InstrumentProfile => ({
  symbol,
  quoteCurrency: quote,
  pointSize,
  contractSize: 100_000,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 100,
});

export const INSTRUMENT_PROFILES: Record<string, InstrumentProfile> = {
  EURUSD: fx('EURUSD', 'USD'),
  GBPUSD: fx('GBPUSD', 'USD'),
  AUDUSD: fx('AUDUSD', 'USD'),
  USDCAD: fx('USDCAD', 'CAD'),
  USDZAR: fx('USDZAR', 'ZAR'),
  USDJPY: fx('USDJPY', 'JPY', 0.01),
  GBPJPY: fx('GBPJPY', 'JPY', 0.01),
  XAUUSD: { symbol: 'XAUUSD', quoteCurrency: 'USD', pointSize: 0.01, contractSize: 100, minLot: 0.01, lotStep: 0.01, maxLot: 50 },
  XAGUSD: { symbol: 'XAGUSD', quoteCurrency: 'USD', pointSize: 0.001, contractSize: 5_000, minLot: 0.01, lotStep: 0.01, maxLot: 50 },
};

/** Value of a 1-point move for 1.0 lot, in the instrument's quote currency. */
export const valuePerPointInQuote = (p: InstrumentProfile): number => Number((p.contractSize * p.pointSize).toFixed(10));
