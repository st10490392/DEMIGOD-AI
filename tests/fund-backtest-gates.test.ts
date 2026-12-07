import { describe, expect, it } from 'vitest';
import { runBacktest, walkForward, type BtTrade } from '../backend/fund/backtest';
import { gate1Reason, gate2Costs, gate4Robustness, gate3OutOfSample, gate5Luck, gate7Sample, reportToMarkdown, buildReport } from '../backend/fund/gates';
import { finalScore, smtDivergence } from '../backend/fund/scoring';
import { deflatedSharpeProbability, maxDrawdownR, monteCarloDrawdowns, normCdf, normInv, summarize } from '../backend/fund/stats';
import { appendTrade, readTrades, TRADE_COLUMNS, tradesCsvHeader } from '../backend/fund/journal';
import { createLsdfStrategy, lsdfV1Strategy } from '../backend/strategy/lsdf-v1';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildScenario } from './fund-helpers';

const base = (tail: Array<{ open: number; high: number; low: number; close: number }>, costMultiplier = 1) => ({
  symbol: 'EURUSD',
  timeframe: 'M15' as const,
  candles: buildScenario({ tail }),
  htf: {},
  strategy: lsdfV1Strategy,
  cost: { spread: 0.00012, slippage: 0.00003 },
  costMultiplier,
});

const FILL_THEN_TARGET = [
  { open: 1.102, high: 1.1021, low: 1.1, close: 1.101 }, // 08:45 touches the 1.10025 limit, stop untouched
  { open: 1.101, high: 1.106, low: 1.1008, close: 1.1055 }, // 09:00 reaches the 2R target (~1.1042)
];
const FILL_THEN_STOP_SAME_CANDLE = [{ open: 1.102, high: 1.1021, low: 1.097, close: 1.098 }];

describe('backtester', () => {
  it('fills the limit, then takes the 2R target, with costs deducted in R', () => {
    const r = runBacktest(base(FILL_THEN_TARGET));
    expect(r.trades).toHaveLength(1);
    const t = r.trades[0]!;
    expect(t.side).toBe('BUY');
    expect(t.outcome).toBe('TP');
    expect(t.windowId).toBe('LONDON_KZ');
    expect(t.rGross).toBe(2);
    expect(t.costR).toBeCloseTo(0.00015 / t.riskDistance, 3);
    expect(t.rNet).toBeCloseTo(2 - t.costR, 3);
  });

  it('doubling costs doubles costR (gate-2 stress)', () => {
    const one = runBacktest(base(FILL_THEN_TARGET, 1)).trades[0]!;
    const two = runBacktest(base(FILL_THEN_TARGET, 2)).trades[0]!;
    expect(two.costR).toBeCloseTo(one.costR * 2, 3);
    expect(two.rNet).toBeLessThan(one.rNet);
  });

  it('is pessimistic: stop wins when the fill candle also trades through the stop', () => {
    const t = runBacktest(base(FILL_THEN_STOP_SAME_CANDLE)).trades[0]!;
    expect(t.outcome).toBe('SL');
    expect(t.rGross).toBe(-1);
    expect(t.rNet).toBeLessThan(-1);
  });

  it('cancels the pending order when price runs 1.5R without pulling back', () => {
    const r = runBacktest(base([{ open: 1.102, high: 1.1075, low: 1.1018, close: 1.107 }]));
    expect(r.trades).toHaveLength(0);
  });

  it('cancels the pending order when the session window ends', () => {
    // Quiet candles that never touch 1.10025 and never reach 1.5R, through 10:00 UTC (12:00 SAST).
    const quiet = Array.from({ length: 8 }, () => ({ open: 1.1015, high: 1.1018, low: 1.1012, close: 1.1015 }));
    const r = runBacktest(base(quiet));
    expect(r.trades).toHaveLength(0);
    expect(r.cancelledWindow).toBe(1);
  });

  it('ignores candidates below the minimum base score', () => {
    const r = runBacktest({ ...base(FILL_THEN_TARGET), minBaseScore: 8 });
    expect(r.trades).toHaveLength(0); // no HTF data → base score is below 8
  });

  it('walk-forward returns no folds when there is less than 15 months of data', () => {
    const { strategy, ...cfg } = base(FILL_THEN_TARGET);
    void strategy;
    const wf = walkForward(cfg, (o) => createLsdfStrategy(o), [{}, { stopAtrBuffer: 0.35 }]);
    expect(wf.folds).toEqual([]);
  });
});

describe('stats', () => {
  it('summarises R results', () => {
    const s = summarize([2, -1, 2, -1, -1]);
    expect(s.n).toBe(5);
    expect(s.winRate).toBeCloseTo(0.4);
    expect(s.expectancyR).toBeCloseTo(0.2);
    expect(s.netR).toBe(1);
    expect(s.profitFactor).toBeCloseTo(4 / 3);
    expect(maxDrawdownR([2, -1, -1, -1, 2])).toBe(3);
  });

  it('Monte Carlo is reproducible and inside the mathematical bounds', () => {
    const rs = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? 2 : -1));
    const a = monteCarloDrawdowns(rs, 300, 5);
    const b = monteCarloDrawdowns(rs, 300, 5);
    expect(a).toEqual(b);
    expect(Math.max(...a)).toBeLessThanOrEqual(40); // 40 losing trades in total
    expect(Math.min(...a)).toBeGreaterThanOrEqual(1);
  });

  it('normal helpers', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normInv(0.975)).toBeCloseTo(1.96, 2);
  });

  it('deflated Sharpe falls as the number of variants tried grows', () => {
    const rs = Array.from({ length: 150 }, (_, i) => (i % 3 === 0 ? 2 : -0.9));
    const few = deflatedSharpeProbability(rs, [0.05, 0.06]);
    const many = deflatedSharpeProbability(rs, Array.from({ length: 200 }, (_, i) => (i % 7) * 0.02 - 0.04));
    expect(few).toBeGreaterThan(many);
  });
});

const trade = (rNet: number, regime: BtTrade['regime'] = 'BULL'): BtTrade => ({
  id: 'x', symbol: 'EURUSD', side: 'BUY', windowId: 'LONDON_KZ', signalTime: '', entryTime: '', entry: 1, stop: 0.99, target: 1.02, exitTime: '', exitPrice: 1, outcome: rNet > 0 ? 'TP' : 'SL', riskDistance: 0.01, atr: 0.005, rGross: rNet, costR: 0, rNet, baseScore: 8, regime,
});

describe('the 7 gates', () => {
  it('gate 1 needs a written reason, who pays, and a kill condition', () => {
    expect(gate1Reason({ name: 'LSDF', oneLine: 'Fade swept liquidity into a displacement FVG', whoPays: 'Breakout traders and stop-runs: stops cluster beyond the pool and are harvested', killIf: 'Expectancy turns negative over 30 live trades' }).pass).toBe(true);
    expect(gate1Reason({ name: 'x', oneLine: '', whoPays: 'idk', killIf: '' }).pass).toBe(false);
  });

  it('gate 2 fails when 2× costs flip the strategy negative', () => {
    const good = Array.from({ length: 50 }, (_, i) => trade(i % 2 ? -1 : 1.5));
    const fragile = good.map((t) => ({ ...t, rNet: t.rNet - 0.4 }));
    expect(gate2Costs(good, good).pass).toBe(true);
    expect(gate2Costs(good, fragile).pass).toBe(false);
    expect(gate2Costs(good.slice(0, 5), good.slice(0, 5)).pass).toBe(false); // no verdict on 5 trades
  });

  it('gate 4 does not count under-sampled neighbours as passes', () => {
    const many = (r: number) => Array.from({ length: 12 }, () => trade(r));
    const nb = (label: string, trades: BtTrade[]) => ({ label, overrides: {}, trades });
    const good = gate4Robustness({ neighbours: [nb('a', many(0.5)), nb('b', many(0.4)), nb('c', many(0.3)), nb('d', many(0.2))], otherSymbols: [{ symbol: 'GBPUSD', trades: many(0.3) }], mainTrades: [...many(0.4), ...many(0.3).map((t) => ({ ...t, regime: 'BEAR' as const }))] });
    expect(good.pass).toBe(true);
    const thin = gate4Robustness({ neighbours: [nb('a', [trade(2)]), nb('b', [trade(2)]), nb('c', [trade(2)]), nb('d', [trade(2)])], otherSymbols: [{ symbol: 'GBPUSD', trades: many(0.3) }], mainTrades: many(0.4) });
    expect(thin.pass).toBe(false);
  });

  it('gate 3 passes only when the combined test windows are profitable', () => {
    const fold = (rs: number[]) => ({ trainFrom: '2024-01-01', trainTo: '2025-01-01', testTo: '2025-04-01', chosen: {}, trainExpectancyR: 0.2, trainTrades: 40, testTrades: rs.map((r) => trade(r)) });
    expect(gate3OutOfSample([fold([2, -1, 2]), fold([-1, 2])]).pass).toBe(true);
    expect(gate3OutOfSample([fold([-1, -1, 2]), fold([-1, -1])]).pass).toBe(false);
    expect(gate3OutOfSample([]).pass).toBe(false);
  });

  it('gate 5 rejects a lucky-looking small sample and an unlucky drawdown', () => {
    const thin = gate5Luck({ oosR: [2, -1, 2], variantSharpes: [0.1] });
    expect(thin.pass).toBe(false);
    const losing = Array.from({ length: 60 }, () => -1);
    expect(gate5Luck({ oosR: losing, variantSharpes: [0.1] }).pass).toBe(false);
  });

  it('gate 7 needs 100 out-of-sample trades (50 for slow swing)', () => {
    expect(gate7Sample(99).pass).toBe(false);
    expect(gate7Sample(100).pass).toBe(true);
    expect(gate7Sample(50, true).pass).toBe(true);
  });

  it('report counts passes and renders a table', () => {
    const rep = buildReport('Idea A', [gate7Sample(10), gate7Sample(200)]);
    expect(rep.passed).toBe(1);
    expect(rep.allPass).toBe(false);
    expect(reportToMarkdown(rep)).toMatch(/\| 7\. Sample \| FAIL/);
  });
});

describe('scoring', () => {
  it('needs 8/10: base 6 + SMT passes, base 6 alone does not', () => {
    expect(finalScore(6, [true]).passes).toBe(true);
    expect(finalScore(6, [false]).passes).toBe(false);
    expect(finalScore(6, [null]).smt).toBeNull();
    expect(finalScore(8, []).passes).toBe(true);
  });

  it('detects SMT: primary sweeps a low that the correlated pair refuses to take', () => {
    const mk = (lows: number[]) => lows.map((l, i) => ({ time: new Date(Date.UTC(2026, 11, 7, 6, i * 15)).toISOString(), open: l + 0.0005, high: l + 0.001, low: l, close: l + 0.0005, volume: 1 }));
    const flat = Array.from({ length: 20 }, () => 1.1);
    const primary = mk([...flat, 1.0985, 1.0995]);
    const peerHolds = mk([...flat.map((x) => x + 0.2), 1.3002, 1.3005]);
    const peerSweeps = mk([...flat.map((x) => x + 0.2), 1.2985, 1.2995]);
    const sweepTime = primary[20]!.time;
    expect(smtDivergence('BUY', primary, peerHolds, sweepTime)).toBe(true);
    expect(smtDivergence('BUY', primary, peerSweeps, sweepTime)).toBe(false);
    expect(smtDivergence('BUY', primary.slice(15), peerHolds.slice(15), sweepTime)).toBeNull();
  });
});

describe('journal', () => {
  it('writes trades.csv with the agreed columns and leaves unknown fields blank', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fund-'));
    const path = join(dir, 'trades.csv');
    appendTrade(path, { trade_id: 't1', strategy: 'DEMIGOD-LSDF-v1.0', mode: 'PAPER', market: 'EURUSD', side: 'BUY', entry_price: 1.1, notes: 'has, comma' });
    expect(readFileSync(path, 'utf8').split('\n')[0] + '\n').toBe(tradesCsvHeader());
    const [row] = readTrades(path);
    expect(Object.keys(row!)).toEqual([...TRADE_COLUMNS]);
    expect(row!.notes).toBe('has, comma');
    expect(row!.exit_price).toBe('');
    expect(TRADE_COLUMNS).toHaveLength(22);
  });
});

describe('gate pipeline smoke test', () => {
  it('runs all 7 gates end to end and (correctly) does not pass an untested single-setup sample', async () => {
    const { runGatePipeline } = await import('../backend/fund/pipeline');
    const out = runGatePipeline({
      idea: { name: 'LSDF', oneLine: 'Fade swept liquidity into a displacement FVG', whoPays: 'Breakout traders whose stops sit beyond obvious highs and lows', killIf: 'Negative expectancy over 30 live trades' },
      main: { symbol: 'EURUSD', timeframe: 'M15', candles: buildScenario({ tail: FILL_THEN_TARGET }), htf: {} },
      others: [],
      grid: [{}, { stopAtrBuffer: 0.35 }],
      neighbours: [{ displacementAtrMult: 1.1 }],
      sims: 50,
    });
    expect(out.report.gates).toHaveLength(7);
    expect(out.report.gates.map((g) => g.gate)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(out.report.allPass).toBe(false);
    expect(out.report.gates[0]!.pass).toBe(true); // the idea card is complete
    expect(out.report.gates[6]!.pass).toBe(false); // one trade is not 100
    expect(out.variantsTried).toBe(1 + 2 + 1);
  });
});
