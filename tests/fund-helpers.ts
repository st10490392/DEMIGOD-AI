import type { Candle } from '../backend/market-data/types';

const MIN15 = 15 * 60_000;

/** Last candle of the base scenario opens at 2026-12-07 08:30 UTC (10:30 SAST, inside the London Kill Zone). */
export const SETUP_OPEN_MS = Date.UTC(2026, 11, 7, 8, 30);
export const N_BASE = 700;

const START_MS = SETUP_OPEN_MS - (N_BASE - 1) * MIN15;
const idxAt = (utcH: number, utcM: number, day = 7): number => (Date.UTC(2026, 11, day, utcH, utcM) - START_MS) / MIN15;

interface Ohlc {
  open: number;
  high: number;
  low: number;
  close: number;
}

const mirrorPrice = (p: number): number => 2.2 - p;

/**
 * Quiet market around 1.1000 with small candles (ATR ≈ 0.0006) and ONE planted setup:
 *   Asia low planted at 03:00 UTC → sweep candle 08:00 → displacement candle 08:15 → FVG completes 08:30.
 * `mirror` flips prices around 1.1 to produce the SELL version (Asia high swept).
 * `tail` candles are appended after the setup candle (08:45 onward, 15-minute spacing).
 */
export function buildScenario(opts: { mirror?: boolean; tail?: Ohlc[] } = {}): Candle[] {
  const out: Ohlc[] = [];
  let prevClose = 1.1;
  for (let i = 0; i < N_BASE; i++) {
    const close = 1.1 + 0.0002 * Math.sin(i * 0.37);
    out.push({ open: prevClose, close, high: Math.max(prevClose, close) + 0.0002, low: Math.min(prevClose, close) - 0.0002 });
    prevClose = close;
  }
  out[idxAt(3, 0)]!.low = 1.099;
  out[idxAt(8, 0)] = { open: 1.0999, high: 1.1, low: 1.0985, close: 1.0997 };
  out[idxAt(8, 15)] = { open: 1.0997, high: 1.1016, low: 1.0996, close: 1.1015 };
  out[idxAt(8, 30)] = { open: 1.1016, high: 1.1022, low: 1.1005, close: 1.102 };
  out.push(...(opts.tail ?? []));
  return out.map((k, i) => {
    const m = opts.mirror;
    return {
      time: new Date(START_MS + i * MIN15).toISOString(),
      open: m ? mirrorPrice(k.open) : k.open,
      high: m ? mirrorPrice(k.low) : k.high,
      low: m ? mirrorPrice(k.high) : k.low,
      close: m ? mirrorPrice(k.close) : k.close,
      volume: 100,
    };
  });
}

/** Higher-timeframe series with a steady trend (up or down) for bias scoring. */
export function trendSeries(dir: 'up' | 'down', n = 60): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const px = dir === 'up' ? 1.0 + 0.002 * i : 1.2 - 0.002 * i;
    return { time: new Date(Date.UTC(2026, 10, 1) + i * 3_600_000).toISOString(), open: px, high: px + 0.001, low: px - 0.001, close: px + 0.0005 * (dir === 'up' ? 1 : -1), volume: 1 };
  });
}

export const closeOf = (c: Candle): Date => new Date(Date.parse(c.time) + MIN15);
