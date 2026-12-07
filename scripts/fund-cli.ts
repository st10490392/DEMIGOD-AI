// DEMIGOD Fund CLI.
//
//   npm run fund -- check-data  --file data/raw/EURUSD_M15.csv
//   npm run fund -- backtest    --symbol EURUSD --tf M15 [--cost-mult 1] [--min-score 6]
//   npm run fund -- gates       --symbol EURUSD --tf M15 [--others GBPUSD,XAUUSD] [--idea fund/strategies/lsdf-v1.idea.json]
//   npm run fund -- weekly
//   npm run fund -- shield-check --symbol EURUSD --side BUY --entry 1.1 --stop 1.0985 --tp 1.103 [--news fund/calendar.json]
//
// Data files: fund/data/clean/<SYMBOL>_<TF>.csv with columns time,open,high,low,close,volume
// (time = bar OPEN time, ISO-8601 UTC). Use scripts/mt5_export.py to produce them from MT5.
// HTF files for bias: <SYMBOL>_H1.csv, <SYMBOL>_H4.csv, <SYMBOL>_D1.csv (optional but needed for the 0–10 score).

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBacktest } from '../backend/fund/backtest';
import { FUND_LIMITS, INSTRUMENTS } from '../backend/fund/config';
import { reportToMarkdown, type IdeaCard } from '../backend/fund/gates';
import { appendGateRow, appendGraveyard, readTrades } from '../backend/fund/journal';
import { runGatePipeline, type SymbolData } from '../backend/fund/pipeline';
import { checkOrder, driftAlarm, lotsForRisk, newShieldState, type NewsEvent } from '../backend/fund/shield';
import { summarize } from '../backend/fund/stats';
import type { Candle } from '../backend/market-data/types';
import { createLsdfStrategy } from '../backend/strategy/lsdf-v1';

const FUND_DIR = process.env.FUND_DIR ?? 'fund';
const today = (): string => new Date().toISOString().slice(0, 10);

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = 'true';
      else {
        out[a.slice(2)] = next;
        i++;
      }
    }
  }
  return out;
}

function loadCandles(file: string): Candle[] {
  if (!existsSync(file)) throw new Error(`Missing data file ${file}. Export it with scripts/mt5_export.py (see docs/FUND.md).`);
  const lines = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const header = lines[0]!.toLowerCase().split(',');
  const col = (n: string): number => {
    const i = header.indexOf(n);
    if (i < 0) throw new Error(`${file}: missing column "${n}"`);
    return i;
  };
  const [it, io, ih, il, ic] = [col('time'), col('open'), col('high'), col('low'), col('close')];
  const iv = header.indexOf('volume');
  return lines.slice(1).map((l) => {
    const c = l.split(',');
    return { time: new Date(c[it]!).toISOString(), open: Number(c[io]), high: Number(c[ih]), low: Number(c[il]), close: Number(c[ic]), volume: iv >= 0 ? Number(c[iv]) : null };
  });
}

function loadSymbol(symbol: string, tf: 'M5' | 'M15'): SymbolData {
  const dir = join(FUND_DIR, 'data', 'clean');
  const opt = (t: string): Candle[] | undefined => (existsSync(join(dir, `${symbol}_${t}.csv`)) ? loadCandles(join(dir, `${symbol}_${t}.csv`)) : undefined);
  return { symbol, timeframe: tf, candles: loadCandles(join(dir, `${symbol}_${tf}.csv`)), htf: { D1: opt('D1'), H4: opt('H4'), H1: opt('H1') } };
}

const TF_MIN: Record<string, number> = { M5: 5, M15: 15, H1: 60, H4: 240, D1: 1440 };

function checkData(file: string, tf: string): number {
  const c = loadCandles(file);
  const issues: string[] = [];
  const step = (TF_MIN[tf] ?? 15) * 60_000;
  let dup = 0;
  let unordered = 0;
  let badPrint = 0;
  let zeroVol = 0;
  let gaps = 0;
  let weekendGap = 0;
  for (let i = 0; i < c.length; i++) {
    const k = c[i]!;
    if (!(k.high >= Math.max(k.open, k.close, k.low) && k.low <= Math.min(k.open, k.close, k.high)) || [k.open, k.high, k.low, k.close].some((x) => !Number.isFinite(x) || x <= 0)) badPrint++;
    if (k.volume === 0) zeroVol++;
    if (i > 0) {
      const d = Date.parse(k.time) - Date.parse(c[i - 1]!.time);
      if (d === 0) dup++;
      else if (d < 0) unordered++;
      else if (d > step) {
        const wk = new Date(Date.parse(c[i - 1]!.time)).getUTCDay();
        if (d > 3 * 86_400_000 || wk === 5 || wk === 6) weekendGap++;
        else gaps++;
      }
    }
  }
  if (dup) issues.push(`${dup} duplicate timestamps`);
  if (unordered) issues.push(`${unordered} out-of-order bars`);
  if (badPrint) issues.push(`${badPrint} bad prints (high<low, non-positive or non-finite)`);
  console.log(`${file}: ${c.length} bars ${c[0]?.time} → ${c[c.length - 1]?.time}`);
  console.log(`  weekend/holiday gaps (normal): ${weekendGap} · unexpected intraday gaps: ${gaps} · zero-volume bars: ${zeroVol}`);
  if (gaps > c.length * 0.01) issues.push(`${gaps} unexpected gaps (>1% of bars): data may be incomplete`);
  console.log(issues.length ? `  PROBLEMS: ${issues.join('; ')}\n  Fix or drop the bad bars and log it in fund/data/sources.md. Never fill prices with guesses.` : '  Integrity checks passed.');
  console.log('  Reminder: times must be UTC. MT5 exports are in broker server time; scripts/mt5_export.py converts them.');
  return issues.length ? 1 : 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = args(rest);
  switch (cmd) {
    case 'check-data':
      return checkData(a.file ?? '', a.tf ?? 'M15');

    case 'backtest': {
      const symbol = a.symbol ?? 'EURUSD';
      const tf = (a.tf ?? 'M15') as 'M5' | 'M15';
      const spec = INSTRUMENTS[symbol];
      if (!spec) throw new Error(`Unknown symbol ${symbol}`);
      if (!spec.verified) console.warn(`WARNING: ${symbol} costs are unverified assumptions (backend/fund/config.ts). Replace them with your real Headway spreads before trusting results.`);
      const d = loadSymbol(symbol, tf);
      const r = runBacktest({
        ...d,
        strategy: createLsdfStrategy({}),
        cost: { spread: spec.spread, slippage: spec.slippage },
        costMultiplier: Number(a['cost-mult'] ?? 1),
        minBaseScore: a['min-score'] ? Number(a['min-score']) : undefined,
        runId: `${symbol}-${tf}-${today()}`,
      });
      const s = summarize(r.trades.map((t) => t.rNet));
      console.log(`${symbol} ${tf}  trades ${s.n}  win ${(s.winRate * 100).toFixed(1)}%  expectancy ${s.expectancyR.toFixed(3)}R  net ${s.netR.toFixed(1)}R  PF ${s.profitFactor?.toFixed(2) ?? '∞'}  maxDD ${s.maxDrawdownR.toFixed(1)}R (${(s.maxDrawdownR * FUND_LIMITS.riskPerTradePct).toFixed(2)}% of account)`);
      console.log(`cancelled: ran-1.5R ${r.cancelledRan}, window-end ${r.cancelledWindow}${r.killed ? `\n${r.killReason}` : ''}`);
      const out = join(FUND_DIR, 'backtests');
      mkdirSync(out, { recursive: true });
      const file = join(out, `${symbol}-${tf}-${today()}-x${a['cost-mult'] ?? 1}.json`);
      writeFileSync(file, JSON.stringify(r, null, 2));
      console.log(`saved ${file}`);
      return 0;
    }

    case 'gates': {
      const symbol = a.symbol ?? 'EURUSD';
      const tf = (a.tf ?? 'M15') as 'M5' | 'M15';
      const ideaFile = a.idea ?? join(FUND_DIR, 'strategies', 'lsdf-v1.idea.json');
      const idea = JSON.parse(readFileSync(ideaFile, 'utf8')) as IdeaCard;
      const others = (a.others ?? '').split(',').filter(Boolean).map((s) => loadSymbol(s, tf));
      console.log(`Running 7 gates for ${idea.name} on ${symbol} ${tf} with ${others.length} other symbols. This runs many backtests; M15 over 4 years can take a while.`);
      const out = runGatePipeline({ idea, main: loadSymbol(symbol, tf), others, slowSwing: a['slow-swing'] === 'true' });
      const md = reportToMarkdown(out.report);
      console.log(md);
      mkdirSync(join(FUND_DIR, 'backtests'), { recursive: true });
      appendFileSync(join(FUND_DIR, 'backtests', `gates-${today()}.md`), md + `\n\nVariants tried: ${out.variantsTried}\n\n`);
      appendGateRow(join(FUND_DIR, 'gates.csv'), out.report, today(), `${symbol}-${tf}-${today()}`);
      if (!out.report.allPass) {
        appendGraveyard(join(FUND_DIR, 'graveyard.md'), out.report, today());
        console.log('Not all gates passed: logged to graveyard.md. No setup from this idea.');
        return 2;
      }
      console.log('All 7 gates passed. The idea may produce setups; each setup still needs 8/10.');
      return 0;
    }

    case 'weekly': {
      const rows = readTrades(join(FUND_DIR, 'trades.csv'));
      const live = rows.filter((r) => r.exit_price !== '' && r.r_multiple !== '');
      const rs = live.map((r) => Number(r.r_multiple));
      const s = summarize(rs);
      console.log(`Closed trades ${s.n}  net ${s.netR.toFixed(2)}R  expectancy ${s.expectancyR.toFixed(3)}R  win ${(s.winRate * 100).toFixed(1)}%  maxDD ${s.maxDrawdownR.toFixed(2)}R`);
      const expected = live.map((r) => Number(r.backtest_expected_r)).filter(Number.isFinite);
      if (expected.length) {
        const dr = driftAlarm(rs, expected.length >= 20 ? expected : rs);
        console.log(dr.reason);
      }
      if (s.n < 30) console.log(`Fewer than 30 trades: no verdict yet (judge strategies on 30+ trades, not days).`);
      return 0;
    }

    case 'shield-check': {
      const symbol = a.symbol ?? 'EURUSD';
      const entry = Number(a.entry);
      const stop = Number(a.stop);
      const now = a.now ? new Date(a.now) : new Date();
      const events: NewsEvent[] = a.news && existsSync(a.news) ? (JSON.parse(readFileSync(a.news, 'utf8')) as NewsEvent[]) : [];
      const lots = a.lots ? Number(a.lots) : lotsForRisk(entry, stop, symbol);
      const d = checkOrder(
        { source: 'STRATEGY', venue: 'PAPER', symbol, side: a.side === 'SELL' ? 'SELL' : 'BUY', orderType: 'LIMIT', entry, stopLoss: stop, takeProfit: Number(a.tp), lots, expiresAt: a.expires ?? null },
        newShieldState(now),
        now,
        events,
      );
      console.log(JSON.stringify({ lots, ...d }, null, 2));
      return d.allowed ? 0 : 3;
    }

    default:
      console.log('Commands: check-data, backtest, gates, weekly, shield-check. See the header of scripts/fund-cli.ts.');
      return cmd ? 1 : 0;
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
