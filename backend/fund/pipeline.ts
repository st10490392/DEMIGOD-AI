// DEMIGOD Fund — runs one idea through all 7 gates.
//
// Every variant that is run is recorded in `variants`, because the luck check
// (gate 5) deflates the Sharpe ratio by the number of variants tried.

import type { Candle } from '../market-data/types';
import { createLsdfStrategy, type LsdfParams } from '../strategy/lsdf-v1';
import { runBacktest, walkForward, type BacktestResult, type HtfData, type WalkForwardOptions } from './backtest';
import { INSTRUMENTS } from './config';
import { buildReport, gate1Reason, gate2Costs, gate3OutOfSample, gate4Robustness, gate5Luck, gate6Baseline, gate7Sample, type GateReport, type IdeaCard } from './gates';
import { summarize } from './stats';

export interface SymbolData {
  symbol: string;
  timeframe: 'M5' | 'M15';
  candles: Candle[];
  htf: HtfData;
}

export interface PipelineInput {
  idea: IdeaCard;
  main: SymbolData;
  /** Other instruments for the robustness gate (e.g. GBPUSD, NAS100). */
  others: SymbolData[];
  /** Parameter sets the walk-forward may tune over. Rules (2R, 1.5R cancel, 1.3×ATR) are not tuned. */
  grid?: Array<Partial<LsdfParams>>;
  /** Nearby parameter sets for the robustness gate. */
  neighbours?: Array<Partial<LsdfParams>>;
  walkForward?: WalkForwardOptions;
  slowSwing?: boolean;
  sims?: number;
}

export const DEFAULT_GRID: Array<Partial<LsdfParams>> = [
  { stopAtrBuffer: 0.15 },
  { stopAtrBuffer: 0.25 },
  { stopAtrBuffer: 0.35 },
  { stopAtrBuffer: 0.25, entryMode: 'PROXIMAL' },
  { stopAtrBuffer: 0.15, entryMode: 'PROXIMAL' },
  { stopAtrBuffer: 0.35, entryMode: 'PROXIMAL' },
];

export const DEFAULT_NEIGHBOURS: Array<Partial<LsdfParams>> = [
  { displacementAtrMult: 1.1 },
  { displacementAtrMult: 1.5 },
  { stopAtrBuffer: 0.1 },
  { stopAtrBuffer: 0.4 },
  { cancelAtR: 1.25 },
  { cancelAtR: 1.75 },
  { eqTolAtr: 0.1 },
  { eqTolAtr: 0.2 },
];

export interface PipelineOutput {
  report: GateReport;
  main1x: BacktestResult;
  main2x: BacktestResult;
  oosTradeCount: number;
  variantsTried: number;
}

const label = (o: Partial<LsdfParams>): string => (Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k}=${v}`).join(',') : 'defaults');

export function runGatePipeline(input: PipelineInput): PipelineOutput {
  const { main } = input;
  const spec = INSTRUMENTS[main.symbol];
  if (!spec) throw new Error(`${main.symbol} is not in the instrument list (backend/fund/config.ts).`);
  const costOf = (symbol: string) => {
    const s = INSTRUMENTS[symbol];
    if (!s) throw new Error(`${symbol} is not in the instrument list.`);
    return { spread: s.spread, slippage: s.slippage };
  };
  const baseCfg = (d: SymbolData, costMultiplier = 1) => ({ symbol: d.symbol, timeframe: d.timeframe, candles: d.candles, htf: d.htf, cost: costOf(d.symbol), costMultiplier });
  const variantSharpes: number[] = [];
  const sharpeOf = (r: BacktestResult): number => summarize(r.trades.map((t) => t.rNet)).sharpe;

  // Gate 2 inputs: the strategy at 1× and 2× costs.
  const main1x = runBacktest({ ...baseCfg(main, 1), strategy: createLsdfStrategy({}), runId: 'defaults@1x' });
  const main2x = runBacktest({ ...baseCfg(main, 2), strategy: createLsdfStrategy({}), runId: 'defaults@2x' });
  variantSharpes.push(sharpeOf(main1x));

  // Gate 3: walk-forward. Every grid point is a variant.
  const grid = input.grid ?? DEFAULT_GRID;
  const wf = walkForward(baseCfg(main, 1), (o) => createLsdfStrategy(o), grid, input.walkForward);
  for (const g of grid) variantSharpes.push(sharpeOf(runBacktest({ ...baseCfg(main, 1), strategy: createLsdfStrategy(g), runId: label(g) })));

  // Gate 4: neighbours and other instruments.
  const neighbours = (input.neighbours ?? DEFAULT_NEIGHBOURS).map((o) => {
    const r = runBacktest({ ...baseCfg(main, 1), strategy: createLsdfStrategy(o), runId: label(o) });
    variantSharpes.push(sharpeOf(r));
    return { label: label(o), overrides: o, trades: r.trades };
  });
  const otherSymbols = input.others.map((d) => {
    const r = runBacktest({ ...baseCfg(d, 1), strategy: createLsdfStrategy({}), runId: `${d.symbol}@defaults` });
    return { symbol: d.symbol, trades: r.trades };
  });

  const oosTrades = wf.testTrades;
  const gates = [
    gate1Reason(input.idea),
    gate2Costs(main1x.trades, main2x.trades),
    gate3OutOfSample(wf.folds),
    gate4Robustness({ neighbours, otherSymbols, mainTrades: main1x.trades }),
    gate5Luck({ oosR: oosTrades.map((t) => t.rNet), variantSharpes, sims: input.sims }),
    gate6Baseline({ candles: main.candles, timeframe: main.timeframe, cost: costOf(main.symbol), costMultiplier: 1, trades: main1x.trades, sims: input.sims ? Math.min(input.sims, 200) : undefined }),
    gate7Sample(oosTrades.length, input.slowSwing ?? false),
  ];
  return { report: buildReport(`${input.idea.name} on ${main.symbol} ${main.timeframe}`, gates), main1x, main2x, oosTradeCount: oosTrades.length, variantsTried: variantSharpes.length };
}
