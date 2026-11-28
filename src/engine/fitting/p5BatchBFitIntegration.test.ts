/**
 * P5-2 Batch B B-2/B-3/B-4: end-to-end integration of the two registered
 * second-order models through the REAL engine and REAL worker handlers.
 *
 *   M3 = 'second-order-decay'      (empirical 1:1, dA/dt = −k·A²)
 *   M4 = 'bimolecular-second-order' (A + B → C, dA/dt = dB/dt = −k·A·B)
 *
 * Evidence layers kept strictly separate:
 *  - Fitted data are generated IN-TEST from independent closed-form references
 *    (m3At/m4At) transcribed from the ODE solutions, never from the models' own
 *    analytical()/jacobian() code paths.
 *  - Fisher references are hand-accumulated from those same independent closed
 *    forms (g = k·∂y/∂k for the logScale chain), never from the engine jacobian.
 *  - D-optimal references are EXHAUSTIVE enumeration over the finite candidate
 *    grid scored by fisherInformation directly (P4 M12-E convention). Only the
 *    optimum over the enumerated grid is claimed, not a continuous optimum.
 *  - Worker parity runs the REAL handlers against the REAL engine; the worker
 *    result must equal the direct call (elapsedMs excluded — metadata only).
 *
 * Pre-registered tolerances (fixed from a read-only probe BEFORE this file's
 * first run; never loosened afterward):
 *  - T_REC_CLEAN = 1e-6 per-parameter relative error, noiseless (probe actuals
 *    ~3e-11). A single free parameter with dense noiseless data is extremely
 *    well determined; 1e-6 is far looser than the probe yet a real gate.
 *  - T_SSE = 1e-12 (probe actuals ~1e-22 … 1e-23).
 *  - T_REC_NOISY = 0.05 per-parameter relative error, sd = 0.005, pre-registered
 *    seeds (probe actuals max ~1.9e-2). A recovery regression, NOT a coverage
 *    study.
 *  - T_FISHER = 1e-12 relative (probe actuals ~1e-16).
 *  - T_FD = 1e-6 relative for the jacobian-vs-central-difference self-check
 *    (P4 numerical-jacobian convention; probe actuals ~8e-10).
 *  - T_DOPT = 1e-9·max(1,|best|) (P4 M12-E verbatim): the engine must match the
 *    exhaustive grid best and never exceed it.
 *  - T_CONS = 1e-9 relative for conservation identities at the fitted params.
 *
 * Honest boundaries: a full-rank Fisher / identifiable fit is a LOCAL diagnostic,
 * not structural identifiability; an exhaustive grid best is not a continuous
 * global optimum. When a model is unidentifiable on the given data (A0 = 0 for
 * M3; B0 = 0 or A0 = 0 for M4) the engine must say so (rank 0 / FIT_NOT_
 * IDENTIFIABLE) and never fabricate a parameter estimate.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  fitModel,
  fisherInformation,
  getModel,
  gaussian,
  mulberry32,
  optimizeSampling,
  type BootstrapConfig,
  type BootstrapInput,
  type BootstrapResult,
  type DataPoint,
  type ExperimentDataset,
  type FisherInformationConfig,
  type InitialState,
  type SamplingDesignConfig,
  type SamplingDesignResult,
  type SpeciesId,
} from '@/engine';
import { handleBootstrapRequest } from '@/workers/bootstrapWorkerCore';
import { handleSamplingRequest } from '@/workers/samplingWorkerCore';
import type { BootstrapWorkerResponse } from '@/workers/bootstrapProtocol';
import type { SamplingWorkerResponse } from '@/workers/samplingProtocol';

const M3 = 'second-order-decay';
const M4 = 'bimolecular-second-order';

const T_REC_CLEAN = 1e-6;
const T_SSE = 1e-12;
const T_REC_NOISY = 0.05;
const T_FISHER = 1e-12;
const T_FD = 1e-6;
const T_DOPT = 1e-9;
const T_CONS = 1e-9;
const T3_ABS = 1e-10;
const NOISE_SD = 0.005;
const NOISY_SEEDS = [101, 202, 303, 404, 505];

// ---------------------------------------------------------------------------
// Independent closed-form references (never the models' own code paths)
// ---------------------------------------------------------------------------

/** M3: A = A0/(1 + k·A0·t); B = A0 + B0 − A (A + B conserved). */
function m3At(el: number, k: number, a0: number, b0: number): Record<SpeciesId, number> {
  const x = k * a0 * el;
  const a = a0 / (1 + x);
  return { A: a, B: a0 + b0 - a };
}

/** M4: limiting/excess split (see the model's documented closed form). */
function m4At(el: number, k: number, a0: number, b0: number, c0: number): Record<SpeciesId, number> {
  const m = Math.min(a0, b0);
  const mx = Math.max(a0, b0);
  const d = mx - m;
  const u = k * el;
  const phi = d === 0 ? u : (1 - Math.exp(-d * u)) / d;
  const limiting = (m * Math.exp(-d * u)) / (1 + m * phi);
  const excess = limiting + d;
  const extent = (mx * m * phi) / (1 + m * phi);
  const c = c0 + extent;
  return a0 <= b0 ? { A: limiting, B: excess, C: c } : { A: excess, B: limiting, C: c };
}

interface CaseSpec {
  id: string;
  modelId: string;
  ic: InitialState;
  elapsed: number[];
  declared: SpeciesId[];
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
    id: `p5-b-${spec.id}`,
    name: `P5 B ${spec.id}`,
    source: 'preset',
    synthetic: true,
    species: [...spec.declared],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: { generator: 'independent-closed-form', model: spec.modelId },
  };
}

function fit(
  spec: CaseSpec,
  guess: number,
  extra?: {
    bounds?: Record<string, [number, number]>;
    observedOrder?: SpeciesId[];
  },
): { dataset: ExperimentDataset; res: ReturnType<typeof fitModel> } {
  const dataset = buildDataset(
    extra?.observedOrder ? { ...spec, declared: extra.observedOrder } : spec,
  );
  const res = fitModel(dataset, {
    modelId: spec.modelId,
    initialState: spec.ic,
    ...(extra?.bounds ? { bounds: extra.bounds } : {}),
    optimizer: { initialParams: { k: guess }, multiStart: 1, seed: 42 },
  });
  return { dataset, res };
}

function mustFit(res: ReturnType<typeof fitModel>): Extract<typeof res, { ok: true }>['value'] {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function expectRel(actual: number, expected: number, tol: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol * Math.max(Math.abs(expected), 1e-300));
}

function expectCleanRecovery(
  res: ReturnType<typeof fitModel>,
  truthK: number,
): ReturnType<typeof mustFit> {
  const fitRes = mustFit(res);
  expect(fitRes.converged).toBe(true);
  expect(fitRes.quality.status).toBe('ok');
  expect(fitRes.quality.trustworthy).toBe(true);
  expect(fitRes.uncertainty.identifiable).toBe(true);
  expect(fitRes.uncertainty.nFree).toBe(1);
  expect(fitRes.uncertainty.rank).toBe(1);
  expect(Number.isFinite(fitRes.params.k)).toBe(true);
  expectRel(fitRes.params.k, truthK, T_REC_CLEAN);
  expect(fitRes.metrics.sse).toBeLessThanOrEqual(T_SSE);
  expect(fitRes.objectiveValue).toBeGreaterThanOrEqual(0);
  expect(fitRes.objectiveValue).toBeLessThanOrEqual(T_SSE);
  return fitRes;
}

// ---------------------------------------------------------------------------
// B-2: fit-engine integration — parameter recovery both models
// ---------------------------------------------------------------------------

describe('P5-2 B-2 M3 second-order-decay: real fitModel recovery', () => {
  const IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
  const GRID = [0, 0.5, 1, 2, 4, 6, 10, 15, 20];
  const base: CaseSpec = {
    id: 'm3',
    modelId: M3,
    ic: IC,
    elapsed: GRID,
    declared: ['A', 'B'],
    observed: ['A', 'B'],
    clean: (el) => m3At(el, 0.2, 1, 0),
  };

  it('noiseless recovery of k from A+B (A0=1, B0=0)', () => {
    const fitRes = expectCleanRecovery(fit(base, 0.05).res, 0.2);
    // A + B conserved exactly at the fitted parameters.
    const a0 = 1;
    const b0 = 0;
    for (const el of GRID) {
      const c = m3At(el, fitRes.params.k, a0, b0);
      const total = (c.A + c.B - (a0 + b0)) / (a0 + b0);
      expect(Math.abs(total)).toBeLessThanOrEqual(T_CONS);
    }
  });

  it('nonzero split (A0=0.8, B0=0.3): recovers k with B0 present', () => {
    const spec: CaseSpec = { ...base, id: 'm3-split', ic: { t0: 0, values: { A: 0.8, B: 0.3 } }, clean: (el) => m3At(el, 0.15, 0.8, 0.3) };
    expectCleanRecovery(fit(spec, 0.05).res, 0.15);
  });

  it('parameter bounds: custom interior bounds respected and recovery unaffected', () => {
    const { res } = fit(base, 0.05, { bounds: { k: [0.05, 0.5] } });
    const fitRes = expectCleanRecovery(res, 0.2);
    expect(fitRes.boundsUsed.k).toEqual([0.05, 0.5]);
    expect(fitRes.params.k).toBeGreaterThanOrEqual(0.05);
    expect(fitRes.params.k).toBeLessThanOrEqual(0.5);
  });

  it('parameter lower bound: an un-driven k is pinned at the declared floor, never below it', () => {
    // Data generated with an effectively flat signal (true k ≈ 1e-9): the
    // least-squares optimum lies below the [1e-6, 1e3] floor, so the fit must
    // sit AT the floor and must not fabricate a sub-floor estimate.
    const spec: CaseSpec = { ...base, id: 'm3-clamp', clean: (el) => m3At(el, 1e-9, 1, 0) };
    const { res } = fit(spec, 0.1);
    const fitRes = mustFit(res);
    expect(fitRes.params.k).toBeGreaterThanOrEqual(1e-6);
    expect(fitRes.params.k).toBeLessThanOrEqual(1e-5);
    expect(fitRes.boundsUsed.k[0]).toBe(1e-6);
  });

  it('species/observation order is irrelevant: dataset.species order does not change the fit', () => {
    const a = fit(base, 0.05);
    const b = fit(base, 0.05, { observedOrder: ['B', 'A'] });
    const fa = mustFit(a.res);
    const fb = mustFit(b.res);
    expect(fb.params.k).toBe(fa.params.k);
    expect(fb.metrics.sse).toBe(fa.metrics.sse);
  });

  it('unidentifiable A0 = 0: engine refuses with FIT_NOT_IDENTIFIABLE, no estimate', () => {
    const spec: CaseSpec = { ...base, id: 'm3-unident', ic: { t0: 0, values: { A: 0, B: 1 } }, clean: () => ({ A: 0, B: 1 }) };
    const { res } = fit(spec, 0.1);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it.each(NOISY_SEEDS)('noisy recovery — seed %i (M3)', (seed) => {
    const spec: CaseSpec = { ...base, id: `m3-noise-${seed}`, noiseSd: NOISE_SD, seed };
    const fitRes = mustFit(fit(spec, 0.05).res);
    expect(fitRes.converged).toBe(true);
    expectRel(fitRes.params.k, 0.2, T_REC_NOISY);
  });
});

describe('P5-2 B-2 M4 bimolecular-second-order: real fitModel recovery', () => {
  const IC: InitialState = { t0: 0, values: { A: 1, B: 0.6, C: 0 } };
  const GRID = [0, 1, 2, 4, 6, 10, 15, 20, 30];
  const base: CaseSpec = {
    id: 'm4',
    modelId: M4,
    ic: IC,
    elapsed: GRID,
    declared: ['A', 'B', 'C'],
    observed: ['A', 'B', 'C'],
    clean: (el) => m4At(el, 0.3, 1, 0.6, 0),
  };

  function expectConservation(fitRes: ReturnType<typeof mustFit>, a0: number, b0: number, c0: number): void {
    for (const el of GRID) {
      const c = m4At(el, fitRes.params.k, a0, b0, c0);
      expect(Math.abs((c.A - c.B) - (a0 - b0))).toBeLessThanOrEqual(T_CONS * Math.max(1, Math.abs(a0 - b0)));
      expect(Math.abs((c.A + c.C) - (a0 + c0))).toBeLessThanOrEqual(T_CONS * Math.max(1, Math.abs(a0 + c0)));
      expect(Math.abs((c.B + c.C) - (b0 + c0))).toBeLessThanOrEqual(T_CONS * Math.max(1, Math.abs(b0 + c0)));
    }
  }

  it('noiseless recovery of k from A+B+C (A0=1, B0=0.6, C0=0)', () => {
    const fitRes = expectCleanRecovery(fit(base, 0.05).res, 0.3);
    expectConservation(fitRes, 1, 0.6, 0);
  });

  it('nonzero initial C (A0=0.8, B0=0.5, C0=0.2): recovers k', () => {
    const spec: CaseSpec = { ...base, id: 'm4-nonzero', ic: { t0: 0, values: { A: 0.8, B: 0.5, C: 0.2 } }, clean: (el) => m4At(el, 0.2, 0.8, 0.5, 0.2) };
    const fitRes = expectCleanRecovery(fit(spec, 0.05).res, 0.2);
    expectConservation(fitRes, 0.8, 0.5, 0.2);
  });

  it('different initial ratios (A0 ≫ B0 and A0 ≪ B0) both recover k', () => {
    const bigA: CaseSpec = { ...base, id: 'm4-bigA', ic: { t0: 0, values: { A: 1.0, B: 0.1, C: 0 } }, clean: (el) => m4At(el, 0.3, 1.0, 0.1, 0) };
    const bigB: CaseSpec = { ...base, id: 'm4-bigB', ic: { t0: 0, values: { A: 0.1, B: 1.0, C: 0 } }, clean: (el) => m4At(el, 0.3, 0.1, 1.0, 0) };
    expectCleanRecovery(fit(bigA, 0.05).res, 0.3);
    expectCleanRecovery(fit(bigB, 0.05).res, 0.3);
  });

  it('near-degenerate initial condition (A0=B0 exact and A0≈B0): recovers k honestly', () => {
    const exact: CaseSpec = { ...base, id: 'm4-eq', ic: { t0: 0, values: { A: 1, B: 1, C: 0 } }, clean: (el) => m4At(el, 0.2, 1, 1, 0) };
    const near: CaseSpec = { ...base, id: 'm4-near', ic: { t0: 0, values: { A: 1, B: 0.999, C: 0 } }, clean: (el) => m4At(el, 0.2, 1, 0.999, 0) };
    expectCleanRecovery(fit(exact, 0.05).res, 0.2);
    expectCleanRecovery(fit(near, 0.05).res, 0.2);
  });

  it('parameter bounds: custom interior bounds respected and recovery unaffected', () => {
    const { res } = fit(base, 0.5, { bounds: { k: [0.1, 1] } });
    const fitRes = expectCleanRecovery(res, 0.3);
    expect(fitRes.boundsUsed.k).toEqual([0.1, 1]);
  });

  it('unidentifiable B0 = 0: engine refuses with FIT_NOT_IDENTIFIABLE, no estimate', () => {
    const spec: CaseSpec = { ...base, id: 'm4-unident', ic: { t0: 0, values: { A: 1, B: 0, C: 0 } }, clean: () => ({ A: 1, B: 0, C: 0 }) };
    const { res } = fit(spec, 0.1);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it.each(NOISY_SEEDS)('noisy recovery — seed %i (M4)', (seed) => {
    const spec: CaseSpec = { ...base, id: `m4-noise-${seed}`, noiseSd: NOISE_SD, seed };
    const fitRes = mustFit(fit(spec, 0.05).res);
    expect(fitRes.converged).toBe(true);
    expectRel(fitRes.params.k, 0.3, T_REC_NOISY);
  });
});

// ---------------------------------------------------------------------------
// B-2: registered jacobian vs central-difference of the independent solution
// ---------------------------------------------------------------------------

describe('P5-2 B-2 registered jacobian accuracy (both models)', () => {
  function fdMaxRel(modelId: string, y0: number[], k: number, speciesCount: number): number {
    const modelRes = getModel(modelId);
    if (!modelRes.ok) throw new Error(modelRes.error.message);
    const model = modelRes.value;
    if (!model.jacobian || !model.analytical) throw new Error(`${modelId} missing jacobian/analytical`);
    let maxRel = 0;
    for (const tau of [0.5, 1, 3, 7, 15]) {
      const jac = model.jacobian(tau, y0, [k]);
      const h = 1e-6 * k;
      const cp = model.analytical(tau, y0, [k + h]);
      const cm = model.analytical(tau, y0, [k - h]);
      for (let row = 0; row < speciesCount; row++) {
        const fd = (cp[row] - cm[row]) / (2 * h);
        const ref = jac[row][0];
        maxRel = Math.max(maxRel, Math.abs(fd - ref) / Math.max(Math.abs(ref), 1e-12));
      }
    }
    return maxRel;
  }

  it('M3 dA/dk=−t·A², dB/dk=+t·A² matches central differences (T_FD)', () => {
    // Probe actual: 8.37e-10.
    expect(fdMaxRel(M3, [1, 0], 0.2, 2)).toBeLessThanOrEqual(T_FD);
  });

  it('M4 dA/dk=dB/dk=−t·A·B, dC/dk=+t·A·B matches central differences (T_FD)', () => {
    // Probe actual: 7.51e-10.
    expect(fdMaxRel(M4, [1, 0.6, 0], 0.3, 3)).toBeLessThanOrEqual(T_FD);
  });
});

// ---------------------------------------------------------------------------
// B-3: Fisher information — independent hand references + rank honesty
// ---------------------------------------------------------------------------

function mustOk<T>(res: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

describe('P5-2 B-3 Fisher information on the new models (1 free parameter)', () => {
  it('M3 Fisher equals the independent hand accumulation and reports full rank', () => {
    const k = 0.2;
    const times = [1, 3, 7, 15];
    const sigma = { A: 0.01, B: 0.01 };
    const obs: SpeciesId[] = ['A', 'B'];
    const v = mustOk(
      fisherInformation({ modelId: M3, initialState: { t0: 0, values: { A: 1, B: 0 } }, params: { k }, times, sigma, observedSpecies: obs }),
    );
    let hand = 0;
    for (const t of times) {
      const a = m3At(t, k, 1, 0).A;
      const gA = k * (-t * a * a); // working-space g = k·∂A/∂k
      const gB = k * (t * a * a);
      hand += (gA * gA) / (sigma.A * sigma.A) + (gB * gB) / (sigma.B * sigma.B);
    }
    // Probe actuals: engine F = 3369.080343364198, hand ≈ 3369.0803433641977 (rel ~1e-16).
    expectRel(v.matrix[0][0], hand, T_FISHER);
    expect(v.rank).toBe(1);
    expect(v.nParameters).toBe(1);
    expect(v.identifiable).toBe(true);
    expect(v.logDeterminantValid).toBe(true);
    expect(Math.abs(v.logDeterminant - Math.log(v.matrix[0][0]))).toBeLessThanOrEqual(T3_ABS);
  });

  it('M4 Fisher equals the independent hand accumulation and reports full rank', () => {
    const k = 0.3;
    const times = [1, 3, 7, 15, 25];
    const sigma = { A: 0.01, B: 0.01, C: 0.01 };
    const obs: SpeciesId[] = ['A', 'B', 'C'];
    const v = mustOk(
      fisherInformation({ modelId: M4, initialState: { t0: 0, values: { A: 1, B: 0.6, C: 0 } }, params: { k }, times, sigma, observedSpecies: obs }),
    );
    let hand = 0;
    for (const t of times) {
      const c = m4At(t, k, 1, 0.6, 0);
      const s = t * c.A * c.B;
      const gA = k * (-s);
      const gB = k * (-s);
      const gC = k * (s);
      hand += (gA * gA) / (sigma.A * sigma.A) + (gB * gB) / (sigma.B * sigma.B) + (gC * gC) / (sigma.C * sigma.C);
    }
    // Probe actuals: engine F = 2392.2882486427206, hand ≈ 2392.28824864272.
    expectRel(v.matrix[0][0], hand, T_FISHER);
    expect(v.rank).toBe(1);
    expect(v.identifiable).toBe(true);
    expect(v.logDeterminantValid).toBe(true);
  });

  it('M3 A0=0 and M4 B0=0: zero information, rank 0, −Infinity logDet (never regularized)', () => {
    const v3 = mustOk(
      fisherInformation({ modelId: M3, initialState: { t0: 0, values: { A: 0, B: 1 } }, params: { k: 0.2 }, times: [1, 3, 7], sigma: { A: 0.01, B: 0.01 }, observedSpecies: ['A', 'B'] }),
    );
    expect(v3.matrix).toEqual([[0]]);
    expect(v3.rank).toBe(0);
    expect(v3.logDeterminant).toBe(-Infinity);
    expect(v3.logDeterminantValid).toBe(false);
    expect(v3.identifiable).toBe(false);

    const v4 = mustOk(
      fisherInformation({ modelId: M4, initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } }, params: { k: 0.3 }, times: [1, 3, 7], sigma: { A: 0.01, B: 0.01, C: 0.01 }, observedSpecies: ['A', 'B', 'C'] }),
    );
    expect(v4.matrix).toEqual([[0]]);
    expect(v4.rank).toBe(0);
    expect(v4.logDeterminant).toBe(-Infinity);
    expect(v4.logDeterminantValid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// B-3: D-optimal design — engine reproduces the exhaustive grid optimum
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

/** Independent reference: enumerate every grid combination, score each directly. */
function exhaustiveBest(
  base: Omit<FisherInformationConfig, 'times'>,
  grid: number[],
  m: number,
): { best: number; bestTimes: number[] | null } {
  let best = -Infinity;
  let bestTimes: number[] | null = null;
  for (const combo of combinations(grid.length, m)) {
    const times = combo.map((i) => grid[i]);
    const r = fisherInformation({ ...base, times });
    if (!r.ok) continue;
    if (r.value.logDeterminant > best) {
      best = r.value.logDeterminant;
      bestTimes = times;
    }
  }
  return { best, bestTimes };
}

describe('P5-2 B-3 D-optimal design (both models) vs exhaustive grid reference', () => {
  const GRID = [0, 4, 8, 12, 16, 20];
  const BUDGET = 3;

  it('M3: optimizeSampling matches the exhaustive grid best exactly (T_DOPT)', () => {
    const fisherBase = { modelId: M3, initialState: { t0: 0, values: { A: 1, B: 0 } }, params: { k: 0.2 }, sigma: { A: 0.01, B: 0.01 }, observedSpecies: ['A', 'B'] as SpeciesId[] };
    const exh = exhaustiveBest(fisherBase, GRID, BUDGET);
    // Probe actual: best [4, 8, 12] @ 8.071466530275933.
    expect(exh.bestTimes).toEqual([4, 8, 12]);

    const res = optimizeSampling({ ...fisherBase, tRange: [0, 20], budget: BUDGET, candidateCount: GRID.length });
    const v = mustOk(res);
    expect(v.times).toEqual(exh.bestTimes);
    expect(v.criterion).toBeLessThanOrEqual(exh.best + T_DOPT * Math.max(1, Math.abs(exh.best)));
    expect(Math.abs(v.criterion - exh.best)).toBeLessThanOrEqual(T_DOPT * Math.max(1, Math.abs(exh.best)));
    expect(v.fisher.logDeterminant).toBe(v.criterion);
    expect(v.fisher.rank).toBe(1);
    expect(v.diagnostics.parameterIds).toEqual(['k']);
  });

  it('M4: optimizeSampling matches the exhaustive grid best exactly (T_DOPT)', () => {
    const fisherBase = { modelId: M4, initialState: { t0: 0, values: { A: 1, B: 0.6, C: 0 } }, params: { k: 0.3 }, sigma: { A: 0.01, B: 0.01, C: 0.01 }, observedSpecies: ['A', 'B', 'C'] as SpeciesId[] };
    const exh = exhaustiveBest(fisherBase, GRID, BUDGET);
    // Probe actual: best [4, 8, 12] @ 7.6060013591073.
    expect(exh.bestTimes).toEqual([4, 8, 12]);

    const res = optimizeSampling({ ...fisherBase, tRange: [0, 20], budget: BUDGET, candidateCount: GRID.length });
    const v = mustOk(res);
    expect(v.times).toEqual(exh.bestTimes);
    expect(Math.abs(v.criterion - exh.best)).toBeLessThanOrEqual(T_DOPT * Math.max(1, Math.abs(exh.best)));
    expect(v.fisher.rank).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// B-4: Worker parity for the new models — real handlers, real engine
// ---------------------------------------------------------------------------

const BOOT_CFG: BootstrapConfig = { method: 'parametric', nResamples: 3, seed: 7, minSuccessful: 2 };

function collectSampling(input: SamplingDesignConfig): SamplingWorkerResponse[] {
  const posted: SamplingWorkerResponse[] = [];
  handleSamplingRequest({ type: 'run', taskId: 1, input }, (r) => posted.push(r), optimizeSampling);
  return posted;
}

function collectBootstrap(input: BootstrapInput): BootstrapWorkerResponse[] {
  const posted: BootstrapWorkerResponse[] = [];
  handleBootstrapRequest({ type: 'run', taskId: 1, input }, (r) => posted.push(r), bootstrapUncertainty);
  return posted;
}

function directSampling(input: SamplingDesignConfig): SamplingDesignResult {
  return mustOk(optimizeSampling(input));
}

function directBootstrap(input: BootstrapInput): BootstrapResult {
  return mustOk(bootstrapUncertainty(input, () => {}));
}

function stripElapsed(r: BootstrapResult): Omit<BootstrapResult, 'elapsedMs'> {
  const { elapsedMs: _drop, ...rest } = r;
  return rest;
}

describe('P5-2 B-4 Worker integration (both new models)', () => {
  const SAMP_M3: SamplingDesignConfig = {
    modelId: M3,
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    params: { k: 0.2 },
    observedSpecies: ['A', 'B'],
    sigma: { A: 0.01, B: 0.01 },
    tRange: [0, 20],
    budget: 3,
    candidateCount: 6,
  };
  const SAMP_M4: SamplingDesignConfig = {
    modelId: M4,
    initialState: { t0: 0, values: { A: 1, B: 0.6, C: 0 } },
    params: { k: 0.3 },
    observedSpecies: ['A', 'B', 'C'],
    sigma: { A: 0.01, B: 0.01, C: 0.01 },
    tRange: [0, 20],
    budget: 3,
    candidateCount: 6,
  };

  it('sampling worker M3: started+done, exact parity with the direct call', () => {
    const posted = collectSampling(SAMP_M3);
    expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
    const last = posted[posted.length - 1];
    if (last.type !== 'done') throw new Error('unreachable: expected done');
    expect(last.result).toEqual(directSampling(SAMP_M3));
    expect(last.result.times).toEqual([4, 8, 12]);
  });

  it('sampling worker M4: started+done, exact parity with the direct call', () => {
    const posted = collectSampling(SAMP_M4);
    expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
    const last = posted[posted.length - 1];
    if (last.type !== 'done') throw new Error('unreachable: expected done');
    expect(last.result).toEqual(directSampling(SAMP_M4));
  });

  /** Well-posed noisy fixture so the residual noise scale is measurable. */
  function bootstrapFixture(modelId: string): BootstrapInput {
    const spec: CaseSpec =
      modelId === M3
        ? { id: 'boot-m3', modelId: M3, ic: { t0: 0, values: { A: 1, B: 0 } }, elapsed: [0, 0.5, 1, 2, 4, 6, 10, 15, 20], declared: ['A', 'B'], observed: ['A', 'B'], clean: (el) => m3At(el, 0.2, 1, 0), noiseSd: NOISE_SD, seed: 41 }
        : { id: 'boot-m4', modelId: M4, ic: { t0: 0, values: { A: 1, B: 0.6, C: 0 } }, elapsed: [0, 1, 2, 4, 6, 10, 15, 20, 30], declared: ['A', 'B', 'C'], observed: ['A', 'B', 'C'], clean: (el) => m4At(el, 0.3, 1, 0.6, 0), noiseSd: NOISE_SD, seed: 43 };
    const dataset = buildDataset(spec);
    const fitRes = mustFit(
      fitModel(dataset, { modelId, initialState: spec.ic, optimizer: { initialParams: { k: 0.05 }, multiStart: 1, seed: 42 } }),
    );
    return { dataset, fit: fitRes, config: BOOT_CFG };
  }

  it.each([
    ['M3', M3],
    ['M4', M4],
  ])('bootstrap worker %s: done parity with the direct call, refit params keyed [k]', (_label, modelId) => {
    const input = bootstrapFixture(modelId);
    const posted = collectBootstrap(input);
    const last = posted[posted.length - 1];
    if (last.type !== 'done') throw new Error(`unreachable: expected done, got ${last.type}`);
    expect(last.result.status).toBe('completed');
    expect(last.result.nAttempted).toBe(3);
    expect(last.result.nSuccessful).toBe(3);
    for (const rep of last.result.replicates) {
      expect(rep.status).toBe('success');
      expect(Object.keys(rep.params ?? {})).toEqual(['k']);
    }
    expect(last.result.parameters.map((p) => p.id)).toEqual(['k']);
    // Exact parity with the direct engine call (elapsedMs is timing metadata).
    expect(stripElapsed(last.result)).toEqual(stripElapsed(directBootstrap(input)));
  });

  it('worker error semantics: real engine codes pass through (unknown model), not a crash', () => {
    const bad = { ...SAMP_M3, modelId: 'no-such-model' };
    const posted = collectSampling(bad);
    expect(posted.map((m) => m.type)).toEqual(['started', 'error']);
    const last = posted[posted.length - 1];
    if (last.type !== 'error') throw new Error('unreachable');
    expect(last.error.code).toBe('MODEL_UNKNOWN');
  });
});