/**
 * P5-1 S4 parameter-recovery regression: real fitModel through the registered
 * model ids 'reversible-first-order' (M1) and 'parallel-first-order' (M2).
 * No direct LM calls, no mocked FitResult.
 *
 * Data are generated IN-TEST from independent closed-form references
 * (ordinary well-conditioned parameters only — never the extreme-precision
 * S1 regime), NOT from the models' own analytical solutions. Noise uses the
 * engine's seeded mulberry32 + gaussian RNG (additive, absolute sd, no
 * clamping: negative realizations at zero-level species are legal measurement
 * noise at the function layer and are disclosed in dataset meta).
 *
 * Pre-registered tolerances (fixed BEFORE the first run; never loosened):
 * - Noiseless: per-free-parameter relative error <= 1e-3; sse < 1e-8;
 *   max |residual| <= 1e-3. Rationale: LM relChange tolerance 1e-12 and
 *   DOPRI5 rtol 1e-10 put the expected recovery error near 1e-7..1e-5;
 *   1e-3 (0.1%) is a conservative scientific gate — far looser than S1's
 *   1e-13 reference-identity tolerance, far tighter than the noisy gate.
 * - Noisy (sd 0.005 mol/L, seeds 101/202/303/404/505): per-seed
 *   per-parameter relative error <= 0.15 (~>= 4 expected standard errors
 *   for 22/33 observations against a ~1 mol/L signal span). This is a
 *   recovery regression, NOT a confidence-interval coverage study.
 *
 * Time semantics: dataset times are ABSOLUTE (ic.t0 + elapsed); the closed
 * forms use elapsed time. Missing observations are represented by OMITTING
 * the species key (never zero-filled), with dataset.species declaring all
 * model species so observations.excludedMissing is exactly countable.
 */
import { describe, expect, it } from 'vitest';
import { fitModel } from './index';
import { getModel } from '../models/registry';
import { gaussian, mulberry32 } from '../random/mulberry32';
import type { DataPoint, ExperimentDataset, InitialState, SpeciesId } from '../types/data';
import type { EngineResult } from '../types/errors';
import type { FitResult } from '../types/fitting';

const M1 = 'reversible-first-order';
const M2 = 'parallel-first-order';

/** Independent M1 reference: A_eq = kr/(kf+kr)·T; A = A_eq+(A0−A_eq)e^{−λt}; B = T−A. */
function m1At(
  el: number,
  kf: number,
  kr: number,
  a0: number,
  b0: number,
): Record<SpeciesId, number> {
  const total = a0 + b0;
  const lambda = kf + kr;
  const aEq = (kr / lambda) * total;
  const a = aEq + (a0 - aEq) * Math.exp(-lambda * el);
  return { A: a, B: total - a };
}

/** Independent M2 reference: A = A0e^{−λt}; B/C = B0/C0 + A0·k_i/λ·(1−e^{−λt}). */
function m2At(
  el: number,
  k1: number,
  k2: number,
  a0: number,
  b0: number,
  c0: number,
): Record<SpeciesId, number> {
  const lambda = k1 + k2;
  const e = Math.exp(-lambda * el);
  const formed = a0 * (1 - e);
  return { A: a0 * e, B: b0 + (k1 / lambda) * formed, C: c0 + (k2 / lambda) * formed };
}

interface CaseSpec {
  id: string;
  modelId: string;
  ic: InitialState;
  /** Elapsed-time grid since t0 (seconds). */
  elapsed: number[];
  /** Species declared in dataset.species (all model species). */
  declared: SpeciesId[];
  /** Species actually present in every point; the rest are omitted (missing). */
  observed: SpeciesId[];
  clean: (el: number) => Record<SpeciesId, number>;
  noiseSd?: number;
  seed?: number;
}

function buildDataset(spec: CaseSpec): ExperimentDataset {
  const rng = spec.noiseSd !== undefined ? mulberry32(spec.seed ?? 0) : null;
  const points: DataPoint[] = spec.elapsed.map((el) => {
    const clean = spec.clean(el);
    const concentrations: DataPoint['concentrations'] = {};
    for (const sp of spec.observed) {
      concentrations[sp] = clean[sp] + (rng ? gaussian(rng) * (spec.noiseSd ?? 0) : 0);
    }
    return { t: spec.ic.t0 + el, concentrations };
  });
  return {
    id: `p5-s4-${spec.id}`,
    name: `P5 S4 ${spec.id}`,
    source: 'preset',
    synthetic: true,
    species: [...spec.declared],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: {
      generator: 'independent-closed-form',
      model: spec.modelId,
      t0: String(spec.ic.t0),
      elapsed: spec.elapsed.join(' '),
      observedSpecies: spec.observed.join(' '),
      noise: spec.noiseSd !== undefined ? 'additive-gaussian-absolute' : 'none',
      ...(spec.noiseSd !== undefined
        ? { noiseSd: String(spec.noiseSd), seed: String(spec.seed) }
        : {}),
    },
  };
}

function runFit(
  spec: CaseSpec,
  initial: Record<string, number>,
  fixedParams?: string[],
): { dataset: ExperimentDataset; res: EngineResult<FitResult> } {
  const dataset = buildDataset(spec);
  const res = fitModel(dataset, {
    modelId: spec.modelId,
    initialState: spec.ic,
    optimizer: {
      initialParams: initial,
      multiStart: 1,
      seed: 42,
      ...(fixedParams ? { fixedParams } : {}),
    },
  });
  return { dataset, res };
}

/** Shared pre-registered noiseless assertions; returns the fit for extra checks. */
function expectNoiselessRecovery(
  dataset: ExperimentDataset,
  res: EngineResult<FitResult>,
  modelId: string,
  truths: Record<string, number>,
  freeIds: string[],
  used: number,
  excludedMissing: number,
): FitResult {
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  const fit = res.value;
  const modelRes = getModel(modelId);
  if (!modelRes.ok) throw new Error(modelRes.error.message);
  const model = modelRes.value;

  expect(fit.modelId).toBe(modelId);
  expect(fit.converged).toBe(true);
  expect(fit.optimization.termination).toBe('converged');
  expect(fit.quality.status).toBe('ok');
  expect(fit.quality.trustworthy).toBe(true);
  expect(fit.uncertainty.identifiable).toBe(true);
  expect(fit.uncertainty.nFree).toBe(freeIds.length);
  expect(fit.uncertainty.rank).toBe(freeIds.length);
  expect(Number.isFinite(fit.uncertainty.conditionNumber)).toBe(true);
  expect(fit.uncertainty.conditionNumber).toBeLessThan(1e8);
  expect(fit.uncertainty.residualVariance).not.toBeNull();

  // Parameter keys follow the model declaration order; every value finite.
  expect(Object.keys(fit.params)).toEqual(model.parameters.map((p) => p.id));
  for (const id of freeIds) {
    expect(Number.isFinite(fit.params[id])).toBe(true);
    const rel = Math.abs(fit.params[id] - truths[id]) / truths[id];
    expect(rel).toBeLessThanOrEqual(1e-3);
  }

  expect(fit.observations.used).toBe(used);
  expect(fit.observations.excludedMissing).toBe(excludedMissing);
  expect(fit.residuals.length).toBe(used);
  expect(used - freeIds.length).toBeGreaterThan(0);

  expect(Number.isFinite(fit.metrics.sse)).toBe(true);
  expect(fit.metrics.sse).toBeLessThan(1e-8);
  expect(Number.isFinite(fit.objectiveValue)).toBe(true);
  expect(fit.objectiveValue).toBeGreaterThanOrEqual(0);
  expect(fit.objectiveValue).toBeLessThan(1e-8);

  let maxAbs = 0;
  for (const r of fit.residuals) {
    expect(Number.isFinite(r.residual)).toBe(true);
    expect(Math.abs(r.residual - (r.observed - r.predicted))).toBeLessThan(1e-12);
    maxAbs = Math.max(maxAbs, Math.abs(r.residual));
  }
  expect(maxAbs).toBeLessThanOrEqual(1e-3);

  // fittedCurve is a dense 201-point display grid from t0 to the last
  // observation time (NOT the observation times): ascending, finite, one
  // column per model species. Prediction/observation consistency is asserted
  // above via residuals against the independent clean reference.
  const ct = fit.fittedCurve.t;
  expect(ct.length).toBe(201);
  expect(ct[0]).toBe(fit.initialState.t0);
  expect(ct[ct.length - 1]).toBeCloseTo(dataset.points[dataset.points.length - 1].t, 10);
  for (let i = 1; i < ct.length; i++) expect(ct[i]).toBeGreaterThan(ct[i - 1]);
  expect(fit.fittedCurve.y.length).toBe(201);
  for (const row of fit.fittedCurve.y) {
    expect(row.length).toBe(model.species.length);
    for (const v of row) expect(Number.isFinite(v)).toBe(true);
  }
  return fit;
}

// ---------------------------------------------------------------------------
// Noiseless recovery cases R1–R6 (truths / ICs / grids / guesses pre-registered)
// ---------------------------------------------------------------------------

const R1: CaseSpec = {
  id: 'r1-m1-ab',
  modelId: M1,
  ic: { t0: 0, values: { A: 1, B: 0 } },
  elapsed: [0, 0.5, 1, 2, 4, 6, 10, 16, 24, 32, 40],
  declared: ['A', 'B'],
  observed: ['A', 'B'],
  clean: (el) => m1At(el, 0.2, 0.05, 1, 0),
};

const R2: CaseSpec = {
  id: 'r2-m1-nonzero-ic-t0-10',
  modelId: M1,
  ic: { t0: 10, values: { A: 0.6, B: 0.2 } },
  elapsed: [0, 1, 2, 3, 5, 8, 12, 16, 20, 25],
  declared: ['A', 'B'],
  observed: ['A', 'B'],
  clean: (el) => m1At(el, 0.24, 0.08, 0.6, 0.2),
};

const R3: CaseSpec = {
  id: 'r3-m1-a-only-missing-b',
  modelId: M1,
  ic: { t0: 0, values: { A: 0.9, B: 0 } },
  elapsed: [0, 0.5, 1, 2, 3, 5, 8, 12, 18, 25, 35],
  declared: ['A', 'B'],
  observed: ['A'],
  clean: (el) => m1At(el, 0.15, 0.05, 0.9, 0),
};

const R4: CaseSpec = {
  id: 'r4-m2-abc',
  modelId: M2,
  ic: { t0: 0, values: { A: 1, B: 0, C: 0 } },
  elapsed: [0, 1, 2, 4, 6, 10, 15, 20, 30, 40, 50],
  declared: ['A', 'B', 'C'],
  observed: ['A', 'B', 'C'],
  clean: (el) => m2At(el, 0.06, 0.02, 1, 0, 0),
};

const R5: CaseSpec = {
  id: 'r5-m2-bc-only-missing-a',
  modelId: M2,
  ic: { t0: 0, values: { A: 0.8, B: 0.1, C: 0.05 } },
  elapsed: [0, 0.5, 1, 2, 3, 5, 8, 12, 16, 20],
  declared: ['A', 'B', 'C'],
  observed: ['B', 'C'],
  clean: (el) => m2At(el, 0.1, 0.3, 0.8, 0.1, 0.05),
};

const R6: CaseSpec = {
  id: 'r6-m2-a-only-fixed-k2',
  modelId: M2,
  ic: { t0: 0, values: { A: 1.2, B: 0, C: 0 } },
  elapsed: [0, 1, 2, 4, 6, 8, 12, 16, 24, 32],
  declared: ['A', 'B', 'C'],
  observed: ['A'],
  clean: (el) => m2At(el, 0.07, 0.03, 1.2, 0, 0),
};

describe('P5 S4 noiseless recovery: M1 reversible-first-order', () => {
  it('R1 recovers kf/kr from A+B, A-only non-equilibrium IC, transient + near-equilibrium times', () => {
    const { dataset, res } = runFit(R1, { kf: 0.05, kr: 0.2 });
    expectNoiselessRecovery(dataset, res, M1, { kf: 0.2, kr: 0.05 }, ['kf', 'kr'], 22, 0);
  });

  it('R2 recovers kf/kr with A0,B0 both nonzero and t0=10 (absolute-time semantics)', () => {
    // Guess (0.1, 0.1): non-truth, non-default. The earlier candidate
    // (0.05, 0.5) was recorded to fall into a fast-relaxation local minimum
    // (lambda ~ 38.8, SSE ~ 0.185) under single-start LM; the engine then
    // correctly flags rank 1 / invalid. That behavior is documented in the
    // S4 report; recovery cases use a guess in the well-posed basin.
    const { dataset, res } = runFit(R2, { kf: 0.1, kr: 0.1 });
    const fit = expectNoiselessRecovery(dataset, res, M1, { kf: 0.24, kr: 0.08 }, ['kf', 'kr'], 20, 0);
    expect(fit.initialState.t0).toBe(10);
    expect(dataset.points[0].t).toBe(10);
  });

  it('R3 recovers kf/kr from A-only observations (B keys omitted, never zero-filled)', () => {
    const { dataset, res } = runFit(R3, { kf: 0.4, kr: 0.01 });
    expect(dataset.points.every((p) => p.concentrations.B === undefined)).toBe(true);
    expectNoiselessRecovery(dataset, res, M1, { kf: 0.15, kr: 0.05 }, ['kf', 'kr'], 11, 11);
  });
});

describe('P5 S4 noiseless recovery: M2 parallel-first-order', () => {
  it('R4 recovers k1/k2 from A+B+C with A-only IC', () => {
    const { dataset, res } = runFit(R4, { k1: 0.2, k2: 0.15 });
    expectNoiselessRecovery(dataset, res, M2, { k1: 0.06, k2: 0.02 }, ['k1', 'k2'], 33, 0);
  });

  it('R5 recovers k1/k2 from products B,C only (A keys omitted)', () => {
    const { dataset, res } = runFit(R5, { k1: 0.02, k2: 0.08 });
    expect(dataset.points.every((p) => p.concentrations.A === undefined)).toBe(true);
    expectNoiselessRecovery(dataset, res, M2, { k1: 0.1, k2: 0.3 }, ['k1', 'k2'], 20, 10);
  });

  it('R6 recovers k1 from A-only with k2 fixed via the real fixedParams mechanism', () => {
    const { dataset, res } = runFit(R6, { k1: 0.5, k2: 0.03 }, ['k2']);
    const fit = expectNoiselessRecovery(dataset, res, M2, { k1: 0.07 }, ['k1'], 10, 20);
    // The fixed parameter is held EXACTLY at its declared value.
    expect(fit.params.k2).toBe(0.03);
    expect(Object.keys(fit.uncertainty.params)).toEqual(['k1']);
    expect(fit.uncertainty.nFree).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Noisy recovery N1/N2: five pre-registered seeds each, sd 0.005 mol/L
// ---------------------------------------------------------------------------

const NOISY_SEEDS = [101, 202, 303, 404, 505];
const NOISE_SD = 0.005;

function expectNoisyRecovery(
  res: EngineResult<FitResult>,
  truths: Record<string, number>,
): FitResult {
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  const fit = res.value;
  expect(fit.converged).toBe(true);
  expect(fit.uncertainty.identifiable).toBe(true);
  expect(fit.quality.status).toBe('ok');
  for (const [id, truth] of Object.entries(truths)) {
    expect(Number.isFinite(fit.params[id])).toBe(true);
    const rel = Math.abs(fit.params[id] - truth) / truth;
    expect(rel).toBeLessThanOrEqual(0.15);
  }
  expect(Number.isFinite(fit.metrics.sse)).toBe(true);
  for (const r of fit.residuals) expect(Number.isFinite(r.residual)).toBe(true);
  return fit;
}

describe('P5 S4 noisy recovery (additive Gaussian sd=0.005, pre-registered seeds)', () => {
  it.each(NOISY_SEEDS)('N1 M1 A+B recovers kf/kr within 0.15 relative error — seed %i', (seed) => {
    const spec: CaseSpec = { ...R1, id: `n1-m1-seed-${seed}`, noiseSd: NOISE_SD, seed };
    const { dataset, res } = runFit(spec, { kf: 0.05, kr: 0.2 });
    for (const p of dataset.points) {
      for (const v of Object.values(p.concentrations)) expect(Number.isFinite(v)).toBe(true);
    }
    expectNoisyRecovery(res, { kf: 0.2, kr: 0.05 });
  });

  it.each(NOISY_SEEDS)('N2 M2 A+B+C recovers k1/k2 within 0.15 relative error — seed %i', (seed) => {
    const spec: CaseSpec = { ...R4, id: `n2-m2-seed-${seed}`, noiseSd: NOISE_SD, seed };
    const { dataset, res } = runFit(spec, { k1: 0.2, k2: 0.15 });
    for (const p of dataset.points) {
      for (const v of Object.values(p.concentrations)) expect(Number.isFinite(v)).toBe(true);
    }
    expectNoisyRecovery(res, { k1: 0.06, k2: 0.02 });
  });
});

// ---------------------------------------------------------------------------
// R-S4-01 safety regression: the ORIGINAL R2 guess (0.05, 0.5), single start
// ---------------------------------------------------------------------------

/**
 * Pre-registered acceptable outcomes (fixed BEFORE the first run of this
 * block; never widened afterwards). The original R2 data/guess admit a
 * fast-relaxation local minimum under single-start LM; this regression does
 * NOT freeze any specific bad solution, SSE or rank as the only correct
 * output. Acceptable:
 * A. recovery passing the SAME noiseless gate as R1–R6 (per-parameter
 *    rel <= 1e-3, sse < 1e-8, converged, identifiable, quality ok); or
 * B. a returned FitResult with quality.trustworthy === false AND
 *    quality.status !== 'ok'; or
 * C. an engine error whose code is one of the REAL scientific fit-failure
 *    codes emitted by the LM path (levenbergMarquardt.ts):
 *    FIT_NOT_IDENTIFIABLE, FIT_NO_VALID_OBSERVATIONS, FIT_NOT_CONVERGED.
 *    Configuration/interface errors are NOT acceptable scientific evidence.
 */
describe('R-S4-01 regression: original R2 guess (0.05, 0.5), single-start LM', () => {
  it('never registers the bad local solution as a trustworthy ok fit', () => {
    const { dataset, res } = runFit(R2, { kf: 0.05, kr: 0.5 });
    if (res.ok) {
      const fit = res.value;
      if (fit.quality.status === 'ok' && fit.quality.trustworthy) {
        // Outcome A: full pre-registered recovery gate, identical to R1–R6.
        expectNoiselessRecovery(dataset, res, M1, { kf: 0.24, kr: 0.08 }, ['kf', 'kr'], 20, 0);
      } else {
        // Outcome B: honest non-recovery.
        expect(fit.quality.trustworthy).toBe(false);
        expect(fit.quality.status).not.toBe('ok');
      }
    } else {
      // Outcome C: real scientific failure only.
      expect(['FIT_NOT_IDENTIFIABLE', 'FIT_NO_VALID_OBSERVATIONS', 'FIT_NOT_CONVERGED']).toContain(res.error.code);
    }
  });

  it('case-specific control: default multiStart=3 recovers R2 from the same original guess', () => {
    // Regression for THIS case only — NOT a global convergence guarantee of
    // multi-start LM.
    const dataset = buildDataset(R2);
    const res = fitModel(dataset, {
      modelId: M1,
      initialState: R2.ic,
      optimizer: { initialParams: { kf: 0.05, kr: 0.5 }, multiStart: 3, seed: 42 },
    });
    expectNoiselessRecovery(dataset, res, M1, { kf: 0.24, kr: 0.08 }, ['kf', 'kr'], 20, 0);
  });
});