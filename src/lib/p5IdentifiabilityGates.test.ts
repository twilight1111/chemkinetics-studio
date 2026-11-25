/**
 * P5-1 S4 identifiability-gate integration tests for the registered M1
 * (reversible-first-order) and M2 (parallel-first-order) models. All fits are
 * REAL fitModel results through the real quality/uncertainty/downstream
 * paths; no new identifiability algorithm is introduced. The only synthetic
 * FitResult is an explicitly labeled gate-INPUT clone (existing withQuality
 * convention) used to reach the bootstrap 'fit-invalid-quality' branch.
 *
 * Pre-registered expectations (finalized from read-only probes BEFORE the
 * first run of this file; tolerances never loosened afterwards):
 * - ① zero signal and ② all-times-at-t0 (function layer): FIT_NOT_IDENTIFIABLE
 *   via the zero-sensitivity start gate; the import validator independently
 *   rejects duplicate times (DATA_DUPLICATE_TIME) / <2 points (DATA_EMPTY).
 * - ③ exact equilibrium: truth start is refused by the flat-objective
 *   backstop (the (1,1) z-probe is the scale-invariance direction); an
 *   off-equilibrium start returns ok with rank 1, identifiable=false,
 *   quality 'invalid' and near-zero SSE — convergence + perfect residuals
 *   are never registered as reliable recovery.
 * - ④ noisy boundary: exact-equilibrium noisy truth starts are refused by
 *   the same backstop; near-equilibrium noisy fits are locally full-rank
 *   (rank 2, identifiable) but weakly informed: the S4-Closeout-II frozen
 *   relative-SE caution (R = SE/|estimate| >= 1) must surface as 'suspect'
 *   with an explicit reason. Local full rank is NOT structural
 *   identifiability, and R >= 1 is a pragmatic caution, not a theorem.
 * - §9 (S4-Closeout-II): Seed-202 suspect fit downstream — sampling requires
 *   the existing per-fit acknowledgment (provenance records suspect + ack);
 *   bootstrap inherits suspect and, at 2/3 success (< 0.9 warn rate), stays
 *   'unreliable'. Brent controls: normal decay and consecutive fits stay
 *   'ok'; a deterministic weak-information decay case (offsets orthogonal
 *   to the trend, no seed search) triggers the caution on the Brent path.
 * - ⑤ M2 A-only, both rates free: rank 1, invalid, converged; fixing one
 *   rate via the real fixedParams mechanism restores recovery (<= 1e-3 rel).
 * - §5.6 weak branch (k1 at the 1e-6 lower bound, B-only): bound hit with
 *   full rank and 'ok' quality is legal; bound hit is not a zero rate.
 * - §5.7 real non-convergence via optimizer.maxIterations=1: converged=false,
 *   quality never 'ok'; downstream must reject.
 * - §6 downstream: real rejection codes (not just booleans), zero workers on
 *   every rejected path, positive controls for legitimate fits. The
 *   bootstrap MANAGER gate is existence-only by design (quality is enforced
 *   by the engine inside the worker); the real layering is asserted as such.
 *
 * Store/worker isolation follows the existing samplingManager.test.ts /
 * bootstrapManager.test.ts conventions (dispose + full state reset per test).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fitModel,
  gaussian,
  mulberry32,
  runBootstrap,
  validateDataset,
  type BootstrapConfig,
  type DataPoint,
  type ExperimentDataset,
  type FitQualityStatus,
  type FitResult,
  type InitialState,
  type OptimizerConfig,
  type RefitFn,
  type SpeciesId,
} from '@/engine';
import { validateSamplingDesign } from './samplingValidation';
import { useBootstrapStore, DEFAULT_BOOTSTRAP_CONFIG } from '@/stores/bootstrapStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import { useSamplingStore, DEFAULT_SAMPLING_CONFIG } from '@/stores/samplingStore';
import { disposeBootstrap, startBootstrap } from '@/workers/bootstrapManager';
import { FakeWorker } from '@/workers/fakeWorker';
import { SamplingFakeWorker } from '@/workers/samplingFakeWorker';
import { disposeSampling, startSampling } from '@/workers/samplingManager';

const M1 = 'reversible-first-order';
const M2 = 'parallel-first-order';

/** Independent M1 closed form (same reference as p5ModelRecovery.test.ts). */
function m1At(el: number, kf: number, kr: number, a0: number, b0: number): Record<SpeciesId, number> {
  const total = a0 + b0;
  const lambda = kf + kr;
  const aEq = (kr / lambda) * total;
  const a = aEq + (a0 - aEq) * Math.exp(-lambda * el);
  return { A: a, B: total - a };
}

/** Independent M2 closed form (ordinary well-conditioned parameters only). */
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

function makeDataset(
  id: string,
  ic: InitialState,
  elapsed: number[],
  declared: SpeciesId[],
  observed: SpeciesId[],
  clean: (el: number) => Record<SpeciesId, number>,
  noiseSd?: number,
  seed?: number,
): ExperimentDataset {
  const rng = noiseSd !== undefined ? mulberry32(seed ?? 0) : null;
  const points: DataPoint[] = elapsed.map((el) => {
    const c = clean(el);
    const concentrations: DataPoint['concentrations'] = {};
    for (const sp of observed) {
      concentrations[sp] = c[sp] + (rng ? gaussian(rng) * (noiseSd ?? 0) : 0);
    }
    return { t: ic.t0 + el, concentrations };
  });
  return {
    id: `p5-s4-gate-${id}`,
    name: `P5 S4 gate ${id}`,
    source: 'preset',
    synthetic: true,
    species: [...declared],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: { generator: 'independent-closed-form', noise: noiseSd !== undefined ? 'additive-gaussian' : 'none' },
  };
}

function fitOf(
  dataset: ExperimentDataset,
  modelId: string,
  ic: InitialState,
  initial: Record<string, number>,
  extra?: Partial<OptimizerConfig>,
): FitResult {
  const res = fitModel(dataset, {
    modelId,
    initialState: ic,
    optimizer: { initialParams: initial, multiStart: 1, seed: 42, ...extra },
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

// ---------------------------------------------------------------------------
// Real-fit fixtures
// ---------------------------------------------------------------------------

const M1_GRID = [0, 0.5, 1, 2, 4, 6, 10, 16, 24, 32, 40];
const M1_IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const m1Clean = (el: number) => m1At(el, 0.2, 0.05, 1, 0);

function m1Reliable(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('m1-reliable', M1_IC, M1_GRID, ['A', 'B'], ['A', 'B'], m1Clean);
  return { dataset, fit: fitOf(dataset, M1, M1_IC, { kf: 0.05, kr: 0.2 }) };
}

function m2Reliable(): { dataset: ExperimentDataset; fit: FitResult } {
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
  const dataset = makeDataset(
    'm2-reliable', ic, [0, 1, 2, 4, 6, 10, 15, 20, 30, 40, 50],
    ['A', 'B', 'C'], ['A', 'B', 'C'], (el) => m2At(el, 0.06, 0.02, 1, 0, 0),
  );
  return { dataset, fit: fitOf(dataset, M2, ic, { k1: 0.2, k2: 0.15 }) };
}

/** Real CONVERGED suspect fit: confirmed IC B0=1e-4 vs data B0=0 (ratio 8e3). */
function m1Suspect(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('m1-suspect', M1_IC, M1_GRID, ['A', 'B'], ['A', 'B'], m1Clean);
  const ic: InitialState = { t0: 0, values: { A: 1, B: 1e-4 } };
  return { dataset, fit: fitOf(dataset, M1, ic, { kf: 0.05, kr: 0.2 }) };
}

const EQ_IC: InitialState = { t0: 0, values: { A: 0.125, B: 0.25 } };
const eqClean = (el: number) => m1At(el, 0.25, 0.125, 0.125, 0.25);
const EQ_GRID = [0, 1, 2, 5, 10, 20];

function m1EquilibriumOffStart(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('m1-eq-off', EQ_IC, EQ_GRID, ['A', 'B'], ['A', 'B'], eqClean);
  return { dataset, fit: fitOf(dataset, M1, EQ_IC, { kf: 0.05, kr: 0.4 }) };
}

const AONLY_IC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const aOnlyClean = (el: number) => m2At(el, 0.06, 0.02, 1, 0, 0);
const AONLY_GRID = [0, 1, 2, 4, 8, 12, 20];

function m2AOnlyBothFree(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('m2-a-only', AONLY_IC, AONLY_GRID, ['A', 'B', 'C'], ['A'], aOnlyClean);
  return { dataset, fit: fitOf(dataset, M2, AONLY_IC, { k1: 0.2, k2: 0.15 }) };
}

function m1NonConverged(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('m1-nonconv', M1_IC, M1_GRID, ['A', 'B'], ['A', 'B'], m1Clean);
  return { dataset, fit: fitOf(dataset, M1, M1_IC, { kf: 0.002, kr: 0.9 }, { maxIterations: 1 }) };
}

function m2WeakBranch(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset(
    'm2-weak', AONLY_IC, [0, 1, 2, 5, 10, 20, 40, 60],
    ['A', 'B', 'C'], ['B'], (el) => m2At(el, 1e-6, 0.1, 1, 0, 0),
  );
  return { dataset, fit: fitOf(dataset, M2, AONLY_IC, { k1: 1e-4, k2: 0.3 }) };
}

/** Real Seed-202 near-equilibrium fit: suspect via the relative-SE caution. */
function m1NearEqSeed202(): { dataset: ExperimentDataset; fit: FitResult } {
  const ic: InitialState = { t0: 0, values: { A: 0.13, B: 0.245 } };
  const dataset = makeDataset(
    'm1-near-noisy-202', ic, EQ_GRID, ['A', 'B'], ['A', 'B'],
    (el) => m1At(el, 0.25, 0.125, 0.13, 0.245), 0.005, 202,
  );
  return { dataset, fit: fitOf(dataset, M1, ic, { kf: 0.25, kr: 0.125 }) };
}

/** Gate-input fixture (existing convention): real fit, quality overridden. */
function withQuality(fit: FitResult, status: FitQualityStatus, converged = true): FitResult {
  return {
    ...fit,
    converged,
    quality: {
      status,
      trustworthy: status === 'ok' && converged,
      reasons: status === 'ok' ? [] : ['测试门控输入：显式标注的合成质量状态'],
    },
  };
}

// ---------------------------------------------------------------------------
// Store / worker isolation (existing manager-test conventions)
// ---------------------------------------------------------------------------

let samplingWorkers: SamplingFakeWorker[] = [];
let bootstrapWorkers: FakeWorker[] = [];
const samplingFactory = () => {
  const w = new SamplingFakeWorker();
  samplingWorkers.push(w);
  return w;
};
const bootstrapFactory = () => {
  const w = new FakeWorker();
  bootstrapWorkers.push(w);
  return w;
};

beforeEach(() => {
  disposeSampling();
  disposeBootstrap();
  samplingWorkers = [];
  bootstrapWorkers = [];
  useSamplingStore.setState({
    status: 'idle',
    taskId: null,
    phase: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_SAMPLING_CONFIG },
    suspectAcknowledgedForFit: null,
    startedAt: null,
    finishedAt: null,
  });
  useBootstrapStore.setState({
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_BOOTSTRAP_CONFIG },
    startedAt: null,
    finishedAt: null,
  });
  useDatasetStore.setState({ dataset: null, importError: null });
  useResultsStore.getState().clear();
  useModelStore.setState({ selectedModelId: 'first-order-decay', weightMode: 'ols', speciesSigma: {} });
});

function seedFit(dataset: ExperimentDataset, fit: FitResult): void {
  useDatasetStore.setState({ dataset, importError: null });
  useResultsStore.getState().setFitResult(fit, null, dataset);
  useModelStore.setState({
    selectedModelId: fit.modelId,
    bounds: fit.boundsUsed,
    fitInitialParams: fit.params,
    weightMode: 'ols',
    speciesSigma: {},
  });
}

function seedSamplingConfig(species: SpeciesId[]): void {
  const sigma = Object.fromEntries(species.map((s) => [s, 0.01]));
  useSamplingStore.getState().setConfig({
    observedSpecies: species,
    sigma,
    tRange: [0, 60],
    budget: 6,
    candidateCount: 101,
  });
  useSamplingStore.getState().setConfig({
    sigmaConfirmed: Object.fromEntries(species.map((s) => [s, true])),
  });
}

function expectSamplingRejected(
  res: ReturnType<typeof startSampling>,
  code: string,
): { code: string; message: string } {
  if (res.ok) throw new Error('expected gate rejection, got a started task');
  expect(res.error.code).toBe(code);
  expect(samplingWorkers).toHaveLength(0);
  expect(useSamplingStore.getState().status).toBe('idle');
  expect(useSamplingStore.getState().source).toBeNull();
  return res.error;
}

const BOOT_CFG: BootstrapConfig = { method: 'parametric', nResamples: 5, seed: 7, minSuccessful: 2 };

/** Spy refit for refusal tests: any call is a bug, so it throws loudly. */
function refusingSpy() {
  return vi.fn<RefitFn>(() => {
    throw new Error('refit was called despite a pre-check refusal');
  });
}

// ---------------------------------------------------------------------------
// Class ①: all-zero signal
// ---------------------------------------------------------------------------

describe('class ① zero signal: no information about any rate', () => {
  it('M1 with A0=B0=0 is refused with FIT_NOT_IDENTIFIABLE', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 0 } };
    const dataset = makeDataset('zero-m1', ic, [0, 1, 2, 5, 10], ['A', 'B'], ['A', 'B'], () => ({ A: 0, B: 0 }));
    const res = fitModel(dataset, { modelId: M1, initialState: ic, optimizer: { initialParams: { kf: 0.2, kr: 0.05 }, multiStart: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(res.error.details?.parameter).toBeDefined();
  });

  it('M2 with A0=0 (B0,C0 nonzero) is refused with FIT_NOT_IDENTIFIABLE', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 0.4, C: 0.1 } };
    const dataset = makeDataset('zero-m2', ic, [0, 1, 2, 5, 10], ['A', 'B', 'C'], ['A', 'B', 'C'], () => ({ A: 0, B: 0.4, C: 0.1 }));
    const res = fitModel(dataset, { modelId: M2, initialState: ic, optimizer: { initialParams: { k1: 0.06, k2: 0.02 }, multiStart: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('downstream sampling rejects when no valid fit exists (zero workers)', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 0 } };
    const dataset = makeDataset('zero-m1-ds', ic, [0, 1, 2, 5, 10], ['A', 'B'], ['A', 'B'], () => ({ A: 0, B: 0 }));
    useDatasetStore.setState({ dataset, importError: null });
    seedSamplingConfig(['A', 'B']);
    expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
  });

  it('downstream bootstrap rejects when no valid fit exists (zero workers)', () => {
    const { dataset } = m1Reliable();
    useDatasetStore.setState({ dataset, importError: null });
    const res = startBootstrap(bootstrapFactory);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_CONFIG_INVALID');
    expect(bootstrapWorkers).toHaveLength(0);
    expect(useBootstrapStore.getState().status).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// Class ②: all observation times at t0 (two distinct legal layers)
// ---------------------------------------------------------------------------

describe('class ② uninformative times: all observations at t0', () => {
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
  const flatDs = (n: number): ExperimentDataset => ({
    id: 'p5-s4-all-t0',
    name: 'all-t0',
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points: Array.from({ length: n }, () => ({ t: 0, concentrations: { A: 1, B: 0 } })),
    units: { time: 's', concentration: 'mol/L' },
  });

  it('import validator rejects duplicate times with DATA_DUPLICATE_TIME', () => {
    const res = validateDataset(flatDs(3));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('DATA_DUPLICATE_TIME');
  });

  it('import validator rejects a single point with DATA_EMPTY', () => {
    const res = validateDataset(flatDs(1));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('DATA_EMPTY');
  });

  it('fitModel function layer refuses zero-elapsed data (LM does not call validateDataset)', () => {
    // Function-level evidence, distinct from the user-input import path:
    // fitMultiParameterLM never invokes validateDataset, so the engine must
    // refuse on its own. Elapsed = 0 for every observation -> zero sensitivity.
    const res = fitModel(flatDs(3), { modelId: M1, initialState: ic, optimizer: { initialParams: { kf: 0.2, kr: 0.05 }, multiStart: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });
});

// ---------------------------------------------------------------------------
// Class ③: M1 exact equilibrium — structurally unidentifiable scale direction
// ---------------------------------------------------------------------------

describe('class ③ M1 exact equilibrium (kf=0.25, kr=0.125, A0=0.125, B0=0.25)', () => {
  it('truth start is refused by the flat-objective backstop, never a reliable fit', () => {
    const dataset = makeDataset('m1-eq-truth', EQ_IC, EQ_GRID, ['A', 'B'], ['A', 'B'], eqClean);
    const res = fitModel(dataset, { modelId: M1, initialState: EQ_IC, optimizer: { initialParams: { kf: 0.25, kr: 0.125 }, multiStart: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    // Backstop signature (objective flat along the scale-invariance probe),
    // not the per-parameter zero-sensitivity gate.
    expect(res.error.details?.objectiveStart).toBeDefined();
  });

  it('off-equilibrium start converges to a rank-1 INVALID fit despite near-zero SSE', () => {
    const { fit } = m1EquilibriumOffStart();
    expect(fit.converged).toBe(true);
    expect(fit.metrics.sse).toBeLessThan(1e-6);
    expect(fit.uncertainty.nFree).toBe(2);
    expect(fit.uncertainty.rank).toBe(1);
    expect(fit.uncertainty.identifiable).toBe(false);
    expect(fit.quality.status).toBe('invalid');
    expect(fit.quality.trustworthy).toBe(false);
    // Surface convergence + perfect residuals are NOT reliable recovery.
    expect(fit.uncertainty.identifiable && fit.quality.status === 'ok').toBe(false);
  });

  it('downstream sampling rejects the equilibrium fit with its real reasons', () => {
    const { dataset, fit } = m1EquilibriumOffStart();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    const error = expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain(fit.quality.reasons[0]);
  });

  it('bootstrap refuses before any resampling (unidentifiable, spy never called)', () => {
    const { dataset, fit } = m1EquilibriumOffStart();
    const spy = refusingSpy();
    const res = runBootstrap({ dataset, fit, config: BOOT_CFG }, spy);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    expect(res.value.notExecutedReason).toBe('unidentifiable');
    expect(res.value.nAttempted).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Class ④: noisy equilibrium / near-equilibrium — structural vs local rank
// ---------------------------------------------------------------------------

describe('class ④ noisy boundary: structural unidentifiability vs local numerical rank', () => {
  it.each([101, 202, 303])('noisy EXACT equilibrium, truth start, seed %i: backstop refusal', (seed) => {
    const dataset = makeDataset(`m1-eq-noisy-${seed}`, EQ_IC, EQ_GRID, ['A', 'B'], ['A', 'B'], eqClean, 0.005, seed);
    const res = fitModel(dataset, { modelId: M1, initialState: EQ_IC, optimizer: { initialParams: { kf: 0.25, kr: 0.125 }, multiStart: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unreachable');
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(res.error.details?.objectiveStart).toBeDefined();
  });

  it.each([101, 202, 303])('noisy NEAR-equilibrium (transient = noise scale), seed %i: relative-SE suspect', (seed) => {
    // A0=0.13 vs A_eq=0.125: the 0.005 transient equals the noise sd, so the
    // scale direction is only weakly informed. Noise gives full EMPIRICAL
    // rank (measured for all three frozen seeds); that is not a proof of
    // structural identifiability. S4-Closeout-II tightening: the frozen
    // R >= 1 relative-SE caution must surface as suspect with an explicit
    // reason — never a warning-free trustworthy fit — while the local
    // rank/identifiability semantics stay unchanged. No recovery of the
    // true rates is asserted: these data are genuinely weakly informative.
    const ic: InitialState = { t0: 0, values: { A: 0.13, B: 0.245 } };
    const dataset = makeDataset(
      `m1-near-noisy-${seed}`, ic, EQ_GRID, ['A', 'B'], ['A', 'B'],
      (el) => m1At(el, 0.25, 0.125, 0.13, 0.245), 0.005, seed,
    );
    const res = fitModel(dataset, { modelId: M1, initialState: ic, optimizer: { initialParams: { kf: 0.25, kr: 0.125 }, multiStart: 1 } });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    const fit = res.value;
    for (const r of fit.residuals) expect(Number.isFinite(r.residual)).toBe(true);
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.rank).toBe(2);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(Number.isFinite(fit.uncertainty.conditionNumber)).toBe(true);
    const ratios = Object.entries(fit.uncertainty.params).map(([id, pu]) => {
      expect(pu.standardError).not.toBeNull();
      return (pu.standardError ?? 0) / Math.abs(fit.params[id]);
    });
    expect(ratios.some((r) => r >= 1)).toBe(true);
    expect(fit.quality.status).toBe('suspect');
    expect(fit.quality.trustworthy).toBe(false);
    expect(fit.warnings.some((w) => w.includes('相对标准误'))).toBe(true);
    expect(fit.quality.reasons.some((r) => r.includes('相对标准误'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Class ⑤: M2 A-only with both rates free — only k1+k2 is identifiable
// ---------------------------------------------------------------------------

describe('class ⑤ M2 A-only, both rates free (A depends only on k1+k2)', () => {
  it('returns a converged rank-1 INVALID fit with near-zero SSE', () => {
    const { fit } = m2AOnlyBothFree();
    expect(fit.converged).toBe(true);
    expect(fit.metrics.sse).toBeLessThan(1e-6);
    expect(fit.uncertainty.nFree).toBe(2);
    expect(fit.uncertainty.rank).toBe(1);
    expect(fit.uncertainty.identifiable).toBe(false);
    expect(fit.quality.status).toBe('invalid');
  });

  it('downstream sampling rejects with FIT_CONFIG_INVALID and the real reasons', () => {
    const { dataset, fit } = m2AOnlyBothFree();
    seedFit(dataset, fit);
    seedSamplingConfig(['A']);
    const error = expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain(fit.quality.reasons[0]);
  });

  it('bootstrap refuses as unidentifiable before any resampling', () => {
    const { dataset, fit } = m2AOnlyBothFree();
    const spy = refusingSpy();
    const res = runBootstrap({ dataset, fit, config: BOOT_CFG }, spy);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    expect(res.value.notExecutedReason).toBe('unidentifiable');
    expect(res.value.nAttempted).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('control: fixing k2 via real fixedParams restores identifiability and recovery', () => {
    const { dataset } = m2AOnlyBothFree();
    const fit = fitOf(dataset, M2, AONLY_IC, { k1: 0.2, k2: 0.02 }, { fixedParams: ['k2'] });
    expect(fit.params.k2).toBe(0.02);
    expect(Math.abs(fit.params.k1 - 0.06) / 0.06).toBeLessThanOrEqual(1e-3);
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.nFree).toBe(1);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(Object.keys(fit.uncertainty.params)).toEqual(['k1']);
  });
});

// ---------------------------------------------------------------------------
// §5.6: M2 weak branch — k1 at the positive lower bound, B-only observed
// ---------------------------------------------------------------------------

describe('§5.6 M2 weak branch: k1 at the 1e-6 lower bound, B-only', () => {
  it('recovers with a bound hit that is neither a failure nor a zero rate', () => {
    const { fit } = m2WeakBranch();
    expect(fit.converged).toBe(true);
    expect(fit.params.k1).toBeGreaterThanOrEqual(1e-6);
    expect(fit.params.k1).toBeLessThanOrEqual(1.01e-6);
    expect(fit.params.k1).toBeGreaterThan(0);
    expect(Math.abs(fit.params.k2 - 0.1) / 0.1).toBeLessThanOrEqual(1e-3);
    expect(fit.uncertainty.rank).toBe(2);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(fit.uncertainty.params.k1.standardError).not.toBeNull();
    expect(Number.isFinite(fit.uncertainty.params.k1.standardError ?? NaN)).toBe(true);
  });

  it('downstream sampling accepts it (real gate coverage: no bound-hit gate here)', () => {
    // Recorded actual behavior: sampling gates key off convergence/quality/σ/
    // provenance; bound-hit risk is a BOOTSTRAP reliability facet, not a
    // sampling gate. Disclosed in the S4 report.
    const { dataset, fit } = m2WeakBranch();
    seedFit(dataset, fit);
    seedSamplingConfig(['B']);
    const res = startSampling(validateSamplingDesign, samplingFactory);
    expect(res.ok).toBe(true);
    expect(samplingWorkers).toHaveLength(1);
    expect(useSamplingStore.getState().status).toBe('running');
  });
});

// ---------------------------------------------------------------------------
// §5.7: real optimizer non-convergence via a supported finite budget
// ---------------------------------------------------------------------------

describe('§5.7 real non-convergence (maxIterations=1, far start)', () => {
  it('is surfaced as converged=false and never quality ok', () => {
    const { fit } = m1NonConverged();
    expect(fit.converged).toBe(false);
    expect(['max-iterations', 'stalled']).toContain(fit.optimization.termination);
    expect(['suspect', 'invalid']).toContain(fit.quality.status);
    expect(fit.quality.trustworthy).toBe(false);
    expect(fit.warnings.length).toBeGreaterThan(0);
  });

  it('downstream sampling rejects with FIT_NOT_CONVERGED (zero workers)', () => {
    const { dataset, fit } = m1NonConverged();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_NOT_CONVERGED');
  });

  it('bootstrap refuses as fit-not-converged before any resampling', () => {
    const { dataset, fit } = m1NonConverged();
    const spy = refusingSpy();
    const res = runBootstrap({ dataset, fit, config: BOOT_CFG }, spy);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    expect(res.value.notExecutedReason).toBe('fit-not-converged');
    expect(res.value.nAttempted).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// §6: sampling-design gates along the real manager + real precheck
// ---------------------------------------------------------------------------

describe('§6 sampling gates: real fits through the real seven-gate path', () => {
  it('a real converged suspect fit is rejected without acknowledgment', () => {
    const { dataset, fit } = m1Suspect();
    expect(fit.converged).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.quality.status).toBe('suspect');
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    const error = expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain('科学疑点');
  });

  it('explicit acknowledgment bound to THIS fit unlocks the suspect fit', () => {
    const { dataset, fit } = m1Suspect();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    const res = startSampling(validateSamplingDesign, samplingFactory);
    expect(res.ok).toBe(true);
    expect(samplingWorkers).toHaveLength(1);
    const source = useSamplingStore.getState().source;
    expect(source?.fit).toBe(fit);
    expect(source?.provenance.suspectAcknowledged).toBe(true);
    expect(source?.provenance.fitQualityStatus).toBe('suspect');
  });

  it('acknowledgment for a different fit reference does not unlock a new fit', () => {
    const { dataset, fit } = m1Suspect();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    // A fresh fit object (same math, new reference) must re-require acknowledgment.
    const refit = fitOf(dataset, M1, fit.initialState, { kf: 0.05, kr: 0.2 });
    useResultsStore.getState().setFitResult(refit, null, dataset);
    expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
  });

  it('unconfirmed measurement sigma is rejected with FIT_WEIGHTS_INVALID', () => {
    const { dataset, fit } = m1Reliable();
    seedFit(dataset, fit);
    useSamplingStore.getState().setConfig({
      observedSpecies: ['A', 'B'],
      sigma: { A: 0.01, B: 0.01 },
      tRange: [0, 60],
      budget: 6,
      candidateCount: 101,
    });
    // sigmaConfirmed deliberately left empty.
    expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_WEIGHTS_INVALID');
  });

  it('a fit not provably from the current dataset is rejected (provenance gate)', () => {
    const { dataset, fit } = m1Reliable();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    useDatasetStore.setState({ dataset: { ...dataset, id: 'a-different-dataset' }, importError: null });
    expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
  });

  it('positive control: a legitimate M1 fit starts a real design task', () => {
    const { dataset, fit } = m1Reliable();
    expect(fit.quality.status).toBe('ok');
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    const res = startSampling(validateSamplingDesign, samplingFactory);
    expect(res.ok).toBe(true);
    expect(samplingWorkers).toHaveLength(1);
    const posted = samplingWorkers[0].posted[0];
    expect(posted.type).toBe('run');
    expect(posted.input.modelId).toBe(M1);
    expect(posted.input.params).toBe(fit.params);
    const source = useSamplingStore.getState().source;
    expect(source?.dataset).toBe(dataset);
    expect(source?.fit).toBe(fit);
    expect(source?.provenance.fitQualityStatus).toBe('ok');
    expect(source?.provenance.sigmaConfirmed.A).toBe(true);
  });

  it('positive control: a legitimate M2 fit starts a real design task', () => {
    const { dataset, fit } = m2Reliable();
    expect(fit.quality.status).toBe('ok');
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B', 'C']);
    const res = startSampling(validateSamplingDesign, samplingFactory);
    expect(res.ok).toBe(true);
    expect(samplingWorkers).toHaveLength(1);
    expect(samplingWorkers[0].posted[0].input.modelId).toBe(M2);
  });
});

// ---------------------------------------------------------------------------
// §6: bootstrap gates along the real engine + real manager layering
// ---------------------------------------------------------------------------

describe('§6 bootstrap gates: real engine pre-checks and manager layering', () => {
  it('labeled gate-input clone (identifiable but invalid) refuses as fit-invalid-quality', () => {
    // Explicitly synthetic gate INPUT (existing withQuality convention): the
    // only way to reach this branch with identifiable=true, since real
    // unidentifiable fits are caught by the earlier 'unidentifiable' check.
    const { dataset, fit } = m1Reliable();
    const clone = withQuality(fit, 'invalid');
    const spy = refusingSpy();
    const res = runBootstrap({ dataset, fit: clone, config: BOOT_CFG }, spy);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    expect(res.value.notExecutedReason).toBe('fit-invalid-quality');
    expect(res.value.nAttempted).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('a real suspect fit runs small-scale resampling but downgrades to caution', () => {
    const { dataset, fit } = m1Suspect();
    const spy = vi.fn<RefitFn>((d, c) => fitModel(d, c));
    const res = runBootstrap(
      { dataset, fit, config: { method: 'parametric', nResamples: 3, seed: 7, minSuccessful: 2 } },
      spy,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    const r = res.value;
    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(3);
    expect(r.nSuccessful).toBe(3);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(r.reliability.suspectOriginalFit).toBe(true);
    expect(r.reliability.status).toBe('caution');
    expect(r.reliability.reasons).toContain('suspect-original-fit');
  });

  it('positive control: a legitimate noisy M1 fit yields reliable small-scale intervals', () => {
    const dataset = makeDataset('m1-noisy-pos', M1_IC, M1_GRID, ['A', 'B'], ['A', 'B'], m1Clean, 0.005, 101);
    const fit = fitOf(dataset, M1, M1_IC, { kf: 0.05, kr: 0.2 });
    expect(fit.quality.status).toBe('ok');
    const spy = vi.fn<RefitFn>((d, c) => fitModel(d, c));
    const res = runBootstrap(
      { dataset, fit, config: { method: 'parametric', nResamples: 3, seed: 7, minSuccessful: 2 } },
      spy,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    const r = res.value;
    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(3);
    expect(r.nSuccessful).toBe(3);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(r.reliability.status).toBe('reliable');
    expect(r.intervalsReliable).toBe(true);
  });

  it('manager existence gate delegates quality to the engine (real layering)', () => {
    // startBootstrap only checks dataset+fit existence; the scientific
    // pre-checks run inside the worker via the engine. Asserted as the real
    // architecture: the manager starts, and the SAME input is refused by the
    // engine pre-check (proven above with a spy that must never be called).
    const { dataset, fit } = m2AOnlyBothFree();
    seedFit(dataset, fit);
    useBootstrapStore.getState().setConfig({ nResamples: 10 });
    const res = startBootstrap(bootstrapFactory);
    expect(res.ok).toBe(true);
    expect(bootstrapWorkers).toHaveLength(1);
    expect(bootstrapWorkers[0].posted[0].input.fit).toBe(fit);
    const spy = refusingSpy();
    const engine = runBootstrap({ dataset, fit, config: BOOT_CFG }, spy);
    expect(engine.ok).toBe(true);
    if (!engine.ok) throw new Error(engine.error.message);
    expect(engine.value.status).toBe('not-executed');
    expect(engine.value.notExecutedReason).toBe('unidentifiable');
    expect(spy).not.toHaveBeenCalled();
  });

  it('positive control: a legitimate fit posts a parametric run with store config', () => {
    const { dataset, fit } = m1Reliable();
    seedFit(dataset, fit);
    useBootstrapStore.getState().setConfig({ nResamples: 10 });
    const res = startBootstrap(bootstrapFactory);
    expect(res.ok).toBe(true);
    expect(bootstrapWorkers).toHaveLength(1);
    const posted = bootstrapWorkers[0].posted[0];
    expect(posted.type).toBe('run');
    expect(posted.input.dataset).toBe(dataset);
    expect(posted.input.fit).toBe(fit);
    expect(posted.input.config.method).toBe('parametric');
    expect(posted.input.config.nResamples).toBe(10);
    expect(useBootstrapStore.getState().status).toBe('running');
  });
});

// ---------------------------------------------------------------------------
// §9.2 (S4-Closeout-II): Seed 202 sampling gates with the real suspect fit
// ---------------------------------------------------------------------------

describe('§9.2 Seed 202 sampling gates: relative-SE suspect fit', () => {
  it('rejects without acknowledgment (scientific-doubt gate, zero workers)', () => {
    const { dataset, fit } = m1NearEqSeed202();
    expect(fit.quality.status).toBe('suspect');
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    const error = expectSamplingRejected(startSampling(validateSamplingDesign, samplingFactory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain('科学疑点');
  });

  it('explicit per-fit acknowledgment unlocks; provenance records suspect + ack', () => {
    const { dataset, fit } = m1NearEqSeed202();
    seedFit(dataset, fit);
    seedSamplingConfig(['A', 'B']);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    const res = startSampling(validateSamplingDesign, samplingFactory);
    expect(res.ok).toBe(true);
    expect(samplingWorkers).toHaveLength(1);
    const posted = samplingWorkers[0].posted[0];
    expect(posted.type).toBe('run');
    expect(posted.input.modelId).toBe(M1);
    expect(posted.input.params).toBe(fit.params);
    const source = useSamplingStore.getState().source;
    expect(source?.fit).toBe(fit);
    expect(source?.provenance.fitQualityStatus).toBe('suspect');
    expect(source?.provenance.suspectAcknowledged).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §9.3 (S4-Closeout-II): Seed 202 bootstrap — suspect inheritance, never reliable
// ---------------------------------------------------------------------------

describe('§9.3 Seed 202 bootstrap: suspect inheritance, never reliable', () => {
  it('small-scale parametric run inherits suspect; low success rate stays unreliable', () => {
    // Pre-registered from the real success rule (bootstrap.ts classifyReplicate:
    // converged && quality !== 'invalid'): suspect replicates still count as
    // successful, so the new caution cannot change nSuccessful. Measured
    // baseline for this exact config: 2/3 successful < warnSuccessRate 0.9 =>
    // samplingAdequate=false => intervalsReliable=false => 'unreliable'.
    // Suspect inheritance adds a reason; it never upgrades unreliable to
    // caution. 3 resamples are a mechanism regression, NOT coverage evidence.
    const { dataset, fit } = m1NearEqSeed202();
    const spy = vi.fn<RefitFn>((d, c) => fitModel(d, c));
    const res = runBootstrap(
      { dataset, fit, config: { method: 'parametric', nResamples: 3, seed: 7, minSuccessful: 2 } },
      spy,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    const r = res.value;
    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(3);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(r.nSuccessful).toBe(2);
    expect(r.reliability.suspectOriginalFit).toBe(true);
    expect(r.reliability.reasons).toContain('suspect-original-fit');
    expect(r.reliability.reasons).toContain('low-success-rate');
    expect(r.reliability.status).toBe('unreliable');
    expect(r.intervalsReliable).toBe(false);
    // The inheritance warning embeds the original fit's reasons verbatim.
    expect(r.warnings.some((w) => w.includes('相对标准误'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §9.5 (S4-Closeout-II): Brent-path controls and a deterministic weak case
// ---------------------------------------------------------------------------

describe('§9.5 Brent path: normal controls and a deterministic weak-information case', () => {
  const DECAY = 'first-order-decay';
  const CONSEC = 'consecutive-first-order';

  it('a normal first-order-decay fit stays ok (Brent path, no new warning)', () => {
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const dataset = makeDataset(
      'decay-normal', ic, [0, 1, 2, 4, 6, 10, 15, 20, 30, 40],
      ['A', 'B'], ['A', 'B'],
      (el) => { const a = Math.exp(-0.15 * el); return { A: a, B: 1 - a }; },
    );
    const fit = fitOf(dataset, DECAY, ic, { k: 0.05 });
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(fit.quality.trustworthy).toBe(true);
    expect(fit.warnings.some((w) => w.includes('相对标准误'))).toBe(false);
    expect(Math.abs(fit.params.k - 0.15) / 0.15).toBeLessThanOrEqual(1e-3);
  });

  it('a normal consecutive-first-order fit stays ok (LM path control)', () => {
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
    const k1 = 0.2;
    const k2 = 0.05;
    const dataset = makeDataset(
      'consec-normal', ic, [0, 1, 2, 4, 6, 10, 15, 20, 30, 40, 50],
      ['A', 'B', 'C'], ['A', 'B', 'C'],
      (el) => {
        const a = Math.exp(-k1 * el);
        const b = (k1 / (k2 - k1)) * (Math.exp(-k1 * el) - Math.exp(-k2 * el));
        return { A: a, B: b, C: 1 - a - b };
      },
    );
    const fit = fitOf(dataset, CONSEC, ic, { k1: 0.1, k2: 0.2 });
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(fit.warnings.some((w) => w.includes('相对标准误'))).toBe(false);
    expect(Math.abs(fit.params.k1 - k1) / k1).toBeLessThanOrEqual(1e-3);
    expect(Math.abs(fit.params.k2 - k2) / k2).toBeLessThanOrEqual(1e-3);
  });

  it('deterministic weak-information decay: finite positive interior k, R >= 1, Brent suspect', () => {
    // Pre-registered construction (deterministic, no seed search): t = 0..4,
    // k_true = 0.002, offsets 0.01*[2,-1,-2,-1,2] are orthogonal to both the
    // constant and the linear trend (Σoff = Σoff·t = 0), so k_hat ≈ 0.002
    // stays interior and positive. SSE ≈ 14e-4, s² ≈ 3.5e-4, Σsens² ≈ Σt² = 30
    // => SE ≈ 0.0034, R ≈ 1.7 >= 1. R² ≈ signal-var/(signal-var+s²) > 0 (small
    // but positive), so the case is a well-defined suspect, NOT R²-invalid.
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const off: Record<number, number> = { 0: 0.02, 1: -0.01, 2: -0.02, 3: -0.01, 4: 0.02 };
    const dataset = makeDataset(
      'decay-weak', ic, [0, 1, 2, 3, 4], ['A', 'B'], ['A'],
      (el) => { const a = Math.exp(-0.002 * el) + off[el]; return { A: a, B: 1 - a }; },
    );
    const fit = fitOf(dataset, DECAY, ic, { k: 0.05 });
    expect(fit.converged).toBe(true);
    expect(fit.params.k).toBeGreaterThan(1e-6);
    expect(fit.params.k).toBeLessThan(1e3);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.metrics.r2).not.toBeNull();
    expect(fit.metrics.r2 ?? -1).toBeGreaterThanOrEqual(0);
    const se = fit.uncertainty.params.k.standardError;
    expect(se).not.toBeNull();
    if (se === null) return;
    expect(se / Math.abs(fit.params.k)).toBeGreaterThanOrEqual(1);
    expect(fit.quality.status).toBe('suspect');
    expect(fit.quality.trustworthy).toBe(false);
    expect(fit.warnings.some((w) => w.includes('相对标准误'))).toBe(true);
  });
});