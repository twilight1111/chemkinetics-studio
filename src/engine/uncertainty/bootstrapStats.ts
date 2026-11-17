/**
 * Pure distribution helpers for the bootstrap. No engine, UI or browser
 * dependencies; every function is deterministic and unit-testable in isolation.
 */

/** Arithmetic mean; NaN for an empty array. */
export function mean(x: readonly number[]): number {
  if (x.length === 0) return Number.NaN;
  let s = 0;
  for (const v of x) s += v;
  return s / x.length;
}

/** Sample standard deviation (n - 1); null when fewer than 2 values. */
export function sampleSd(x: readonly number[]): number | null {
  const n = x.length;
  if (n < 2) return null;
  const m = mean(x);
  let s = 0;
  for (const v of x) s += (v - m) ** 2;
  return Math.sqrt(s / (n - 1));
}

/**
 * Quantile of an ascending-sorted array by linear interpolation between
 * closest ranks (the "type 7" convention, matching numpy's default). q in [0,1].
 */
export function quantileSorted(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Pearson correlation of two equal-length samples; null when n < 2 or either
 * variance is zero (a parameter pinned at a bound has no spread). Clamped to
 * [-1, 1] to guard against roundoff overshoot.
 */
export function pearsonCorrelation(x: readonly number[], y: readonly number[]): number | null {
  const n = x.length;
  if (n < 2 || n !== y.length) return null;
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return null;
  const rho = sxy / Math.sqrt(sxx * syy);
  return Number.isFinite(rho) ? Math.max(-1, Math.min(1, rho)) : null;
}