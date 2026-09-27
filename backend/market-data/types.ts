import type { Timeframe } from '../../shared/domain';

/** One OHLCV bar. `time` is the bar OPEN time in UTC (ISO-8601). */
export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface CandleSeries {
  symbol: string;
  providerSymbol: string;
  timeframe: Timeframe;
  provider: string;
  /** Closed candles only, oldest first. The still-forming bar is excluded. */
  candles: Candle[];
  /** Open time of the most recent closed candle. */
  lastCandleTime: string | null;
  fetchedAt: string;
  stale: boolean;
  staleReason: string | null;
}

export interface Quote {
  symbol: string;
  price: number;
  time: string;
  provider: string;
}

export interface SymbolInfo {
  symbol: string;
  providerSymbol: string;
  description: string;
  assetClass: 'forex' | 'metal' | 'index' | 'crypto' | 'commodity' | 'other';
}

/**
 * A source of real market data. Implementations MUST NOT synthesise prices:
 * when data cannot be obtained they throw a MarketDataError.
 */
export interface MarketDataProvider {
  readonly id: string;
  readonly configured: boolean;
  /** Raw candles (may include the forming bar), oldest first. */
  fetchCandles(providerSymbol: string, timeframe: Timeframe, limit: number): Promise<Candle[]>;
  fetchQuote(providerSymbol: string): Promise<{ price: number; time: string }>;
}
