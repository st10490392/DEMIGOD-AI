// DEMIGOD Fund — the 7 gates. An idea must pass all seven before it can be a setup.
//
//   1 Reason       who loses and why, written before any test
//   2 Costs        still profitable at 2× real costs
//   3 Out of sample walk-forward (tune 12 months, test next 3, roll) combined test profitable
//   4 Robustness   neighbouring parameters, other instruments, bull/bear/chop all work
//   5 Luck check   worst 5% of Monte Carlo runs inside the drawdown limit + deflated Sharpe
//   6 Baseline     beats buy-and-hold and random entries with the same exits, after costs
//   7 Sample       100+ out-of-sample trades (50+ for slow swing systems)

import type { Candle } from '../market-data/types';
import type { LsdfParams } from '../strategy/lsdf-v1';
import { buyAndHold, randomEntryBaseline, type BtTrade, type CostModel, type Regime, type WalkForwardFold } from './backtest';
import { FUND_LIMITS, type FundLimits } from './config';
import { deflatedSharpeProbability, maxDrawdownR, monteCarloDrawdowns, percentile, summarize } from './stats';

export interface GateResult {
  gate: number;
  name: string;
  pass: boolean;
  value: string;
  bar: string;
  detail: string[];
}

const fmt = (n: number, d = 2): string => (Number.isFinite(n) ? n.toFixed(d) : 'n/a');

export interface IdeaCard {
  name: string;
  oneLine: string;
  /** Who is on the other side of this trade, and why they lose. Written BEFORE testing. */
  whoPays: string;
  /** What result would prove the idea wrong. */
  killIf: string;
}

export function gate1Reason(idea: IdeaCard): GateResult {
  const ok = (s: string): boolean => s.trim().length >= 20;
  const missing = [!ok(idea.whoPays) && 'who loses and why', !ok(idea.killIf) && 'what kills the idea', !ok(idea.oneLine) && 'one-line description'].filter(Boolean) as string[];
  return {
    gate: 1,
    name: 'Reason',
    pass: missing.length === 0,
    value: missing.length === 0 ? 'written' : `missing: ${missing.join(', ')}`,
    bar: 'Clear, specific, checkable',
    detail: [],
  };
}

/** No verdict under this many trades (playbook: judge on 30+ trades, not days). */
export const MIN_VERDICT_TRADES = 30;

export function gate2Costs(trades1x: readonly BtTrade[], trades2x: readonly BtTrade[]): GateResult {
  const a = summarize(trades1x.map((t) => t.rNet));
  const b = summarize(trades2x.map((t) => t.rNet));
  return {
    gate: 2,
    name: 'Costs',
    pass: b.n >= MIN_VERDICT_TRADES && b.netR > 0 && b.expectancyR > 0,
    value: `1× costs ${fmt(a.netR)}R (${fmt(a.expectancyR, 3)}R/trade) · 2× costs ${fmt(b.netR)}R (${fmt(b.expectancyR, 3)}R/trade)`,
    bar: `Still profitable at 2× costs (≥${MIN_VERDICT_TRADES} trades)`,
    detail: [`Trades: ${b.n}`],
  };
}

export function gate3OutOfSample(folds: readonly WalkForwardFold[]): GateResult {
  const test = folds.flatMap((f) => f.testTrades.map((t) => t.rNet));
  const s = summarize(test);
  const profitableFolds = folds.filter((f) => f.testTrades.reduce((a, t) => a + t.rNet, 0) > 0).length;
  return {
    gate: 3,
    name: 'Out of sample',
    pass: folds.length > 0 && s.n > 0 && s.netR > 0 && s.expectancyR > 0,
    value: `${folds.length} folds · ${s.n} test trades · ${fmt(s.netR)}R net · ${profitableFolds}/${folds.length} folds profitable`,
    bar: 'Combined test windows profitable',
    detail: folds.map((f) => `${f.trainFrom.slice(0, 10)} → ${f.testTo.slice(0, 10)}: chose ${JSON.stringify(f.chosen)}, test ${fmt(f.testTrades.reduce((a, t) => a + t.rNet, 0))}R over ${f.testTrades.length} trades`),
  };
}

export interface RobustnessInput {
  /** Full-sample trades for each neighbouring parameter set. */
  neighbours: Array<{ label: string; overrides: Partial<LsdfParams>; trades: BtTrade[] }>;
  /** Full-sample trades per other instrument. */
  otherSymbols: Array<{ symbol: string; trades: BtTrade[] }>;
  /** Trades of the main run (used for the regime split). */
  mainTrades: BtTrade[];
}

export function gate4Robustness(input: RobustnessInput, minRegimeTrades = 10): GateResult {
  const detail: string[] = [];
  // A neighbour with too few trades cannot be judged; it counts as untested, not as a pass.
  const judgedNb = input.neighbours.filter((n) => n.trades.length >= minRegimeTrades);
  const nbOk = judgedNb.filter((n) => summarize(n.trades.map((t) => t.rNet)).expectancyR > 0);
  const nbShare = judgedNb.length ? nbOk.length / judgedNb.length : 0;
  input.neighbours.forEach((n) => detail.push(`neighbour ${n.label}: ${fmt(summarize(n.trades.map((t) => t.rNet)).expectancyR, 3)}R/trade over ${n.trades.length} trades${n.trades.length < minRegimeTrades ? ' (too few to judge)' : ''}`));

  const symOk = input.otherSymbols.filter((s) => summarize(s.trades.map((t) => t.rNet)).netR > 0);
  const symShare = input.otherSymbols.length ? symOk.length / input.otherSymbols.length : 0;
  input.otherSymbols.forEach((s) => detail.push(`symbol ${s.symbol}: ${fmt(summarize(s.trades.map((t) => t.rNet)).netR)}R over ${s.trades.length} trades`));

  const regimes: Regime[] = ['BULL', 'BEAR', 'CHOP'];
  const regimeStats = regimes.map((r) => {
    const rs = input.mainTrades.filter((t) => t.regime === r).map((t) => t.rNet);
    return { regime: r, n: rs.length, exp: summarize(rs).expectancyR };
  });
  regimeStats.forEach((r) => detail.push(`regime ${r.regime}: ${r.n} trades, ${fmt(r.exp, 3)}R/trade${r.n < minRegimeTrades ? ' (too few to judge)' : ''}`));
  const judged = regimeStats.filter((r) => r.n >= minRegimeTrades);
  const regimeOk = judged.length >= 2 && judged.every((r) => r.exp >= 0);

  const neighboursOk = judgedNb.length >= 4 && nbShare >= 0.75;
  const symbolsOk = input.otherSymbols.length >= 1 && symOk.length >= Math.ceil(input.otherSymbols.length / 2);
  return {
    gate: 4,
    name: 'Robustness',
    pass: neighboursOk && symbolsOk && regimeOk,
    value: `neighbours ${nbOk.length}/${judgedNb.length} judged (${input.neighbours.length} tested) · symbols ${symOk.length}/${input.otherSymbols.length} (${fmt(symShare * 100, 0)}%) · regimes judged ${judged.length}/3`,
    bar: 'No cliff: ≥75% of judged neighbours profitable (≥4 judged, ≥10 trades each), half of other symbols profitable, no judged regime negative',
    detail,
  };
}

export interface LuckInput {
  /** Out-of-sample net R per trade. */
  oosR: readonly number[];
  /** Per-trade Sharpe of EVERY variant tried (all grid / neighbour runs). */
  variantSharpes: readonly number[];
  sims?: number;
  seed?: number;
  limits?: FundLimits;
  /** Minimum deflated-Sharpe probability. */
  minDsr?: number;
}

export function gate5Luck(input: LuckInput): GateResult {
  const limits = input.limits ?? FUND_LIMITS;
  if (input.oosR.length < 20) {
    return { gate: 5, name: 'Luck check', pass: false, value: `only ${input.oosR.length} trades`, bar: 'Worst 5% of runs inside my drawdown limit', detail: ['Need at least 20 out-of-sample trades for a meaningful shuffle.'] };
  }
  const dds = monteCarloDrawdowns(input.oosR, input.sims ?? 5000, input.seed ?? 11);
  const worstR = percentile(dds, 95);
  const worstPct = worstR * limits.riskPerTradePct;
  const dsr = deflatedSharpeProbability(input.oosR, input.variantSharpes.length ? input.variantSharpes : [summarize(input.oosR).sharpe]);
  const minDsr = input.minDsr ?? 0.9;
  return {
    gate: 5,
    name: 'Luck check',
    pass: worstPct <= limits.maxTotalDrawdownPct && dsr >= minDsr,
    value: `worst-5% drawdown ${fmt(worstR)}R = ${fmt(worstPct)}% of account (limit ${limits.maxTotalDrawdownPct}%) · deflated Sharpe ${fmt(dsr * 100, 1)}% over ${input.variantSharpes.length} variants (need ${fmt(minDsr * 100, 0)}%)`,
    bar: 'Worst 5% of runs still inside my drawdown limit; Sharpe survives deflation',
    detail: [`Actual max drawdown ${fmt(maxDrawdownR(input.oosR))}R`],
  };
}

export interface BaselineInput {
  candles: readonly Candle[];
  timeframe: 'M5' | 'M15';
  cost: CostModel;
  costMultiplier: number;
  trades: readonly BtTrade[];
  fromMs?: number;
  toMs?: number;
  limits?: FundLimits;
  sims?: number;
  seed?: number;
}

export function gate6Baseline(input: BaselineInput): GateResult {
  const limits = input.limits ?? FUND_LIMITS;
  const rs = input.trades.map((t) => t.rNet);
  const s = summarize(rs);
  if (s.n < 10) return { gate: 6, name: 'Baseline', pass: false, value: `only ${s.n} trades`, bar: 'Beats both after costs', detail: [] };

  // Median stop distance expressed in ATR: the random entries use the same stop geometry.
  const ratios = input.trades.map((t) => t.riskDistance / (t.atr > 0 ? t.atr : t.riskDistance)).sort((a, b) => a - b);
  const stopAtr = Math.max(0.25, ratios[Math.floor(ratios.length / 2)]!);
  const randoms = randomEntryBaseline(
    { candles: input.candles as Candle[], timeframe: input.timeframe, cost: input.cost, costMultiplier: input.costMultiplier },
    { trades: s.n, stopAtr, rr: limits.takeProfitR, sims: input.sims ?? 200, seed: input.seed ?? 23 },
  );
  const p95 = percentile(randoms, 95);

  // Buy-and-hold is compared on return per unit of drawdown (Calmar-style), because a 0.25%-risk
  // strategy and an always-invested position cannot be compared on raw return.
  const bh = buyAndHold(input.candles, input.fromMs, input.toMs);
  const stratReturnPct = s.netR * limits.riskPerTradePct;
  const stratDdPct = Math.max(s.maxDrawdownR * limits.riskPerTradePct, 0.01);
  const stratCalmar = stratReturnPct / stratDdPct;
  const bhCalmar = bh.maxDrawdownPct > 0 ? bh.returnPct / bh.maxDrawdownPct : 0;

  const beatsRandom = s.expectancyR > p95;
  const beatsBuyHold = stratCalmar > bhCalmar;
  return {
    gate: 6,
    name: 'Baseline',
    pass: beatsRandom && beatsBuyHold,
    value: `strategy ${fmt(s.expectancyR, 3)}R/trade vs random-entry 95th pct ${fmt(p95, 3)}R · return/drawdown ${fmt(stratCalmar)} vs buy-and-hold ${fmt(bhCalmar)}`,
    bar: 'Beats both after costs',
    detail: [`Random baseline: ${randoms.length} simulations, stop ≈ ${fmt(stopAtr)}×ATR, ${limits.takeProfitR}R target`, `Buy-and-hold: ${fmt(bh.returnPct)}% return, ${fmt(bh.maxDrawdownPct)}% max drawdown`],
  };
}

export function gate7Sample(oosTrades: number, slowSwing = false): GateResult {
  const need = slowSwing ? 50 : 100;
  return { gate: 7, name: 'Sample', pass: oosTrades >= need, value: `${oosTrades} out-of-sample trades`, bar: `${need}+ trades`, detail: [] };
}

export interface GateReport {
  idea: string;
  gates: GateResult[];
  passed: number;
  allPass: boolean;
}

export function buildReport(idea: string, gates: GateResult[]): GateReport {
  const passed = gates.filter((g) => g.pass).length;
  return { idea, gates, passed, allPass: gates.length === 7 && passed === 7 };
}

export function reportToMarkdown(r: GateReport): string {
  const rows = r.gates.map((g) => `| ${g.gate}. ${g.name} | ${g.pass ? 'PASS' : 'FAIL'} | ${g.value} | ${g.bar} |`);
  const details = r.gates.filter((g) => g.detail.length).map((g) => `**${g.gate}. ${g.name}**\n${g.detail.map((d) => `- ${d}`).join('\n')}`);
  return [`## ${r.idea}: ${r.passed}/7 gates passed${r.allPass ? ' (all pass)' : ''}`, '', '| Gate | Result | Value | Bar |', '|---|---|---|---|', ...rows, '', ...details].join('\n');
}
