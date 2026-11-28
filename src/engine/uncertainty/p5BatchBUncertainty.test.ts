/**
 * P5-2 Batch B-Review · WP1 — Uncertainty / covariance validation for the two
 * registered second-order models:
 *   M3 = 'second-order-decay'       (dA/dt = −k·A², A+B conserved)
 *   M4 = 'bimolecular-second-order' (A + B → C, dA/dt = dB/dt = −k·A·B)
 *
 * What is validated and how (evidence layers kept separate):
 *  - Fitted data are generated IN-TEST from independent closed-form references
 *    (m3At / m4At), never from the models' analytical()/jacobian() code.
 *  - The reference standard error is reconstructed INDEPENDENTLY from a central
 *    finite-difference Jacobian of that closed form at the fitted k̂:
 *        a = Σ_i w_i (∂y_i/∂k)²,  s² = SSE_w / (n − p),  SE = sqrt(s² / a),
 *    with p = 1. The engine instead uses its analytic Jacobian and the
 *    JᵀWJ information matrix. Agreement therefore cross-checks the whole
 *    Jacobian → information-matrix → inverse → s² → SE pipeline.
 *  - Local (Fisher) uncertainty is the fixed local normal approximation from
 *    computeFitUncertainty (JᵀWJ at θ̂). The parametric Bootstrap
 *    (bootstrapUncertainty) is a DIFFERENT, global resampling method. They are
 *    reported separately and never claimed equal.
 *
 * Pre-registered tolerances (fixed from a read-only probe BEFORE this file was
 * frozen; never loosened afterward). Probe actuals in parentheses:
 *  - T_SE_MATCH = 1e-6 relative, engine SE vs FD-Jacobian reference
 *    (probe: M3 4.7e-10 / 6.6e-11, M4 1.2e-10 / 9.3e-11 for low/high noise).
 *  - SE high/low noise ratio ∈ [8, 12.5] for a 10× scaled noise pattern
 *    (probe: M3 10.15, M4 10.02).
 *  - Near-degenerate inflation factor SE_poor / SE_good > 10
 *    (probe: M3 56×, M4 20×).
 *  - WLS declared-σ residual variance s² ∈ [0.2, 5] (probe: M3 1.44, M4 1.01);
 *    s² is the realized scatter relative to the declared σ, NOT forced to 1.
 *  - Bootstrap vs local: both finite/positive, same order of magnitude
 *    (ratio ∈ [0.5, 2]); equality is NOT required — they are distinct methods.
 *
 * Honest boundaries:
 *  - Each model has exactly ONE free parameter, so the parameter covariance is a
 *    1×1 matrix (a scalar variance, SE²); the pairwise correlation is undefined
 *    (only the diagonal ρ=1 exists). Full off-diagonal covariance correlations
 *    are therefore not applicable to these single-parameter models.
 *  - A finite, full-rank information matrix is a LOCAL diagnostic, not a global
 *    identifiability proof; the local t-interval is a normal approximation. The
 *    Bootstrap percentile interval is a separate global resampling diagnostic.
 *    Neither is an unconditional true-parameter interval.
 *  - No numeric threshold was changed to make any SE look better.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  fitModel,
  gaussian,
  mulberry32,
  type BootstrapInput,
  type DataPoint,
  type ExperimentDataset,
  type InitialState,
  type SpeciesId,
  type WeightConfig,
} from '@/engine';

const M3 = 'second-order-decay';
const M4 = 'bimolecular-second-order';

const T_SE_MATCH = 1e-6;
const T_RATIO_LO = 8;
const T_RATIO_HI = 12.5;
const T_DEGENERATE = 10;
const T_S2_LO = 0.2;
const T_S2_HI = 5;
const T_BOOT_ORDER_LO = 0.5;
const T_BOOT_ORDER_HI = 2;

// Independent closed-form references (transcribed from the ODE solutions).
function m3At(el: number, k: number, a0: number, b0: number): Record<SpeciesId, number> {
  const x = k * a0 * el;
  const a = a0 / (1 + x);
  return { A: a, B: a0 + b0 - a };
}
function m4At(el: number, k: number, a0: number, b0: number, c0: number): Record<SpeciesId, number> {
  const m = Math.min(a0, b0);
  const mx = Math.max(a0, b0);
  const d = mx - m;
  const u = k * el;
  const phi = d === 0 ? u : (1 - Math.exp(-d * u)) / d;
  const limiting = (m * Math.exp(-d * u)) / (1 + m * phi);
  const excess = limiting + d;
  const extent = (mx * m * phi) / (1 + m * phi);
  return a0 <= b0
    ? { A: limiting, B: excess, C: c0 + extent }
    : { A: excess, B: limiting, C: c0 + extent };
}

interface Spec {
  modelId: string;
  ic: InitialState;
  elapsed: readonly number[];
  declared: SpeciesId[];
  observed: SpeciesId[];
  clean: (el: number) => Record<SpeciesId, number>;
  noiseSd: number;
  seed: number;
}

function buildDataset(spec: Spec): ExperimentDataset {
  const rng = mulberry32(spec.seed);
  const points: DataPoint[] = spec.elapsed.map((el) => {
    const c = spec.clean(el);
    const concentrations: DataPoint['concentrations'] = {};
    for (const sp of spec.observed) concentrations[sp] = c[sp] + gaussian(rng) * spec.noiseSd;
    return { t: spec.ic.t0 + el, concentrations };
  });
  return {
    id: `b-review-${spec.modelId}-${spec.seed}-${spec.noiseSd}`,
    name: 'B-Review uncertainty fixture',
    source: 'preset',
    synthetic: true,
    species: [...spec.declared],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: { generator: 'independent-closed-form' },
  };
}

function predAt(spec: Spec, el: number, k: number): Record<SpeciesId, number> {
  const v = spec.ic.values;
  return spec.modelId === M3
    ? m3At(el, k, v.A ?? 0, v.B ?? 0)
    : m4At(el, k, v.A ?? 0, v.B ?? 0, v.C ?? 0);
}

/** Independent SE at k̂ from a central-difference Jacobian of the closed form. */
function referenceSe(spec: Spec, kHat: number, weights?: WeightConfig): number {
  const wOf = (sp: SpeciesId): number => {
    if (!weights) return 1;
    const m = weights.bySpecies?.[sp];
    return m && m.kind === 'absolute' ? 1 / (m.sigma * m.sigma) : 1;
  };
  const h = 1e-6 * kHat;
  let a = 0;
  let sse = 0;
  let n = 0;
  buildDataset(spec).points.forEach((pt) => {
    const el = pt.t - spec.ic.t0;
    for (const sp of spec.observed) {
      const obs = pt.concentrations[sp];
      if (obs === undefined) continue;
      const w = wOf(sp);
      const p0 = predAt(spec, el, kHat)[sp];
      const jac = (predAt(spec, el, kHat + h)[sp] - predAt(spec, el, kHat - h)[sp]) / (2 * h);
      a += w * jac * jac;
      sse += w * (obs - p0) ** 2;
      n++;
    }
  });
  return Math.sqrt(sse / (n - 1) / a);
}

function doFit(spec: Spec, weights?: WeightConfig) {
  return fitModel(buildDataset(spec), {
    modelId: spec.modelId,
    initialState: spec.ic,
    ...(weights ? { weights } : {}),
    optimizer: { initialParams: { k: 0.05 }, multiStart: 1, seed: 42 },
  });
}

function mustFit(res: ReturnType<typeof fitModel>) {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function seOf(fit: ReturnType<typeof mustFit>): number {
  const se = fit.uncertainty.params.k.standardError;
  expect(se).not.toBeNull();
  return se as number;
}

const M3_LOW: Spec = {
  modelId: M3,
  ic: { t0: 0, values: { A: 1, B: 0 } },
  elapsed: [0, 0.5, 1, 2, 4, 6, 10, 15, 20],
  declared: ['A', 'B'],
  observed: ['A', 'B'],
  clean: (el) => m3At(el, 0.2, 1, 0),
  noiseSd: 0.002,
  seed: 7,
};
const M3_HIGH: Spec = { ...M3_LOW, noiseSd: 0.02 };
const M4_LOW: Spec = {
  modelId: M4,
  ic: { t0: 0, values: { A: 1, B: 0.6, C: 0 } },
  elapsed: [0, 1, 2, 4, 6, 10, 15, 20, 30],
  declared: ['A', 'B', 'C'],
  observed: ['A', 'B', 'C'],
  clean: (el) => m4At(el, 0.3, 1, 0.6, 0),
  noiseSd: 0.002,
  seed: 11,
};
const M4_HIGH: Spec = { ...M4_LOW, noiseSd: 0.02 };

const W3: WeightConfig = {
  mode: 'wls',
  bySpecies: { A: { kind: 'absolute', sigma: 0.002 }, B: { kind: 'absolute', sigma: 0.002 } },
};
const W4: WeightConfig = {
  mode: 'wls',
  bySpecies: {
    A: { kind: 'absolute', sigma: 0.002 },
    B: { kind: 'absolute', sigma: 0.002 },
    C: { kind: 'absolute', sigma: 0.002 },
  },
};

// ---------------------------------------------------------------------------
// 1. SE and 1×1 covariance match an independent FD-Jacobian reference
// ---------------------------------------------------------------------------

describe('WP1 · SE / covariance match the independent FD-Jacobian reference', () => {
  it.each([
    ['M3 low noise', M3_LOW],
    ['M3 high noise', M3_HIGH],
    ['M4 low noise', M4_LOW],
    ['M4 high noise', M4_HIGH],
  ] as const)('%s', (_label, spec) => {
    const fit = mustFit(doFit(spec));
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.uncertainty.rank).toBe(1);
    expect(fit.uncertainty.nFree).toBe(1);

    const se = seOf(fit);
    const ref = referenceSe(spec, fit.params.k);
    expect(se).toBeGreaterThan(0);
    expect(Math.abs(se - ref) / ref).toBeLessThanOrEqual(T_SE_MATCH);

    // Single free parameter => covariance is the scalar variance SE².
    const covariance = se * se;
    expect(Math.abs(covariance - ref * ref) / (ref * ref)).toBeLessThanOrEqual(2 * T_SE_MATCH);

    // Only the diagonal correlation ρ=1 exists for one parameter.
    expect(fit.uncertainty.correlation.k.k).toBe(1);
    expect(fit.uncertainty.residualVariance).not.toBeNull();
    expect(fit.uncertainty.residualVariance as number).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 2. High vs low noise: SE scales with the noise magnitude (~10×)
// ---------------------------------------------------------------------------

describe('WP1 · SE grows with the noise level', () => {
  it.each([
    ['M3', M3_LOW, M3_HIGH],
    ['M4', M4_LOW, M4_HIGH],
  ] as const)('%s: SE(10× noise)/SE(1× noise) ~ 10', (_label, low, high) => {
    const seLow = seOf(mustFit(doFit(low)));
    const seHigh = seOf(mustFit(doFit(high)));
    const ratio = seHigh / seLow;
    expect(ratio).toBeGreaterThanOrEqual(T_RATIO_LO);
    expect(ratio).toBeLessThanOrEqual(T_RATIO_HI);
  });
});

// ---------------------------------------------------------------------------
// 3. WLS with a user-declared σ: SE matches the reference; s² is honest
// ---------------------------------------------------------------------------

describe('WP1 · WLS declared σ (never residual-estimated)', () => {
  it.each([
    ['M3', M3_LOW, W3],
    ['M4', M4_LOW, W4],
  ] as const)('%s: SE matches reference and s² reflects scatter/σ', (_label, spec, w) => {
    const fit = mustFit(doFit(spec, w));
    const se = seOf(fit);
    const ref = referenceSe(spec, fit.params.k, w);
    expect(Math.abs(se - ref) / ref).toBeLessThanOrEqual(T_SE_MATCH);
    // s² = SSE_w/(n−p) measures the realized scatter relative to the declared
    // σ; it is NOT forced to 1 (that would invert the honest noise estimate).
    const s2 = fit.uncertainty.residualVariance as number;
    expect(s2).toBeGreaterThanOrEqual(T_S2_LO);
    expect(s2).toBeLessThanOrEqual(T_S2_HI);
  });
});

// ---------------------------------------------------------------------------
// 4. Near-degenerate design inflates the SE substantially
// ---------------------------------------------------------------------------

describe('WP1 · near-degenerate sampling design inflates the SE', () => {
  it.each([
    ['M3', M3_LOW, { ...M3_LOW, elapsed: [0, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03] }],
    ['M4', M4_LOW, { ...M4_LOW, elapsed: [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06] }],
  ] as const)('%s: times clustered near t0 inflate SE by > %s×', (_label, good, poor) => {
    const goodFit = mustFit(doFit(good));
    const poorFit = mustFit(doFit(poor));
    // Both still converge and remain formally identifiable — the point is that
    // the standard error (not the rank) reveals the weak design.
    expect(goodFit.uncertainty.identifiable).toBe(true);
    expect(poorFit.uncertainty.identifiable).toBe(true);
    const factor = seOf(poorFit) / seOf(goodFit);
    expect(factor).toBeGreaterThan(T_DEGENERATE);
  });
});

// ---------------------------------------------------------------------------
// 5. Unidentifiable data are rejected, never given a fabricated SE
// ---------------------------------------------------------------------------

describe('WP1 · unidentifiable data are refused before any SE is produced', () => {
  it('M3 A0 = 0 -> FIT_NOT_IDENTIFIABLE, no fit / no SE', () => {
    const spec: Spec = {
      ...M3_LOW,
      ic: { t0: 0, values: { A: 0, B: 1 } },
      clean: () => ({ A: 0, B: 1 }),
      noiseSd: 0,
    };
    const res = doFit(spec);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('M4 B0 = 0 -> FIT_NOT_IDENTIFIABLE, no fit / no SE', () => {
    const spec: Spec = {
      ...M4_LOW,
      ic: { t0: 0, values: { A: 1, B: 0, C: 0 } },
      clean: () => ({ A: 1, B: 0, C: 0 }),
      noiseSd: 0,
    };
    const res = doFit(spec);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });
});

// ---------------------------------------------------------------------------
// 6. Fisher local approximation vs Bootstrap are distinct methods
// ---------------------------------------------------------------------------

describe('WP1 · Fisher local SE vs parametric Bootstrap are reported separately', () => {
  function bootstrapInput(spec: Spec): BootstrapInput {
    const dataset = buildDataset(spec);
    const fit = mustFit(doFit(spec));
    return {
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 40, seed: 2026, confidence: 0.95 },
    };
  }

  it.each([
    ['M3', M3_LOW],
    ['M4', M4_LOW],
  ] as const)('%s: local t-CI and bootstrap percentile CI both finite, distinct', (_label, spec) => {
    const input = bootstrapInput(spec);
    const fit = input.fit;
    const localSe = seOf(fit);
    const localCi = fit.uncertainty.params.k.ci95;
    expect(localCi).not.toBeNull();

    const res = bootstrapUncertainty(input, () => {});
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('bootstrap must succeed for this fixture');
    const boot = res.value;
    expect(boot.status).toBe('completed');
    expect(boot.method).toBe('parametric');
    expect(boot.nSuccessful).toBeGreaterThan(0);

    const p = boot.parameters[0];
    expect(p.id).toBe('k');
    expect(p.standardError).not.toBeNull();
    expect(p.ci).not.toBeNull();
    const bootSe = p.standardError as number;
    const [lo, hi] = p.ci as [number, number];
    expect(Number.isFinite(bootSe)).toBe(true);
    expect(bootSe).toBeGreaterThan(0);
    expect(hi).toBeGreaterThan(lo);

    // Both diagnostics are finite and the same order of magnitude, but they are
    // DIFFERENT quantities: local = JᵀWJ normal approximation at θ̂; bootstrap =
    // global resampling of the data. Equality is not required or asserted.
    const orderRatio = bootSe / localSe;
    expect(orderRatio).toBeGreaterThanOrEqual(T_BOOT_ORDER_LO);
    expect(orderRatio).toBeLessThanOrEqual(T_BOOT_ORDER_HI);
    const lci = localCi as [number, number];
    expect(lci[1]).toBeGreaterThan(lci[0]);
    expect(lci).not.toEqual([lo, hi]);
  });
});