// DEMIGOD Shield — the hard-coded risk and anti-tilt layer.
//
// Pure functions. No AI, no network, no clock (callers pass `now`). The Pilot
// (whatever places orders) MUST call checkOrder() and obey the answer. Nothing
// an agent or a model says can loosen these rules: they are code, and the
// numbers are in config.ts.

import { FUND_LIMITS, INSTRUMENTS, type FundLimits, type InstrumentAssumption } from './config';
import { activeWindow, sastDateKey, utcDateKey, windowEndTime, windowInstanceKey } from './sessions';
import { mulberry32, percentile, sum } from './stats';

export interface NewsEvent {
  /** UTC ISO timestamp of the release. Take it from the official BLS / Fed / central-bank calendars. */
  time: string;
  title: string;
  /** Currencies affected, e.g. ['USD']. Empty or missing means every symbol. */
  currencies?: string[];
}

export interface ProposedOrder {
  source: 'STRATEGY' | 'AI_CHART' | 'MANUAL' | 'HYBRID';
  venue: 'PAPER' | 'LIVE';
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'LIMIT' | 'MARKET' | 'STOP';
  entry: number;
  stopLoss: number | null;
  takeProfit: number | null;
  lots: number;
  /** ISO time after which the pending order must be cancelled. */
  expiresAt?: string | null;
}

export interface ShieldState {
  startBalance: number;
  balance: number;
  /** Balance plus floating P&L. Defaults to balance. */
  equity?: number;
  /** Day key (see limits.dayBoundary) that dayStartBalance belongs to. */
  dayKey: string;
  dayStartBalance: number;
  openPositions: Array<{ symbol: string }>;
  /** Filled trades per window instance, e.g. "2026-12-07|LONDON_KZ" → 1. */
  tradesByWindow: Record<string, number>;
  killed: boolean;
  killReason: string | null;
}

export interface ShieldDecision {
  allowed: boolean;
  reasons: string[];
  warnings: string[];
  /** Risk this order carries as % of the baseline account, when it can be computed. */
  riskPct: number | null;
}

export function dayKeyFor(now: Date, limits: FundLimits = FUND_LIMITS): string {
  return limits.dayBoundary === 'SAST' ? sastDateKey(now) : utcDateKey(now);
}

export function newShieldState(now: Date, balance: number = FUND_LIMITS.startBalance, limits: FundLimits = FUND_LIMITS): ShieldState {
  return {
    startBalance: limits.startBalance,
    balance,
    dayKey: dayKeyFor(now, limits),
    dayStartBalance: balance,
    openPositions: [],
    tradesByWindow: {},
    killed: false,
    killReason: null,
  };
}

/** Starts a new trading day: resets the daily-loss baseline. */
export function rollDay(state: ShieldState, now: Date, limits: FundLimits = FUND_LIMITS): ShieldState {
  const key = dayKeyFor(now, limits);
  if (key === state.dayKey) return state;
  return { ...state, dayKey: key, dayStartBalance: state.balance };
}

export function totalDrawdownPct(state: ShieldState): number {
  const eq = state.equity ?? state.balance;
  return ((state.startBalance - eq) / state.startBalance) * 100;
}

export function dailyLossPct(state: ShieldState): number {
  const eq = state.equity ?? state.balance;
  return ((state.dayStartBalance - eq) / state.startBalance) * 100;
}

/** Trips the kill switch if total drawdown has reached the limit. Once killed it stays killed until the owner resets it. */
export function evaluateKill(state: ShieldState, limits: FundLimits = FUND_LIMITS): ShieldState {
  if (state.killed) return state;
  const dd = totalDrawdownPct(state);
  if (dd >= limits.maxTotalDrawdownPct) {
    return {
      ...state,
      killed: true,
      killReason: `KILL SWITCH: total drawdown ${dd.toFixed(2)}% reached the ${limits.maxTotalDrawdownPct}% limit. Stop everything, keep the stops, wait for the owner.`,
    };
  }
  return state;
}

/** Records a closed trade (pnl in account currency), rolls the day and re-checks the kill switch. */
export function applyClosedTrade(state: ShieldState, pnl: number, now: Date, limits: FundLimits = FUND_LIMITS): ShieldState {
  const rolled = rollDay(state, now, limits);
  return evaluateKill({ ...rolled, balance: rolled.balance + pnl, equity: undefined }, limits);
}

export function isNewsBlackout(now: Date, symbol: string, events: readonly NewsEvent[], limits: FundLimits = FUND_LIMITS): NewsEvent | null {
  const currencies = INSTRUMENTS[symbol]?.currencies;
  const ms = now.getTime();
  for (const ev of events) {
    const t = Date.parse(ev.time);
    if (!Number.isFinite(t)) continue;
    if (ev.currencies && ev.currencies.length > 0 && currencies && !ev.currencies.some((c) => currencies.includes(c))) continue;
    if (ms >= t - limits.newsBlackoutBeforeMin * 60_000 && ms <= t + limits.newsBlackoutAfterMin * 60_000) return ev;
  }
  return null;
}

/** Account-currency risk of an order: lots × stop distance × value per price unit per lot. */
export function orderRiskAmount(order: ProposedOrder, spec: InstrumentAssumption): number | null {
  if (order.stopLoss === null) return null;
  return order.lots * Math.abs(order.entry - order.stopLoss) * spec.valuePerPriceUnitPerLot;
}

export function checkOrder(
  order: ProposedOrder,
  rawState: ShieldState,
  now: Date,
  events: readonly NewsEvent[] = [],
  limits: FundLimits = FUND_LIMITS,
): ShieldDecision {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const state = evaluateKill(rollDay(rawState, now, limits), limits);
  let riskPct: number | null = null;

  if (state.killed) reasons.push(state.killReason ?? 'Kill switch is on.');

  if (order.source !== 'STRATEGY') reasons.push(`Only the strategy engine may originate orders (source was ${order.source}). AI cannot create or alter a trade.`);
  if (order.venue === 'LIVE' && !limits.liveUnlocked) reasons.push('LIVE orders are locked. Real money needs the owner\'s written go-ahead and a code change.');

  const dl = dailyLossPct(state);
  if (dl >= limits.maxDailyLossPct) reasons.push(`Daily loss ${dl.toFixed(2)}% reached the ${limits.maxDailyLossPct}% limit: no new entries until the next ${limits.dayBoundary} day.`);

  const win = activeWindow(now);
  if (!win) {
    reasons.push('Outside the London Kill Zone and NYSE window (the midday dead zone is blocked): no new entries.');
  } else {
    const used = state.tradesByWindow[windowInstanceKey(now, win)] ?? 0;
    if (used >= limits.maxTradesPerWindow) reasons.push(`Already ${used} trade in this ${win.label}: max ${limits.maxTradesPerWindow} per window.`);
    if (order.expiresAt) {
      const end = windowEndTime(now, win).getTime();
      if (Date.parse(order.expiresAt) > end) reasons.push('Pending order must expire no later than the end of the session window.');
    } else if (order.orderType !== 'MARKET') {
      reasons.push('Pending order has no expiry; it must be cancelled when the session window ends.');
    }
  }

  const news = isNewsBlackout(now, order.symbol, events, limits);
  if (news) reasons.push(`Red-folder news blackout around "${news.title}" (${news.time}).`);

  if (state.openPositions.length >= limits.maxOpenTrades) reasons.push(`Already ${state.openPositions.length} open trade: max ${limits.maxOpenTrades} at a time.`);
  if (state.openPositions.some((p) => p.symbol === order.symbol)) reasons.push(`A ${order.symbol} position is already open: no stacking, no averaging down.`);

  // Every trade carries a hard stop and a 2.0R take-profit, on the right sides.
  if (order.stopLoss === null || !(order.stopLoss > 0)) {
    reasons.push('No stop loss: no stop, no position.');
  } else if (order.takeProfit === null || !(order.takeProfit > 0)) {
    reasons.push('No take-profit: every trade carries a resting 2.0R target.');
  } else {
    const sign = order.side === 'BUY' ? 1 : -1;
    const risk = (order.entry - order.stopLoss) * sign;
    const reward = (order.takeProfit - order.entry) * sign;
    if (!(risk > 0)) reasons.push(`${order.side} stop loss must be on the losing side of entry.`);
    else if (!(reward > 0)) reasons.push(`${order.side} take-profit must be on the winning side of entry.`);
    else {
      const r = reward / risk;
      if (Math.abs(r - limits.takeProfitR) > limits.rTolerance) reasons.push(`Take-profit is ${r.toFixed(2)}R; it must be ${limits.takeProfitR}R.`);
    }
  }

  const spec = INSTRUMENTS[order.symbol];
  if (!spec) {
    reasons.push(`${order.symbol} is not in the instrument list.`);
  } else if (order.stopLoss !== null) {
    if (!spec.verified) warnings.push(`${order.symbol} contract specs are unverified assumptions: copy them from MT5 before trusting the lot size.`);
    const amount = orderRiskAmount(order, spec);
    if (amount !== null) {
      riskPct = (amount / state.startBalance) * 100;
      if (riskPct > limits.riskPerTradePct + 1e-9) reasons.push(`Order risks ${riskPct.toFixed(3)}% of the account; the limit is ${limits.riskPerTradePct}%.`);
      if (order.lots < spec.minLot) reasons.push(`Lot size ${order.lots} is below the minimum ${spec.minLot}.`);
    }
  }

  return { allowed: reasons.length === 0, reasons, warnings, riskPct };
}

/** Lot size that risks exactly the per-trade limit, rounded DOWN to the lot step. Returns 0 if even the minimum lot is too large. */
export function lotsForRisk(entry: number, stopLoss: number, symbol: string, limits: FundLimits = FUND_LIMITS): number {
  const spec = INSTRUMENTS[symbol];
  if (!spec) return 0;
  const dist = Math.abs(entry - stopLoss);
  if (!(dist > 0)) return 0;
  const riskAmount = (limits.startBalance * limits.riskPerTradePct) / 100;
  const raw = riskAmount / (dist * spec.valuePerPriceUnitPerLot);
  const lots = Math.floor(raw / spec.lotStep + 1e-9) * spec.lotStep;
  return lots >= spec.minLot ? Number(lots.toFixed(8)) : 0;
}

export interface DriftResult {
  alarm: boolean;
  liveSumR: number | null;
  thresholdR: number | null;
  window: number;
  reason: string;
}

/**
 * Drift alarm: if the last `window` live trades total less than the worst 5% of
 * same-size runs drawn from the backtest, the strategy has drifted from its test.
 */
export function driftAlarm(liveR: readonly number[], backtestR: readonly number[], opts: { window?: number; pct?: number; sims?: number; seed?: number } = {}): DriftResult {
  const window = opts.window ?? 20;
  if (liveR.length < window) return { alarm: false, liveSumR: null, thresholdR: null, window, reason: `Only ${liveR.length} live trades; need ${window}.` };
  if (backtestR.length < window) return { alarm: false, liveSumR: null, thresholdR: null, window, reason: 'Backtest has too few trades to judge drift.' };
  const rand = mulberry32(opts.seed ?? 7);
  const sums: number[] = [];
  for (let s = 0; s < (opts.sims ?? 5000); s++) {
    let t = 0;
    for (let k = 0; k < window; k++) t += backtestR[Math.floor(rand() * backtestR.length)]!;
    sums.push(t);
  }
  const thresholdR = percentile(sums, opts.pct ?? 5);
  const liveSumR = sum(liveR.slice(-window));
  const alarm = liveSumR < thresholdR;
  return {
    alarm,
    liveSumR,
    thresholdR,
    window,
    reason: alarm
      ? `DRIFT: last ${window} live trades = ${liveSumR.toFixed(2)}R, below the backtest's worst-5% line of ${thresholdR.toFixed(2)}R. Pause the strategy and tell the owner.`
      : `Live ${liveSumR.toFixed(2)}R over the last ${window} trades is inside the backtest range (worst-5% line ${thresholdR.toFixed(2)}R).`,
  };
}
