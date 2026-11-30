/**
 * P5-1 S5 §6: Worker integration verification for the registered M1
 * (reversible-first-order) and M2 (parallel-first-order) models.
 *
 * Three evidence layers, kept strictly separate (§6):
 *  1. Independent scientific reference — covered by p5FisherModels.test.ts and
 *     the S4 frozen gates/recovery files, NOT re-asserted here.
 *  2. Direct-call ↔ Worker-message parity — this file: the REAL handlers
 *     (handleBootstrapRequest / handleSamplingRequest) run the REAL engine
 *     (bootstrapUncertainty / optimizeSampling); worker-path results must
 *     equal direct-call results exactly (elapsedMs excluded — metadata only).
 *  3. Real-browser worker startup — S6 (browser acceptance), NOT authorized
 *     this round and NOT simulated here: node handler tests pass object
 *     references (no structured clone). Clone behavior is a browser fact.
 *
 * §6.1 BOUNDARY (honest reporting): there is NO dedicated fit worker in this
 * codebase. fitModel runs on the MAIN thread (stores/actions.ts); the only
 * worker entries are bootstrap.worker.ts and sampling.worker.ts (asserted
 * below by directory scan). "Fit under a worker" therefore exists only as the
 * bootstrap refit path: handleBootstrapRequest → bootstrapUncertainty →
 * internal fitModel → registry getModel. W1a/W1b assert that path produces
 * real per-replicate fit parameters keyed exactly in registry declaration
 * order — no new production surface is introduced to fabricate a fit worker.
 *
 * Conventions: pure injectable handlers with REAL engine functions (never a
 * mocked algorithm); existing FakeWorker / SamplingFakeWorker doubles for the
 * client transport layer (W4), where the posted request is piped through the
 * real handler + real engine and the real responses are emitted back — no
 * fake response is ever accepted as passing integration. Stub runners appear
 * ONLY in explicitly labeled message-contract tests (throw → WORKER_INTERNAL_
 * ERROR), following bootstrapWorkerCore.test.ts. No store is touched, so no
 * state save/restore is needed.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  fitModel,
  gaussian,
  getModel,
  mulberry32,
  optimizeSampling,
  type BootstrapConfig,
  type BootstrapInput,
  type BootstrapResult,
  type DataPoint,
  type EngineError,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
  type SamplingDesignConfig,
  type SamplingDesignResult,
  type SpeciesId,
} from '@/engine';
import { handleBootstrapRequest, type BootstrapRunFn } from './bootstrapWorkerCore';
import { handleSamplingRequest, type SamplingRunFn } from './samplingWorkerCore';
import {
  type BootstrapProgressMessage,
  type BootstrapWorkerResponse,
} from './bootstrapProtocol';
import {
  isSamplingWorkerResponse,
  type SamplingWorkerResponse,
} from './samplingProtocol';
import { BootstrapClient } from './bootstrapClient';
import { SamplingClient } from './samplingClient';
import { FakeWorker } from './fakeWorker';
import { SamplingFakeWorker } from './samplingFakeWorker';

const M1 = 'reversible-first-order';
const M2 = 'parallel-first-order';

const T_REL = 1e-12;

function expectRel(actual: number, expected: number, tol = T_REL): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol * Math.max(Math.abs(expected), 1e-300));
}

// ---------------------------------------------------------------------------
// Fixtures (gates conventions; identical RNG draw order per point: species in
// declared observed order). Frozen probe actuals are annotated per test.
// ---------------------------------------------------------------------------

function m1At(el: number, kf: number, kr: number, a0: number, b0: number): Record<SpeciesId, number> {
  const total = a0 + b0;
  const lambda = kf + kr;
  const aEq = (kr / lambda) * total;
  const a = aEq + (a0 - aEq) * Math.exp(-lambda * el);
  return { A: a, B: total - a };
}

function m2At(el: number, k1: number, k2: number, a0: number, b0: number, c0: number): Record<SpeciesId, number> {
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
    id: `p5-s5-worker-${id}`,
    name: `P5 S5 worker ${id}`,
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
): FitResult {
  const res = fitModel(dataset, {
    modelId,
    initialState: ic,
    optimizer: { initialParams: initial, multiStart: 1, seed: 42 },
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

/** Small parametric config so the worker round-trip stays fast; the frozen
 * S4 gates downstream actuals use the same shape. */
const BOOT_CFG: BootstrapConfig = { method: 'parametric', nResamples: 3, seed: 7, minSuccessful: 2 };

const M1_IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const M1_GRID = [0, 0.5, 1, 2, 4, 6, 10, 16, 24, 32, 40];
const M2_IC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const M2_GRID = [0, 1, 2, 4, 6, 10, 15, 20, 30, 40, 50];
const EQ_IC: InitialState = { t0: 0, values: { A: 0.125, B: 0.25 } };
const EQ_GRID = [0, 1, 2, 5, 10, 20];

/** W1a: well-posed noisy M1 (frozen probe: fit ok, bootstrap 3/3 reliable). */
function w1aFixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('w1a', M1_IC, M1_GRID, ['A', 'B'], ['A', 'B'], (el) => m1At(el, 0.2, 0.05, 1, 0), 0.002, 41);
  return { dataset, fit: fitOf(dataset, M1, M1_IC, { kf: 0.05, kr: 0.2 }) };
}

/** W1b: well-posed noisy M2 (frozen probe: fit ok, bootstrap 3/3 reliable). */
function w1bFixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('w1b', M2_IC, M2_GRID, ['A', 'B', 'C'], ['A', 'B', 'C'], (el) => m2At(el, 0.06, 0.02, 1, 0, 0), 0.002, 43);
  return { dataset, fit: fitOf(dataset, M2, M2_IC, { k1: 0.2, k2: 0.15 }) };
}

/** W1c: gates Seed-202 near-equilibrium suspect fit (frozen: 2/3 success, unreliable). */
function seed202Fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const ic: InitialState = { t0: 0, values: { A: 0.13, B: 0.245 } };
  const dataset = makeDataset(
    'w1c', ic, EQ_GRID, ['A', 'B'], ['A', 'B'],
    (el) => m1At(el, 0.25, 0.125, 0.13, 0.245), 0.005, 202,
  );
  return { dataset, fit: fitOf(dataset, M1, ic, { kf: 0.25, kr: 0.125 }) };
}

/** W1d: gates exact-equilibrium off-start fit (frozen: invalid, unidentifiable). */
function eqOffFixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = makeDataset('w1d', EQ_IC, EQ_GRID, ['A', 'B'], ['A', 'B'], (el) => m1At(el, 0.25, 0.125, 0.125, 0.25));
  return { dataset, fit: fitOf(dataset, M1, EQ_IC, { kf: 0.05, kr: 0.4 }) };
}

// ---------------------------------------------------------------------------
// Handler drivers: REAL handler + REAL engine, collecting every posted message.
// ---------------------------------------------------------------------------

function collectBootstrap(input: BootstrapInput, run: BootstrapRunFn = bootstrapUncertainty, taskId = 1): BootstrapWorkerResponse[] {
  const posted: BootstrapWorkerResponse[] = [];
  handleBootstrapRequest({ type: 'run', taskId, input }, (r) => posted.push(r), run);
  return posted;
}

function collectSampling(input: SamplingDesignConfig, run: SamplingRunFn = optimizeSampling, taskId = 1): SamplingWorkerResponse[] {
  const posted: SamplingWorkerResponse[] = [];
  handleSamplingRequest({ type: 'run', taskId, input }, (r) => posted.push(r), run);
  return posted;
}

function bootstrapDone(posted: BootstrapWorkerResponse[]): BootstrapResult {
  const last = posted[posted.length - 1];
  expect(last).toBeDefined();
  expect(last.type).toBe('done');
  if (last.type !== 'done') throw new Error('unreachable: expected done message');
  return last.result;
}

function samplingDone(posted: SamplingWorkerResponse[]): SamplingDesignResult {
  expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
  const last = posted[posted.length - 1];
  if (last.type !== 'done') throw new Error('unreachable: expected done message');
  return last.result;
}

/** elapsedMs is wall-clock metadata, excluded from reproducibility (existing convention). */
function stripElapsed(result: BootstrapResult): Omit<BootstrapResult, 'elapsedMs'> {
  const { elapsedMs: _drop, ...rest } = result;
  return rest;
}

function directBootstrap(input: BootstrapInput): BootstrapResult {
  const res = bootstrapUncertainty(input, () => {});
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function registryParamIds(modelId: string): string[] {
  const res = getModel(modelId);
  if (!res.ok) throw new Error(res.error.message);
  return res.value.parameters.map((p) => p.id);
}

// ---------------------------------------------------------------------------
// W1 (§6.1/§6.2): bootstrap worker — real handler, real engine, real refits
// ---------------------------------------------------------------------------

describe('P5-1 S5 W1: bootstrap worker real-engine integration (fit-in-worker boundary)', () => {
  it('W1-0 boundary: the worker entries include bootstrap, comparison, profile and sampling — no dedicated fit worker exists', () => {
    // §6.1 honest boundary: fitModel runs on the main thread (stores/actions.ts);
    // a "fit worker" exists only as the bootstrap refit path asserted in W1a/W1b.
    // P6-1 adds a dedicated COMPARISON worker (a fit sweep over candidates), and
    // P6-2 adds a PROFILE worker; neither is a standalone fit worker. Real-browser startup is S6 evidence.
    const workersDir = fileURLToPath(new URL('.', import.meta.url));
    const entries = fs.readdirSync(workersDir).filter((f) => f.endsWith('.worker.ts')).sort();
    expect(entries).toEqual(['bootstrap.worker.ts', 'comparison.worker.ts', 'profile.worker.ts', 'sampling.worker.ts']);
    // The refit path resolves models through the real registry.
    expect(registryParamIds(M1)).toEqual(['kf', 'kr']);
    expect(registryParamIds(M2)).toEqual(['k1', 'k2']);
  });

  it('W1a M1 well-posed: worker parity, 3 progress ticks, 3/3 reliable, refit params in registry order', () => {
    const { dataset, fit } = w1aFixture();
    expect(fit.quality.status).toBe('ok');
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    const posted = collectBootstrap(input);
    const progress = posted.filter((m): m is BootstrapProgressMessage => m.type === 'progress');
    // Real per-replicate progress: one tick per replicate (existing convention).
    expect(progress.map((m) => [m.taskId, m.completed, m.total])).toEqual([
      [1, 1, 3], [1, 2, 3], [1, 3, 3],
    ]);

    const workerResult = bootstrapDone(posted);
    // Parity with the direct call (elapsedMs excluded).
    expect(stripElapsed(workerResult)).toEqual(stripElapsed(directBootstrap(input)));

    // Frozen probe actuals (parametric / 3 / seed 7 / minSuccessful 2).
    const r = workerResult;
    expect(r.status).toBe('completed');
    expect(r.method).toBe('parametric');
    expect(r.confidence).toBe(0.95);
    expect(r.seed).toBe(7);
    expect(r.nResamples).toBe(3);
    expect(r.nAttempted).toBe(3);
    expect(r.nSuccessful).toBe(3);
    expect(r.nFailed).toBe(0);
    expect(r.failureCounts).toEqual({});
    expect(r.intervalsReliable).toBe(true);
    expect(r.reliability.status).toBe('reliable');
    expect(r.reliability.reasons).toEqual([]);
    expect(r.reliability.suspectOriginalFit).toBe(false);
    expect(r.reliability.samplingAdequate).toBe(true);
    expect(r.reliability.boundHitRisk).toBe(false);
    expect(r.reliability.noiseScaleProvenance).toBe('residual-measurement');

    // Fit-in-worker: every replicate ran the real fitModel through the registry.
    expect(r.replicates).toHaveLength(3);
    for (const rep of r.replicates) {
      expect(rep.status).toBe('success');
      expect(rep.converged).toBe(true);
      expect(rep.params).not.toBeNull();
      expect(Object.keys(rep.params ?? {})).toEqual(registryParamIds(M1));
    }
    expect(r.parameters.map((p) => p.id)).toEqual(['kf', 'kr']);
    for (const p of r.parameters) {
      expect(p.n).toBe(3);
      expect(p.estimate).toBe(fit.params[p.id]);
      expect(p.ci).not.toBeNull();
      expect(p.ci?.[0]).toBeLessThanOrEqual(p.ci?.[1] ?? Number.NaN);
    }

    // Reproducibility: a second identical handler run yields the same body.
    const again = bootstrapDone(collectBootstrap(input));
    expect(stripElapsed(again)).toEqual(stripElapsed(r));
  });

  it('W1b M2 well-posed: worker parity, reliable intervals, registry-ordered refit params', () => {
    const { dataset, fit } = w1bFixture();
    expect(fit.quality.status).toBe('ok');
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    const posted = collectBootstrap(input);
    expect(posted.filter((m) => m.type === 'progress')).toHaveLength(3);
    const r = bootstrapDone(posted);
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    // Frozen probe actuals.
    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(3);
    expect(r.nSuccessful).toBe(3);
    expect(r.reliability.status).toBe('reliable');
    expect(r.reliability.noiseScaleProvenance).toBe('residual-measurement');
    expect(r.intervalsReliable).toBe(true);
    for (const rep of r.replicates) {
      expect(rep.status).toBe('success');
      expect(Object.keys(rep.params ?? {})).toEqual(registryParamIds(M2));
    }
    expect(r.parameters.map((p) => p.id)).toEqual(['k1', 'k2']);
    for (const p of r.parameters) {
      expect(p.ci).not.toBeNull();
      expect(p.estimate).toBe(fit.params[p.id]);
    }
    const again = bootstrapDone(collectBootstrap(input));
    expect(stripElapsed(again)).toEqual(stripElapsed(r));
  });

  it('W1c Seed-202 suspect fit: suspect inheritance and unreliable status pass through the worker faithfully', () => {
    const { dataset, fit } = seed202Fixture();
    // Frozen gates actuals for this fixture.
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('suspect');
    expectRel(fit.params.kf, 0.05055542279907373);
    expectRel(fit.params.kr, 0.02644594047199808);

    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };
    const posted = collectBootstrap(input);
    const r = bootstrapDone(posted);
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    // Frozen gates/probe actuals: 2/3 success (< warnSuccessRate 0.9).
    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(3);
    expect(r.nSuccessful).toBe(2);
    expect(r.nFailed).toBe(1);
    expect(r.successRate).toBe(2 / 3);
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('unreliable');
    expect(r.reliability.suspectOriginalFit).toBe(true);
    expect(r.reliability.samplingAdequate).toBe(false);
    expect(r.reliability.reasons).toContain('suspect-original-fit');
    expect(r.reliability.reasons).toContain('low-success-rate');
    // The S4-frozen relative-SE caution text is inherited verbatim.
    expect(r.warnings.some((w) => w.includes('相对标准误'))).toBe(true);
    expect(r.parameters.map((p) => p.id)).toEqual(['kf', 'kr']);
    for (const p of r.parameters) expect(p.n).toBe(2);

    const again = bootstrapDone(collectBootstrap(input));
    expect(stripElapsed(again)).toEqual(stripElapsed(r));
  });

  it('W1d exact-equilibrium off-start fit: not-executed/unidentifiable passes through with zero workers of resampling', () => {
    const { dataset, fit } = eqOffFixture();
    // Real fit actuals (frozen probe): converged but scientifically invalid.
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('invalid');
    expect(fit.uncertainty.identifiable).toBe(false);
    expect(fit.uncertainty.rank).toBe(1);

    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };
    const posted = collectBootstrap(input);
    // Pre-check refuses BEFORE any replicate: no progress messages at all.
    expect(posted.map((m) => m.type)).toEqual(['done']);
    const r = bootstrapDone(posted);
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    // Frozen probe actuals.
    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('unidentifiable');
    expect(r.nAttempted).toBe(0);
    expect(r.nSuccessful).toBe(0);
    expect(r.successRate).toBe(0);
    expect(r.replicates).toEqual([]);
    expect(r.parameters).toEqual([]);
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('not-executed');
    expect(r.reliability.reasons).toEqual(['not-executed']);
    expect(r.reliability.noiseScaleProvenance).toBe('not-assessed');
  });

  it('W1e message contract: malformed ignored; stub throw → WORKER_INTERNAL_ERROR; real engine errors pass through', () => {
    const { dataset, fit } = w1aFixture();
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    // Malformed messages are ignored (shape guard only; nothing posted).
    const malformed: unknown[] = [
      null, undefined, 'run', 42, {}, { type: 'run' }, { type: 'run', taskId: 1 },
      { type: 'run', taskId: 1.5, input: { dataset, fit, config: BOOT_CFG } },
      { type: 'start', taskId: 1, input: { dataset, fit, config: BOOT_CFG } },
      { type: 'run', taskId: 1, input: { dataset, fit } },
    ];
    for (const msg of malformed) {
      const posted: BootstrapWorkerResponse[] = [];
      handleBootstrapRequest(msg, (r) => posted.push(r), bootstrapUncertainty);
      expect(posted, `malformed ${JSON.stringify(msg) ?? String(msg)}`).toEqual([]);
    }

    // LABELED message-contract test (existing convention): stub runner throw.
    const thrown: BootstrapWorkerResponse[] = [];
    handleBootstrapRequest(
      { type: 'run', taskId: 5, input },
      (r) => thrown.push(r),
      () => { throw new Error('boom'); },
    );
    expect(thrown).toHaveLength(1);
    const err = thrown[0];
    expect(err.type).toBe('error');
    if (err.type !== 'error') throw new Error('unreachable');
    expect(err.taskId).toBe(5);
    expect(err.error.code).toBe('WORKER_INTERNAL_ERROR');
    expect(err.error.message).toBe('boom');

    // REAL engine error passthrough 1: invalid config (nResamples = 0).
    const badCfgPosted = collectBootstrap({ dataset, fit, config: { ...BOOT_CFG, nResamples: 0 } });
    expect(badCfgPosted).toHaveLength(1);
    expect(badCfgPosted[0].type).toBe('error');
    if (badCfgPosted[0].type !== 'error') throw new Error('unreachable');
    expect(badCfgPosted[0].error.code).toBe('FIT_CONFIG_INVALID');

    // REAL engine error passthrough 2: dataset/fit mismatch is detected by the
    // engine's own consistency validation (fit from a different dataset).
    const other = seed202Fixture();
    const mismatchPosted = collectBootstrap({ dataset, fit: other.fit, config: BOOT_CFG });
    expect(mismatchPosted).toHaveLength(1);
    if (mismatchPosted[0].type !== 'error') throw new Error('unreachable: expected error');
    expect(mismatchPosted[0].error.code).toBe('BOOTSTRAP_INPUT_MISMATCH');

    // Phase 7: the residual method is implemented and the worker forwards it to
    // the real engine (it returns a done response labeled 'residual', not an
    // error). Engine-side refusals still surface as not-executed results.
    const residualPosted = collectBootstrap({
      dataset,
      fit,
      config: { ...BOOT_CFG, method: 'residual' },
    });
    expect(residualPosted.filter((m) => m.type === 'error')).toHaveLength(0);
    expect(residualPosted.some((m) => m.type === 'progress')).toBe(true);
    const residualResult = bootstrapDone(residualPosted);
    expect(residualResult.method).toBe('residual');
    expect(residualResult.status).toBe('completed');
    expect(residualResult.nAttempted).toBe(BOOT_CFG.nResamples);
  });
});

// ---------------------------------------------------------------------------
// W3 (§6.3): sampling worker — parity, provenance, rank-deficient honesty
// ---------------------------------------------------------------------------

const SAMP_M1: SamplingDesignConfig = {
  modelId: M1,
  initialState: M1_IC,
  params: { kf: 0.25, kr: 0.125 },
  observedSpecies: ['A', 'B'],
  sigma: { A: 0.01, B: 0.02 },
  tRange: [0, 20],
  budget: 3,
  candidateCount: 6,
};

const SAMP_EQ: SamplingDesignConfig = {
  modelId: M1,
  initialState: EQ_IC,
  params: { kf: 0.25, kr: 0.125 },
  observedSpecies: ['A', 'B'],
  sigma: { A: 0.01, B: 0.02 },
  tRange: [0, 20],
  budget: 4,
  candidateCount: 8,
};

function directSampling(input: SamplingDesignConfig): SamplingDesignResult {
  const res = optimizeSampling(input);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

describe('P5-1 S5 W3: sampling worker real-engine integration', () => {
  it('W3a well-posed M1 design: started+done, exact parity with the direct call, full provenance', () => {
    const posted = collectSampling(SAMP_M1);
    expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
    expect(posted[0]).toEqual({ type: 'started', taskId: 1 });
    const doneMsg = posted[1];
    // The real done message passes the real protocol response guard.
    expect(isSamplingWorkerResponse(doneMsg)).toBe(true);

    const worker = samplingDone(posted);
    const direct = directSampling(SAMP_M1);
    // Exact parity: same object graph (SamplingDesignResult has no elapsedMs).
    expect(worker).toEqual(direct);

    // Frozen probe actuals (identical config to p5FisherModels D2).
    expect(worker.times).toEqual([4, 16, 20]);
    expectRel(worker.criterion, 13.504940653496831);
    expect(worker.fisher.logDeterminant).toBe(worker.criterion);
    expect(worker.fisher.rank).toBe(2);
    expect(worker.baseline.times).toEqual([0, 12, 20]);
    expect(worker.baseline.logDeterminantValid).toBe(true);
    expectRel(worker.improvementOverBaseline ?? Number.NaN, 4.621347616722293);
    expect(worker.warnings.some((w) => w.includes('秩亏'))).toBe(false);

    // Provenance fields echo the REQUEST (not fabricated).
    const d = worker.diagnostics;
    expect(d.parameterIds).toEqual(['kf', 'kr']);
    expect(d.observedSpecies).toEqual(['A', 'B']);
    expect(d.candidateCount).toBe(6);
    expect(d.budget).toBe(3);
    expect(d.minTimeSeparation).toBe(0);
    expect(d.tRange).toEqual([0, 20]);
    expect(d.startsTried).toBe(2);
    expect(d.iterations).toBe(1);
    expect(d.evaluations).toBe(53);
    expect(d.termination).toBe('no-improvement');
    expect(worker.assumptions.length).toBeGreaterThan(0);

    // Reproducibility: second handler run identical.
    expect(samplingDone(collectSampling(SAMP_M1))).toEqual(worker);
  });

  it('W3b rank-deficient equilibrium design: −Infinity survives the protocol; JSON null is a serialization fact, not the engine', () => {
    const posted = collectSampling(SAMP_EQ);
    const worker = samplingDone(posted);
    expect(worker).toEqual(directSampling(SAMP_EQ));
    // The protocol guard explicitly accepts legitimate non-finite numbers.
    expect(isSamplingWorkerResponse(posted[1])).toBe(true);

    // Frozen probe actuals (identical config to p5FisherModels D4a).
    expect(worker.times).toEqual([11.428571428571427, 14.285714285714286, 17.142857142857142, 20]);
    expect(worker.criterion).toBe(-Infinity);
    expect(worker.fisher.logDeterminant).toBe(-Infinity);
    expect(worker.fisher.conditionNumber).toBe(Infinity);
    expect(worker.fisher.rank).toBe(1);
    expect(worker.fisher.logDeterminantValid).toBe(false);
    expect(worker.fisher.identifiable).toBe(false);
    expect(worker.baseline.logDeterminant).toBe(-Infinity);
    expect(worker.improvementOverBaseline).toBeNull();
    expect(worker.warnings.some((w) => w.includes('秩亏'))).toBe(true);
    expect(worker.warnings.some((w) => w.includes('所有初始方案'))).toBe(true);

    // Attribution boundary (§6.3): JSON.stringify maps ±Infinity → null. That
    // is JSON semantics (the export layer documents it via
    // SAMPLING_NULL_SEMANTICS) — the worker protocol result above PRESERVES
    // −Infinity, and the null must never be attributed to the engine.
    const json = JSON.parse(JSON.stringify({ c: worker.criterion })) as { c: number | null };
    expect(json.c).toBeNull();
  });

  it('W3c illegal inputs: shape guard vs real engine codes; exactly one terminal; stub throw contract', () => {
    // Shape-guard layer: sigma absent entirely → the request never reaches the
    // engine; the message is silently ignored (guard is shape-only by design).
    const noSigma = { ...SAMP_M1 } as Partial<SamplingDesignConfig>;
    delete noSigma.sigma;
    expect(collectSampling(noSigma as SamplingDesignConfig)).toEqual([]);

    // Malformed messages ignored.
    for (const msg of [null, undefined, 'run', {}, { type: 'run' }, { type: 'run', taskId: 1 }]) {
      const posted: SamplingWorkerResponse[] = [];
      handleSamplingRequest(msg, (r) => posted.push(r), optimizeSampling);
      expect(posted).toEqual([]);
    }

    // REAL engine code: unknown model (passes the shape guard, fails validation).
    const unknown = collectSampling({ ...SAMP_M1, modelId: 'no-such-model' });
    expect(unknown.map((m) => m.type)).toEqual(['started', 'error']);
    if (unknown[1].type !== 'error') throw new Error('unreachable');
    expect(unknown[1].error.code).toBe('MODEL_UNKNOWN');
    expect(isSamplingWorkerResponse(unknown[1])).toBe(true);

    // REAL engine code: declared but illegal sigma (zero) → FIT_WEIGHTS_INVALID.
    const zeroSigma = collectSampling({ ...SAMP_M1, sigma: { A: 0, B: 0.02 } });
    expect(zeroSigma.map((m) => m.type)).toEqual(['started', 'error']);
    if (zeroSigma[1].type !== 'error') throw new Error('unreachable');
    expect(zeroSigma[1].error.code).toBe('FIT_WEIGHTS_INVALID');

    // LABELED message-contract test (existing convention): stub runner throw
    // yields started + exactly ONE terminal error (settled flag).
    const thrown = collectSampling(SAMP_M1, () => { throw new Error('bang'); });
    expect(thrown.map((m) => m.type)).toEqual(['started', 'error']);
    if (thrown[1].type !== 'error') throw new Error('unreachable');
    expect(thrown[1].error.code).toBe('WORKER_INTERNAL_ERROR');
    expect(thrown[1].error.message).toBe('bang');

    // Exactly one terminal on the success path too.
    expect(collectSampling(SAMP_M1)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// W4 (§6.4): client transport adapters with REAL handler/engine round-trips
// ---------------------------------------------------------------------------

describe('P5-1 S5 W4: client adapters pipe real requests through real handlers', () => {
  it('W4a SamplingClient round-trip: posted request → real handler → emitted responses → callbacks', () => {
    const fake = new SamplingFakeWorker();
    const events: string[] = [];
    let startedId: number | null = null;
    let doneId: number | null = null;
    let doneResult: SamplingDesignResult | null = null;
    const client = new SamplingClient(
      {
        onStarted: (id) => { startedId = id; events.push('started'); },
        onDone: (id, res) => { doneId = id; doneResult = res; events.push('done'); },
        onError: (_id, err) => { events.push(`error:${err.code}`); },
      },
      () => fake,
    );

    client.start(7, SAMP_M1);
    expect(client.runningTaskId).toBe(7);
    expect(fake.posted).toEqual([{ type: 'run', taskId: 7, input: SAMP_M1 }]);

    // Pipe the REAL posted request through the REAL handler + REAL engine and
    // emit the REAL responses back through the transport double.
    const replies: SamplingWorkerResponse[] = [];
    handleSamplingRequest(fake.posted[0], (r) => replies.push(r), optimizeSampling);
    expect(replies.map((m) => m.taskId)).toEqual([7, 7]);
    for (const r of replies) fake.emit(r);

    expect(events).toEqual(['started', 'done']);
    expect(startedId).toBe(7);
    expect(doneId).toBe(7);
    expect(doneResult).toEqual(directSampling(SAMP_M1));
    // Done terminates the worker (fresh-worker-per-task lifecycle).
    expect(fake.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('W4b SamplingClient cancel + stale emission: terminated worker results are never delivered', () => {
    const fake = new SamplingFakeWorker();
    const events: string[] = [];
    const client = new SamplingClient(
      {
        onStarted: () => events.push('started'),
        onDone: () => events.push('done'),
        onError: (_id, err) => events.push(`error:${err.code}`),
      },
      () => fake,
    );
    client.start(8, SAMP_M1);
    expect(events).toEqual([]); // 'started' arrives only via emit; nothing emitted yet
    client.cancel();
    expect(client.runningTaskId).toBeNull();
    expect(fake.terminateCalls).toBe(1);
    // A stale worker's late messages (even with the SAME taskId) are rejected:
    // the handlers were detached at terminate().
    fake.emit({ type: 'started', taskId: 8 });
    fake.emit({ type: 'done', taskId: 8, result: directSampling(SAMP_M1) });
    expect(events).toEqual([]);
  });

  it('W4c SamplingClient transport failures map to WORKER_INTERNAL_ERROR exactly once', () => {
    // postMessage throws synchronously (e.g. DataCloneError simulation).
    const fake = new SamplingFakeWorker();
    fake.throwOnPost = new Error('DataCloneError sim');
    const errors: EngineError[] = [];
    const client = new SamplingClient(
      { onStarted: () => {}, onDone: () => {}, onError: (_id, err) => errors.push(err) },
      () => fake,
    );
    client.start(9, SAMP_M1);
    expect(errors).toEqual([{ code: 'WORKER_INTERNAL_ERROR', message: 'DataCloneError sim' }]);
    expect(client.runningTaskId).toBeNull();
    expect(fake.terminateCalls).toBe(1);

    // onmessageerror path.
    const fake2 = new SamplingFakeWorker();
    const errors2: EngineError[] = [];
    const client2 = new SamplingClient(
      { onStarted: () => {}, onDone: () => {}, onError: (_id, err) => errors2.push(err) },
      () => fake2,
    );
    client2.start(10, SAMP_M1);
    fake2.emitMessageError('bad bytes');
    expect(errors2).toEqual([{ code: 'WORKER_INTERNAL_ERROR', message: 'bad bytes' }]);
    expect(client2.runningTaskId).toBeNull();
    expect(fake2.terminateCalls).toBe(1);
    // A late real done after the failure is rejected (task already ended).
    const replies: SamplingWorkerResponse[] = [];
    handleSamplingRequest(fake2.posted[0], (r) => replies.push(r), optimizeSampling);
    for (const r of replies) fake2.emit(r);
    expect(errors2).toHaveLength(1);
  });

  it('W4d BootstrapClient round-trip: real progress throttling path, done parity, stale taskId rejected', () => {
    const { dataset, fit } = w1aFixture();
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };
    const fake = new FakeWorker();
    const progress: Array<[number, number, number]> = [];
    let doneResult: BootstrapResult | null = null;
    const client = new BootstrapClient(
      {
        onProgress: (id, c, t) => progress.push([id, c, t]),
        onDone: (_id, res) => { doneResult = res; },
        onError: () => {},
      },
      () => fake,
    );

    client.start(3, input);
    expect(client.runningTaskId).toBe(3);
    expect(fake.posted).toEqual([{ type: 'run', taskId: 3, input }]);

    const replies: BootstrapWorkerResponse[] = [];
    handleBootstrapRequest(fake.posted[0], (r) => replies.push(r), bootstrapUncertainty);
    // 3 replicates ⇒ 3 progress ticks; throttling step = max(1, floor(3/200)) = 1,
    // so every real tick is forwarded.
    expect(replies.filter((m) => m.type === 'progress')).toHaveLength(3);
    for (const r of replies) fake.emit(r);

    expect(progress).toEqual([[3, 1, 3], [3, 2, 3], [3, 3, 3]]);
    expect(doneResult).not.toBeNull();
    // tsc narrows callback-assigned closures to their initializer; the guard
    // restores a usable type without an unsound cast.
    if (doneResult === null) throw new Error('W4d: expected a done result');
    expect(stripElapsed(doneResult)).toEqual(stripElapsed(directBootstrap(input)));
    expect(fake.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();

    // Stale-taskId guard: a done from an OLD task is rejected after completion.
    const before = doneResult;
    fake.emit({ type: 'done', taskId: 99, result: directBootstrap(input) });
    expect(doneResult).toBe(before);
  });
});
