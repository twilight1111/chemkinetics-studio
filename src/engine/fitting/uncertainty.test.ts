import { describe, expect, it } from 'vitest';
import { computeFitUncertainty, uncertaintyWarnings } from './uncertainty';
import { fitModel } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, FitUncertainty, ParameterUncertainty, WeightConfig } from '../types/fitting';
import type { KineticModel } from '../types/model';

const IC_AB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const IC_ABC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const K_TRUE = 0.1;

function makeDataset(
  tGrid: number[],
  noiseSd: number,
  seed: number,
  aOnly = false,
): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, IC_AB, [K_TRUE], {
    name: 'unc-test',
    tGrid,
    noiseSd,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  const ds = res.value;
  if (!aOnly) return ds;
  return {
    ...ds,
    species: ['A'],
    points: ds.points.map((p) => ({ t: p.t, concentrations: { A: p.concentrations.A } })),
  };
}

function fitA(ds: ExperimentDataset, weights?: WeightConfig) {
  const config: FitConfig = { modelId: 'first-order-decay', initialState: IC_AB, weights };
  const res = fitModel(ds, config);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

/** Mock models with controlled sensitivity structure for rank/condition tests. */
function mockModel(jacobian: KineticModel['jacobian'], nParams: number): KineticModel {
  return {
    id: 'mock',
    name: 'mock',
    description: 'test-only',
    species: ['A'],
    parameters: Array.from({ length: nParams }, (_, i) => ({
      id: `p${i + 1}`,
      label: `p${i + 1}`,
      unit: '',
      initial: 1,
      lower: -1e3,
      upper: 1e3,
    })),
    rhs: () => [0],
    jacobian,
  };
}

const UNIT_OBS = [1, 2, 3, 4, 5].map((t) => ({ t, col: 0, weight: 1 }));

describe('computeFitUncertainty — information matrix diagnostics', () => {
  it('flags exactly collinear sensitivities: rank deficient, singular, SE unavailable', () => {
    const model = mockModel((t) => [[t, 2 * t]], 2);
    const u = computeFitUncertainty({
      model,
      t0: 0,
      y0: [1],
      params: [1, 1],
      freeIdx: [0, 1],
      observations: UNIT_OBS,
      weightedSse: 0.1,
    });
    expect(u.rank).toBe(1);
    expect(u.nFree).toBe(2);
    expect(u.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(u.identifiable).toBe(false);
    expect(u.params.p1.standardError).toBeNull();
    expect(u.params.p2.ci95).toBeNull();
    expect(u.correlation.p1.p1).toBeNull();
    expect(u.correlation.p1.p2).toBeNull();
    expect(u.residualVariance).toBeCloseTo(0.1 / 3, 12);
    const warnings = uncertaintyWarnings(u, { p1: 1, p2: 1 });
    expect(warnings.some((w) => w.includes('秩'))).toBe(true);
  });

  it('flags near-collinear sensitivities: full rank but condition number >= 1e8', () => {
    // col2 = t + eps*t^2 is NOT a scalar multiple of col1 = t, so the matrix
    // is nonsingular but ill-conditioned (kappa ~ 1/eps^2).
    const eps = 1e-5;
    const model = mockModel((t) => [[t, t + eps * t * t]], 2);
    const u = computeFitUncertainty({
      model,
      t0: 0,
      y0: [1],
      params: [1, 1],
      freeIdx: [0, 1],
      observations: UNIT_OBS,
      weightedSse: 0.1,
    });
    expect(u.rank).toBe(2);
    expect(u.conditionNumber).toBeGreaterThanOrEqual(1e8);
    expect(Number.isFinite(u.conditionNumber)).toBe(true);
    expect(u.identifiable).toBe(false);
    // Inverse exists, so SEs are computable but must be treated as unreliable.
    expect(u.params.p1.standardError).not.toBeNull();
    const warnings = uncertaintyWarnings(u, { p1: 1, p2: 1 });
    expect(warnings.some((w) => w.includes('条件数'))).toBe(true);
  });

  it('matches the closed-form SE and t-CI for a linear (non-log) parameter', () => {
    const model = mockModel((t) => [[t]], 1);
    const sseW = 0.5;
    const u = computeFitUncertainty({
      model,
      t0: 0,
      y0: [1],
      params: [2],
      freeIdx: [0],
      observations: UNIT_OBS,
      weightedSse: sseW,
    });
    // A = sum t^2 = 55; s^2 = SSE_w/(n-p) = 0.5/4; SE = sqrt(s^2/A).
    const expectedSe = Math.sqrt(sseW / 4 / 55);
    const tCrit = 2.776; // nu = 4
    expect(u.conditionNumber).toBe(1);
    expect(u.rank).toBe(1);
    expect(u.identifiable).toBe(true);
    expect(u.params.p1.standardError).toBeCloseTo(expectedSe, 12);
    expect(u.params.p1.ci95?.[0]).toBeCloseTo(2 - tCrit * expectedSe, 10);
    expect(u.params.p1.ci95?.[1]).toBeCloseTo(2 + tCrit * expectedSe, 10);
  });

  it('matches the delta-method SE for a logScale parameter', () => {
    const u = computeFitUncertainty({
      model: firstOrderDecay,
      t0: 0,
      y0: [1, 0],
      params: [K_TRUE],
      freeIdx: [0],
      observations: UNIT_OBS,
      weightedSse: 0.001,
    });
    let info = 0;
    for (const ob of UNIT_OBS) {
      const sens = -ob.t * Math.exp(-K_TRUE * ob.t);
      info += sens * sens;
    }
    // The information matrix is built in z = log(k) space (chain rule x k),
    // so SE_z = sqrt(s^2 / (k^2 * info)) and the delta method SE_k = k * SE_z
    // cancels back to sqrt(s^2 / info) in parameter space.
    const expectedSe = Math.sqrt(0.001 / 4 / info);
    expect(u.params.k.standardError).toBeCloseTo(expectedSe, 12);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    // Log-space CI is symmetric in log: k/ciLo === ciHi/k.
    expect(Math.log(K_TRUE / ci[0]!)).toBeCloseTo(Math.log(ci[1]! / K_TRUE), 10);
    expect(ci[0]).toBeLessThan(K_TRUE);
    expect(ci[1]).toBeGreaterThan(K_TRUE);
  });
});

describe('fit uncertainty — A -> B integration', () => {
  it('SE is on the theoretical scale sigma / sqrt(sum sensitivity^2)', () => {
    const tGrid = Array.from({ length: 11 }, (_, i) => i * 2);
    const sigma = 0.01;
    const fit = fitA(makeDataset(tGrid, sigma, 7, true));
    let info = 0;
    for (const t of tGrid) {
      const sens = -t * Math.exp(-K_TRUE * t);
      info += sens * sens;
    }
    const theoreticalSe = sigma / Math.sqrt(info);
    const se = fit.uncertainty.params.k.standardError;
    expect(se).not.toBeNull();
    if (se === null) return;
    // s^2 fluctuates with the noise realization (dof = 10); a factor-3 band is
    // a sampling-variability sanity check, not a fitted-value assertion.
    expect(se).toBeGreaterThan(0.3 * theoreticalSe);
    expect(se).toBeLessThan(3 * theoreticalSe);
  });

  it('95% CIs cover the true k at roughly the nominal rate across 20 seeds', () => {
    const tGrid = Array.from({ length: 11 }, (_, i) => i * 2);
    let covered = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const fit = fitA(makeDataset(tGrid, 0.01, seed));
      const ci = fit.uncertainty.params.k.ci95;
      expect(ci).not.toBeNull();
      if (!ci) continue;
      expect(ci[0]!).toBeLessThanOrEqual(fit.params.k);
      expect(ci[1]!).toBeGreaterThanOrEqual(fit.params.k);
      if (ci[0]! <= K_TRUE && K_TRUE <= ci[1]!) covered++;
    }
    // Nominal coverage is 95%; require >= 75% over these fixed seeds.
    expect(covered).toBeGreaterThanOrEqual(15);
  });

  it('uses the small-sample Student-t quantile, not 1.96 (nu = 2 and nu = 1)', () => {
    for (const [tGrid, nu, tTrue] of [
      [[0, 5, 10], 2, 4.3027],
      [[0, 10], 1, 12.7062],
    ] as [number[], number, number][]) {
      const fit = fitA(makeDataset(tGrid, 0.01, 3, true));
      const { standardError: se, ci95: ci } = fit.uncertainty.params.k;
      expect(se).not.toBeNull();
      expect(ci).not.toBeNull();
      if (se === null || !ci) continue;
      expect(fit.uncertainty.residualVariance).not.toBeNull();
      // logScale: half-width in log space = t_crit * SE_z, SE_z = SE_p / k.
      const tUsed = Math.log(ci[1]! / fit.params.k) / (se / fit.params.k);
      expect(tUsed).toBeCloseTo(tTrue, 2);
      expect(tUsed).toBeGreaterThan(1.96);
      expect(nu).toBe(fit.metrics.n - fit.metrics.p);
    }
  });

  it('approaches the normal quantile for large samples (nu = 50)', () => {
    const tGrid = Array.from({ length: 51 }, (_, i) => i);
    const fit = fitA(makeDataset(tGrid, 0.01, 3, true));
    const { standardError: se, ci95: ci } = fit.uncertainty.params.k;
    expect(se).not.toBeNull();
    expect(ci).not.toBeNull();
    if (se === null || !ci) return;
    const tUsed = Math.log(ci[1]! / fit.params.k) / (se / fit.params.k);
    // True t(0.975, 50) = 2.0086; Cornish-Fisher approximation is within 0.2%.
    expect(tUsed).toBeCloseTo(2.0086, 2);
  });

  it('reports null SE/CI and an explicit warning when n <= p', () => {
    const ds = makeDataset([0, 5], 0, 1, true);
    const single: ExperimentDataset = { ...ds, points: ds.points.slice(1) };
    const fit = fitA(single);
    expect(fit.uncertainty.residualVariance).toBeNull();
    expect(fit.uncertainty.params.k.standardError).toBeNull();
    expect(fit.uncertainty.params.k.ci95).toBeNull();
    expect(fit.uncertainty.identifiable).toBe(false);
    expect(fit.warnings.some((w) => w.includes('n−p≤0'))).toBe(true);
  });

  it('SE shrinks as the number of observations grows', () => {
    const small = fitA(makeDataset([0, 5, 10, 15, 20], 0.01, 11, true));
    const large = fitA(
      makeDataset(Array.from({ length: 21 }, (_, i) => i), 0.01, 11, true),
    );
    const seSmall = small.uncertainty.params.k.standardError;
    const seLarge = large.uncertainty.params.k.standardError;
    expect(seSmall).not.toBeNull();
    expect(seLarge).not.toBeNull();
    if (seSmall === null || seLarge === null) return;
    expect(seLarge).toBeLessThan(seSmall);
  });

  it('WLS with correctly declared sigma gives residual variance near 1; OLS near sigma^2', () => {
    // Grid keeps A(t) >> sigma so the synthetic generator's zero-clamping of
    // absolute noise does not bias the residuals.
    const tGrid = Array.from({ length: 21 }, (_, i) => i);
    const sigma = 0.02;
    const ds = makeDataset(tGrid, sigma, 5);
    const wls = fitA(ds, {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma },
        B: { kind: 'absolute', sigma },
      },
    });
    const ols = fitA(ds);
    const s2w = wls.uncertainty.residualVariance;
    const s2o = ols.uncertainty.residualVariance;
    expect(s2w).not.toBeNull();
    expect(s2o).not.toBeNull();
    if (s2w === null || s2o === null) return;
    // chi^2(dof)/dof fluctuates ~ ±22% (dof = 41); factor-4 bands are generous
    // sampling-variability checks, not assertions on the noise realization.
    expect(s2w).toBeGreaterThan(0.25);
    expect(s2w).toBeLessThan(4);
    expect(s2o).toBeGreaterThan(0.25 * sigma * sigma);
    expect(s2o).toBeLessThan(4 * sigma * sigma);
  });
});

describe('fit uncertainty — A -> B -> C (LM) integration', () => {
  const tGrid = Array.from({ length: 11 }, (_, i) => i * 3);

  function makeConsecutive(seed: number): ExperimentDataset {
    const res = generateSyntheticDataset(consecutiveFirstOrder, IC_ABC, [0.5, 0.05], {
      name: 'unc-lm',
      tGrid,
      noiseSd: 0.005,
      relativeNoise: false,
      seed,
    });
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  }

  it('well-separated rates are identifiable with finite SEs and covering CIs', () => {
    const res = fitModel(makeConsecutive(9), {
      modelId: 'consecutive-first-order',
      initialState: IC_ABC,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const u = res.value.uncertainty;
    expect(u.nFree).toBe(2);
    expect(u.rank).toBe(2);
    expect(Number.isFinite(u.conditionNumber)).toBe(true);
    expect(u.conditionNumber).toBeLessThan(1e8);
    expect(u.identifiable).toBe(true);
    for (const id of ['k1', 'k2']) {
      const pu = u.params[id];
      expect(pu.standardError).not.toBeNull();
      expect(pu.ci95).not.toBeNull();
      if (pu.standardError === null || !pu.ci95) continue;
      expect(pu.standardError).toBeGreaterThan(0);
      expect(pu.ci95[0]).toBeLessThanOrEqual(res.value.params[id]);
      expect(pu.ci95[1]).toBeGreaterThanOrEqual(res.value.params[id]);
      expect(pu.ci95[0]).toBeGreaterThan(0);
    }
  });

  it('fixed parameters are excluded from the uncertainty report', () => {
    const res = fitModel(makeConsecutive(9), {
      modelId: 'consecutive-first-order',
      initialState: IC_ABC,
      optimizer: { fixedParams: ['k2'] },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.uncertainty.nFree).toBe(1);
    expect(Object.keys(res.value.uncertainty.params)).toEqual(['k1']);
    expect(res.value.uncertainty.correlation).toEqual({ k1: { k1: 1 } });
  });
});

describe('computeFitUncertainty — preliminary parameter correlation', () => {
  const base = { t0: 0, y0: [1], params: [1, 1], freeIdx: [0, 1], observations: UNIT_OBS, weightedSse: 0.1 };

  it('orthogonal sensitivities give zero off-diagonal correlation and unit diagonal', () => {
    // s1(t)=1, s2(t)=t-3 are orthogonal over t=1..5 (Σ s2 = 0), so ρ must be 0.
    const model = mockModel((t) => [[1, t - 3]], 2);
    const u = computeFitUncertainty({ ...base, model });
    expect(u.correlation.p1.p1).toBe(1);
    expect(u.correlation.p2.p2).toBe(1);
    expect(u.correlation.p1.p2).toBeCloseTo(0, 12);
    expect(u.correlation.p2.p1).toBeCloseTo(0, 12);
    expect(u.identifiable).toBe(true);
  });

  it('near-collinear sensitivities give |rho| close to 1 but bounded, even when ill-conditioned', () => {
    const model = mockModel((t) => [[t, t + 0.01]], 2);
    const u = computeFitUncertainty({ ...base, model });
    const rho = u.correlation.p1.p2;
    expect(rho).not.toBeNull();
    if (rho === null) return;
    expect(Math.abs(rho)).toBeGreaterThan(0.99);
    expect(Math.abs(rho)).toBeLessThanOrEqual(1);
    expect(u.correlation.p2.p1).toBe(rho);
    // Correlation is scale-free: defined from (JᵀWJ)⁻¹ even if κ flags ill-conditioning.
    expect(u.correlation.p1.p1).toBe(1);
  });

  it('real A -> B -> C fit reports a symmetric, bounded correlation with unit diagonal', () => {
    const tGrid = Array.from({ length: 11 }, (_, i) => i * 3);
    const res = generateSyntheticDataset(consecutiveFirstOrder, IC_ABC, [0.5, 0.05], {
      name: 'corr-lm',
      tGrid,
      noiseSd: 0.005,
      relativeNoise: false,
      seed: 9,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = fitModel(res.value, { modelId: 'consecutive-first-order', initialState: IC_ABC });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    const c = fit.value.uncertainty.correlation;
    expect(c.k1.k1).toBe(1);
    expect(c.k2.k2).toBe(1);
    expect(c.k1.k2).toBe(c.k2.k1);
    expect(c.k1.k2).not.toBeNull();
    if (c.k1.k2 === null) return;
    expect(Math.abs(c.k1.k2)).toBeLessThanOrEqual(1);
    expect(Number.isFinite(c.k1.k2)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// uncertaintyWarnings — relative-SE weak-identification caution
// (S4-Closeout-II; frozen threshold RELATIVE_SE_LIMIT = 1, pre-registered)
// ---------------------------------------------------------------------------

/**
 * Single non-log mock parameter with A = Σt² = 55 over UNIT_OBS and dof = 4:
 * SE = sqrt(weightedSse/4/55). weightedSse = 880 gives SE = 2 EXACTLY, so an
 * estimate of 2 sits exactly at R = 1 (no tolerance fudging).
 */
function singleParamU(estimate: number, weightedSse: number): FitUncertainty {
  return computeFitUncertainty({
    model: mockModel((t) => [[t]], 1),
    t0: 0,
    y0: [1],
    params: [estimate],
    freeIdx: [0],
    observations: UNIT_OBS,
    weightedSse,
  });
}

/**
 * Generic diagnostic-function INPUT fixture (not a model-specific rule):
 * abnormal SE/estimate values that computeFitUncertainty itself never emits,
 * used to pin the skip/trigger boundary rules of uncertaintyWarnings.
 */
function uFixture(
  params: Record<string, ParameterUncertainty>,
  over?: Partial<FitUncertainty>,
): FitUncertainty {
  const n = Object.keys(params).length;
  return {
    params,
    conditionNumber: 1,
    rank: n,
    nFree: n,
    correlation: {},
    identifiable: true,
    residualVariance: 1,
    assumptions: '',
    ...over,
  };
}

describe('uncertaintyWarnings — relative-SE weak-identification caution', () => {
  it('A: fires at exactly R = 1 (SE equals |estimate|)', () => {
    const u = singleParamU(2, 880);
    expect(u.params.p1.standardError).toBe(2);
    const warnings = uncertaintyWarnings(u, { p1: 2 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('参数 p1');
    expect(warnings[0]).toContain('100%');
  });

  it('B/D: fires for R > 1; message names the parameter, percentage and cautions', () => {
    const u = singleParamU(2, 3520); // SE = 4, R = 2
    expect(u.params.p1.standardError).toBe(4);
    const warnings = uncertaintyWarnings(u, { p1: 2 });
    expect(warnings).toHaveLength(1);
    const w = warnings[0];
    expect(w).toContain('参数 p1');
    expect(w).toContain('200%');
    expect(w).toContain('标准误不小于估计值本身');
    expect(w).toContain('定量约束较弱');
    expect(w).toContain('谨慎解释');
    // Pragmatic caution, not a structural-unidentifiability verdict.
    expect(u.identifiable).toBe(true);
  });

  it('C: does not fire for R < 1, including just below the frozen threshold', () => {
    const comfortable = singleParamU(2, 8.8); // SE = 0.2, R = 0.1
    expect(uncertaintyWarnings(comfortable, { p1: 2 })).toHaveLength(0);
    const justBelow = singleParamU(2, 880 * (1 - 1e-12));
    const se = justBelow.params.p1.standardError;
    expect(se).not.toBeNull();
    if (se === null) return;
    expect(se).toBeLessThan(2);
    expect(uncertaintyWarnings(justBelow, { p1: 2 })).toHaveLength(0);
  });

  it('E: judges each free parameter independently', () => {
    // Orthogonal sensitivities: A = diag(5, 10); s² = 15/3 = 5 =>
    // SE_p1 = sqrt(5/5) = 1 (fires at estimate 1), SE_p2 = sqrt(0.5) < 1.
    const model = mockModel((t) => [[1, t - 3]], 2);
    const u = computeFitUncertainty({
      model,
      t0: 0,
      y0: [1],
      params: [1, 1],
      freeIdx: [0, 1],
      observations: UNIT_OBS,
      weightedSse: 15,
    });
    expect(u.params.p1.standardError).toBe(1);
    const warnings = uncertaintyWarnings(u, { p1: 1, p2: 1 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('参数 p1');
    expect(warnings[0]).not.toContain('p2');
  });

  it('F: never assesses fixed parameters (absent from u.params)', () => {
    const model = mockModel((t) => [[1, t - 3]], 2);
    const u = computeFitUncertainty({
      model,
      t0: 0,
      y0: [1],
      params: [1, 1],
      freeIdx: [0],
      observations: UNIT_OBS,
      weightedSse: 20, // s² = 5, SE_p1 = sqrt(5/5) = 1 -> fires
    });
    expect(Object.keys(u.params)).toEqual(['p1']);
    expect(u.params.p1.standardError).toBe(1);
    // p2 is fixed; its entry in the estimates map must not be assessed.
    const warnings = uncertaintyWarnings(u, { p1: 1, p2: 1e-12 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('参数 p1');
    expect(warnings[0]).not.toContain('p2');
  });

  it.each([
    ['zero', 0],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['negative', -1],
  ] as [string, number | null][])('G: skips the diagnostic for SE = %s', (_label, se) => {
    const u = uFixture({ p1: { standardError: se, ci95: null } });
    expect(uncertaintyWarnings(u, { p1: 1 })).toHaveLength(0);
  });

  it.each([
    ['zero', 0],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ] as [string, number][])('H: skips the diagnostic for estimate = %s', (_label, est) => {
    const u = uFixture({ p1: { standardError: 10, ci95: null } });
    expect(uncertaintyWarnings(u, { p1: est })).toHaveLength(0);
  });

  it('H: skips a missing estimate entry', () => {
    const u = uFixture({ p1: { standardError: 10, ci95: null } });
    expect(uncertaintyWarnings(u, {})).toHaveLength(0);
  });

  it('I: still fires when both inputs are finite but the ratio overflows', () => {
    const u = uFixture({ p1: { standardError: 1e308, ci95: null } });
    const warnings = uncertaintyWarnings(u, { p1: 1e-308 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('参数 p1');
    expect(warnings[0]).toContain('溢出');
    expect(warnings[0]).not.toContain('NaN');
  });

  it('J: keeps the residual-variance and rank warnings alongside the new diagnostic', () => {
    const u = uFixture(
      { p1: { standardError: 5, ci95: null }, p2: { standardError: null, ci95: null } },
      { rank: 1, nFree: 2, conditionNumber: Number.POSITIVE_INFINITY, residualVariance: null },
    );
    const warnings = uncertaintyWarnings(u, { p1: 1, p2: 1 });
    expect(warnings.some((w) => w.includes('n−p≤0'))).toBe(true);
    expect(warnings.some((w) => w.includes('秩'))).toBe(true);
    expect(warnings.some((w) => w.includes('参数 p1'))).toBe(true);
    expect(warnings).toHaveLength(3);
  });

  it('K: uses the absolute value of a negative non-zero estimate', () => {
    const u = singleParamU(-2, 880); // non-log mock: SE = 2 regardless of sign
    expect(u.params.p1.standardError).toBe(2);
    const warnings = uncertaintyWarnings(u, { p1: -2 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('100%');
  });
});