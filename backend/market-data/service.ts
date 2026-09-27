import { TIMEFRAME_MINUTES, type Timeframe } from '../../shared/domain';
import { AppError } from '../errors';
import type { CandleSeries, MarketDataProvider, Quote, SymbolInfo } from './types';

/** Default DEMIGOD symbol → provider symbol mapping (Twelve Data conventions). Overridable via MARKET_DATA_SYMBOL_MAP. */
export const DEFAULT_SYMBOLS: SymbolInfo[] = [
  { symbol: 'EURUSD', providerSymbol: 'EUR/USD', description: 'Euro / US Dollar', assetClass: 'forex' },
  { symbol: 'GBPUSD', providerSymbol: 'GBP/USD', description: 'British Pound / US Dollar', assetClass: 'forex' },
  { symbol: 'USDJPY', providerSymbol: 'USD/JPY', description: 'US Dollar / Japanese Yen', assetClass: 'forex' },
  { symbol: 'GBPJPY', providerSymbol: 'GBP/JPY', description: 'British Pound / Japanese Yen', assetClass: 'forex' },
  { symbol: 'AUDUSD', providerSymbol: 'AUD/USD', description: 'Australian Dollar / US Dollar', assetClass: 'forex' },
  { symbol: 'USDCAD', providerSymbol: 'USD/CAD', description: 'US Dollar / Canadian Dollar', assetClass: 'forex' },
  { symbol: 'USDZAR', providerSymbol: 'USD/ZAR', description: 'US Dollar / South African Rand', assetClass: 'forex' },
  { symbol: 'XAUUSD', providerSymbol: 'XAU/USD', description: 'Gold / US Dollar', assetClass: 'metal' },
  { symbol: 'XAGUSD', providerSymbol: 'XAG/USD', description: 'Silver / US Dollar', assetClass: 'metal' },
  { symbol: 'NAS100', providerSymbol: 'NDX', description: 'Nasdaq 100 index', assetClass: 'index' },
  { symbol: 'US30', providerSymbol: 'DJI', description: 'Dow Jones Industrial Average', assetClass: 'index' },
  { symbol: 'SPX500', providerSymbol: 'SPX', description: 'S&P 500 index', assetClass: 'index' },
  { symbol: 'BTCUSD', providerSymbol: 'BTC/USD', description: 'Bitcoin / US Dollar', assetClass: 'crypto' },
  { symbol: 'ETHUSD', providerSymbol: 'ETH/USD', description: 'Ethereum / US Dollar', assetClass: 'crypto' },
];

export interface MarketDataOptions {
  staleAfterCandles: number;
  symbolOverrides?: Record<string, string>;
  now?: () => Date;
}

/**
 * Market-data service: symbol resolution, closed-candle filtering, stale-data detection.
 * Never fabricates data — all failures surface as typed errors.
 */
export class MarketDataService {
  private readonly symbols: Map<string, SymbolInfo>;
  private readonly now: () => Date;

  constructor(
    readonly provider: MarketDataProvider,
    private readonly opts: MarketDataOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
    this.symbols = new Map(DEFAULT_SYMBOLS.map((s) => [s.symbol, { ...s }]));
    for (const [sym, providerSymbol] of Object.entries(opts.symbolOverrides ?? {})) {
      const key = sym.toUpperCase();
      const existing = this.symbols.get(key);
      this.symbols.set(key, existing ? { ...existing, providerSymbol } : { symbol: key, providerSymbol, description: key, assetClass: 'other' });
    }
  }

  get configured(): boolean {
    return this.provider.configured;
  }

  listSymbols(): SymbolInfo[] {
    return [...this.symbols.values()];
  }

  resolve(symbol: string): SymbolInfo {
    const info = this.symbols.get(symbol.toUpperCase());
    if (!info) throw new AppError('UNSUPPORTED_SYMBOL', `${symbol} is not in the DEMIGOD symbol list. Add it via MARKET_DATA_SYMBOL_MAP.`);
    return info;
  }

  async getCandles(symbol: string, timeframe: Timeframe, limit = 300): Promise<CandleSeries> {
    const info = this.resolve(symbol);
    const raw = await this.provider.fetchCandles(info.providerSymbol, timeframe, limit + 1);
    const tfMs = TIMEFRAME_MINUTES[timeframe] * 60_000;
    const nowMs = this.now().getTime();
    // Strategies only see closed candles: drop any bar whose close time is in the future.
    const candles = raw.filter((c) => Date.parse(c.time) + tfMs <= nowMs).slice(-limit);
    const last = candles.at(-1) ?? null;
    let stale = false;
    let staleReason: string | null = null;
    if (!last) {
      stale = true;
      staleReason = 'Provider returned no closed candles.';
    } else {
      const ageMs = nowMs - (Date.parse(last.time) + tfMs);
      if (ageMs > this.opts.staleAfterCandles * tfMs) {
        stale = true;
        staleReason = `Latest closed ${timeframe} candle closed ${Math.round(ageMs / 60_000)} min ago (market closed or feed delayed).`;
      }
    }
    return {
      symbol: info.symbol,
      providerSymbol: info.providerSymbol,
      timeframe,
      provider: this.provider.id,
      candles,
      lastCandleTime: last?.time ?? null,
      fetchedAt: new Date(nowMs).toISOString(),
      stale,
      staleReason,
    };
  }

  async getQuote(symbol: string): Promise<Quote> {
    const info = this.resolve(symbol);
    const q = await this.provider.fetchQuote(info.providerSymbol);
    return { symbol: info.symbol, price: q.price, time: q.time, provider: this.provider.id };
  }
}
