import { INSTRUMENT_PROFILES, valuePerPointInQuote } from '../../shared/instruments';
import type { InstrumentSpec } from '../../shared/risk';
import { isAppError } from '../errors';
import type { MarketDataService } from './service';

export interface ResolvedInstrument {
  symbol: string;
  spec: InstrumentSpec | null;
  quoteCurrency: string | null;
  accountCurrency: string;
  /** Quote→account conversion rate used (1 when the currencies match). */
  conversionRate: number | null;
  conversionSource: 'SAME_CURRENCY' | 'MARKET_QUOTE' | null;
  notes: string[];
}

/**
 * Resolves the instrument specification needed for position sizing, including converting the
 * point value into the account currency from a REAL quote when currencies differ.
 * Never guesses a conversion rate: without market data, sizing is left to the user.
 */
export class InstrumentService {
  constructor(private readonly marketData: MarketDataService) {}

  async resolve(symbolIn: string, accountCurrencyIn: string): Promise<ResolvedInstrument> {
    const symbol = symbolIn.toUpperCase();
    const accountCurrency = accountCurrencyIn.toUpperCase();
    const base: ResolvedInstrument = { symbol, spec: null, quoteCurrency: null, accountCurrency, conversionRate: null, conversionSource: null, notes: [] };
    const profile = INSTRUMENT_PROFILES[symbol];
    if (!profile) {
      base.notes.push(`No standard contract specification for ${symbol}; enter your broker's value per point to size positions.`);
      return base;
    }
    base.quoteCurrency = profile.quoteCurrency;
    const specBase = { pointSize: profile.pointSize, minLot: profile.minLot, lotStep: profile.lotStep, maxLot: profile.maxLot };
    base.notes.push(`Typical specification (${profile.contractSize.toLocaleString('en-US')} units per lot) — verify against your broker's contract specification.`);

    if (profile.quoteCurrency === accountCurrency) {
      return { ...base, spec: { ...specBase, valuePerPointPerLot: valuePerPointInQuote(profile) }, conversionRate: 1, conversionSource: 'SAME_CURRENCY' };
    }
    const rate = await this.conversionRate(profile.quoteCurrency, accountCurrency);
    if (rate === null) {
      base.notes.push(`Converting ${profile.quoteCurrency} to ${accountCurrency} needs live market data; position size not calculated.`);
      return { ...base, spec: { ...specBase } };
    }
    return {
      ...base,
      spec: { ...specBase, valuePerPointPerLot: Number((valuePerPointInQuote(profile) * rate).toFixed(6)) },
      conversionRate: rate,
      conversionSource: 'MARKET_QUOTE',
    };
  }

  /** Units of `to` per 1 unit of `from`, from a real quote; null when unavailable. */
  private async conversionRate(from: string, to: string): Promise<number | null> {
    if (!this.marketData.configured) return null;
    const known = new Set(this.marketData.listSymbols().map((s) => s.symbol));
    try {
      if (known.has(`${from}${to}`)) return (await this.marketData.getQuote(`${from}${to}`)).price;
      if (known.has(`${to}${from}`)) return 1 / (await this.marketData.getQuote(`${to}${from}`)).price;
    } catch (e) {
      if (!isAppError(e)) throw e;
    }
    return null;
  }
}
