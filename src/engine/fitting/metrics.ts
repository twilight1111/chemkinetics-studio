import type { FitMetrics } from '../types/fitting';

/**
 * Least-squares metrics under independent Gaussian noise (equal weights).
 * AIC/AICc/BIC use n·ln(SSE/n); a perfect fit (SSE=0) gives -Infinity,
 * which JSON export renders as null.
 */
export function computeMetrics(
  residuals: readonly number[],
  observed: readonly number[],
  p: number,
): FitMetrics {
  const n = residuals.length;
  if (n === 0) {
    return { sse: 0, rmse: 0, mae: 0, r2: null, aic: NaN, aicc: null, bic: NaN, n: 0, p };
  }
  let sse = 0;
  let absSum = 0;
  for (const r of residuals) {
    sse += r * r;
    absSum += Math.abs(r);
  }
  const rmse = Math.sqrt(sse / n);
  const mae = absSum / n;

  const mean = observed.reduce((s, y) => s + y, 0) / n;
  let sst = 0;
  for (const y of observed) sst += (y - mean) ** 2;
  const r2 = sst > 0 ? 1 - sse / sst : null;

  const logTerm = n * Math.log(sse / n);
  const aic = logTerm + 2 * p;
  const aicc = n - p - 1 > 0 ? aic + (2 * p * (p + 1)) / (n - p - 1) : null;
  const bic = logTerm + p * Math.log(n);

  return { sse, rmse, mae, r2, aic, aicc, bic, n, p };
}