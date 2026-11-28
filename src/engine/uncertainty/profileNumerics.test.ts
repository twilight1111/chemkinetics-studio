import { describe, expect, it } from 'vitest';
import { generateSyntheticDataset } from '../data/synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { fitModel } from '../fitting';
import { fitMultiParameterLM } from '../fitting/levenbergMarquardt';
import { solveOde } from '../solver';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitResult, WeightConfig } from '../types/fitting';
import type { ProfileLikelihoodPoint } from '../types/uncertainty';
import { extractIntervals, profileLikelihood } from './profile';

const singleIc: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const multiIc: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const times = Array.from({ length: 21 }, (_, i) => i * 2);
const Z95 = 1.959963984540054;
const CUT95 = Z95 * Z95; // chi-square(1) 0.95 cutoff = z_{0.975}^2

function singleDataset(noiseSd = 0.003, seed = 71): ExperimentDataset {
  const result = generateSyntheticDataset(firstOrderDecay, singleIc, [0.08], {
    name: 'profile-num-single',
    tGrid: times,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function multiDataset(noiseSd = 0.002, seed = 91): ExperimentDataset {
  const result = generateSyntheticDataset(consecutiveFirstOrder, multiIc, [0.08, 0.025], {
    name: 'profile-num-multi',
    tGrid: times,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function fit(dataset: ExperimentDataset, weights?: WeightConfig): FitResult {
  const result = fitModel(dataset, {
    modelId: dataset.species.length === 2 ? 'first-order-decay' : 'consecutive-first-order',
    initialState: dataset.species.length === 2 ? singleIc : multiIc,
    weights,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function logGrid(bounds: [number, number], count: number): number[] {
  const lo = Math.log(bounds[0]);
  const hi = Math.log(bounds[1]);
  return Array.from({ length: count }, (_, i) => Math.exp(lo + (hi - lo) * i / (count - 1)));
}

function closeRel(actual: number, expected: number, rel = 1e-5): void {
  const scale = Math.max(Math.abs(expected), 1e-12);
  expect(Math.abs(actual - expected) / scale).toBeLessThan(rel);
}

// ---- Independent analytic reference for A -> B first-order decay ----
// A(t) = A0 e^{-k t}; B(t) = A0 (1 - e^{-k t}); A0 = 1, B0 = 0.
function firstOrderPredict(k: number, t: number): { A: number; B: number } {
  const e = Math.exp(-k * t);
  return { A: e, B: 1 - e };
}

function countSingleObservations(dataset: ExperimentDataset): number {
  let n = 0;
  for (const p of dataset.points) {
    if (p.concentrations.A !== undefined) n++;
    if (p.concentrations.B !== undefined) n++;
  }
  return n;
}

function olsSse(dataset: ExperimentDataset, k: number): number {
  let sse = 0;
  for (const p of dataset.points) {
    const pred = firstOrderPredict(k, p.t);
    const a = p.concentrations.A;
    const b = p.concentrations.B;
    if (a !== undefined) {
      const r = a - pred.A;
      sse += r * r;
    }
    if (b !== undefined) {
      const r = b - pred.B;
      sse += r * r;
    }
  }
  return sse;
}

// Weighted Q = sum w_i (obs - model)^2, using the ORIGINAL stored weights in
// residual order (dataset points, then species order A,B).
function weightedQ(dataset: ExperimentDataset, weightsUsed: number[], k: number): number {
  let idx = 0;
  let q = 0;
  for (const p of dataset.points) {
    const pred = firstOrderPredict(k, p.t);
    for (const sp of ['A', 'B'] as const) {
      const y = p.concentrations[sp];
      if (y === undefined) continue;
      const w = weightsUsed[idx++];
      const r = y - pred[sp];
      q += w * r * r;
    }
  }
  return q;
}

function makePoint(value: number, lr: number | null): ProfileLikelihoodPoint {
  return {
    value,
    objectiveValue: null,
    likelihoodRatio: lr,
    status: 'success',
    converged: true,
    iterations: 1,
    termination: 'converged',
    failureCode: null,
  };
}

function linearCross(xOut: number, yOut: number, xIn: number, yIn: number, cutoff: number): number {
  const fraction = (cutoff - yOut) / (yIn - yOut);
  return xOut + fraction * (xIn - xOut);
}

describe('profile likelihood numerical correctness (Batch B)', () => {
  it('B1: OLS likelihood ratio matches n·ln(SSE_profile/SSE_min) from the analytic solution', () => {
    const dataset = singleDataset(0.003, 71);
    const reference = fit(dataset);
    const estimate = reference.params.k;
    const nObs = countSingleObservations(dataset);
    expect(nObs).toBe(2 * times.length);

    const kTest = estimate * 1.3;
    const grid = [estimate * 0.5, estimate * 0.75, estimate, kTest, estimate * 1.6, estimate * 2.0];
    const result = profileLikelihood({ dataset, fit: reference, parameter: 'k', grid });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.method).toBe('ols');
    expect(result.value.nuisanceParameterCount).toBe(0);

    const sseMin = olsSse(dataset, estimate);
    closeRel(result.value.baselineObjectiveValue, sseMin, 1e-6);

    const point = result.value.points.find((p) => p.value === kTest);
    expect(point).toBeDefined();
    const sseTest = olsSse(dataset, kTest);
    closeRel(point!.objectiveValue as number, sseTest, 1e-6);
    const lrHand = nObs * Math.log(sseTest / sseMin);
    closeRel(point!.likelihoodRatio as number, lrHand, 1e-5);
  });

  it('B2: WLS reuses the exact stored per-observation weights and LR = Q_profile − Q_min', () => {
    const dataset = singleDataset(0.004, 113);
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.01 },
        B: { kind: 'absolute', sigma: 0.02 },
      },
    };
    const reference = fit(dataset, weights);
    expect(reference.weightMode).toBe('wls');
    const nObs = countSingleObservations(dataset);

    // Independent confirmation that stored weights are w = 1/sigma^2.
    expect(reference.weightsUsed).toHaveLength(nObs);
    reference.residuals.forEach((residual, i) => {
      const expected = residual.species === 'A' ? 1 / 0.01 ** 2 : 1 / 0.02 ** 2;
      expect(reference.weightsUsed[i]).toBeCloseTo(expected, 6);
    });

    const estimate = reference.params.k;
    const kTest = estimate * 1.25;
    const grid = [estimate * 0.6, estimate * 0.8, estimate, kTest, estimate * 1.5];
    const result = profileLikelihood({ dataset, fit: reference, parameter: 'k', grid });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.method).toBe('wls');

    const qMin = weightedQ(dataset, reference.weightsUsed, estimate);
    const qTest = weightedQ(dataset, reference.weightsUsed, kTest);
    const point = result.value.points.find((p) => p.value === kTest)!;
    closeRel(point.objectiveValue as number, qTest, 1e-6);
    closeRel(point.likelihoodRatio as number, qTest - qMin, 1e-5);
    closeRel(result.value.baselineObjectiveValue, qMin, 1e-6);
  });

  it('B3+B4: single and multi-parameter profiles are correct, and LR≈0 at an interior estimate', () => {
    const single = singleDataset();
    const singleFit = fit(single);
    const singleRes = profileLikelihood({
      dataset: single,
      fit: singleFit,
      parameter: 'k',
      grid: logGrid(singleFit.boundsUsed.k, 15),
    });
    expect(singleRes.ok).toBe(true);
    if (!singleRes.ok) return;
    expect(singleRes.value.nuisanceParameterCount).toBe(0);
    const singleAnchor = singleRes.value.points.find((p) => p.value === singleFit.params.k)!;
    expect(singleAnchor.status).toBe('success');
    expect(Math.abs(singleAnchor.likelihoodRatio as number)).toBeLessThan(1e-6);
    expect(singleRes.value.likelihoodRatio).toContain(0);

    const multi = multiDataset();
    const multiFit = fit(multi);
    const multiRes = profileLikelihood({
      dataset: multi,
      fit: multiFit,
      parameter: 'k1',
      grid: logGrid(multiFit.boundsUsed.k1, 15),
      refit: { maxIterations: 250, maxEvaluations: 1200 },
    });
    expect(multiRes.ok).toBe(true);
    if (!multiRes.ok) return;
    expect(multiRes.value.nuisanceParameterCount).toBe(1);
    expect(multiRes.value.parameter).toBe('k1');
    const multiAnchor = multiRes.value.points.find((p) => p.value === multiFit.params.k1)!;
    expect(multiAnchor.status).toBe('success');
    expect(Math.abs(multiAnchor.likelihoodRatio as number)).toBeLessThan(1e-3);
    closeRel(multiAnchor.objectiveValue as number, multiRes.value.baselineObjectiveValue, 1e-4);
  });

  it('B5: sparse-grid threshold refinement recovers the analytic crossing to high accuracy', () => {
    const dataset = singleDataset(0.003, 71);
    const reference = fit(dataset);
    const estimate = reference.params.k;
    const nObs = countSingleObservations(dataset);
    const sseMin = olsSse(dataset, estimate);
    const lrOf = (k: number): number => nObs * Math.log(olsSse(dataset, k) / sseMin);

    const solveCrossing = (lo: number, hi: number): number => {
      // Independent linear bisection on g(k) = lr(k) - CUT95; g(lo) and g(hi) bracket 0.
      let a = lo;
      let b = hi;
      const g = (k: number): number => lrOf(k) - CUT95;
      const sign = Math.sign(g(a));
      for (let i = 0; i < 200; i++) {
        const m = (a + b) / 2;
        if (Math.sign(g(m)) === sign) a = m;
        else b = m;
      }
      return (a + b) / 2;
    };
    // ln LR is monotone away from the estimate; bracket generously.
    const trueLo = solveCrossing(estimate * 0.5, estimate);
    const trueHi = solveCrossing(estimate, estimate * 2.0);
    expect(lrOf(trueLo)).toBeCloseTo(CUT95, 6);
    expect(lrOf(trueHi)).toBeCloseTo(CUT95, 6);

    const coarse = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 9),
    });
    expect(coarse.ok).toBe(true);
    if (!coarse.ok) return;
    expect(coarse.value.intervalStatus).toBe('closed');
    expect(coarse.value.interval).not.toBeNull();
    const [coarseLo, coarseHi] = coarse.value.interval as [number, number];
    closeRel(coarseLo, trueLo, 1e-3);
    closeRel(coarseHi, trueHi, 1e-3);

    const fine = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 201),
    });
    expect(fine.ok).toBe(true);
    if (!fine.ok) return;
    const [fineLo, fineHi] = fine.value.interval as [number, number];
    closeRel(fineLo, trueLo, 1e-4);
    closeRel(fineHi, trueHi, 1e-4);
    // Refinement makes the sparse grid nearly as accurate as the dense grid.
    closeRel(coarseLo, fineLo, 1e-2);
    closeRel(coarseHi, fineHi, 1e-2);
  });

  it('B6: interval segmentation reports closed / bound-limited / unbracketed correctly', () => {
    // Fully closed: both crossings strictly inside bounds.
    const closed = extractIntervals(
      [0.02, 0.05, 0.1, 0.2],
      [makePoint(0.02, 6), makePoint(0.05, 1), makePoint(0.1, 1), makePoint(0.2, 6)],
      CUT95,
      0.01,
      1.0,
      false,
    );
    expect(closed.status).toBe('closed');
    expect(closed.intervals).toHaveLength(1);
    const expClosedLo = linearCross(0.02, 6, 0.05, 1, CUT95);
    const expClosedHi = linearCross(0.1, 1, 0.2, 6, CUT95);
    expect(closed.intervals[0][0]).toBeCloseTo(expClosedLo, 12);
    expect(closed.intervals[0][1]).toBeCloseTo(expClosedHi, 12);
    expect(closed.boundaryLimited).toEqual({ lower: false, upper: false });

    // Upper-bound limited: run reaches the upper bound.
    const upperLimited = extractIntervals(
      [0.008, 0.02, 0.05, 0.1],
      [makePoint(0.008, 5), makePoint(0.02, 1), makePoint(0.05, 1), makePoint(0.1, 1)],
      CUT95,
      0.005,
      0.1,
      false,
    );
    expect(upperLimited.status).toBe('bound-limited');
    expect(upperLimited.boundaryLimited).toEqual({ lower: false, upper: true });
    expect(upperLimited.intervals[0][1]).toBe(0.1);
    expect(upperLimited.intervals[0][0]).toBeCloseTo(linearCross(0.008, 5, 0.02, 1, CUT95), 12);

    // Lower-bound limited: run starts at the lower bound.
    const lowerLimited = extractIntervals(
      [0.01, 0.02, 0.05, 0.3],
      [makePoint(0.01, 1), makePoint(0.02, 1), makePoint(0.05, 1), makePoint(0.3, 5)],
      CUT95,
      0.01,
      1.0,
      false,
    );
    expect(lowerLimited.status).toBe('bound-limited');
    expect(lowerLimited.boundaryLimited).toEqual({ lower: true, upper: false });
    expect(lowerLimited.intervals[0][0]).toBe(0.01);
    expect(lowerLimited.intervals[0][1]).toBeCloseTo(linearCross(0.05, 1, 0.3, 5, CUT95), 12);

    // Unbracketed: a below-cutoff run that starts at an interior grid point
    // (neighbour outside is also below cutoff) cannot produce a lower crossing.
    const unbracketed = extractIntervals(
      [0.05, 0.1, 0.2],
      [makePoint(0.05, 0.5), makePoint(0.1, 1), makePoint(0.2, 4)],
      CUT95,
      0.01,
      1.0,
      false,
    );
    expect(unbracketed.status).toBe('unbracketed');
    expect(unbracketed.intervals).toHaveLength(0);

    // Unavailable: every point failed (null LR).
    const unavailable = extractIntervals(
      [0.05, 0.1, 0.2],
      [makePoint(0.05, null), makePoint(0.1, null), makePoint(0.2, null)],
      CUT95,
      0.01,
      1.0,
      false,
    );
    expect(unavailable.status).toBe('unavailable');
    expect(unavailable.intervals).toHaveLength(0);
  });

  it('B7: multiple disconnected intervals are reported as disconnected', () => {
    const grid = [0.01, 0.02, 0.05, 0.1, 0.2, 0.4, 1.0];
    const points = [
      makePoint(0.01, 5),
      makePoint(0.02, 1),
      makePoint(0.05, 1),
      makePoint(0.1, 5),
      makePoint(0.2, 1),
      makePoint(0.4, 1),
      makePoint(1.0, 1),
    ];
    const result = extractIntervals(grid, points, CUT95, 0.001, 1.0, false);
    expect(result.status).toBe('disconnected');
    expect(result.intervals).toHaveLength(2);
    // First interval: crossings between (0.01,0.02) and (0.05,0.1).
    expect(result.intervals[0][0]).toBeCloseTo(linearCross(0.01, 5, 0.02, 1, CUT95), 12);
    expect(result.intervals[0][1]).toBeCloseTo(linearCross(0.05, 1, 0.1, 5, CUT95), 12);
    // Second interval: crossing between (0.1,0.2), then the upper bound 1.0.
    expect(result.intervals[1][0]).toBeCloseTo(linearCross(0.1, 5, 0.2, 1, CUT95), 12);
    expect(result.intervals[1][1]).toBe(1.0);
    expect(result.boundaryLimited.upper).toBe(true);

    // Log-scale crossing uses a geometric interpolation reference.
    const logResult = extractIntervals(
      [0.01, 0.02, 0.05, 0.2],
      [makePoint(0.01, 6), makePoint(0.02, 1), makePoint(0.05, 1), makePoint(0.2, 6)],
      CUT95,
      0.001,
      1.0,
      true,
    );
    expect(logResult.status).toBe('closed');
    const tOutLo = Math.log(0.01);
    const tInLo = Math.log(0.02);
    const fracLo = (CUT95 - 6) / (1 - 6);
    const expLogLo = Math.exp(tOutLo + fracLo * (tInLo - tOutLo));
    expect(logResult.intervals[0][0]).toBeCloseTo(expLogLo, 12);
  });

  it('B8: some profile points fail while the estimate anchor still succeeds', () => {
    const dataset = multiDataset();
    const reference = fit(dataset);
    const result = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k1',
      grid: logGrid(reference.boundsUsed.k1, 9),
      // Insufficient nuisance-refit budget: the warm-started optimum still
      // converges at/near the estimate, but far grid values do not.
      refit: { maxIterations: 1, maxEvaluations: 40 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const failed = result.value.points.filter((p) => p.status === 'failed');
    const succeeded = result.value.points.filter((p) => p.status === 'success');
    expect(failed.length).toBeGreaterThan(0);
    expect(succeeded.length).toBeGreaterThan(0);
    for (const p of failed) expect(p.likelihoodRatio).toBeNull();
    expect(result.value.warnings.some((w) => w.includes('未能收敛'))).toBe(true);
  });

  it('B9: all profile points failing returns FIT_NOT_CONVERGED', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);
    // Controlled failure injection: a recorded solver budget too small to
    // integrate any grid point (provenance residuals/weights are untouched).
    const starved: FitResult = {
      ...reference,
      solverUsed: { method: 'dopri5', rtol: 1e-10, atol: 1e-12, maxSteps: 1 },
    };
    const result = profileLikelihood({
      dataset,
      fit: starved,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 9),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('FIT_NOT_CONVERGED');
  });

  it('B10: zero-residual / non-finite objective / non-converged / invalid-quality are rejected', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);

    // Zero-residual OLS: unknown variance not estimable from an exact fit.
    const k0 = reference.params.k;
    const solver = { method: 'dopri5' as const, rtol: 1e-12, atol: 1e-14, maxSteps: 100000 };
    const solved = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [k0] },
      { method: 'dopri5', tEval: times, rtol: solver.rtol, atol: solver.atol, maxSteps: solver.maxSteps },
    );
    expect(solved.ok).toBe(true);
    if (!solved.ok) return;
    const zeroPoints = solved.value.t.map((t, i) => ({
      t,
      concentrations: { A: solved.value.y[i][0], B: solved.value.y[i][1] },
    }));
    const zeroDataset: ExperimentDataset = {
      id: 'zero-residual',
      name: 'zero-residual',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B'],
      units: { time: 's', concentration: 'mol/L' },
      points: zeroPoints,
    };
    const residuals = zeroPoints.flatMap((p) =>
      (['A', 'B'] as const).map((sp) => ({
        t: p.t,
        species: sp,
        observed: p.concentrations[sp],
        predicted: p.concentrations[sp],
        residual: 0,
      })),
    );
    const zeroFit: FitResult = {
      ...reference,
      params: { k: k0 },
      residuals,
      weightsUsed: residuals.map(() => 1),
      objectiveValue: 0,
      observations: { used: residuals.length, excludedMissing: 0 },
      weightMode: 'ols',
      converged: true,
      quality: { status: 'ok', trustworthy: true, reasons: [] },
      solverUsed: solver,
    };
    const zeroRes = profileLikelihood({
      dataset: zeroDataset,
      fit: zeroFit,
      parameter: 'k',
      grid: [k0 * 0.9, k0, k0 * 1.1],
    });
    expect(zeroRes.ok).toBe(false);
    if (!zeroRes.ok) expect(zeroRes.error.code).toBe('FIT_NOT_IDENTIFIABLE');

    // Non-finite reference objective is rejected at the entry gate.
    const nonFinite = profileLikelihood({
      dataset,
      fit: { ...reference, objectiveValue: Number.POSITIVE_INFINITY },
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 9),
    });
    expect(nonFinite.ok).toBe(false);
    if (!nonFinite.ok) expect(nonFinite.error.code).toBe('FIT_CONFIG_INVALID');

    // Non-converged reference fit is rejected.
    const notConverged = profileLikelihood({
      dataset,
      fit: { ...reference, converged: false },
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 9),
    });
    expect(notConverged.ok).toBe(false);
    if (!notConverged.ok) expect(notConverged.error.code).toBe('FIT_NOT_CONVERGED');

    // Invalid scientific quality is rejected even if the optimizer converged.
    const invalidQuality = profileLikelihood({
      dataset,
      fit: { ...reference, quality: { ...reference.quality, status: 'invalid', trustworthy: false } },
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 9),
    });
    expect(invalidQuality.ok).toBe(false);
    if (!invalidQuality.ok) expect(invalidQuality.error.code).toBe('FIT_CONFIG_INVALID');
  });

  it('B11: changed observations, tampered weights, or tampered residual order reject the fit', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);
    const grid = logGrid(reference.boundsUsed.k, 11);

    const changedConcentration: ExperimentDataset = {
      ...dataset,
      points: dataset.points.map((p, i) =>
        i === 3
          ? { ...p, concentrations: { ...p.concentrations, A: (p.concentrations.A ?? 0) + 0.01 } }
          : p,
      ),
    };
    const concRes = profileLikelihood({ dataset: changedConcentration, fit: reference, parameter: 'k', grid });
    expect(concRes.ok).toBe(false);
    if (!concRes.ok) expect(concRes.error.code).toBe('PROFILE_INPUT_MISMATCH');

    // Tampered residual ordering/observed values break provenance.
    const tamperedResiduals = reference.residuals.map((r, i) =>
      i === 5 ? { ...r, observed: r.observed + 0.01 } : r,
    );
    const residualRes = profileLikelihood({
      dataset,
      fit: { ...reference, residuals: tamperedResiduals },
      parameter: 'k',
      grid,
    });
    expect(residualRes.ok).toBe(false);
    if (!residualRes.ok) expect(residualRes.error.code).toBe('PROFILE_INPUT_MISMATCH');

    // WLS: a tampered stored weight breaks provenance.
    const wlsDataset = singleDataset(0.004, 113);
    const wlsFit = fit(wlsDataset, {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.01 },
        B: { kind: 'absolute', sigma: 0.02 },
      },
    });
    const tamperedWeights = wlsFit.weightsUsed.map((w, i) => (i === 4 ? w * 2 : w));
    const weightRes = profileLikelihood({
      dataset: wlsDataset,
      fit: { ...wlsFit, weightsUsed: tamperedWeights },
      parameter: 'k',
      grid: logGrid(wlsFit.boundsUsed.k, 11),
    });
    expect(weightRes.ok).toBe(false);
    if (!weightRes.ok) expect(weightRes.error.code).toBe('PROFILE_INPUT_MISMATCH');
  });

  it('B12: ordinary LM identifiability gates are unaffected by the profile-only bypass', () => {
    // A flat (all-zero) dataset is scientifically unidentifiable.
    const flat: ExperimentDataset = {
      id: 'flat-profile-gate-num',
      name: 'flat-profile-gate-num',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B', 'C'],
      units: { time: 's', concentration: 'mol/L' },
      points: Array.from({ length: 8 }, (_, i) => ({
        t: i * 2,
        concentrations: { A: 0, B: 0, C: 0 },
      })),
    };
    const config = {
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 0, B: 0, C: 0 } },
      optimizer: { method: 'lm' as const, multiStart: 1 },
    };
    const ordinary = fitMultiParameterLM(flat, config);
    expect(ordinary.ok).toBe(false);
    if (!ordinary.ok) expect(ordinary.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    // The bypass is private: passing it explicitly lets the flat fit through.
    const bypassed = fitMultiParameterLM(flat, config, { allowProfileFlatness: true });
    expect(bypassed.ok).toBe(true);

    // A normal identifiable multi-parameter fit is unaffected by the bypass.
    const multi = multiDataset();
    const normalFit = fit(multi);
    expect(normalFit.converged).toBe(true);
    expect(normalFit.quality.status).not.toBe('invalid');
  });
});
