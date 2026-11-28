/**
 * P5-2 Batch C, C1 WP2–WP5 (+ D1): multi-parameter statistical acceptance of
 * the EXISTING M5 reversible-first-order model through the existing generic
 * stack (fitModel / fisherInformation / fit.uncertainty / bootstrapUncertainty /
 * optimizeSampling). No production model or fitting/Fisher/bootstrap core is
 * modified or rewritten — this file only adds acceptance tests.
 *
 * Independence discipline (§3.D — MANDATORY):
 *  - Expected values come from a SEPARATE closed form derived from a scalar
 *    linear ODE (A(t) = a∞ + (A0 − a∞)·e^(−λt), B = T − A) and its independent
 *    analytic partials. They are NEVER produced with the model's own
 *    analytical()/jacobian() output; the production engine is only ever the
 *    "actual" side under test.
 *  - The independent Fisher F = Σ_t Σ_s (1/σ_s²)·g gᵀ (g_j = θ_j·∂y/∂θ_j, the
 *    logScale working-space chain) is built by hand and checked elementwise
 *    against fisherInformation.
 *  - The independent fit covariance recomputes JᵀWJ from fit.residuals and
 *    fit.weightsUsed using the independent sensitivities, inverts the 2×2, and
 *    derives both SEs (delta method for logScale), the correlation and the
 *    condition number — then compares to fit.uncertainty.
 *  - The D-optimal reference is EXHAUSTIVE enumeration over the finite grid
 *    scored by fisherInformation directly (P4 M12-E convention); the reference
 *    is independent of the SEARCH algorithm. Only the optimum over the finite
 *    grid is claimed — never the continuous-time global optimum.
 *
 * Frozen acceptance thresholds (pre-registered BEFORE the first run of this
 * file; never loosened afterwards):
 *  - T_REL = 1e-12 : scale-normalized mixed abs/rel elementwise agreement vs the
 *    independent closed form (floor 1e-30·max|element|).
 *  - T_ABS = 1e-10 : absolute tolerance for the 2×2 log-determinant identity.
 *  - T_COV = 1e-9  : relative tolerance for SE / correlation / residual-variance
 *    agreement between fit.uncertainty and the independent covariance.
 *  - T_COND = 1e-6 : relative tolerance for the condition number (eigen path).
 *  - T4_REL = 1e-9 : |engine criterion − exhaustive best| (P4 M12-E verbatim);
 *    the engine must never exceed the exhaustive best.
 *
 * Honest boundaries: Fisher/covariance are LOCAL normal-approximation
 * diagnostics; the parametric bootstrap is a GLOBAL resampling diagnostic and
 * the two must not be conflated. The bootstrap vs Fisher comparison asserts the
 * same sign / same ballpark (pre-registered loose bands), NOT equality.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  fisherInformation,
  fitModel,
  gaussian,
  mulberry32,
  optimizeSampling,
  type DataPoint,
  type ExperimentDataset,
  type SpeciesId,
} from '@/engine';

const M5 = 'reversible-first-order';

const T_REL = 1e-12;
const T_ABS = 1e-10;
const T_COV = 1e-9;
const T_COND = 1e-6;
const T4_REL = 1e-9;
const ELEM_FLOOR = 1e-30;

// ---------------------------------------------------------------------------
// Independent references (NOT the model under test).
// ---------------------------------------------------------------------------

interface RatePair {
  kf: number;
  kr: number;
}

/** Scalar-linear-ODE closed form. Returns [A(t), B(t)] with B = T − A. */
function refConc(t: number, p: RatePair, a0: number, b0: number): [number, number] {
  const lam = p.kf + p.kr;
  const total = a0 + b0;
  const aInf = (p.kr * total) / lam;
  const a = aInf + (a0 - aInf) * Math.exp(-lam * t);
  return [a, total - a];
}

/** Independent analytic partials [∂A/∂kf, ∂A/∂kr]; the B-row is the negation. */
function refSensA(t: number, p: RatePair, a0: number, b0: number): [number, number] {
  const lam = p.kf + p.kr;
  const total = a0 + b0;
  const E = Math.exp(-lam * t);
  const phi = (1 - E) / lam;
  const aInf = (p.kr * total) / lam;
  const bInf = (p.kf * total) / lam;
  const transient = t * (a0 - aInf) * E;
  return [-aInf * phi - transient, bInf * phi - transient];
}

/** Row of ∂y/∂[kf,kr] for the observed species (B row = −A row). */
function refRow(sp: SpeciesId, t: number, p: RatePair, a0: number, b0: number): [number, number] {
  const sA = refSensA(t, p, a0, b0);
  return sp === 'A' ? sA : [-sA[0], -sA[1]];
}

/** Independent 2×2 working-space Fisher: F = Σ_t Σ_s (1/σ_s²)·g gᵀ, g_j = θ_j·∂y/∂θ_j. */
function indepFisher(
  times: number[],
  p: RatePair,
  a0: number,
  b0: number,
  obs: SpeciesId[],
  sigma: Record<string, number>,
): number[][] {
  const F = [
    [0, 0],
    [0, 0],
  ];
  for (const t of times) {
    for (const sp of obs) {
      const w = 1 / (sigma[sp] * sigma[sp]);
      const row = refRow(sp, t, p, a0, b0);
      const g = [row[0] * p.kf, row[1] * p.kr];
      for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) F[u][v] += w * g[u] * g[v];
    }
  }
  return F;
}

const det2 = (F: number[][]): number => F[0][0] * F[1][1] - F[0][1] * F[1][0];
const inv2 = (F: number[][]): number[][] => {
  const d = det2(F);
  return [
    [F[1][1] / d, -F[0][1] / d],
    [-F[1][0] / d, F[0][0] / d],
  ];
};
const rho2 = (F: number[][]): number => F[0][1] / Math.sqrt(F[0][0] * F[1][1]);
/** 2×2 eigenvalues of a symmetric matrix (ascending). */
function eigen2(F: number[][]): [number, number] {
  const tr = F[0][0] + F[1][1];
  const d = det2(F);
  const disc = Math.sqrt(Math.max(0, tr * tr - 4 * d));
  return [(tr - disc) / 2, (tr + disc) / 2];
}
/** Numerical rank via relative eigenvalue cutoff (P4-1 RANK_TOL = 1e-12). */
function indepRank(F: number[][]): number {
  const [, lmax] = eigen2(F);
  return eigen2(F).filter((l) => l > 1e-12 * lmax).length;
}
function indepCond(F: number[][]): number {
  const [lmin, lmax] = eigen2(F);
  return lmax / lmin;
}

function expectRel(actual: number, expected: number, tol: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol * Math.max(Math.abs(expected), 1e-300));
}
function expectMatrixClose(actual: number[][], expected: number[][]): void {
  const alpha = Math.max(...actual.flat().map(Math.abs));
  for (let u = 0; u < actual.length; u++) {
    for (let v = 0; v < actual[u].length; v++) {
      const bound = T_REL * Math.max(Math.abs(expected[u][v]), ELEM_FLOOR * alpha);
      expect(Math.abs(actual[u][v] - expected[u][v])).toBeLessThanOrEqual(bound);
    }
  }
}
function mustOk<T>(res: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

/** Synthetic dataset from the independent closed form + seeded Gaussian noise. */
function makeDataset(
  id: string,
  times: number[],
  p: RatePair,
  a0: number,
  b0: number,
  sigmaNoise: number,
  seed: number,
  obs: SpeciesId[],
): ExperimentDataset {
  const rng = mulberry32(seed);
  const points: DataPoint[] = times.map((t) => {
    const [a, b] = refConc(t, p, a0, b0);
    const concentrations: Partial<Record<SpeciesId, number>> = {};
    if (obs.includes('A')) concentrations.A = Math.max(0, a + gaussian(rng) * sigmaNoise);
    if (obs.includes('B')) concentrations.B = Math.max(0, b + gaussian(rng) * sigmaNoise);
    return { t, concentrations };
  });
  return {
    id,
    name: id,
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: { generator: 'independent-closed-form', noise: 'additive-gaussian' },
  };
}

// ---------------------------------------------------------------------------
// WP2 — Fisher 2×2 and full covariance (well-identified + near-degenerate).
// ---------------------------------------------------------------------------

describe('WP2 M5 Fisher 2×2 against independent closed form', () => {
  const times = [0, 0.5, 1, 2, 4, 8];
  const p: RatePair = { kf: 0.3, kr: 0.1 };
  const a0 = 1;
  const b0 = 0;
  const sigma = { A: 0.01, B: 0.01 };
  const obs: SpeciesId[] = ['A', 'B'];

  it('WP2-A well-identified: F11,F12,F21,F22, symmetry, det, rank, cond', () => {
    const v = mustOk(
      fisherInformation({
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        params: { kf: p.kf, kr: p.kr },
        times,
        sigma,
        observedSpecies: obs,
      }),
    );
    const hand = indepFisher(times, p, a0, b0, obs, sigma);
    // Elementwise: the whole 2×2 (F11, F12, F21, F22) vs the independent Fisher.
    expectMatrixClose(v.matrix, hand);
    // Frozen independent anchors (guard against a broken helper).
    expectRel(v.matrix[0][0], 6566.642228839807, 1e-9);
    expectRel(v.matrix[0][1], -1653.7225331731097, 1e-9);
    expectRel(v.matrix[1][1], 670.2567956415517, 1e-9);
    // Exact symmetry: the engine fills the lower triangle from the upper one.
    expect(v.matrix[0][1]).toBe(v.matrix[1][0]);
    // 2×2 log-det identity (T_ABS).
    expect(Math.abs(v.logDeterminant - Math.log(det2(v.matrix)))).toBeLessThanOrEqual(T_ABS);
    // Determinant, rank, condition number, identifiable.
    expect(det2(v.matrix)).toBeGreaterThan(0);
    expect(v.rank).toBe(2);
    expect(v.identifiable).toBe(true);
    expect(v.logDeterminantValid).toBe(true);
    expectRel(v.conditionNumber, 29.392020925639503, T_COND);
    expectRel(v.logDeterminant, 14.32625919578823, 1e-9);
    // Working-space correlation implied by F matches the independent value.
    expectRel(rho2(v.matrix), -0.7882615690263411, 1e-9);
    // Determinism.
    const v2 = mustOk(
      fisherInformation({
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        params: { kf: p.kf, kr: p.kr },
        times,
        sigma,
        observedSpecies: obs,
      }),
    );
    expect(v2).toEqual(v);
  });

  it('WP2-B strong-correlation / near-degenerate: full rank yet |ρ|≈0.99996, high cond', () => {
    // Near-equilibrium IC (a∞≈0.3067, A0=0.31): sensitivities nearly proportional.
    const pn: RatePair = { kf: 0.1, kr: 0.2 };
    const an = 0.31;
    const bn = 0.15;
    const sn = { A: 0.01, B: 0.01 };
    const v = mustOk(
      fisherInformation({
        modelId: M5,
        initialState: { t0: 0, values: { A: an, B: bn } },
        params: { kf: pn.kf, kr: pn.kr },
        times,
        sigma: sn,
        observedSpecies: obs,
      }),
    );
    const hand = indepFisher(times, pn, an, bn, obs, sn);
    expectMatrixClose(v.matrix, hand);
    expect(v.matrix[0][1]).toBe(v.matrix[1][0]);
    // Frozen independent anchors.
    expectRel(v.matrix[0][0], 338.5559862417161, 1e-9);
    expectRel(v.matrix[1][1], 329.38620064409696, 1e-9);
    // Still full rank and identifiable, yet the estimates are almost perfectly
    // anti-correlated: this is exactly the "full rank but weakly identified"
    // regime the correlation / condition diagnostics must expose.
    expect(v.rank).toBe(2);
    expect(indepRank(hand)).toBe(2);
    expect(v.identifiable).toBe(true);
    expectRel(Math.abs(rho2(v.matrix)), 0.9999769517940342, 1e-9);
    expect(Math.abs(rho2(v.matrix))).toBeGreaterThan(0.9999);
    expectRel(v.conditionNumber, 86790.00737642395, T_COND);
    expectRel(indepCond(v.matrix), 86790.00737642395, T_COND);
    expectRel(v.logDeterminant, 1.6371334307991388, 1e-9);
    expect(Math.abs(v.logDeterminant - Math.log(det2(v.matrix)))).toBeLessThanOrEqual(T_ABS);
  });
});

describe('WP2 M5 full covariance from fit.uncertainty vs independent JᵀWJ', () => {
  it('WLS fit: both SEs, correlation, condition number, residual variance', () => {
    const times = [0, 0.5, 1, 2, 4, 8];
    const p: RatePair = { kf: 0.3, kr: 0.1 };
    const a0 = 1;
    const b0 = 0;
    const sigmaDown = 0.01;
    const dataset = makeDataset('wp2-cov', times, p, a0, b0, 0.01, 7001, ['A', 'B']);

    const fit = mustOk(
      fitModel(dataset, {
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        weights: {
          mode: 'wls',
          bySpecies: { A: { kind: 'absolute', sigma: sigmaDown }, B: { kind: 'absolute', sigma: sigmaDown } },
        },
        optimizer: { initialParams: { kf: p.kf, kr: p.kr }, multiStart: 1, seed: 42 },
      }),
    );
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.uncertainty.rank).toBe(2);

    // Independent JᵀWJ (working space) from the fitted residuals + used weights.
    const pf: RatePair = { kf: fit.params.kf, kr: fit.params.kr };
    const a2 = [
      [0, 0],
      [0, 0],
    ];
    for (let i = 0; i < fit.residuals.length; i++) {
      const r = fit.residuals[i];
      const w = fit.weightsUsed[i];
      const row = refRow(r.species, r.t, pf, a0, b0);
      const g = [Math.sqrt(w) * row[0] * pf.kf, Math.sqrt(w) * row[1] * pf.kr];
      for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) a2[u][v] += g[u] * g[v];
    }
    const inv = inv2(a2);
    const n = fit.residuals.length;
    const s2 = fit.objectiveValue / (n - 2); // weighted SSE / dof
    const seKf = pf.kf * Math.sqrt(s2 * inv[0][0]); // delta method for logScale
    const seKr = pf.kr * Math.sqrt(s2 * inv[1][1]);
    const rhoIndep = inv[0][1] / Math.sqrt(inv[0][0] * inv[1][1]);
    const condIndep = indepCond(a2);

    // Full covariance (2×2 symmetric: SE_kf, SE_kr, ρ) vs fit.uncertainty.
    expect(fit.uncertainty.params.kf.standardError).not.toBeNull();
    expect(fit.uncertainty.params.kr.standardError).not.toBeNull();
    expectRel(fit.uncertainty.params.kf.standardError as number, seKf, T_COV);
    expectRel(fit.uncertainty.params.kr.standardError as number, seKr, T_COV);
    expectRel(fit.uncertainty.correlation.kf.kr as number, rhoIndep, T_COV);
    expectRel(fit.uncertainty.residualVariance as number, s2, T_COV);
    expectRel(fit.uncertainty.conditionNumber, condIndep, T_COND);
    // Correlation of the estimates is finite and strictly inside (−1, 1) here.
    const rhoEst = fit.uncertainty.correlation.kf.kr as number;
    expect(Number.isFinite(rhoEst)).toBe(true);
    expect(Math.abs(rhoEst)).toBeLessThan(1);

    // CIs are present, ordered, and asymmetric in parameter space (logScale).
    const ciKf = fit.uncertainty.params.kf.ci95 as [number, number];
    const ciKr = fit.uncertainty.params.kr.ci95 as [number, number];
    expect(ciKf[0]).toBeLessThan(ciKf[1]);
    expect(ciKr[0]).toBeLessThan(ciKr[1]);
    const kf = fit.params.kf;
    expect(ciKf[1] - kf > kf - ciKf[0]).toBe(true); // right-skewed in log space

    // Tie production Fisher to the same information matrix: with equal per-species
    // weights fisherInformation(fit.params) reproduces JᵀWJ elementwise.
    const prodF = mustOk(
      fisherInformation({
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        params: { kf: pf.kf, kr: pf.kr },
        times,
        sigma: { A: sigmaDown, B: sigmaDown },
        observedSpecies: ['A', 'B'],
      }),
    );
    expectMatrixClose(prodF.matrix, a2);
    // Sign convention (independent cross-check): the correlation of the ESTIMATES
    // is the off-diagonal of the inverse information matrix, i.e. the NEGATIVE of
    // the Fisher-score correlation ρ_F = F12/sqrt(F11·F22). Both are legitimate
    // and differ exactly by sign; tie fit.uncertainty to the engine Fisher here.
    expectRel(rhoEst, -rho2(prodF.matrix), T_COV);
  });
});

// ---------------------------------------------------------------------------
// WP3 — joint parametric bootstrap: joint distribution, empirical correlation,
// marginal CIs, difference vs Fisher, seed reproducibility, unidentifiable
// rejection accounting (the rejection itself is asserted in WP5+D1).
// ---------------------------------------------------------------------------

describe('WP3 M5 parametric bootstrap (joint, reproducible)', () => {
  const times = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 10];
  const p: RatePair = { kf: 0.3, kr: 0.1 };
  const a0 = 1;
  const b0 = 0;
  const sigmaDown = 0.01;

  function makeFit() {
    const dataset = makeDataset('wp3-boot', times, p, a0, b0, sigmaDown, 3301, ['A', 'B']);
    const fit = mustOk(
      fitModel(dataset, {
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        weights: {
          mode: 'wls',
          bySpecies: { A: { kind: 'absolute', sigma: sigmaDown }, B: { kind: 'absolute', sigma: sigmaDown } },
        },
        optimizer: { initialParams: { kf: p.kf, kr: p.kr }, multiStart: 1, seed: 42 },
      }),
    );
    return { dataset, fit };
  }

  it('joint resampling: accounting, marginal CIs, empirical vs Fisher correlation/SE', () => {
    const { dataset, fit } = makeFit();
    expect(fit.uncertainty.identifiable).toBe(true);
    const res = mustOk(
      bootstrapUncertainty({
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 48, seed: 12345, minSuccessful: 20 },
      }),
    );
    expect(res.status).toBe('completed');
    expect(res.nAttempted).toBe(48);
    expect(res.replicates.length).toBe(48);
    // Every replicate recorded; successes + failures fully accounted for.
    expect(res.nSuccessful + res.nFailed).toBe(48);
    const failSum = Object.values(res.failureCounts).reduce((s, x) => s + x, 0);
    expect(failSum).toBe(res.nFailed);
    expect(res.nSuccessful).toBeGreaterThanOrEqual(20);

    // Joint behaviour: both parameters present per replicate, and the empirical
    // correlation is finite and strongly negative (the λ trade-off).
    const kfStats = res.parameters.find((s) => s.id === 'kf');
    const krStats = res.parameters.find((s) => s.id === 'kr');
    expect(kfStats).toBeDefined();
    expect(krStats).toBeDefined();
    expect(kfStats!.standardError).not.toBeNull();
    expect(krStats!.standardError).not.toBeNull();
    expect(kfStats!.standardError as number).toBeGreaterThan(0);
    expect(krStats!.standardError as number).toBeGreaterThan(0);
    // Marginal percentile CIs emitted (n >= minSuccessful) and ordered.
    expect(kfStats!.ci).not.toBeNull();
    expect(krStats!.ci).not.toBeNull();
    expect((kfStats!.ci as [number, number])[0]).toBeLessThan((kfStats!.ci as [number, number])[1]);
    expect((krStats!.ci as [number, number])[0]).toBeLessThan((krStats!.ci as [number, number])[1]);

    const bootRho = res.correlation.kf.kr as number;
    const fisherRho = fit.uncertainty.correlation.kf.kr as number;
    expect(Number.isFinite(bootRho)).toBe(true);
    // Strong trade-off in BOTH estimators (|ρ| well above a trivial value).
    expect(Math.abs(bootRho)).toBeGreaterThan(0.2);
    expect(Math.abs(fisherRho)).toBeGreaterThan(0.2);
    // Pre-registered loose band: global bootstrap vs local Fisher agree in sign
    // and ballpark, NOT equality (they are different estimators). The sign of the
    // correlation is design-dependent, so assert agreement, not a fixed sign.
    expect(Math.sign(bootRho)).toBe(Math.sign(fisherRho));
    expect(Math.abs(bootRho - fisherRho)).toBeLessThanOrEqual(0.6);

    // Bootstrap SE vs Fisher SE: same order of magnitude (pre-registered band).
    const bootSeKf = kfStats!.standardError as number;
    const fisherSeKf = fit.uncertainty.params.kf.standardError as number;
    const ratio = bootSeKf / fisherSeKf;
    expect(ratio).toBeGreaterThan(0.25);
    expect(ratio).toBeLessThan(4);
  });

  it('seed reproducibility: identical seed => identical joint draws and statistics', () => {
    const { dataset, fit } = makeFit();
    const cfg = { method: 'parametric' as const, nResamples: 24, seed: 20261127, minSuccessful: 10 };
    const r1 = mustOk(bootstrapUncertainty({ dataset, fit, config: cfg }));
    const r2 = mustOk(bootstrapUncertainty({ dataset, fit, config: cfg }));
    expect(r2.nSuccessful).toBe(r1.nSuccessful);
    expect(JSON.stringify(r2.parameters)).toBe(JSON.stringify(r1.parameters));
    expect(JSON.stringify(r2.correlation)).toBe(JSON.stringify(r1.correlation));
    // Per-replicate joint draws are bit-identical (seeded master + index).
    expect(JSON.stringify(r2.replicates.map((r) => r.params))).toBe(
      JSON.stringify(r1.replicates.map((r) => r.params)),
    );
  });
});

// ---------------------------------------------------------------------------
// WP4 — D-optimal: exhaustive small-grid reference and the joint-vs-marginal
// distinction (a single-parameter SE must NEVER stand in for joint improvement).
// ---------------------------------------------------------------------------

function combinations(n: number, m: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  const rec = (start: number): void => {
    if (cur.length === m) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i < n; i++) {
      cur.push(i);
      rec(i + 1);
      cur.pop();
    }
  };
  rec(0);
  return out;
}

describe('WP4 M5 D-optimal joint information', () => {
  const p: RatePair = { kf: 0.3, kr: 0.1 };
  const a0 = 1;
  const b0 = 0;
  const sigma = { A: 0.01, B: 0.01 };
  const obs: SpeciesId[] = ['A', 'B'];
  const grid = [0, 4, 8, 12, 16, 20];

  it('engine reproduces the exhaustive grid optimum (full joint Fisher)', () => {
    // Independent exhaustive reference: score every 3-subset with the closed form.
    let best = -Infinity;
    let bestTimes: number[] | null = null;
    let fullRank = 0;
    for (const c of combinations(grid.length, 3)) {
      const t = c.map((i) => grid[i]);
      const F = indepFisher(t, p, a0, b0, obs, sigma);
      const [lmax] = [eigen2(F)[1]];
      if (eigen2(F).filter((l) => l > 1e-12 * lmax).length === 2) fullRank++;
      const ld = indepRank(F) === 2 ? Math.log(det2(F)) : -Infinity;
      if (ld > best) {
        best = ld;
        bestTimes = t;
      }
    }
    expect(fullRank).toBe(20);
    expect(bestTimes).toEqual([4, 16, 20]);
    expectRel(best, 14.282031728275888, 1e-9);

    const v = mustOk(
      optimizeSampling({
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        params: { kf: p.kf, kr: p.kr },
        observedSpecies: obs,
        sigma,
        tRange: [0, 20],
        budget: 3,
        candidateCount: 6,
      }),
    );
    // Engine must never exceed the exhaustive best, and here must match it.
    expect(v.criterion).toBeLessThanOrEqual(best + T4_REL * Math.max(1, Math.abs(best)));
    expect(Math.abs(v.criterion - best)).toBeLessThanOrEqual(T4_REL * Math.max(1, Math.abs(best)));
    expect(v.times).toEqual(bestTimes);
    expect(v.fisher.rank).toBe(2);
    expect(v.fisher.logDeterminantValid).toBe(true);
    // Frozen: the engine matches the exhaustive optimum, so the D-efficiency
    // exp((c − best)/2) = 1 up to the T4_REL criterion bound (|Δeff| ≈ |Δc|/2).
    expect(Math.abs(Math.exp((v.criterion - best) / 2) - 1)).toBeLessThanOrEqual(1e-8);
    // Baseline coherence: improvement equals the explicit difference.
    expect(v.baseline.logDeterminantValid).toBe(true);
    expectRel(v.baseline.logDeterminant, 9.28066000252022, 1e-9);
    expect(
      Math.abs((v.improvementOverBaseline as number) - (v.criterion - v.baseline.logDeterminant)),
    ).toBeLessThanOrEqual(T_ABS);
  });

  it('joint information improves while BOTH marginal variances increase (not equivalent)', () => {
    // Two feasible 3-point designs on the same grid. X = [0,4,16], Y = [4,8,12].
    const FX = indepFisher([0, 4, 16], p, a0, b0, obs, sigma);
    const FY = indepFisher([4, 8, 12], p, a0, b0, obs, sigma);
    const logX = Math.log(det2(FX));
    const logY = Math.log(det2(FY));
    expectRel(logX, 13.567001549395714, 1e-9);
    expectRel(logY, 13.874781181044185, 1e-9);

    // Joint (D-optimal) improvement: log det F rises ⇒ generalized variance falls.
    expect(logY).toBeGreaterThan(logX);
    const jointVarRatio = Math.exp(-(logY - logX));
    expect(jointVarRatio).toBeLessThan(1);

    const invX = inv2(FX);
    const invY = inv2(FY);
    // Both marginal working-space variances INCREASE under the jointly better
    // design — so a "did any single SE drop?" test would wrongly reject Y. This
    // is precisely why a single-parameter SE must not stand in for joint info.
    expect(invY[0][0]).toBeGreaterThan(invX[0][0]);
    expect(invY[1][1]).toBeGreaterThan(invX[1][1]);
    expectRel(invX[0][0], 0.0010829098356392457, 1e-9);
    expectRel(invY[0][0], 0.0012056535266334913, 1e-9);
    expectRel(invX[1][1], 0.0037721883843068816, 1e-9);
    expectRel(invY[1][1], 0.0040950728356715805, 1e-9);

    // Coherence: generalized-variance ratio = (v1·v2·(1−ρ²)) ratio exactly.
    const detCovRatio =
      (invY[0][0] * invY[1][1] * (1 - rho2(FY) * rho2(FY))) /
      (invX[0][0] * invX[1][1] * (1 - rho2(FX) * rho2(FX)));
    expect(Math.abs(detCovRatio - jointVarRatio)).toBeLessThanOrEqual(1e-12);
    // The gain comes from a stronger correlation, not from widening any SE.
    expect(Math.abs(rho2(FY))).toBeGreaterThan(Math.abs(rho2(FX)));
  });
});

// ---------------------------------------------------------------------------
// WP5 + D1 — exact-equilibrium non-identifiability: structural rank deficiency,
// honest diagnostics, quality status, and bootstrap refusal accounting.
// D1 (frozen decision): optimizer convergence and parameter identifiability are
// judged SEPARATELY; an exact-equilibrium result must be identifiable=false /
// rank<nFree, its quality must NOT be a normal trustworthy fit, and the
// bootstrap must not treat it as a valid parameter sample.
// ---------------------------------------------------------------------------

describe('WP5+D1 M5 exact-equilibrium non-identifiability', () => {
  it('structural rank 1 for every observation combination and time set (never regularized)', () => {
    const pn: RatePair = { kf: 0.1, kr: 0.2 };
    const a0 = 0.3; // kf·A0 = kr·B0 = 0.03 → exact equilibrium, constant trajectory
    const b0 = 0.15;
    const times = [0, 0.5, 1, 2, 4, 8];
    const combos: SpeciesId[][] = [['A'], ['B'], ['A', 'B']];
    for (const obsSet of combos) {
      const v = mustOk(
        fisherInformation({
          modelId: M5,
          initialState: { t0: 0, values: { A: a0, B: b0 } },
          params: { kf: pn.kf, kr: pn.kr },
          times,
          sigma: { A: 0.01, B: 0.02 },
          observedSpecies: obsSet,
        }),
      );
      expect(v.rank).toBe(1);
      expect(v.conditionNumber).toBe(Infinity);
      expect(v.logDeterminant).toBe(-Infinity); // NOT regularized to a fake finite value
      expect(v.logDeterminantValid).toBe(false);
      expect(v.identifiable).toBe(false);
      expect(v.warnings.some((w) => w.includes('秩亏'))).toBe(true);
    }
    // More samples cannot restore a structural deficiency.
    const more = mustOk(
      fisherInformation({
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        params: { kf: pn.kf, kr: pn.kr },
        times: [0, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12],
        sigma: { A: 0.01, B: 0.02 },
        observedSpecies: ['A', 'B'],
      }),
    );
    expect(more.rank).toBe(1);
    expect(more.logDeterminant).toBe(-Infinity);
    expect(more.nMeasurements).toBe(20);

    // Independent confirmation: the two working-space columns are exactly
    // anti-correlated (proportional) ⇒ rank 1 by the same definition.
    const handEq = indepFisher([0, 0.5, 1, 2, 4, 8], pn, a0, b0, ['A', 'B'], { A: 0.01, B: 0.02 });
    expect(Math.abs(rho2(handEq) + 1)).toBeLessThanOrEqual(1e-12);
    expect(indepRank(handEq)).toBe(1);
  });

  it('exact-equilibrium fit: identifiable=false, quality NOT ok, bootstrap refuses', () => {
    // Constant trajectory (independent closed form) + small noise so the fit is
    // a genuine optimization, but started OFF the equilibrium curve (kf·A0 ≠ kr·B0)
    // so the optimizer can converge onto the curve — the converged-but-rank-
    // deficient path D1 is about. The curve is the entire minimizer set.
    const times = [0, 0.5, 1, 2, 4, 8];
    const truth: RatePair = { kf: 0.1, kr: 0.2 };
    const a0 = 0.3;
    const b0 = 0.15;
    const dataset = makeDataset('wp5-eq', times, truth, a0, b0, 1e-3, 2027, ['A', 'B']);
    const fit = mustOk(
      fitModel(dataset, {
        modelId: M5,
        initialState: { t0: 0, values: { A: a0, B: b0 } },
        optimizer: { initialParams: { kf: 0.2, kr: 0.1 }, multiStart: 1, seed: 42 },
      }),
    );

    // D1: convergence and identifiability are separate; the fit is unidentifiable.
    // The off-curve start converges onto the equilibrium curve (the minimizer set),
    // so this exercises the exact "converged but rank-deficient" path D1 governs:
    // convergence is TRUE while the parameters remain structurally unidentifiable.
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(false);
    expect(fit.uncertainty.rank).toBeLessThan(fit.uncertainty.nFree);
    expect(fit.uncertainty.rank).toBe(1);

    // D1: not a normal trustworthy fit; quality carries the concrete reason.
    expect(fit.quality.status).toBe('invalid');
    expect(fit.quality.status).not.toBe('ok');
    expect(fit.quality.trustworthy).toBe(false);
    expect(fit.quality.reasons.some((r) => r.includes('不可辨识'))).toBe(true);
    // The end-user warnings (what the UI consumes) clearly flag non-identifiability.
    expect(fit.warnings.some((w) => w.includes('不可辨识') || w.includes('秩'))).toBe(true);

    // Bootstrap must NOT treat an unidentifiable fit as a valid sample: it
    // refuses before sampling (no CI fabricated, zero attempted replicates).
    const boot = mustOk(
      bootstrapUncertainty({
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 32, seed: 999, minSuccessful: 10 },
      }),
    );
    expect(boot.status).toBe('not-executed');
    expect(boot.nAttempted).toBe(0);
    expect(boot.replicates.length).toBe(0);
    expect(boot.parameters.length).toBe(0);
    expect(boot.reliability.status).toBe('not-executed');
    // Documented pre-check order: convergence is checked before identifiability,
    // so this converged unidentifiable fit reports 'unidentifiable' (not
    // 'fit-not-converged'). Either way it is a refusal, never a valid sample.
    expect(fit.converged).toBe(true);
    expect(boot.notExecutedReason).toBe('unidentifiable');
  });
});