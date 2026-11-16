import type { DataPoint, ExperimentDataset } from '../types/data';
import type { FitResult } from '../types/fitting';
import { gaussian, mulberry32 } from '../random/mulberry32';

/**
 * Deterministic per-replicate seed from the master seed and replicate index
 * (splitmix32-style integer finalizer). Replicate b always derives the same
 * seed regardless of how the work is chunked or parallelized, so the sampled
 * noise — and therefore the bootstrap result — is invariant to execution order.
 */
export function replicateSeed(masterSeed: number, index: number): number {
  let h = (masterSeed >>> 0) ^ Math.imul(index + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return (h ^ (h >>> 15)) >>> 0;
}

/**
 * Per-observation noise scale (mol/L) for the parametric bootstrap, aligned
 * with fit.residuals order.
 * - OLS: a single homoscedastic sigma estimated from the fitted residuals,
 *   s = sqrt(SSE / (n - p)). This assumes equal measurement variance across all
 *   species and concentrations.
 * - WLS: the user-declared measurement sigma recovered from the weights actually
 *   used (sigma_i = 1 / sqrt(w_i)). It is never re-estimated from residuals.
 */
export interface NoiseModel {
  mode: 'ols' | 'wls';
  sigma: number[];
  /** Homoscedastic OLS estimate (mol/L); null for WLS. */
  olsSigma: number | null;
}

/**
 * Null when the OLS noise scale is not estimable (n - p <= 0). This function
 * stays a pure estimator: it can return a zero scale (exact zero residuals) or
 * non-finite scales (invalid WLS weights); the bootstrap entry point gates
 * those degenerate/invalid cases as 'not-executed' before any resampling.
 */
export function estimateNoiseScale(fit: FitResult): NoiseModel | null {
  if (fit.weightMode === 'wls') {
    const sigma = fit.weightsUsed.map((w) => 1 / Math.sqrt(w));
    return { mode: 'wls', sigma, olsSigma: null };
  }
  const n = fit.residuals.length;
  const p = fit.uncertainty.nFree;
  const dof = n - p;
  if (dof <= 0) return null;
  let sse = 0;
  for (const r of fit.residuals) sse += r.residual * r.residual;
  const s = Math.sqrt(sse / dof);
  return { mode: 'ols', sigma: fit.residuals.map(() => s), olsSigma: s };
}

/**
 * One parametric-bootstrap replicate dataset. The fitted predictions are the
 * "true" mean; independent Gaussian noise with the declared/estimated sigma is
 * added to each USED observation. The original time points, species missing
 * mask and display units are preserved exactly: a species absent at a time
 * point stays absent. Simulated concentrations are NOT clamped at zero — the
 * Gaussian noise model is kept intact (clamping would censor the noise and
 * bias the bootstrap).
 *
 * NEGATIVE-VALUE BOUNDARY (internal simulation vs data import):
 * - Simulated replicates MAY contain negative concentrations when the mean is
 *   near zero relative to sigma. This is statistically correct: under a
 *   Gaussian measurement model, negative readings are legitimate draws.
 * - The refit path (fitModel) deliberately does NOT apply the CSV-import
 *   validation (validateDataset) to these internal datasets; it only checks
 *   model/species/t0 compatibility, so negative draws are accepted as data.
 * - validateDataset/parseCsv (the user-facing import flow) REJECT negative
 *   concentrations with DATA_NEGATIVE_CONCENTRATION. Simulated replicates must
 *   never be routed through that import flow or exported as if they were
 *   measured data. They are always marked synthetic: true with
 *   meta.bootstrapMethod = 'parametric' and meta.bootstrapSeed for provenance.
 *
 * Random draws are consumed in fit.residuals order, so the replicate depends
 * only on (seed, fit, dataset), never on chunking or point-iteration order.
 */
export function simulateReplicateDataset(
  dataset: ExperimentDataset,
  fit: FitResult,
  noise: NoiseModel,
  seed: number,
): ExperimentDataset {
  const rng = mulberry32(seed);
  const byKey = new Map<string, { predicted: number; sigma: number; z: number }>();
  fit.residuals.forEach((r, i) => {
    byKey.set(`${r.t}|${r.species}`, {
      predicted: r.predicted,
      sigma: noise.sigma[i],
      z: gaussian(rng),
    });
  });

  const points: DataPoint[] = dataset.points.map((pt) => {
    const concentrations: DataPoint['concentrations'] = {};
    for (const sp of Object.keys(pt.concentrations)) {
      const entry = byKey.get(`${pt.t}|${sp}`);
      const original = pt.concentrations[sp];
      // A present-but-unused species (not in fit.residuals) keeps its original
      // value; it does not enter the objective, so it must not consume a draw.
      concentrations[sp] = entry ? entry.predicted + entry.sigma * entry.z : original;
    }
    return { t: pt.t, concentrations };
  });

  return {
    ...dataset,
    id: `${dataset.id}-boot-${seed}`,
    synthetic: true,
    points,
    meta: { ...dataset.meta, bootstrapSeed: seed, bootstrapMethod: 'parametric' },
  };
}