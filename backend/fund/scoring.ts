// DEMIGOD Fund — the 0–10 "A+ only" setup score.
//
//   engine base score  0–8   pool significance (0–2) + displacement (0–2) + HTF bias (D1 2, H4 1, H1 1)
//   SMT divergence     0–2   a correlated instrument failed to confirm the sweep
//   total              0–10  only 8+ reaches the morning brief

import type { Candle } from '../market-data/types';
import { FUND_LIMITS } from './config';

/**
 * SMT divergence for one pair. For a BUY (sell-side sweep) the primary instrument
 * made a new low after `sweepTime` but the peer did not; for a SELL the mirror.
 * Returns null when either series lacks the data to decide.
 */
export function smtDivergence(side: 'BUY' | 'SELL', primary: readonly Candle[], peer: readonly Candle[], sweepTime: string, lookback = 20): boolean | null {
  const t0 = Date.parse(sweepTime);
  const split = (c: readonly Candle[]) => ({
    prior: c.filter((k) => Date.parse(k.time) < t0).slice(-lookback),
    after: c.filter((k) => Date.parse(k.time) >= t0),
  });
  const a = split(primary);
  const b = split(peer);
  if (a.prior.length < lookback || b.prior.length < lookback || a.after.length === 0 || b.after.length === 0) return null;
  if (side === 'BUY') {
    const primarySwept = Math.min(...a.after.map((k) => k.low)) < Math.min(...a.prior.map((k) => k.low));
    const peerSwept = Math.min(...b.after.map((k) => k.low)) < Math.min(...b.prior.map((k) => k.low));
    return primarySwept && !peerSwept;
  }
  const primarySwept = Math.max(...a.after.map((k) => k.high)) > Math.max(...a.prior.map((k) => k.high));
  const peerSwept = Math.max(...b.after.map((k) => k.high)) > Math.max(...b.prior.map((k) => k.high));
  return primarySwept && !peerSwept;
}

export interface ScoredSetup {
  baseScore: number;
  smtPoints: number;
  /** null = SMT could not be evaluated (missing peer data); scored as 0. */
  smt: boolean | null;
  score: number;
  passes: boolean;
}

/** `smtResults` has one entry per peer instrument; any confirmed divergence earns the 2 points. */
export function finalScore(baseScore: number, smtResults: ReadonlyArray<boolean | null>, minScore: number = FUND_LIMITS.minScore): ScoredSetup {
  const known = smtResults.filter((r): r is boolean => r !== null);
  const smt = known.length === 0 ? null : known.some(Boolean);
  const smtPoints = smt ? 2 : 0;
  const score = baseScore + smtPoints;
  return { baseScore, smtPoints, smt, score, passes: score >= minScore };
}
