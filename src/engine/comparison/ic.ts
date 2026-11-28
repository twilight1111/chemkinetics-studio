import type { ComparisonMetric, ModelCriteria } from '../types/comparison';

/**
 * Gaussian information criteria with a PROFILED residual-variance parameter.
 *
 * Under i.i.d. Gaussian errors the MLE of σ² is SSE/n, so the maximised
 * log-likelihood is −n/2·[ln(2π) + 1 + ln(SSE/n)]. With K = p + 1 free
 * parameters (p kinetic estimates + the estimated variance):
 *   AIC  = n[ln(2π) + 1 + ln(SSE/n)] + 2K
 *   AICc = AIC + 2K(K+1)/(n−K−1)          valid only when n − K − 1 > 0
 *   BIC  = n[ln(2π) + 1 + ln(SSE/n)] + K·ln n
 *
 * This is intentionally separate from computeMetrics(), whose `p` parameter is
 * the kinetic free-parameter count and whose AIC omits both the +1 variance
 * parameter and the constant term. Reusing that path would undercount K.
 */
export function gaussianInformationCriteria(
  sse: number,
  n: number,
  p: number,
): ModelCriteria {
  const k = p + 1;
  const rmse = n > 0 ? Math.sqrt(sse / n) : Number.NaN;
  if (!(n > 0) || !Number.isFinite(sse) || sse <= 0) {
    // SSE = 0 is a perfect fit: the profiled Gaussian likelihood diverges
    // (−∞), so AIC/AICc/BIC are not finite. Report null rather than a
    // fabricated value; the caller records the 'degenerate-sse' exclusion.
    return { n, p, k, sse, rmse, aic: null, aicc: null, bic: null };
  }
  const logTerm = n * (Math.log(2 * Math.PI) + 1 + Math.log(sse / n));
  const aic = logTerm + 2 * k;
  const aicc = n - k - 1 > 0 ? aic + (2 * k * (k + 1)) / (n - k - 1) : null;
  const bic = logTerm + k * Math.log(n);
  return {
    n,
    p,
    k,
    sse,
    rmse,
    aic: Number.isFinite(aic) ? aic : null,
    aicc: aicc !== null && Number.isFinite(aicc) ? aicc : null,
    bic: Number.isFinite(bic) ? bic : null,
  };
}

export interface AkaikeRanking {
  /** Δ relative to the minimum finite value of the list. */
  deltas: (number | null)[];
  /** exp(−Δ/2) normalised to sum 1; null for non-finite entries. */
  weights: (number | null)[];
  /** Sum of the returned weights (≈1 when at least one finite value exists). */
  sum: number | null;
}

/**
 * Δ and Akaike weights for one criterion. Non-finite (null) values propagate as
 * null deltas/weights so a partially-applicable criterion is never silently
 * coerced. Weights are only defined when every value is finite; the caller
 * guarantees this for the chosen metric (AIC is always finite for SSE > 0;
 * AICc is chosen only when every ranked model has a valid AICc).
 */
export function computeAkaikeRanking(values: readonly (number | null)[]): AkaikeRanking {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (finite.length === 0) {
    return { deltas: values.map(() => null), weights: values.map(() => null), sum: null };
  }
  const min = Math.min(...finite);
  const deltas = values.map((v) => (v === null || !Number.isFinite(v) ? null : v - min));
  if (deltas.some((d) => d === null)) {
    return { deltas, weights: values.map(() => null), sum: null };
  }
  const raw = (deltas as number[]).map((d) => Math.exp(-d / 2));
  const total = raw.reduce((a, b) => a + b, 0);
  const weights = raw.map((r) => (total > 0 ? r / total : 0));
  const sum = weights.reduce((a, b) => a + b, 0);
  return { deltas, weights, sum };
}

/**
 * Deltas for every criterion independently (each relative to its own minimum
 * over the SAME per-model value list). Used for display only; weights come from
 * computeAkaikeRanking on the CHOSEN metric.
 */
export function deltasFor(values: readonly (number | null)[]): (number | null)[] {
  return computeAkaikeRanking(values).deltas;
}

export interface ChosenMetric {
  metric: ComparisonMetric | null;
  fallbackReason: string | null;
}

/**
 * AICc is used only when EVERY ranked model has a valid AICc (n−K−1 > 0).
 * A single inapplicable AICc forces AIC for all ranked models, so the
 * comparison is always made at one common criterion.
 */
export function chooseComparisonMetric(aiccValues: readonly (number | null)[]): ChosenMetric {
  if (aiccValues.length === 0) {
    return { metric: null, fallbackReason: null };
  }
  const allAiccValid = aiccValues.every((v) => v !== null && Number.isFinite(v));
  if (allAiccValid) return { metric: 'aicc', fallbackReason: null };
  return {
    metric: 'aic',
    fallbackReason:
      '至少一个参与排名的模型 n−K−1 ≤ 0，AICc 不适用；为保证所有模型在同一准则下可比，整体回退 AIC。',
  };
}
