// ============================================================================
// DEMIGOD-LSDF-v1.0 — Liquidity Sweep → Displacement → Fair Value Gap
// ============================================================================
// Implements the owner's forward-tested rules (see fund/strategies/lsdf-v1.md).
// Pure and deterministic: no I/O, no clock (uses ctx.now), no randomness.
//
// Entry timeframes: M5 / M15. Bias timeframes: D1 / H4 / H1.
//
// Model
//   1. SWEEP        price wicks beyond a tracked liquidity pool and closes back
//                   inside within 1–3 candles.
//   2. DISPLACEMENT within 1–3 candles of the sweep an impulsive candle in the
//                   reversal direction with body > 1.3 × ATR(14) leaves a valid
//                   3-candle Fair Value Gap.
//   3. ENTRY        limit order at the FVG midpoint (or proximal edge).
//                   STOP just past the sweep extreme + ATR buffer, TARGET 2.0R.
//                   Order is cancelled if price runs to 1.5R without a pullback
//                   or when the session window ends.
//
// INTERPRETATIONS (the rules left these open — confirm or change them):
//   - The "impulsive candle" is the MIDDLE candle of the 3-candle FVG
//     (candle d), so the gap is candle[d-1] vs candle[d+1].
//   - ATR(14) is the simple mean of True Range over 14 candles.
//   - Stop buffer = 0.25 × ATR(14). (Owner wrote "+ ATR buffer" without a size.)
//   - Equal highs/lows: two swing points (2-candle fractal) within 0.15 × ATR.
//   - HTF bias per timeframe: close vs EMA(20) AND EMA(20) slope over 5 candles.
//   - Pool clock times live in backend/fund/sessions.ts (POOL_SESSIONS).
//   - A pool counts only for its FIRST sweep after it forms.
//
// Any change to rules or parameters MUST bump `version`.
// ============================================================================

import type { Timeframe } from '../../shared/domain';
import { activeWindow, MS_DAY, MS_MIN, POOL_SESSIONS, sastToUtcMinute, windowEndTime } from '../fund/sessions';
import type { Candle } from '../market-data/types';
import { noTrade, type StrategyContext, type StrategyEngine, type StrategyResult } from './contract';

export interface LsdfParams {
  atrPeriod: number;
  /** Displacement candle body must exceed this × ATR. */
  displacementAtrMult: number;
  /** Max candles from the sweep candle to the candle that closes back inside. */
  reclaimMaxCandles: number;
  /** Max candles from the sweep candle to the displacement candle. */
  displacementMaxCandles: number;
  /** Stop buffer beyond the sweep extreme, in ATR. */
  stopAtrBuffer: number;
  /** Take-profit in R. */
  rr: number;
  /** Cancel the pending order if price runs this many R without pulling back. */
  cancelAtR: number;
  entryMode: 'MIDPOINT' | 'PROXIMAL';
  /** Equal high/low tolerance in ATR. */
  eqTolAtr: number;
  /** Candles scanned back for equal highs/lows. */
  swingLookback: number;
  /** Candles each side that define a swing point. */
  swingWing: number;
  /** Newest FVG-completion candle may be at most this many candles old. */
  maxSetupAgeCandles: number;
  emaPeriod: number;
}

export const LSDF_DEFAULTS: Readonly<LsdfParams> = {
  atrPeriod: 14,
  displacementAtrMult: 1.3,
  reclaimMaxCandles: 3,
  displacementMaxCandles: 3,
  stopAtrBuffer: 0.25,
  rr: 2.0,
  cancelAtR: 1.5,
  entryMode: 'MIDPOINT',
  eqTolAtr: 0.15,
  swingLookback: 96,
  swingWing: 2,
  maxSetupAgeCandles: 12,
  emaPeriod: 20,
};

type Side = 'BUY' | 'SELL';
type Bias = 'BULL' | 'BEAR' | 'NEUTRAL' | 'UNKNOWN';

interface Pool {
  name: string;
  kind: 'BSL' | 'SSL';
  level: number;
  /** Significance points 0–2. */
  tier: number;
  /** Candles at or after this time count as having touched the pool. */
  liveFromMs: number;
}

export function trueRanges(c: readonly Candle[]): number[] {
  return c.map((k, i) => {
    if (i === 0) return k.high - k.low;
    const pc = c[i - 1]!.close;
    return Math.max(k.high - k.low, Math.abs(k.high - pc), Math.abs(k.low - pc));
  });
}

export function atrSeries(c: readonly Candle[], period: number): number[] {
  const tr = trueRanges(c);
  const out: number[] = new Array(c.length).fill(Number.NaN);
  let sum = 0;
  for (let i = 0; i < tr.length; i++) {
    sum += tr[i]!;
    if (i >= period) sum -= tr[i - period]!;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function emaSeries(values: readonly number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1]! * (1 - k)));
  return out;
}

export function htfBias(candles: readonly Candle[] | undefined, emaPeriod = 20): Bias {
  if (!candles || candles.length < emaPeriod + 10) return 'UNKNOWN';
  const closes = candles.map((c) => c.close);
  const ema = emaSeries(closes, emaPeriod);
  const last = ema[ema.length - 1]!;
  const prev = ema[ema.length - 6]!;
  const close = closes[closes.length - 1]!;
  if (close > last && last > prev) return 'BULL';
  if (close < last && last < prev) return 'BEAR';
  return 'NEUTRAL';
}

const round = (n: number): number => Number(n.toFixed(8));

function buildPools(c: readonly Candle[], t: readonly number[], atr: readonly number[], s: number, p: LsdfParams): Pool[] {
  const pools: Pool[] = [];
  const ref = t[s]!;
  const dayStart = Math.floor(ref / MS_DAY) * MS_DAY;

  // Previous trading day high/low (UTC calendar day).
  let prevDay: number | null = null;
  let pdh = -Infinity;
  let pdl = Infinity;
  for (let j = s - 1; j >= 0; j--) {
    const day = Math.floor(t[j]! / MS_DAY);
    if (day * MS_DAY >= dayStart) continue;
    if (prevDay === null) prevDay = day;
    if (day !== prevDay) break;
    pdh = Math.max(pdh, c[j]!.high);
    pdl = Math.min(pdl, c[j]!.low);
  }
  if (prevDay !== null) {
    pools.push({ name: 'PDH', kind: 'BSL', level: pdh, tier: 2, liveFromMs: dayStart });
    pools.push({ name: 'PDL', kind: 'SSL', level: pdl, tier: 2, liveFromMs: dayStart });
  }

  // Session ranges that have completed before the sweep candle.
  const sessions: Array<[string, { startSast: number; endSast: number }]> = [
    ['Asia', POOL_SESSIONS.ASIA],
    ['London', POOL_SESSIONS.LONDON],
    ['NYSE OR', POOL_SESSIONS.NYSE_OR],
  ];
  for (const [label, def] of sessions) {
    const start = dayStart + sastToUtcMinute(def.startSast) * MS_MIN;
    const end = dayStart + sastToUtcMinute(def.endSast) * MS_MIN;
    if (ref < end) continue;
    let hi = -Infinity;
    let lo = Infinity;
    let seen = false;
    for (let j = s - 1; j >= 0 && t[j]! >= start; j--) {
      if (t[j]! >= end) continue;
      seen = true;
      hi = Math.max(hi, c[j]!.high);
      lo = Math.min(lo, c[j]!.low);
    }
    if (!seen) continue;
    pools.push({ name: `${label} H`, kind: 'BSL', level: hi, tier: 1, liveFromMs: end });
    pools.push({ name: `${label} L`, kind: 'SSL', level: lo, tier: 1, liveFromMs: end });
  }

  // Equal highs / equal lows from swing points.
  const wing = p.swingWing;
  const a = atr[s - 1];
  if (a !== undefined && Number.isFinite(a)) {
    const tol = p.eqTolAtr * a;
    const from = Math.max(wing, s - p.swingLookback);
    const swingHighs: number[] = [];
    const swingLows: number[] = [];
    for (let j = from; j <= s - 1 - wing; j++) {
      let isHigh = true;
      let isLow = true;
      for (let w = 1; w <= wing; w++) {
        if (!(c[j]!.high > c[j - w]!.high && c[j]!.high > c[j + w]!.high)) isHigh = false;
        if (!(c[j]!.low < c[j - w]!.low && c[j]!.low < c[j + w]!.low)) isLow = false;
      }
      if (isHigh) swingHighs.push(j);
      if (isLow) swingLows.push(j);
    }
    const seenLevels = new Set<string>();
    for (let x = 1; x < swingHighs.length; x++) {
      for (let y = 0; y < x; y++) {
        const hy = c[swingHighs[y]!]!.high;
        const hx = c[swingHighs[x]!]!.high;
        if (Math.abs(hx - hy) <= tol) {
          const level = Math.max(hx, hy);
          const key = `H${level}`;
          if (!seenLevels.has(key)) {
            seenLevels.add(key);
            pools.push({ name: 'EQH', kind: 'BSL', level, tier: 1, liveFromMs: t[swingHighs[x]! + 1]! });
          }
        }
      }
    }
    for (let x = 1; x < swingLows.length; x++) {
      for (let y = 0; y < x; y++) {
        const ly = c[swingLows[y]!]!.low;
        const lx = c[swingLows[x]!]!.low;
        if (Math.abs(lx - ly) <= tol) {
          const level = Math.min(lx, ly);
          const key = `L${level}`;
          if (!seenLevels.has(key)) {
            seenLevels.add(key);
            pools.push({ name: 'EQL', kind: 'SSL', level, tier: 1, liveFromMs: t[swingLows[x]! + 1]! });
          }
        }
      }
    }
  }
  return pools;
}

interface Setup {
  side: Side;
  pool: Pool;
  s: number;
  d: number;
  i: number;
  fvgLow: number;
  fvgHigh: number;
  entry: number;
  stop: number;
  target: number;
  risk: number;
  extreme: number;
  dispRatio: number;
  atr: number;
}

export interface LsdfDiagnostics {
  poolsTracked: number;
  sweeps: number;
  displacements: number;
  filledOrRan: number;
}

export function createLsdfStrategy(overrides: Partial<LsdfParams> = {}): StrategyEngine {
  const p: LsdfParams = { ...LSDF_DEFAULTS, ...overrides };
  const paramsId = Object.entries(p).map(([k, v]) => `${k}=${v}`).join(';');

  const engine: StrategyEngine = {
    id: 'demigod-lsdf',
    version: 'DEMIGOD-LSDF-v1.0',
    name: 'DEMIGOD Liquidity Sweep → Displacement → FVG',
    description:
      'Sweep of a tracked liquidity pool, impulsive displacement leaving a Fair Value Gap, limit entry on the retest, stop past the sweep extreme, 2R target. Trades only inside the London and NYSE execution windows.',
    placeholder: false,
    supportedTimeframes: ['M5', 'M15'] as Timeframe[],
    minCandles: 600,
    higherTimeframes: ['D1', 'H4', 'H1'] as Timeframe[],
    evaluate(ctx: StrategyContext): StrategyResult {
      const win = activeWindow(ctx.now);
      if (!win) return noTrade(engine, ctx, ['Outside the execution windows (London Kill Zone 09:45–12:00, NYSE window 16:30–18:00 SAST); no new entries.']);

      const c = ctx.candles;
      const n = c.length;
      if (n < engine.minCandles) throw new Error(`LSDF needs ${engine.minCandles} closed candles, got ${n}.`);
      const t = c.map((k) => Date.parse(k.time));
      const atr = atrSeries(c, p.atrPeriod);

      const diag: LsdfDiagnostics = { poolsTracked: 0, sweeps: 0, displacements: 0, filledOrRan: 0 };
      const found: Setup[] = [];

      const firstS = Math.max(p.atrPeriod + 2, n - 1 - p.maxSetupAgeCandles - p.displacementMaxCandles - 1);
      for (let s = firstS; s <= n - 3; s++) {
        const pools = buildPools(c, t, atr, s, p);
        diag.poolsTracked += pools.length;
        for (const pool of pools) {
          const bsl = pool.kind === 'BSL';
          const cs = c[s]!;
          if (bsl ? !(cs.high > pool.level) : !(cs.low < pool.level)) continue;
          // First sweep only: nothing since the pool formed may already have traded through it.
          let consumed = false;
          for (let j = s - 1; j >= 0 && t[j]! >= pool.liveFromMs; j--) {
            if (bsl ? c[j]!.high > pool.level : c[j]!.low < pool.level) {
              consumed = true;
              break;
            }
          }
          if (consumed) continue;
          // Reclaim: a candle closes back inside within the allowed number of candles.
          let k = -1;
          for (let j = s; j <= Math.min(s + p.reclaimMaxCandles - 1, n - 1); j++) {
            if (bsl ? c[j]!.close < pool.level : c[j]!.close > pool.level) {
              k = j;
              break;
            }
          }
          if (k < 0) continue;
          diag.sweeps++;
          // Displacement + FVG.
          for (let d = Math.max(s + 1, k); d <= Math.min(s + p.displacementMaxCandles, n - 2); d++) {
            const cd = c[d]!;
            const a = atr[d]!;
            if (!Number.isFinite(a) || a <= 0) continue;
            const body = bsl ? cd.open - cd.close : cd.close - cd.open;
            if (!(body > p.displacementAtrMult * a)) continue;
            const i = d + 1;
            const before = c[d - 1]!;
            const after = c[i]!;
            let fvgLow: number;
            let fvgHigh: number;
            if (bsl) {
              if (!(after.high < before.low)) continue; // bearish FVG
              fvgLow = after.high;
              fvgHigh = before.low;
            } else {
              if (!(after.low > before.high)) continue; // bullish FVG
              fvgLow = before.high;
              fvgHigh = after.low;
            }
            diag.displacements++;
            let extreme = bsl ? -Infinity : Infinity;
            for (let j = s; j <= d; j++) extreme = bsl ? Math.max(extreme, c[j]!.high) : Math.min(extreme, c[j]!.low);
            const mid = (fvgLow + fvgHigh) / 2;
            const entry = p.entryMode === 'MIDPOINT' ? mid : bsl ? fvgLow : fvgHigh;
            const buffer = p.stopAtrBuffer * a;
            const stop = bsl ? extreme + buffer : extreme - buffer;
            const risk = Math.abs(entry - stop);
            if (!(risk > 0)) continue;
            const target = bsl ? entry - p.rr * risk : entry + p.rr * risk;
            if (target <= 0 || stop <= 0) continue;
            // Is the pending order still live at the latest closed candle?
            const runPrice = bsl ? entry - p.cancelAtR * risk : entry + p.cancelAtR * risk;
            let dead = false;
            for (let j = i; j <= n - 1; j++) {
              const cj = c[j]!;
              // The order only exists once candle i has closed, so candle i itself cannot fill it
              // (it matters for PROXIMAL entries, where the gap edge equals candle i's low/high).
              const touched = j > i && (bsl ? cj.high >= entry : cj.low <= entry);
              const ran = bsl ? cj.low <= runPrice : cj.high >= runPrice;
              if (touched || ran) {
                dead = true;
                break;
              }
            }
            if (dead) {
              diag.filledOrRan++;
              break;
            }
            if (n - 1 - i > p.maxSetupAgeCandles) break;
            found.push({ side: bsl ? 'SELL' : 'BUY', pool, s, d, i, fvgLow, fvgHigh, entry, stop, target, risk, extreme, dispRatio: body / a, atr: a });
            break;
          }
        }
      }

      if (found.length === 0) {
        return noTrade(engine, ctx, [
          `No live sweep → displacement → FVG setup (pools tracked ${diag.poolsTracked}, sweeps ${diag.sweeps}, displacements with FVG ${diag.displacements}, already filled/ran ${diag.filledOrRan}).`,
        ]);
      }

      const bias = { D1: htfBias(ctx.higherTimeframes.D1, p.emaPeriod), H4: htfBias(ctx.higherTimeframes.H4, p.emaPeriod), H1: htfBias(ctx.higherTimeframes.H1, p.emaPeriod) };
      const scored = found.map((st) => {
        const want: Bias = st.side === 'BUY' ? 'BULL' : 'BEAR';
        const parts = {
          pool: st.pool.tier,
          displacement: st.dispRatio >= 1.8 ? 2 : 1,
          htfD1: bias.D1 === want ? 2 : 0,
          htfH4: bias.H4 === want ? 1 : 0,
          htfH1: bias.H1 === want ? 1 : 0,
        };
        const base = parts.pool + parts.displacement + parts.htfD1 + parts.htfH4 + parts.htfH1;
        return { st, parts, base };
      });
      // Newest setup first; higher score breaks ties.
      scored.sort((x, y) => y.st.i - x.st.i || y.base - x.base);
      const { st, parts, base } = scored[0]!;

      const reasons = [
        `${st.pool.kind === 'BSL' ? 'Buy-side' : 'Sell-side'} liquidity (${st.pool.name} ${round(st.pool.level)}) swept, price closed back inside.`,
        `Displacement ${st.dispRatio.toFixed(2)}× ATR left a ${st.side === 'BUY' ? 'bullish' : 'bearish'} FVG ${round(st.fvgLow)}–${round(st.fvgHigh)}.`,
        `Limit at FVG ${p.entryMode === 'MIDPOINT' ? 'midpoint' : 'proximal edge'}; stop past the sweep extreme ${round(st.extreme)} + ${p.stopAtrBuffer}×ATR; target ${p.rr}R.`,
        `HTF bias D1 ${bias.D1}, H4 ${bias.H4}, H1 ${bias.H1}. Base score ${base}/8 (SMT adds up to 2 outside the engine).`,
        `Window: ${win.label}.`,
      ];

      return {
        strategyId: engine.id,
        strategyVersion: engine.version,
        symbol: ctx.symbol,
        timeframe: ctx.timeframe,
        direction: st.side,
        entry: round(st.entry),
        stopLoss: round(st.stop),
        takeProfits: [round(st.target)],
        riskReward: p.rr,
        confidence: base * 10,
        setupReasons: reasons,
        invalidationReason: `Cancel if price reaches ${round(st.side === 'BUY' ? st.entry + p.cancelAtR * st.risk : st.entry - p.cancelAtR * st.risk)} (${p.cancelAtR}R) without pulling back, or when the ${win.label} ends.`,
        candleTime: c[st.i]!.time,
        detectedAt: ctx.now.toISOString(),
        status: 'CANDIDATE',
        evidence: {
          orderType: 'LIMIT',
          windowId: win.id,
          expiresAt: windowEndTime(ctx.now, win).toISOString(),
          cancelAtPrice: round(st.side === 'BUY' ? st.entry + p.cancelAtR * st.risk : st.entry - p.cancelAtR * st.risk),
          pool: { name: st.pool.name, kind: st.pool.kind, level: round(st.pool.level) },
          sweepTime: c[st.s]!.time,
          displacementTime: c[st.d]!.time,
          fvgTime: c[st.i]!.time,
          fvg: { low: round(st.fvgLow), high: round(st.fvgHigh), mid: round((st.fvgLow + st.fvgHigh) / 2) },
          sweepExtreme: round(st.extreme),
          riskDistance: round(st.risk),
          atr: round(st.atr),
          htfBias: bias,
          scoreBase8: base,
          scoreParts: parts,
          paramsId,
        },
      };
    },
  };
  return engine;
}

export const lsdfV1Strategy: StrategyEngine = createLsdfStrategy();
