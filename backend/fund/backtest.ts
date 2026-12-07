// DEMIGOD Fund — event-driven backtester for the LSDF engine (or any StrategyEngine
// that emits LIMIT candidates). Pure and deterministic.
//
// Fill rules (deliberately pessimistic):
//   - A pending LIMIT fills when a later candle trades through its price.
//   - On the candle that fills, only the stop is checked (a target hit on the
//     same candle is NOT credited). If both stop and target are touched on any
//     later candle, the stop wins.
//   - Costs: round-trip spread + slippage in price units, × costMultiplier,
//     converted to R and subtracted from every trade.
// Account rules applied while testing: one open trade, one trade per session
// window, 1% daily loss, 5% total-drawdown kill switch (same code as the Shield).

import type { Timeframe } from '../../shared/domain';
import type { Candle } from '../market-data/types';
import type { StrategyEngine, StrategyResult } from '../strategy/contract';
import { atrSeries, htfBias, type LsdfParams } from '../strategy/lsdf-v1';
import { FUND_LIMITS, type FundLimits } from './config';
import { activeWindow, MS_MIN, utcDateKey, windowEndTime, windowInstanceKey } from './sessions';
import { applyClosedTrade, dailyLossPct, newShieldState, rollDay } from './shield';
import { mulberry32 } from './stats';

export const TF_MS: Record<string, number> = { M5: 5 * MS_MIN, M15: 15 * MS_MIN, H1: 60 * MS_MIN, H4: 240 * MS_MIN, D1: 1440 * MS_MIN };

export interface CostModel {
  spread: number;
  slippage: number;
}

export type Regime = 'BULL' | 'BEAR' | 'CHOP';

export interface HtfData {
  D1?: Candle[];
  H4?: Candle[];
  H1?: Candle[];
}

export interface BacktestConfig {
  symbol: string;
  timeframe: 'M5' | 'M15';
  candles: Candle[];
  htf: HtfData;
  strategy: StrategyEngine;
  cost: CostModel;
  /** 1 = real costs, 2 = gate-2 stress test. */
  costMultiplier: number;
  limits?: FundLimits;
  /** Only evaluate candles that close inside [fromMs, toMs). */
  fromMs?: number;
  toMs?: number;
  /** Ignore candidates whose engine base score (confidence / 10) is below this. */
  minBaseScore?: number;
  /** Apply daily-loss and kill-switch rules while testing. Default true. */
  applyShield?: boolean;
  /** Label stored on each trade, e.g. a params id. */
  runId?: string;
}

export interface BtTrade {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  windowId: string;
  signalTime: string;
  entryTime: string;
  entry: number;
  stop: number;
  target: number;
  exitTime: string;
  exitPrice: number;
  outcome: 'TP' | 'SL';
  riskDistance: number;
  /** ATR(14) at the time of the setup, in price units. */
  atr: number;
  rGross: number;
  costR: number;
  rNet: number;
  baseScore: number;
  regime: Regime;
}

export interface BacktestResult {
  config: { symbol: string; timeframe: string; costMultiplier: number; runId: string };
  trades: BtTrade[];
  cancelledRan: number;
  cancelledWindow: number;
  killed: boolean;
  killReason: string | null;
  candlesEvaluated: number;
}

interface Pending {
  side: 'BUY' | 'SELL';
  entry: number;
  stop: number;
  target: number;
  risk: number;
  runPrice: number;
  expiresMs: number;
  windowId: string;
  windowKey: string;
  signalTime: string;
  baseScore: number;
  regime: Regime;
  atr: number;
}

interface Open extends Pending {
  entryTime: string;
}

/** Index of the last candle in `c` whose close time is at or before `nowMs`, or -1. */
function lastClosedIndex(c: readonly Candle[], tfMs: number, nowMs: number): number {
  let lo = 0;
  let hi = c.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Date.parse(c[mid]!.time) + tfMs <= nowMs) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function sliceHtf(c: Candle[] | undefined, tf: string, nowMs: number, keep = 80): Candle[] | undefined {
  if (!c || c.length === 0) return undefined;
  const idx = lastClosedIndex(c, TF_MS[tf]!, nowMs);
  return idx < 0 ? undefined : c.slice(Math.max(0, idx - keep + 1), idx + 1);
}

export function runBacktest(cfg: BacktestConfig): BacktestResult {
  const limits = cfg.limits ?? FUND_LIMITS;
  const applyShield = cfg.applyShield ?? true;
  const c = cfg.candles;
  const n = c.length;
  const tfMs = TF_MS[cfg.timeframe]!;
  const times = c.map((k) => Date.parse(k.time));
  const costPrice = cfg.costMultiplier * (cfg.cost.spread + cfg.cost.slippage);
  const dollarsPerR = (limits.startBalance * limits.riskPerTradePct) / 100;

  const trades: BtTrade[] = [];
  let pending: Pending | null = null;
  let open: Open | null = null;
  let cancelledRan = 0;
  let cancelledWindow = 0;
  let evaluated = 0;
  const filledWindows = new Set<string>();
  const usedSignals = new Set<string>();
  let shield = newShieldState(new Date(times[0] ?? 0), limits.startBalance, limits);

  const closeTrade = (o: Open, exitPrice: number, outcome: 'TP' | 'SL', exitMs: number): void => {
    const dir = o.side === 'BUY' ? 1 : -1;
    const rGross = ((exitPrice - o.entry) * dir) / o.risk;
    const costR = costPrice / o.risk;
    const rNet = rGross - costR;
    trades.push({
      id: `${cfg.symbol}-${cfg.timeframe}-${trades.length + 1}`,
      symbol: cfg.symbol,
      side: o.side,
      windowId: o.windowId,
      signalTime: o.signalTime,
      entryTime: o.entryTime,
      entry: o.entry,
      stop: o.stop,
      target: o.target,
      exitTime: new Date(exitMs).toISOString(),
      exitPrice,
      outcome,
      riskDistance: o.risk,
      atr: o.atr,
      rGross: Number(rGross.toFixed(4)),
      costR: Number(costR.toFixed(4)),
      rNet: Number(rNet.toFixed(4)),
      baseScore: o.baseScore,
      regime: o.regime,
    });
    shield = applyClosedTrade(shield, rNet * dollarsPerR, new Date(exitMs), limits);
  };

  const start = Math.max(cfg.strategy.minCandles, 1);
  for (let i = start; i < n; i++) {
    const cd = c[i]!;
    const openMs = times[i]!;
    const closeMs = openMs + tfMs;
    if (cfg.fromMs !== undefined && closeMs < cfg.fromMs) continue;
    if (cfg.toMs !== undefined && closeMs >= cfg.toMs) break;
    evaluated++;

    // 1. Manage an open trade with this candle (stop first).
    if (open) {
      const o: Open = open;
      const hitStop = o.side === 'BUY' ? cd.low <= o.stop : cd.high >= o.stop;
      const hitTarget = o.side === 'BUY' ? cd.high >= o.target : cd.low <= o.target;
      if (hitStop) {
        closeTrade(o, o.stop, 'SL', closeMs);
        open = null;
      } else if (hitTarget) {
        closeTrade(o, o.target, 'TP', closeMs);
        open = null;
      }
    }

    // 2. Manage a pending order with this candle.
    if (pending) {
      const p: Pending = pending;
      if (openMs >= p.expiresMs) {
        cancelledWindow++;
        pending = null;
      } else {
        const touched = p.side === 'BUY' ? cd.low <= p.entry : cd.high >= p.entry;
        const ran = p.side === 'BUY' ? cd.high >= p.runPrice : cd.low <= p.runPrice;
        if (touched) {
          filledWindows.add(p.windowKey);
          const o: Open = { ...p, entryTime: new Date(openMs).toISOString() };
          pending = null;
          const stopSameCandle = p.side === 'BUY' ? cd.low <= p.stop : cd.high >= p.stop;
          if (stopSameCandle) closeTrade(o, o.stop, 'SL', closeMs);
          else open = o;
        } else if (ran) {
          cancelledRan++;
          pending = null;
        }
      }
    }

    // 3. Look for a new setup at the close of this candle.
    if (open || pending) continue;
    const now = new Date(closeMs);
    const win = activeWindow(now);
    if (!win) continue;
    if (applyShield) {
      shield = rollDay(shield, now, limits);
      if (shield.killed) break;
      if (dailyLossPct(shield) >= limits.maxDailyLossPct) continue;
    }
    const wKey = windowInstanceKey(now, win);
    if (filledWindows.has(wKey)) continue;

    const slice = c.slice(Math.max(0, i + 1 - 1500), i + 1);
    const result = cfg.strategy.evaluate({
      symbol: cfg.symbol,
      timeframe: cfg.timeframe as Timeframe,
      candles: slice,
      higherTimeframes: {
        D1: sliceHtf(cfg.htf.D1, 'D1', closeMs),
        H4: sliceHtf(cfg.htf.H4, 'H4', closeMs),
        H1: sliceHtf(cfg.htf.H1, 'H1', closeMs),
      },
      now,
    }) as StrategyResult;

    if (result.direction === 'NO_TRADE' || result.entry === null || result.stopLoss === null || result.candleTime === null) continue;
    if (usedSignals.has(result.candleTime)) continue;
    const baseScore = (result.confidence ?? 0) / 10;
    if (cfg.minBaseScore !== undefined && baseScore < cfg.minBaseScore) continue;
    const evidence = (result.evidence ?? {}) as { cancelAtPrice?: number; atr?: number };
    const risk = Math.abs(result.entry - result.stopLoss);
    const side = result.direction;
    usedSignals.add(result.candleTime);
    const d1 = sliceHtf(cfg.htf.D1, 'D1', closeMs);
    const bias = htfBias(d1);
    pending = {
      side,
      entry: result.entry,
      stop: result.stopLoss,
      target: result.takeProfits[0]!,
      risk,
      runPrice: evidence.cancelAtPrice ?? (side === 'BUY' ? result.entry + 1.5 * risk : result.entry - 1.5 * risk),
      expiresMs: windowEndTime(now, win).getTime(),
      windowId: win.id,
      windowKey: wKey,
      signalTime: result.candleTime,
      baseScore,
      atr: evidence.atr ?? risk,
      regime: bias === 'BULL' ? 'BULL' : bias === 'BEAR' ? 'BEAR' : 'CHOP',
    };
  }

  return {
    config: { symbol: cfg.symbol, timeframe: cfg.timeframe, costMultiplier: cfg.costMultiplier, runId: cfg.runId ?? 'default' },
    trades,
    cancelledRan,
    cancelledWindow,
    killed: shield.killed,
    killReason: shield.killReason,
    candlesEvaluated: evaluated,
  };
}

// ---------------------------------------------------------------------------
// Walk-forward: tune on N months, test the next M, roll forward.
// ---------------------------------------------------------------------------

export interface WalkForwardFold {
  trainFrom: string;
  trainTo: string;
  testTo: string;
  chosen: Partial<LsdfParams>;
  trainExpectancyR: number;
  trainTrades: number;
  testTrades: BtTrade[];
}

export interface WalkForwardOptions {
  trainMonths: number;
  testMonths: number;
  /** A tuning candidate needs at least this many training trades to be eligible. */
  minTrainTrades: number;
}

export type StrategyFactory = (overrides: Partial<LsdfParams>) => StrategyEngine;

function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.getTime();
}

export function walkForward(
  base: Omit<BacktestConfig, 'strategy' | 'fromMs' | 'toMs'>,
  make: StrategyFactory,
  grid: Array<Partial<LsdfParams>>,
  opts: WalkForwardOptions = { trainMonths: 12, testMonths: 3, minTrainTrades: 15 },
): { folds: WalkForwardFold[]; testTrades: BtTrade[] } {
  const firstEval = Date.parse(base.candles[make({}).minCandles]?.time ?? base.candles[0]?.time ?? '');
  const last = Date.parse(base.candles[base.candles.length - 1]?.time ?? '');
  const folds: WalkForwardFold[] = [];
  if (!Number.isFinite(firstEval) || !Number.isFinite(last)) return { folds, testTrades: [] };

  let trainFrom = firstEval;
  for (;;) {
    const trainTo = addMonths(trainFrom, opts.trainMonths);
    const testTo = addMonths(trainTo, opts.testMonths);
    if (testTo > last + TF_MS[base.timeframe]!) break;
    let best: { params: Partial<LsdfParams>; exp: number; n: number } | null = null;
    for (const params of grid) {
      const r = runBacktest({ ...base, strategy: make(params), fromMs: trainFrom, toMs: trainTo });
      if (r.trades.length < opts.minTrainTrades) continue;
      const exp = r.trades.reduce((a, t) => a + t.rNet, 0) / r.trades.length;
      if (!best || exp > best.exp) best = { params, exp, n: r.trades.length };
    }
    if (best) {
      const test = runBacktest({ ...base, strategy: make(best.params), fromMs: trainTo, toMs: testTo });
      folds.push({
        trainFrom: new Date(trainFrom).toISOString(),
        trainTo: new Date(trainTo).toISOString(),
        testTo: new Date(testTo).toISOString(),
        chosen: best.params,
        trainExpectancyR: Number(best.exp.toFixed(4)),
        trainTrades: best.n,
        testTrades: test.trades,
      });
    }
    trainFrom = addMonths(trainFrom, opts.testMonths);
  }
  return { folds, testTrades: folds.flatMap((f) => f.testTrades) };
}

// ---------------------------------------------------------------------------
// Baselines
// ---------------------------------------------------------------------------

export interface BuyHoldResult {
  returnPct: number;
  maxDrawdownPct: number;
}

export function buyAndHold(candles: readonly Candle[], fromMs?: number, toMs?: number): BuyHoldResult {
  const sel = candles.filter((k) => {
    const t = Date.parse(k.time);
    return (fromMs === undefined || t >= fromMs) && (toMs === undefined || t < toMs);
  });
  if (sel.length < 2) return { returnPct: 0, maxDrawdownPct: 0 };
  let peak = sel[0]!.close;
  let dd = 0;
  for (const k of sel) {
    peak = Math.max(peak, k.close);
    dd = Math.max(dd, (peak - k.close) / peak);
  }
  return { returnPct: ((sel[sel.length - 1]!.close - sel[0]!.close) / sel[0]!.close) * 100, maxDrawdownPct: dd * 100 };
}

/**
 * Random-entry baseline: same number of trades, same exits (stop at the strategy's
 * median stop distance in ATR, 2R target), entries at random closed bars inside the
 * execution windows, random side, same costs. Returns expectancy (R) of each simulation.
 */
export function randomEntryBaseline(
  cfg: Pick<BacktestConfig, 'candles' | 'timeframe' | 'cost' | 'costMultiplier'>,
  opts: { trades: number; stopAtr: number; rr: number; sims: number; seed: number; maxHoldBars?: number },
): number[] {
  const c = cfg.candles;
  const tfMs = TF_MS[cfg.timeframe]!;
  const atr = atrSeries(c, 14);
  const eligible: number[] = [];
  for (let i = 20; i < c.length - 2; i++) {
    if (Number.isFinite(atr[i]) && activeWindow(new Date(Date.parse(c[i]!.time) + tfMs))) eligible.push(i);
  }
  if (eligible.length === 0 || opts.trades < 1) return [];
  const rand = mulberry32(opts.seed);
  const maxHold = opts.maxHoldBars ?? 400;
  const costPrice = cfg.costMultiplier * (cfg.cost.spread + cfg.cost.slippage);
  const out: number[] = [];
  for (let s = 0; s < opts.sims; s++) {
    let total = 0;
    let count = 0;
    for (let k = 0; k < opts.trades; k++) {
      const i = eligible[Math.floor(rand() * eligible.length)]!;
      const buy = rand() < 0.5;
      const entry = c[i]!.close;
      const risk = opts.stopAtr * atr[i]!;
      if (!(risk > 0)) continue;
      const stop = buy ? entry - risk : entry + risk;
      const target = buy ? entry + opts.rr * risk : entry - opts.rr * risk;
      let r: number | null = null;
      for (let j = i + 1; j < Math.min(c.length, i + 1 + maxHold); j++) {
        const hitStop = buy ? c[j]!.low <= stop : c[j]!.high >= stop;
        const hitTarget = buy ? c[j]!.high >= target : c[j]!.low <= target;
        if (hitStop) {
          r = -1;
          break;
        }
        if (hitTarget) {
          r = opts.rr;
          break;
        }
      }
      if (r === null) continue;
      total += r - costPrice / risk;
      count++;
    }
    if (count > 0) out.push(total / count);
  }
  return out;
}

export function tradeDayKey(t: BtTrade): string {
  return utcDateKey(new Date(t.exitTime));
}
