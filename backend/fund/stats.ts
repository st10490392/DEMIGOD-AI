// DEMIGOD Fund — statistics helpers (pure, seeded, deterministic).

/** Small fast seeded PRNG so every Monte Carlo result is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

export const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
export const mean = (v: readonly number[]): number => (v.length ? sum(v) / v.length : 0);
export function stdev(v: readonly number[]): number {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(sum(v.map((x) => (x - m) ** 2)) / (v.length - 1));
}

/** Largest peak-to-trough fall of the cumulative R curve (a positive number, in R). */
export function maxDrawdownR(rs: readonly number[]): number {
  let peak = 0;
  let cum = 0;
  let dd = 0;
  for (const r of rs) {
    cum += r;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
  }
  return dd;
}

export interface TradeStats {
  n: number;
  winRate: number;
  avgWinR: number;
  avgLossR: number;
  /** win rate × average win − loss rate × average loss (R per trade). */
  expectancyR: number;
  netR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  /** Per-trade Sharpe (mean / stdev of R). */
  sharpe: number;
}

export function summarize(rs: readonly number[]): TradeStats {
  const n = rs.length;
  const wins = rs.filter((r) => r > 0);
  const losses = rs.filter((r) => r <= 0);
  const winRate = n ? wins.length / n : 0;
  const avgWinR = mean(wins);
  const avgLossR = Math.abs(mean(losses));
  const grossLoss = Math.abs(sum(losses));
  const sd = stdev(rs);
  return {
    n,
    winRate,
    avgWinR,
    avgLossR,
    expectancyR: n ? winRate * avgWinR - (1 - winRate) * avgLossR : 0,
    netR: sum(rs),
    profitFactor: grossLoss > 0 ? sum(wins) / grossLoss : wins.length ? null : 0,
    maxDrawdownR: maxDrawdownR(rs),
    sharpe: sd > 0 ? mean(rs) / sd : 0,
  };
}

export function shuffle<T>(arr: readonly T[], rand: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Monte Carlo: reshuffle the trade order and return the max drawdown (R) of each run. */
export function monteCarloDrawdowns(rs: readonly number[], sims: number, seed: number): number[] {
  const rand = mulberry32(seed);
  const out: number[] = [];
  for (let i = 0; i < sims; i++) out.push(maxDrawdownR(shuffle(rs, rand)));
  return out;
}

// ---- Normal distribution helpers (for the deflated Sharpe ratio) -----------

export function normCdf(x: number): number {
  // Abramowitz–Stegun 7.1.26 via erf.
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/** Inverse normal CDF (Acklam's approximation). */
export function normInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - plow) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

function skewKurt(v: readonly number[]): { skew: number; kurt: number } {
  const m = mean(v);
  const sd = Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
  if (sd === 0) return { skew: 0, kurt: 3 };
  return {
    skew: mean(v.map((x) => ((x - m) / sd) ** 3)),
    kurt: mean(v.map((x) => ((x - m) / sd) ** 4)),
  };
}

/**
 * Deflated Sharpe ratio (Bailey & López de Prado): the probability that the
 * observed per-trade Sharpe is real after allowing for the number of variants
 * tried. `variantSharpes` holds the per-trade Sharpe of EVERY variant tested.
 */
export function deflatedSharpeProbability(rs: readonly number[], variantSharpes: readonly number[]): number {
  const T = rs.length;
  if (T < 5) return 0;
  const sr = mean(rs) / (stdev(rs) || Number.POSITIVE_INFINITY);
  const N = variantSharpes.length;
  let sr0 = 0;
  if (N > 1) {
    const gamma = 0.5772156649;
    sr0 = stdev(variantSharpes) * ((1 - gamma) * normInv(1 - 1 / N) + gamma * normInv(1 - 1 / (N * Math.E)));
  }
  const { skew, kurt } = skewKurt(rs);
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return normCdf(((sr - sr0) * Math.sqrt(T - 1)) / denom);
}
