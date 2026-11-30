import type { DataPoint, ExperimentDataset } from '../types/data';
import type { FitResult } from '../types/fitting';
import type { NoiseScaleProvenance } from '../types/uncertainty';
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
 * Relative noise level at/below which OLS residuals are dominated by numerical
 * precision (floating-point roundoff, integrator and optimizer tolerance), not
 * measurement noise. Set to the DOPRI5 default rtol (1e-8, solver/index.ts) and
 * the same order as Brent's sqrt(eps) relative tolerance (~1.5e-8): residuals
 * at/below the integrator/optimizer's OWN relative accuracy cannot carry
 * measurement information. The criterion is relative to the concentration
 * scale — never an absolute concentration threshold — so legitimate dilute
 * data (e.g. 1e-9 mol/L with real noise) is assessed like unit-scale data.
 */
export const NUMERICAL_DOMINATED_REL = 1e-8;
/**
 * Upper edge of the ambiguous band: above NUMERICAL_DOMINATED_REL but at/below
 * this level, genuine measurement noise cannot be reliably distinguished from
 * solver/roundoff contamination. Results are kept, with provenance disclosure
 * and a 'caution' downgrade, rather than silently claimed reliable.
 */
export const AMBIGUOUS_NOISE_REL = 1e-6;

export interface NoiseScaleAssessment {
  provenance: NoiseScaleProvenance;
  /** OLS sigma / concentrationScale; null for WLS (declared, not estimated). */
  relativeNoise: number | null;
  /** max(|predicted|, |observed|) over the used residuals (mol/L). */
  concentrationScale: number;
}

/**
 * Classify the resampling noise scale by its provenance. WLS sigma is the
 * user's declaration (instrument spec / prior) and is returned as 'declared'
 * without assessment. OLS sigma is residual-estimated and classified by its
 * level RELATIVE to the concentration scale. Pure (noiseless) data yields
 * residuals at roundoff/tolerance level, which must not be advertised as
 * measurement uncertainty.
 */
export function assessNoiseScale(fit: FitResult, noise: NoiseModel): NoiseScaleAssessment {
  let scale = 0;
  for (const r of fit.residuals) {
    scale = Math.max(scale, Math.abs(r.predicted), Math.abs(r.observed));
  }
  if (noise.mode === 'wls') {
    return { provenance: 'declared', relativeNoise: null, concentrationScale: scale };
  }
  const s = noise.olsSigma ?? 0;
  if (!(scale > 0) || !Number.isFinite(s)) {
    return { provenance: 'residual-ambiguous', relativeNoise: null, concentrationScale: scale };
  }
  const rel = s / scale;
  const provenance: NoiseScaleProvenance =
    rel <= NUMERICAL_DOMINATED_REL
      ? 'residual-numerical'
      : rel <= AMBIGUOUS_NOISE_REL
        ? 'residual-ambiguous'
        : 'residual-measurement';
  return { provenance, relativeNoise: rel, concentrationScale: scale };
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

/**
 * Minimum number of finite residuals a species must contribute before its
 * empirical residual distribution can be resampled. Below this the pool is too
 * small to represent the noise (and the percentile CI could not be estimated
 * stably); the residual bootstrap refuses rather than fabricating values.
 */
export const MIN_RESIDUAL_POOL = 5;

/**
 * Soft advisory threshold for residual pool size. A pool in [MIN_RESIDUAL_POOL,
 * RESIDUAL_POOL_CAUTION_THRESHOLD) still runs normally, but its empirical
 * residual distribution is small: the high-percentile tails that define the CI
 * endpoints are estimated from few order statistics. Such runs get a
 * small-sample warning and a 'caution' reliability downgrade — WITHOUT changing
 * the completed status, the SE, the percentile/BCa intervals, or any existing
 * statistical rejection rule. Reaching this count is NOT a guarantee of
 * reliability; it only marks the point below which we stop *adding* the caveat.
 */
export const RESIDUAL_POOL_CAUTION_THRESHOLD = 10;

/** Per-species centered residual pools; species are NEVER mixed. */
export interface ResidualPools {
  bySpecies: Map<string, number[]>;
}

export type ResidualPoolBuildResult =
  | { ok: true; pools: ResidualPools }
  | {
      ok: false;
      reason: 'residual-nonfinite' | 'insufficient-residual-pool';
      /** Species that failed the check (empty for a structural non-finite). */
      species: string[];
      detail: string;
    };

/**
 * Build per-species centered residual pools e_ij^c = e_ij − ē_j from
 * fit.residuals. Residuals are grouped strictly by species (never pooled across
 * species). A non-finite residual makes the pool unusable; a species with fewer
 * than MIN_RESIDUAL_POOL finite residuals is refused.
 */
export function buildResidualPools(fit: FitResult): ResidualPoolBuildResult {
  const grouped = new Map<string, number[]>();
  for (const r of fit.residuals) {
    const arr = grouped.get(r.species) ?? [];
    arr.push(r.residual);
    grouped.set(r.species, arr);
  }
  const bySpecies = new Map<string, number[]>();
  const nonFinite: string[] = [];
  const tooSmall: string[] = [];
  for (const [sp, values] of grouped) {
    if (values.some((v) => !Number.isFinite(v))) {
      nonFinite.push(sp);
      continue;
    }
    if (values.length < MIN_RESIDUAL_POOL) {
      tooSmall.push(`${sp}(${values.length})`);
      continue;
    }
    let sum = 0;
    for (const v of values) sum += v;
    const mean = sum / values.length;
    bySpecies.set(
      sp,
      values.map((v) => v - mean),
    );
  }
  if (nonFinite.length > 0) {
    return {
      ok: false,
      reason: 'residual-nonfinite',
      species: nonFinite,
      detail: `物种 ${nonFinite.join(', ')} 的拟合残差包含非有限值，无法构造残差池`,
    };
  }
  if (tooSmall.length > 0) {
    return {
      ok: false,
      reason: 'insufficient-residual-pool',
      species: tooSmall,
      detail: `物种残差数不足 ${MIN_RESIDUAL_POOL} 个：${tooSmall.join(', ')}`,
    };
  }
  return { ok: true, pools: { bySpecies } };
}

/**
 * One RESIDUAL-bootstrap replicate dataset. For every used observation the
 * original fitted prediction is kept as the mean and a centered residual is
 * drawn WITH REPLACEMENT from that observation's own species pool:
 * y*_i = f̂(t_i;θ̂) + e*_species(i). Species pools are never mixed, so the
 * replicate preserves each species' residual distribution. The original time
 * points, species missing mask, ordering and display units are preserved
 * exactly; simulated concentrations are NOT clamped at zero.
 *
 * Draws are consumed in fit.residuals order, so a replicate depends only on
 * (seed, fit/pools) and never on chunking or point-iteration order. Accepts
 * negative simulated values by the same internal-simulation boundary as the
 * parametric path (marked synthetic: true, meta.bootstrapMethod = 'residual').
 */
export function simulateResidualReplicateDataset(
  dataset: ExperimentDataset,
  fit: FitResult,
  pools: ResidualPools,
  seed: number,
): ExperimentDataset {
  const rng = mulberry32(seed);
  const byKey = new Map<string, number>();
  fit.residuals.forEach((r) => {
    const pool = pools.bySpecies.get(r.species);
    // The pool is guaranteed non-empty by buildResidualPools; guard defensively
    // so a structural mismatch never silently produces NaN.
    const draw = pool && pool.length > 0 ? pool[Math.floor(rng() * pool.length) % pool.length] : 0;
    byKey.set(`${r.t}|${r.species}`, r.predicted + draw);
  });

  const points: DataPoint[] = dataset.points.map((pt) => {
    const concentrations: DataPoint['concentrations'] = {};
    for (const sp of Object.keys(pt.concentrations)) {
      const simulated = byKey.get(`${pt.t}|${sp}`);
      concentrations[sp] = simulated === undefined ? pt.concentrations[sp] : simulated;
    }
    return { t: pt.t, concentrations };
  });

  return {
    ...dataset,
    id: `${dataset.id}-boot-${seed}`,
    synthetic: true,
    points,
    meta: { ...dataset.meta, bootstrapSeed: seed, bootstrapMethod: 'residual' },
  };
}