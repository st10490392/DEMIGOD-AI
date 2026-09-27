import type { Timeframe } from '../../shared/domain';
import { AppError } from '../errors';
import type { Candle, MarketDataProvider } from './types';

/** Used whenever no provider is configured. Always reports MARKET DATA NOT CONFIGURED — never fake prices. */
export class NotConfiguredMarketDataProvider implements MarketDataProvider {
  readonly id = 'none';
  readonly configured = false;
  async fetchCandles(): Promise<Candle[]> {
    throw new AppError('MARKET_DATA_NOT_CONFIGURED', 'MARKET DATA NOT CONFIGURED — no live market-data provider is configured on this server.');
  }
  async fetchQuote(): Promise<{ price: number; time: string }> {
    throw new AppError('MARKET_DATA_NOT_CONFIGURED', 'MARKET DATA NOT CONFIGURED — no live market-data provider is configured on this server.');
  }
}

const TD_INTERVAL: Record<Timeframe, string> = { M1: '1min', M5: '5min', M15: '15min', M30: '30min', H1: '1h', H4: '4h', D1: '1day' };

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Twelve Data REST adapter (https://twelvedata.com). Requires TWELVEDATA_API_KEY.
 * Symbol coverage (indices such as NAS100) depends on the owner's Twelve Data plan.
 */
export class TwelveDataProvider implements MarketDataProvider {
  readonly id = 'twelvedata';
  readonly configured: boolean;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private readonly baseUrl = 'https://api.twelvedata.com',
  ) {
    this.configured = apiKey.length > 0;
  }

  private async get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    if (!this.configured) throw new AppError('MARKET_DATA_NOT_CONFIGURED', 'MARKET DATA NOT CONFIGURED — TWELVEDATA_API_KEY is not set.');
    const qs = new URLSearchParams({ ...params, apikey: this.apiKey });
    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}?${qs}`, { signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new AppError('MARKET_DATA_UNAVAILABLE', `Market-data provider unreachable: ${(e as Error).name}.`);
    }
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new AppError('MARKET_DATA_UNAVAILABLE', `Market-data provider returned an unreadable response (HTTP ${res.status}).`);
    }
    if (!res.ok || body.status === 'error') {
      const code = Number(body.code ?? res.status);
      const msg = typeof body.message === 'string' ? body.message.slice(0, 200) : `HTTP ${res.status}`;
      if (code === 400 || code === 404) throw new AppError('UNSUPPORTED_SYMBOL', `Provider rejected the request: ${msg}`);
      throw new AppError('MARKET_DATA_UNAVAILABLE', `Market-data provider error (${code}): ${msg}`);
    }
    return body;
  }

  async fetchCandles(providerSymbol: string, timeframe: Timeframe, limit: number): Promise<Candle[]> {
    const body = await this.get('/time_series', {
      symbol: providerSymbol,
      interval: TD_INTERVAL[timeframe],
      outputsize: String(Math.min(Math.max(limit, 1), 5000)),
      timezone: 'UTC',
      order: 'ASC',
    });
    const values = body.values;
    if (!Array.isArray(values)) throw new AppError('MARKET_DATA_UNAVAILABLE', 'Provider response contained no candle data.');
    const candles: Candle[] = [];
    for (const v of values as Record<string, string>[]) {
      const time = parseProviderTime(v.datetime);
      const c: Candle = { time, open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close), volume: v.volume !== undefined ? Number(v.volume) : null };
      if (![c.open, c.high, c.low, c.close].every((n) => Number.isFinite(n) && n > 0) || c.high < c.low) {
        throw new AppError('MARKET_DATA_UNAVAILABLE', `Provider returned a malformed candle at ${v.datetime}.`);
      }
      candles.push(c);
    }
    return candles.sort((a, b) => a.time.localeCompare(b.time));
  }

  async fetchQuote(providerSymbol: string): Promise<{ price: number; time: string }> {
    const body = await this.get('/quote', { symbol: providerSymbol, timezone: 'UTC' });
    const price = Number(body.close);
    const ts = Number(body.timestamp);
    if (!Number.isFinite(price) || price <= 0) throw new AppError('MARKET_DATA_UNAVAILABLE', 'Provider returned no valid price.');
    return { price, time: Number.isFinite(ts) ? new Date(ts * 1000).toISOString() : parseProviderTime(String(body.datetime)) };
  }
}

function parseProviderTime(s: string): string {
  // Twelve Data returns "YYYY-MM-DD HH:mm:ss" or "YYYY-MM-DD" in the requested timezone (UTC).
  const iso = s.includes(' ') ? s.replace(' ', 'T') + 'Z' : `${s}T00:00:00Z`;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new AppError('MARKET_DATA_UNAVAILABLE', `Provider returned an invalid timestamp: ${s}`);
  return new Date(t).toISOString();
}
