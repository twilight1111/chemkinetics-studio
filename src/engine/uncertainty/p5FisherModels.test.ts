/**
 * P5-1 S5 §4/§5: independent scientific verification of fisherInformation on
 * the registered M1 (reversible-first-order) and M2 (parallel-first-order)
 * models, plus D-optimal design regression against independent references.
 *
 * Evidence layers kept strictly separate:
 *  - Elementwise Fisher references are HAND-COMPUTED from closed-form
 *    sensitivities transcribed independently from the model ODE solutions
 *    (never from the engine's jacobian code path). The hand sensitivities are
 *    themselves validated by a central-difference self-check (FD) against
 *    independent closed-form concentration expressions.
 *  - D-optimal references are EXHAUSTIVE enumeration over the finite candidate
 *    grid, scored by fisherInformation directly (P4 M12-E convention): the
 *    reference is independent of the SEARCH ALGORITHM, not of the Fisher
 *    function. The continuous-time global optimum is NOT claimed — only the
 *    optimum over the enumerated grid.
 *
 * Frozen tolerances (pre-registered from read-only probes BEFORE the first
 * run of this file; never loosened afterwards):
 *  - T1 elementwise: |a − e| <= 1e-12 · max(|e|, 1e-30·α), α = max |engine
 *    matrix element| (P4-1 hand-reference convention; the α-scaled floor keeps
 *    near-zero elements from being judged by relative error alone).
 *  - T2 FD self-check: relative 1e-6 (P4 numerical-jacobian convention).
 *    Probe actuals: FD_M1_maxRel = 1.62e-9, FD_M2_maxRel = 1.30e-9.
 *  - T3 absolute 1e-10 for logDet identities (ln det2, 2·ln2, −2p·ln c).
 *  - T4 exhaustive: |engine criterion − exhaustive best| <= 1e-9·max(1,|best|)
 *    (P4 M12-E verbatim); the engine must never exceed the exhaustive best.
 *  - T6 structural singularity: hand correlation |ρ| >= 1 − 1e-12.
 *
 * Honest boundaries (§7): full-rank Fisher is a LOCAL design diagnostic, not
 * structural identifiability; an exhaustive grid best is not a continuous
 * global optimum; D-efficiency exp((logDet_eng − logDet_best)/p) is reported
 * as a frozen actual, not asserted to be 1 except where the engine exactly
 * reproduces the enumeration. Rank-deficient designs must serialize as
 * −Infinity (never regularized).
 */
import { describe, expect, it } from 'vitest';
import {
  fitModel,
  fisherInformation,
  gaussian,
  mulberry32,
  optimizeSampling,
  type DataPoint,
  type ExperimentDataset,
  type FisherInformationConfig,
  type FitResult,
  type InitialState,
  type SpeciesId,
} from '@/engine';

const M1 = 'reversible-first-order';
const M2 = 'parallel-first-order';

const T1_REL = 1e-12;
const T1_FLOOR = 1e-30;
const T2_FD_REL = 1e-6;
const T3_ABS = 1e-10;
const T4_REL = 1e-9;
const T6_DEFECT = 1e-12;

const IC_M1: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const IC_EQ: InitialState = { t0: 0, values: { A: 0.125, B: 0.25 } };
const IC_M2: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function expectElem(actual: number, expected: number, alpha: number): void {
  const bound = T1_REL * Math.max(Math.abs(expected), T1_FLOOR * alpha);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(bound);
}

function expectRel(actual: number, expected: number, tol = T1_REL): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol * Math.max(Math.abs(expected), 1e-300));
}

function expectMatrixClose(actual: number[][], expected: number[][]): void {
  const alpha = Math.max(...actual.flat().map(Math.abs));
  expect(actual.length).toBe(expected.length);
  for (let u = 0; u < actual.length; u++) {
    expect(actual[u].length).toBe(expected[u].length);
    for (let v = 0; v < actual[u].length; v++) {
      expect(Number.isFinite(actual[u][v])).toBe(true);
      expectElem(actual[u][v], expected[u][v], alpha);
    }
  }
}

// ---------------------------------------------------------------------------
// Independent hand references (transcribed from the closed-form ODE solutions,
// NOT from the engine's jacobian implementations). Physical parameter space;
// the logScale working-space chain (g = θ · ∂y/∂θ) is applied by handF.
// ---------------------------------------------------------------------------

const phi = (l: number, t: number): number => (1 - Math.exp(-l * t)) / l;
const phiP = (l: number, t: number): number => {
  const E = Math.exp(-l * t);
  return ((l * t + 1) * E - 1) / (l * l);
};

/** M1 sensitivities ∂y/∂[kf, kr] at elapsed time tau (A row; B = −A by mass conservation). */
function m1Sens(tau: number, kf: number, kr: number, a0: number, b0: number): Record<SpeciesId, [number, number]> {
  const l = kf + kr;
  const T = a0 + b0;
  const E = Math.exp(-l * tau);
  const pp = phiP(l, tau);
  const x = -a0 * tau * E + kr * T * pp;
  const y = b0 * tau * E - kf * T * pp;
  return { A: [x, y], B: [-x, -y] };
}

/** M2 sensitivities ∂y/∂[k1, k2] at elapsed time tau (a0 = A(0); B0 = C0 = 0). */
function m2Sens(tau: number, k1: number, k2: number, a0: number): Record<SpeciesId, [number, number]> {
  const l = k1 + k2;
  const E = Math.exp(-l * tau);
  const p = phi(l, tau);
  const pp = phiP(l, tau);
  const dA = -a0 * tau * E;
  return { A: [dA, dA], B: [a0 * (p + k1 * pp), a0 * k1 * pp], C: [a0 * k2 * pp, a0 * (p + k2 * pp)] };
}

/** Hand Fisher accumulation: F = Σ_t Σ_sp (1/σ_sp²) · g gᵀ, g_j = chain_j · ∂y_sp/∂θ_j. */
function handF(
  times: number[],
  sensAt: (tau: number) => Record<SpeciesId, [number, number]>,
  obs: SpeciesId[],
  sig: Record<string, number>,
  chain: [number, number],
): number[][] {
  const F = [
    [0, 0],
    [0, 0],
  ];
  for (const t of times) {
    const s = sensAt(t);
    for (const sp of obs) {
      const w = 1 / (sig[sp] * sig[sp]);
      const g = s[sp].map((v, j) => v * chain[j]);
      for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) F[u][v] += w * g[u] * g[v];
    }
  }
  return F;
}

/** Hand 1×1 Fisher for a single free column (fixed-parameter subspace, §4.5). */
function handF1(
  times: number[],
  colAt: (tau: number) => number,
  sig: number,
  chain: number,
): number {
  let F = 0;
  const w = 1 / (sig * sig);
  for (const t of times) {
    const g = colAt(t) * chain;
    F += w * g * g;
  }
  return F;
}

const det2 = (F: number[][]): number => F[0][0] * F[1][1] - F[0][1] * F[1][0];
const rho2 = (F: number[][]): number => F[0][1] / Math.sqrt(F[0][0] * F[1][1]);

/** Independent closed-form concentrations (for the FD self-check only). */
const m1Conc = (t: number, p: [number, number], a0: number, b0: number): Record<SpeciesId, number> => {
  const l = p[0] + p[1];
  const T = a0 + b0;
  const A = a0 * Math.exp(-l * t) + p[1] * T * phi(l, t);
  return { A, B: T - A };
};
const m2Conc = (t: number, p: [number, number], a0: number): Record<SpeciesId, number> => {
  const l = p[0] + p[1];
  const q = phi(l, t);
  return { A: a0 * Math.exp(-l * t), B: a0 * p[0] * q, C: a0 * p[1] * q };
};

/** Central-difference check of the hand sensitivities against the hand concentrations. */
function fdMaxRel(
  taus: number[],
  conc: (t: number, p: [number, number]) => Record<SpeciesId, number>,
  sens: (tau: number) => Record<SpeciesId, [number, number]>,
  p: [number, number],
  obs: SpeciesId[],
): number {
  let maxRel = 0;
  for (const tau of taus) {
    if (tau === 0) continue; // sensitivities are exactly zero at t = 0
    for (let j = 0; j < 2; j++) {
      const h = 1e-6 * Math.max(1, Math.abs(p[j]));
      const pp: [number, number] = [...p];
      const pm: [number, number] = [...p];
      pp[j] += h;
      pm[j] -= h;
      const cp = conc(tau, pp);
      const cm = conc(tau, pm);
      const exact = sens(tau);
      for (const sp of obs) {
        const fd = (cp[sp] - cm[sp]) / (2 * h);
        const ref = exact[sp][j];
        maxRel = Math.max(maxRel, Math.abs(fd - ref) / Math.max(Math.abs(ref), 1e-12));
      }
    }
  }
  return maxRel;
}

/** Gates-convention closed form for M1 concentrations (independent of the engine). */
function m1Closed(el: number, kf: number, kr: number, a0: number, b0: number): Record<SpeciesId, number> {
  const total = a0 + b0;
  const lambda = kf + kr;
  const aEq = (kr / lambda) * total;
  const a = aEq + (a0 - aEq) * Math.exp(-lambda * el);
  return { A: a, B: total - a };
}

function mustOk<T>(res: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

// ---------------------------------------------------------------------------
// §4 Fisher scientific verification
// ---------------------------------------------------------------------------

describe('P5-1 S5 §4 Fisher: independent scientific verification on M1/M2', () => {
  const FD_TAUS = [0, 0.5, 1, 3, 7, 15, 30];

  it('F0 hand sensitivities match central differences of hand concentrations (T2)', () => {
    // M1 at the F1 well-posed point and at the near-equilibrium Seed-202 IC.
    const m1a = fdMaxRel(
      FD_TAUS,
      (t, p) => m1Conc(t, p, 1, 0),
      (tau) => m1Sens(tau, 0.25, 0.125, 1, 0),
      [0.25, 0.125],
      ['A', 'B'],
    );
    const m1b = fdMaxRel(
      FD_TAUS,
      (t, p) => m1Conc(t, p, 0.13, 0.245),
      (tau) => m1Sens(tau, 0.05055542279907373, 0.02644594047199808, 0.13, 0.245),
      [0.05055542279907373, 0.02644594047199808],
      ['A', 'B'],
    );
    // M2 well-posed and a weak-branch-like small-k1 point.
    const m2a = fdMaxRel(
      FD_TAUS,
      (t, p) => m2Conc(t, p, 1),
      (tau) => m2Sens(tau, 0.2, 0.05, 1),
      [0.2, 0.05],
      ['A', 'B', 'C'],
    );
    const m2b = fdMaxRel(
      FD_TAUS,
      (t, p) => m2Conc(t, p, 1),
      (tau) => m2Sens(tau, 1e-5, 0.1, 1),
      [1e-5, 0.1],
      ['A', 'B', 'C'],
    );
    // Frozen probe actuals: FD_M1_maxRel = 1.62e-9, FD_M2_maxRel = 1.30e-9.
    for (const v of [m1a, m1b, m2a, m2b]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeLessThanOrEqual(T2_FD_REL);
    }
  });

  it('F1 (4.1) M1 non-equilibrium: elementwise hand agreement, symmetry, PSD diagnostics, determinism', () => {
    const params = { kf: 0.25, kr: 0.125 };
    const times = [0, 2, 5, 10, 20];
    const sigma = { A: 0.01, B: 0.02 };
    const obs: SpeciesId[] = ['A', 'B'];
    const v = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_M1, params, times, sigma, observedSpecies: obs }),
    );

    const hand = handF(times, (tau) => m1Sens(tau, params.kf, params.kr, 1, 0), obs, sigma, [params.kf, params.kr]);
    // Frozen probe actual (bitwise agreement, relErr 0):
    // [[3638.3328354611854, -1874.247843761446], [-1874.247843761446, 1310.0808871686843]]
    expectMatrixClose(v.matrix, hand);

    expect(v.parameterIds).toEqual(['kf', 'kr']);
    expect(v.nParameters).toBe(2);
    expect(v.nMeasurements).toBe(times.length * obs.length);
    // Exact symmetry (the engine fills the lower triangle from the upper one).
    expect(v.matrix[0][1]).toBe(v.matrix[1][0]);
    // Determinism: identical repeated call.
    const v2 = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_M1, params, times, sigma, observedSpecies: obs }),
    );
    expect(v2).toEqual(v);

    expect(v.rank).toBe(2);
    expect(v.identifiable).toBe(true);
    expect(v.logDeterminantValid).toBe(true);
    expect(v.warnings).toEqual([]);
    // Frozen probe actuals.
    expectRel(v.conditionNumber, 17.47431521496072);
    expectRel(v.logDeterminant, 14.041613987754342);
    // logDet identity for 2×2 (T3).
    expect(Math.abs(v.logDeterminant - Math.log(det2(v.matrix)))).toBeLessThanOrEqual(T3_ABS);
  });

  it('F2 (4.1) M2 well-posed: elementwise hand agreement and full-rank diagnostics', () => {
    const params = { k1: 0.2, k2: 0.05 };
    const times = [0, 1, 3, 7, 15, 30];
    const sigma = { A: 0.01, B: 0.01, C: 0.01 };
    const obs: SpeciesId[] = ['A', 'B', 'C'];
    const v = mustOk(
      fisherInformation({ modelId: M2, initialState: IC_M2, params, times, sigma, observedSpecies: obs }),
    );

    const hand = handF(times, (tau) => m2Sens(tau, params.k1, params.k2, 1), obs, sigma, [params.k1, params.k2]);
    // Frozen probe actual (relErr 1.74e-16):
    // [[5229.8232586082895, -1137.1285445152012], [-1137.1285445152012, 1474.4816737416274]]
    expectMatrixClose(v.matrix, hand);

    expect(v.parameterIds).toEqual(['k1', 'k2']);
    expect(v.nMeasurements).toBe(times.length * obs.length);
    expect(v.matrix[0][1]).toBe(v.matrix[1][0]);
    expect(v.rank).toBe(2);
    expect(v.identifiable).toBe(true);
    expect(v.logDeterminantValid).toBe(true);
    expectRel(v.conditionNumber, 4.794575780613367);
    expect(Math.abs(v.logDeterminant - Math.log(det2(v.matrix)))).toBeLessThanOrEqual(T3_ABS);
  });

  it('F3 (4.2) M1 exact equilibrium: rank 1 regardless of sample count; zero total: no spurious information', () => {
    const params = { kf: 0.25, kr: 0.125 };
    const sigma = { A: 0.01, B: 0.02 };
    const obs: SpeciesId[] = ['A', 'B'];
    const times = [0, 1, 2, 5, 10, 20];

    // Hand reference: at exact equilibrium the two working-space columns are
    // exactly anti-correlated (frozen probe actual: handRho = −1 exactly).
    const hand = handF(times, (tau) => m1Sens(tau, params.kf, params.kr, 0.125, 0.25), obs, sigma, [params.kf, params.kr]);
    expect(rho2(hand)).toBeLessThanOrEqual(-1 + T6_DEFECT);
    expect(Math.abs(rho2(hand))).toBeGreaterThanOrEqual(1 - T6_DEFECT);

    const v = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_EQ, params, times, sigma, observedSpecies: obs }),
    );
    expect(v.rank).toBe(1);
    expect(v.conditionNumber).toBe(Infinity);
    expect(v.logDeterminant).toBe(-Infinity);
    expect(v.logDeterminantValid).toBe(false);
    expect(v.identifiable).toBe(false);
    expect(v.warnings.some((w) => w.includes('秩亏'))).toBe(true);

    // More samples must NOT restore rank: structural deficiency, not sparsity.
    const moreTimes = [0, 1, 2, 3, 5, 8, 10, 14, 20, 30];
    const vm = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_EQ, params, times: moreTimes, sigma, observedSpecies: obs }),
    );
    expect(vm.rank).toBe(1);
    expect(vm.logDeterminant).toBe(-Infinity);
    expect(vm.nMeasurements).toBe(moreTimes.length * obs.length);

    // Zero total concentration: sensitivities vanish identically; the engine
    // must report ZERO information, never fabricate any (frozen: rank 0, 2 warnings).
    const icZero: InitialState = { t0: 0, values: { A: 0, B: 0 } };
    const vz = mustOk(
      fisherInformation({ modelId: M1, initialState: icZero, params, times, sigma, observedSpecies: obs }),
    );
    expect(vz.matrix).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(vz.rank).toBe(0);
    expect(vz.logDeterminant).toBe(-Infinity);
    expect(vz.conditionNumber).toBe(Infinity);
    expect(vz.warnings.length).toBe(2);
    expect(vz.warnings.some((w) => w.includes('灵敏度为零'))).toBe(true);
  });

  it('F4 (4.3) same times, same sigma, J_B = −J_A ⇒ F_AB = 2·F_A and ΔlogDet = 2·ln2', () => {
    const params = { kf: 0.25, kr: 0.125 };
    const times = [0, 2, 5, 10, 20];
    // NOTE: F_AB = 2·F_A relies on the INDEPENDENT-error assumption between
    // species A and B (block-diagonal covariance). With correlated errors a
    // cross term would appear; the Fisher API models per-species sigma only.
    const vA = mustOk(
      fisherInformation({
        modelId: M1, initialState: IC_M1, params, times,
        sigma: { A: 0.01 }, observedSpecies: ['A'],
      }),
    );
    const vAB = mustOk(
      fisherInformation({
        modelId: M1, initialState: IC_M1, params, times,
        sigma: { A: 0.01, B: 0.01 }, observedSpecies: ['A', 'B'],
      }),
    );
    expect(vA.rank).toBe(2);
    expect(vAB.rank).toBe(2);
    // Mass conservation makes row B = −row A at every time; equal sigma then
    // doubles every accumulation term (frozen probe actual: relErr 1.52e-16).
    const doubled = vA.matrix.map((row) => row.map((x) => 2 * x));
    expectMatrixClose(vAB.matrix, doubled);
    // logDet(2F) − logDet(F) = p·ln2 = 2·ln2 (frozen: Δ = 1.3862943611198926).
    expect(Math.abs(vAB.logDeterminant - vA.logDeterminant - 2 * Math.LN2)).toBeLessThanOrEqual(T3_ABS);
  });

  it('F5 (4.4) M2 A-only both rates free: rank 1 in working space; adding B restores full rank', () => {
    const params = { k1: 0.2, k2: 0.05 };
    const times = [0, 1, 3, 7, 15, 30];

    // Physical columns of A are IDENTICAL (dA/dk1 = dA/dk2 = −a0·t·E); the
    // logScale chain multiplies column j by k_j, which rescales but cannot
    // decorrelate them ⇒ hand ρ = 1 exactly (frozen probe actual).
    const handA = handF(times, (tau) => m2Sens(tau, params.k1, params.k2, 1), ['A'], { A: 0.01 }, [params.k1, params.k2]);
    expect(Math.abs(rho2(handA) - 1)).toBeLessThanOrEqual(T6_DEFECT);

    const vA = mustOk(
      fisherInformation({
        modelId: M2, initialState: IC_M2, params, times,
        sigma: { A: 0.01 }, observedSpecies: ['A'],
      }),
    );
    expect(vA.rank).toBe(1);
    expect(vA.conditionNumber).toBe(Infinity);
    expect(vA.logDeterminant).toBe(-Infinity);
    expect(vA.logDeterminantValid).toBe(false);
    expect(vA.identifiable).toBe(false);
    expect(vA.warnings.some((w) => w.includes('秩亏'))).toBe(true);

    // More time points cannot fix a structural column dependency.
    const vMore = mustOk(
      fisherInformation({
        modelId: M2, initialState: IC_M2, params,
        times: [0, 1, 2, 3, 5, 8, 12, 20, 30],
        sigma: { A: 0.01 }, observedSpecies: ['A'],
      }),
    );
    expect(vMore.rank).toBe(1);
    expect(vMore.logDeterminant).toBe(-Infinity);

    // Observing B breaks the dependency: recovery case (frozen probe actuals:
    // rank 2, κ = 8.250698735338037, elementwise relErr 4.50e-16).
    const recTimes = [1, 3, 7, 15, 30];
    const recSigma = { A: 0.01, B: 0.01 };
    const recObs: SpeciesId[] = ['A', 'B'];
    const vRec = mustOk(
      fisherInformation({
        modelId: M2, initialState: IC_M2, params, times: recTimes,
        sigma: recSigma, observedSpecies: recObs,
      }),
    );
    const handRec = handF(recTimes, (tau) => m2Sens(tau, params.k1, params.k2, 1), recObs, recSigma, [params.k1, params.k2]);
    expectMatrixClose(vRec.matrix, handRec);
    expect(vRec.rank).toBe(2);
    expect(vRec.identifiable).toBe(true);
    expectRel(vRec.conditionNumber, 8.250698735338037);
  });

  it('F6 (4.5) fixed-parameter subspace via parameterIds; invalid subspace requests rejected', () => {
    // Frozen probe config: times [0, 1, 3, 7, 15] (the t = 30 term contributes
    // 0.11012483538070228 and is NOT part of the frozen reference).
    const params = { k1: 0.2, k2: 0.05 };
    const times = [0, 1, 3, 7, 15];
    const sigma = { A: 0.01 };
    const base = { modelId: M2, initialState: IC_M2, params, times, sigma, observedSpecies: ['A'] as SpeciesId[] };

    // A-only observation: dA/dk_j = −a0·t·E for BOTH rates, chain g_j = k_j·dA/dk_j.
    const col = (tau: number): number => -1 * tau * Math.exp(-(params.k1 + params.k2) * tau);

    const v1 = mustOk(fisherInformation({ ...base, parameterIds: ['k1'] }));
    const hand1 = handF1(times, col, sigma.A, params.k1);
    // Frozen probe actual: [[1687.5271488101484]] (bitwise).
    expect(v1.matrix.length).toBe(1);
    expect(v1.matrix[0].length).toBe(1);
    expectElem(v1.matrix[0][0], hand1, Math.abs(v1.matrix[0][0]));
    expectRel(v1.matrix[0][0], 1687.5271488101484);
    expect(v1.parameterIds).toEqual(['k1']);
    expect(v1.nParameters).toBe(1);
    expect(v1.rank).toBe(1);
    expect(v1.conditionNumber).toBe(1);
    expect(v1.identifiable).toBe(true);
    // Frozen probe actual: logDet = ln F11 = 7.431019510801063 (T3).
    expect(Math.abs(v1.logDeterminant - Math.log(v1.matrix[0][0]))).toBeLessThanOrEqual(T3_ABS);
    expectRel(v1.logDeterminant, 7.431019510801063);

    const v2 = mustOk(fisherInformation({ ...base, parameterIds: ['k2'] }));
    const hand2 = handF1(times, col, sigma.A, params.k2);
    // Frozen probe actual: [[105.47044680063428]] = (k2/k1)² · F(k1-only).
    expectElem(v2.matrix[0][0], hand2, Math.abs(v2.matrix[0][0]));
    expectRel(v2.matrix[0][0], 105.47044680063428);

    // The 1×1 subspace must equal the corresponding diagonal of the full 2×2.
    const vFull = mustOk(fisherInformation(base));
    expectElem(v1.matrix[0][0], vFull.matrix[0][0], Math.abs(vFull.matrix[0][0]));
    expectElem(v2.matrix[0][0], vFull.matrix[1][1], Math.abs(vFull.matrix[1][1]));

    // Invalid subspace requests (existing contract): duplicate / unknown / empty.
    for (const ids of [['k1', 'k1'], ['kq'], []]) {
      const r = fisherInformation({ ...base, parameterIds: ids });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FIT_CONFIG_INVALID');
    }
  });

  it('F7 (4.6) time-shift invariance, sigma scaling law, per-species weights, unit-weight legacy disclosure', () => {
    const params = { kf: 0.25, kr: 0.125 };
    const times = [0, 2, 5, 10, 20];
    const sigma = { A: 0.01, B: 0.02 };
    const obs: SpeciesId[] = ['A', 'B'];
    const base = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_M1, params, times, sigma, observedSpecies: obs }),
    );

    // t0 shift: absolute times shift with t0; elapsed-time sensitivities and
    // the whole matrix are invariant (frozen probe actual: relErr 0, ΔlogDet 0).
    const icShift: InitialState = { t0: 100, values: { A: 1, B: 0 } };
    const vShift = mustOk(
      fisherInformation({
        modelId: M1, initialState: icShift, params,
        times: times.map((t) => t + 100), sigma, observedSpecies: obs,
      }),
    );
    expectMatrixClose(vShift.matrix, base.matrix);
    expect(Math.abs(vShift.logDeterminant - base.logDeterminant)).toBeLessThanOrEqual(T3_ABS);

    // σ → 3σ: w = 1/σ² ⇒ F ÷ 9 elementwise; logDet shift = −2p·ln c = −4·ln3
    // (frozen probe actuals: elemRatio 0.11111111111111112, Δ = −4.394449154672438).
    const vScale = mustOk(
      fisherInformation({
        modelId: M1, initialState: IC_M1, params, times,
        sigma: { A: 0.03, B: 0.06 }, observedSpecies: obs,
      }),
    );
    const ninth = base.matrix.map((row) => row.map((x) => x / 9));
    expectMatrixClose(vScale.matrix, ninth);
    expect(Math.abs(vScale.logDeterminant - base.logDeterminant + 4 * Math.log(3))).toBeLessThanOrEqual(T3_ABS);

    // Per-species weights are honored independently: swapped sigma must match
    // the hand accumulation with the same swapped sigma (frozen: relErr 0).
    const swapSigma = { A: 0.02, B: 0.01 };
    const vSwap = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_M1, params, times, sigma: swapSigma, observedSpecies: obs }),
    );
    const handSwap = handF(times, (tau) => m1Sens(tau, params.kf, params.kr, 1, 0), obs, swapSigma, [params.kf, params.kr]);
    expectMatrixClose(vSwap.matrix, handSwap);
    // Structural fact for M1 (row B = −row A): every accumulation term carries
    // the factor (w_A + w_B), so swapping σ_A ↔ σ_B leaves F EXACTLY invariant
    // (frozen probe actual: relErr 0). Per-species weighting is exercised by the
    // hand agreement above and by the σ×3 scaling law, not by the swap.
    expectMatrixClose(vSwap.matrix, base.matrix);

    // Omitted sigma: legacy unit weights, explicitly disclosed in warnings and
    // assumptions; the matrix must equal the hand unit-weight accumulation.
    const vUnit = mustOk(
      fisherInformation({ modelId: M1, initialState: IC_M1, params, times, observedSpecies: obs }),
    );
    const handUnit = handF(times, (tau) => m1Sens(tau, params.kf, params.kr, 1, 0), obs, { A: 1, B: 1 }, [params.kf, params.kr]);
    expectMatrixClose(vUnit.matrix, handUnit);
    expect(vUnit.warnings.some((w) => w.includes('未声明各物种测量 σ'))).toBe(true);
    expect(vUnit.assumptions.includes('单位权重')).toBe(true);
  });

  it('F7e (4.6) illegal inputs follow the existing contract (real error codes)', () => {
    const ok = { modelId: M1, initialState: IC_M1, params: { kf: 0.25, kr: 0.125 }, times: [0, 2, 5], sigma: { A: 0.01, B: 0.02 }, observedSpecies: ['A', 'B'] as SpeciesId[] };
    const cases: Array<[Partial<FisherInformationConfig>, string]> = [
      [{ modelId: 'no-such-model' }, 'MODEL_UNKNOWN'],
      [{ params: { kf: 0.25 } }, 'PARAM_COUNT_MISMATCH'],
      [{ params: { kf: 2e3, kr: 0.125 } }, 'PARAM_OUT_OF_BOUNDS'],
      [{ times: [0, 2, 2, 5] }, 'FIT_CONFIG_INVALID'],
      [{ times: [0, 5, 2] }, 'FIT_CONFIG_INVALID'],
      [{ times: [] }, 'FIT_CONFIG_INVALID'],
      [{ initialState: { t0: 10, values: { A: 1, B: 0 } }, times: [0, 2, 5] }, 'DATA_TIME_BEFORE_T0'],
      [{ sigma: { A: 0, B: 0.02 } }, 'FIT_WEIGHTS_INVALID'],
      [{ sigma: { A: -1, B: 0.02 } }, 'FIT_WEIGHTS_INVALID'],
      [{ sigma: { A: Number.NaN, B: 0.02 } }, 'FIT_WEIGHTS_INVALID'],
    ];
    for (const [patch, code] of cases) {
      const r = fisherInformation({ ...ok, ...patch });
      expect(r.ok, `expected ${code}`).toBe(false);
      if (!r.ok) expect(r.error.code).toBe(code);
    }
  });
});

// ---------------------------------------------------------------------------
// §5 D-optimal regression against independent exhaustive references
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

interface ExhaustiveSummary {
  total: number;
  feasible: number;
  best: number;
  bestTimes: number[] | null;
}

/** Independent reference: enumerate every grid combination, score each with a
 * direct fisherInformation call (P4 M12-E convention). NEVER scored through
 * optimizeSampling output. */
function exhaustiveSearch(base: Omit<FisherInformationConfig, 'times'>, grid: number[], m: number): ExhaustiveSummary {
  let best = -Infinity;
  let bestTimes: number[] | null = null;
  let feasible = 0;
  let total = 0;
  for (const combo of combinations(grid.length, m)) {
    total++;
    const times = combo.map((i) => grid[i]);
    const r = fisherInformation({ ...base, times });
    if (!r.ok) continue;
    if (r.value.rank === r.value.nParameters) feasible++;
    if (r.value.logDeterminant > best) {
      best = r.value.logDeterminant;
      bestTimes = times;
    }
  }
  return { total, feasible, best, bestTimes };
}

function expectNeverExceeds(criterion: number, best: number): void {
  // T4 (P4 M12-E verbatim): the engine must not significantly exceed the
  // exhaustive best, and here must match it within the same tolerance.
  expect(criterion).toBeLessThanOrEqual(best + T4_REL * Math.max(1, Math.abs(best)));
  expect(Math.abs(criterion - best)).toBeLessThanOrEqual(T4_REL * Math.max(1, Math.abs(best)));
}

describe('P5-1 S5 §5 D-optimal: independent-reference regression on M1/M2', () => {
  it('D1 (5.1) single free parameter, known closed-form optimum on the grid', () => {
    // first-order-decay, obs A only: F(t) = (k·t·A0·e^(−k·t)/σ)² (chain g = k·dA/dk).
    // ln F is maximized where d/dt [ln t − k·t] = 1/t − k = 0 ⇒ t* = 1/k = 10 s,
    // which lies exactly on the candidate grid (step 1 over [0, 20]).
    // The claim is the optimum over the FINITE grid, not the continuous optimum.
    const k = 0.1;
    const sigmaA = 0.01;
    const lnF = (t: number): number => {
      if (t <= 0) return -Infinity;
      const g = (k * t * 1 * Math.exp(-k * t)) / sigmaA;
      return Math.log(g * g);
    };
    let handBestT = -1;
    let handBestVal = -Infinity;
    for (let i = 0; i <= 20; i++) {
      const val = lnF(i);
      if (val > handBestVal) {
        handBestVal = val;
        handBestT = i;
      }
    }
    expect(handBestT).toBe(10);

    const res = optimizeSampling({
      modelId: 'first-order-decay',
      initialState: { t0: 0, values: { A: 1, B: 0 } },
      params: { k },
      tRange: [0, 20],
      budget: 1,
      candidateCount: 21,
      observedSpecies: ['A'],
      sigma: { A: sigmaA },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.value;
    expect(v.times).toEqual([10]);
    // Frozen probe actual: criterion = 7.210340371976183 = ln(1e4) − 2 (T3).
    expect(Math.abs(v.criterion - handBestVal)).toBeLessThanOrEqual(T3_ABS);
    expect(Math.abs(v.criterion - (Math.log(1e4) - 2))).toBeLessThanOrEqual(T3_ABS);
    expect(v.fisher.rank).toBe(1);
    expect(v.fisher.identifiable).toBe(true);
    expect(v.fisher.logDeterminantValid).toBe(true);
    expect(v.fisher.logDeterminant).toBe(v.criterion);
    // Honest note: for budget 1 the uniform baseline start is the grid midpoint
    // floor(20/2) = 10, which COINCIDES with the optimum here — improvement 0 is
    // a midpoint coincidence, not evidence about the search (frozen probe actual).
    expect(v.baseline.times).toEqual([10]);
    expect(v.baseline.logDeterminant).toBe(v.criterion);
    expect(v.improvementOverBaseline).toBe(0);
    expect(v.diagnostics.termination).toBe('no-improvement');
  });

  it('D2 (5.2) M1 non-equilibrium: engine reproduces the exhaustive grid optimum exactly', () => {
    const fisherBase = {
      modelId: M1,
      initialState: IC_M1,
      params: { kf: 0.25, kr: 0.125 },
      sigma: { A: 0.01, B: 0.02 },
      observedSpecies: ['A', 'B'] as SpeciesId[],
    };
    const grid = [0, 4, 8, 12, 16, 20];
    const exh = exhaustiveSearch(fisherBase, grid, 3);
    // Frozen probe actuals: 20 combinations, ALL 20 full-rank and identifiable
    // (a t = 0 zero-sensitivity row still leaves two informative times),
    // best [4, 16, 20] @ 13.504940653496831. An earlier probe recorded
    // 'feasible 19' from a stricter predicate; an authoritative re-scan
    // (rank / identifiable / logDeterminantValid) gives 20 under all three.
    expect(exh.total).toBe(20);
    expect(exh.feasible).toBe(20);
    expect(exh.bestTimes).toEqual([4, 16, 20]);
    expectRel(exh.best, 13.504940653496831);

    const res = optimizeSampling({ ...fisherBase, tRange: [0, 20], budget: 3, candidateCount: 6 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.value;
    expect(v.times).toEqual(exh.bestTimes);
    expectNeverExceeds(v.criterion, exh.best);
    // Frozen: gap 0 ⇒ D-efficiency exp((c − best)/2) = 1 exactly.
    expect(Math.exp((v.criterion - exh.best) / 2)).toBe(1);
    expectRel(v.criterion, 13.504940653496831);
    expect(v.fisher.logDeterminant).toBe(v.criterion);
    expect(v.fisher.rank).toBe(2);

    // Frozen diagnostics (identical config re-run is deterministic).
    expect(v.diagnostics.iterations).toBe(1);
    expect(v.diagnostics.evaluations).toBe(53);
    expect(v.diagnostics.startsTried).toBe(2);
    expect(v.diagnostics.termination).toBe('no-improvement');
    expect(v.diagnostics.candidateCount).toBe(6);
    expect(v.diagnostics.budget).toBe(3);
    expect(v.diagnostics.parameterIds).toEqual(['kf', 'kr']);
    expect(v.diagnostics.observedSpecies).toEqual(['A', 'B']);
    // Uniform baseline and improvement (frozen probe actuals).
    expect(v.baseline.times).toEqual([0, 12, 20]);
    expect(v.baseline.logDeterminantValid).toBe(true);
    expectRel(v.baseline.logDeterminant, 8.883593036774538);
    expectRel(v.improvementOverBaseline ?? Number.NaN, 4.621347616722293);
    expect(Math.abs((v.improvementOverBaseline ?? Number.NaN) - (v.criterion - v.baseline.logDeterminant))).toBeLessThanOrEqual(T3_ABS);
  });

  it('D3 (5.2) M2 ordinary parameters: engine reproduces the exhaustive grid optimum exactly', () => {
    const fisherBase = {
      modelId: M2,
      initialState: IC_M2,
      params: { k1: 0.2, k2: 0.05 },
      sigma: { A: 0.01, B: 0.01, C: 0.01 },
      observedSpecies: ['A', 'B', 'C'] as SpeciesId[],
    };
    const grid = [0, 4, 8, 12, 16, 20];
    const exh = exhaustiveSearch(fisherBase, grid, 3);
    // Frozen probe actuals: all 20 combinations full-rank (see D2 note about
    // the corrected 'feasible' count), best [4, 8, 12] @ 15.132090088220787.
    expect(exh.total).toBe(20);
    expect(exh.feasible).toBe(20);
    expect(exh.bestTimes).toEqual([4, 8, 12]);
    expectRel(exh.best, 15.132090088220787);

    const res = optimizeSampling({ ...fisherBase, tRange: [0, 20], budget: 3, candidateCount: 6 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.value;
    expect(v.times).toEqual(exh.bestTimes);
    expectNeverExceeds(v.criterion, exh.best);
    expect(Math.exp((v.criterion - exh.best) / 2)).toBe(1);
    expect(v.fisher.logDeterminant).toBe(v.criterion);
    expect(v.fisher.rank).toBe(2);
    // Frozen probe actual: κ = 5.753550702013316.
    expectRel(v.fisher.conditionNumber, 5.753550702013316);
    expect(v.fisher.identifiable).toBe(true);
  });

  it('D4 (5.3) rank-deficient honesty: −Infinity criterion, no regularization, no fake efficiency', () => {
    // D4a: M1 at exact equilibrium — EVERY design is rank 1 (structural).
    const eqBase = {
      modelId: M1,
      initialState: IC_EQ,
      params: { kf: 0.25, kr: 0.125 },
      sigma: { A: 0.01, B: 0.02 },
      observedSpecies: ['A', 'B'] as SpeciesId[],
    };
    const gridA = Array.from({ length: 8 }, (_, i) => (i * 20) / 7);
    const exhA = exhaustiveSearch(eqBase, gridA, 4);
    // No combination achieves full rank ⇒ the honest best is −Infinity.
    expect(exhA.feasible).toBe(0);
    expect(exhA.best).toBe(-Infinity);

    const resA = optimizeSampling({ ...eqBase, tRange: [0, 20], budget: 4, candidateCount: 8 });
    expect(resA.ok).toBe(true);
    if (!resA.ok) return;
    const a = resA.value;
    // Frozen probe actual times (tail of the candidate grid).
    expect(a.times).toEqual([11.428571428571427, 14.285714285714286, 17.142857142857142, 20]);
    expect(a.criterion).toBe(-Infinity);
    expect(a.fisher.logDeterminant).toBe(-Infinity);
    expect(a.fisher.logDeterminantValid).toBe(false);
    expect(a.fisher.rank).toBe(1);
    expect(a.fisher.conditionNumber).toBe(Infinity);
    expect(a.fisher.identifiable).toBe(false);
    expect(a.baseline.logDeterminant).toBe(-Infinity);
    expect(a.baseline.logDeterminantValid).toBe(false);
    expect(a.improvementOverBaseline).toBeNull();
    // Frozen: 3 warnings, including the rank-deficiency and the all-starts disclosure.
    expect(a.warnings.length).toBe(3);
    expect(a.warnings.some((w) => w.includes('秩亏'))).toBe(true);
    expect(a.warnings.some((w) => w.includes('所有初始方案'))).toBe(true);
    expect(a.diagnostics.termination).toBe('no-improvement');

    // D4b: M2 observing A only — physical columns identical ⇒ rank 1 always.
    const aOnlyBase = {
      modelId: M2,
      initialState: IC_M2,
      params: { k1: 0.2, k2: 0.05 },
      sigma: { A: 0.01 },
      observedSpecies: ['A'] as SpeciesId[],
    };
    const exhB = exhaustiveSearch(aOnlyBase, [0, 4, 8, 12, 16, 20], 3);
    expect(exhB.feasible).toBe(0);
    expect(exhB.best).toBe(-Infinity);

    const resB = optimizeSampling({ ...aOnlyBase, tRange: [0, 20], budget: 3, candidateCount: 6 });
    expect(resB.ok).toBe(true);
    if (!resB.ok) return;
    const b = resB.value;
    // Frozen probe actual.
    expect(b.times).toEqual([4, 8, 12]);
    expect(b.criterion).toBe(-Infinity);
    expect(b.fisher.rank).toBe(1);
    expect(b.fisher.conditionNumber).toBe(Infinity);
    expect(b.fisher.logDeterminantValid).toBe(false);
    expect(b.improvementOverBaseline).toBeNull();
  });

  it('D5 (5.4) Seed-202 suspect fit as nominal parameters: conditional demonstration, honest mis-specification loss', () => {
    // Real fit of the frozen gates fixture: near-equilibrium IC {A: 0.13, B: 0.245},
    // truth kf = 0.25 / kr = 0.125, additive Gaussian noise σ = 0.005, seed 202,
    // identical RNG draw order to p5IdentifiabilityGates.test.ts (per point: A then B).
    const ic: InitialState = { t0: 0, values: { A: 0.13, B: 0.245 } };
    const rng = mulberry32(202);
    const elapsed = [0, 1, 2, 5, 10, 20];
    const points: DataPoint[] = elapsed.map((el) => {
      const c = m1Closed(el, 0.25, 0.125, 0.13, 0.245);
      return {
        t: el,
        concentrations: { A: c.A + gaussian(rng) * 0.005, B: c.B + gaussian(rng) * 0.005 },
      };
    });
    const dataset: ExperimentDataset = {
      id: 'p5-s5-d5-seed202',
      name: 'P5 S5 D5 seed 202',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B'],
      points,
      units: { time: 's', concentration: 'mol/L' },
      meta: { generator: 'independent-closed-form', noise: 'additive-gaussian' },
    };
    const fitRes = fitModel(dataset, {
      modelId: M1,
      initialState: ic,
      optimizer: { initialParams: { kf: 0.25, kr: 0.125 }, multiStart: 1, seed: 42 },
    });
    expect(fitRes.ok).toBe(true);
    if (!fitRes.ok) return;
    const fit: FitResult = fitRes.value;
    // Frozen gates actuals: converged suspect fit, weakly informed but locally full rank.
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('suspect');
    expectRel(fit.params.kf, 0.05055542279907373);
    expectRel(fit.params.kr, 0.02644594047199808);
    expect(fit.uncertainty.identifiable).toBe(true);
    expectRel(fit.uncertainty.conditionNumber, 806576.2886544907, 1e-9);

    // Design CONDITIONAL on the (suspect) nominal parameters. This demonstrates
    // the workflow; it is NOT a claim that the design is optimal at the truth.
    const nominalBase = {
      modelId: M1,
      initialState: ic,
      params: { kf: fit.params.kf, kr: fit.params.kr },
      sigma: { A: 0.005, B: 0.005 },
      observedSpecies: ['A', 'B'] as SpeciesId[],
    };
    const grid = Array.from({ length: 11 }, (_, i) => i * 2);
    const exhNom = exhaustiveSearch(nominalBase, grid, 3);
    // Frozen probe actuals: 165/165 combinations locally full-rank (near- but
    // off-equilibrium IC), best [6, 8, 20] @ 0.44763754016689283.
    expect(exhNom.total).toBe(165);
    expect(exhNom.feasible).toBe(165);
    expect(exhNom.bestTimes).toEqual([6, 8, 20]);
    expectRel(exhNom.best, 0.44763754016689283);

    const res = optimizeSampling({ ...nominalBase, tRange: [0, 20], budget: 3, candidateCount: 11 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v = res.value;
    expect(v.times).toEqual(exhNom.bestTimes);
    expectNeverExceeds(v.criterion, exhNom.best);
    expect(Math.exp((v.criterion - exhNom.best) / 2)).toBe(1);
    expect(v.fisher.rank).toBe(2);
    expect(v.fisher.logDeterminantValid).toBe(true);
    // Frozen probe actual: κ = 783756.6886924704 (< 1e8 ⇒ identifiable true,
    // but the fit-level relative-SE caution still marks the input suspect).
    expectRel(v.fisher.conditionNumber, 783756.6886924704, 1e-9);
    expect(v.diagnostics.termination).toBe('no-improvement');

    // Truth-conditional evaluation of the SAME design (honest limitation demo):
    const truthBase = { ...nominalBase, params: { kf: 0.25, kr: 0.125 } };
    const vTruthEngine = mustOk(fisherInformation({ ...truthBase, times: v.times }));
    const exhTruth = exhaustiveSearch(truthBase, grid, 3);
    // Frozen probe actuals: truth best [2, 18, 20] @ 5.6111958168884755;
    // the nominal-optimal design [6, 8, 20] scores 4.535792240189151 at truth.
    expect(exhTruth.feasible).toBe(165);
    expect(exhTruth.bestTimes).toEqual([2, 18, 20]);
    expectRel(exhTruth.best, 5.6111958168884755);
    expectRel(vTruthEngine.logDeterminant, 4.535792240189151);
    expect(vTruthEngine.logDeterminant).toBeLessThanOrEqual(exhTruth.best + T4_REL * Math.max(1, Math.abs(exhTruth.best)));
    // D-efficiency at truth = exp((logDet_eng − logDet_best)/2) ≈ 0.5841:
    // a nominal-optimal design under a misspecified (suspect) fit loses ~42%
    // efficiency at the truth. Expected behavior, not an engine defect.
    const effTruth = Math.exp((vTruthEngine.logDeterminant - exhTruth.best) / 2);
    expect(effTruth).toBeLessThan(1);
    expect(Math.abs(effTruth - 0.5841)).toBeLessThanOrEqual(1e-4);
  });
});
