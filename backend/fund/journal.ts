// DEMIGOD Fund — file-based journal (trades.csv, graveyard.md, shortlist.md, gates.csv).
// Plain files on purpose: the owner can open them in any editor or spreadsheet.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GateReport } from './gates';

export const TRADE_COLUMNS = [
  'trade_id',
  'strategy',
  'mode',
  'market',
  'side',
  'entry_time',
  'entry_price',
  'size',
  'stop',
  'target',
  'exit_time',
  'exit_price',
  'fees',
  'funding',
  'slippage',
  'pnl',
  'r_multiple',
  'setup_score',
  'regime',
  'backtest_id',
  'backtest_expected_r',
  'notes',
] as const;

export type TradeColumn = (typeof TRADE_COLUMNS)[number];
export type TradeRow = Partial<Record<TradeColumn, string | number | null>>;

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tradesCsvHeader(): string {
  return TRADE_COLUMNS.join(',') + '\n';
}

export function tradeRowToCsv(row: TradeRow): string {
  return TRADE_COLUMNS.map((c) => csvCell(row[c])).join(',') + '\n';
}

function ensureFile(path: string, initial: string): void {
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) writeFileSync(path, initial);
}

/** Appends a trade. Columns the exchange did not report stay blank: never guess a number. */
export function appendTrade(path: string, row: TradeRow): void {
  ensureFile(path, tradesCsvHeader());
  appendFileSync(path, tradeRowToCsv(row));
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export function readTrades(path: string): Array<Record<string, string>> {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]!);
  return lines.slice(1).map((l) => {
    const cells = parseCsvLine(l);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

export function appendGraveyard(path: string, report: GateReport, today: string): void {
  ensureFile(path, '# Graveyard\n\nEvery killed idea, with the gate it failed. No retest within a month unless the regime changed.\n\n');
  const failed = report.gates.filter((g) => !g.pass).map((g) => `gate ${g.gate} ${g.name} (${g.value})`);
  appendFileSync(path, `- **${today}** ${report.idea}: failed ${failed.join('; ')}\n`);
}

export function appendGateRow(path: string, report: GateReport, today: string, runId: string): void {
  ensureFile(path, 'date,idea,run_id,g1,g2,g3,g4,g5,g6,g7,passed\n');
  const flags: string[] = report.gates.map((g) => (g.pass ? 'PASS' : 'FAIL'));
  while (flags.length < 7) flags.push('');
  appendFileSync(path, [today, csvCell(report.idea), csvCell(runId), ...flags, report.passed].join(',') + '\n');
}

export function writeShortlist(path: string, rows: Array<{ symbol: string; side: string; score: number; entry: number; stop: number; target: number; backtestId: string; killIf: string }>, today: string): void {
  const body = rows.length
    ? rows.map((r, i) => `### Setup ${i + 1}: ${r.symbol} ${r.side}, score ${r.score}/10\n- Entry ${r.entry} · Stop ${r.stop} · Target ${r.target} (2.0R)\n- Backtest: ${r.backtestId}\n- KILL IT IF: ${r.killIf}\n`).join('\n')
    : 'No trade tonight. Nothing scored 8/10 or higher.\n';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `# Shortlist ${today}\n\nOnly setups scoring 8/10 or higher appear here.\n\n${body}`);
}
