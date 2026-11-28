/**
 * P5-2 C3-2.4 — M6 (A + B ⇌ C) Bootstrap and Worker integration.
 *
 * Evidence layers, deliberately separate:
 *  1. Independent science — the M6 sensitivities and Fisher matrices are
 *     validated against the frozen C2/high-precision reference fixtures in
 *     p5C32BimolecularFitting / IdentifiabilityUncertainty / FisherDesign.
 *     NOT re-proven here.
 *  2. Bootstrap on M6 — REAL bootstrapUncertainty drives REAL per-replicate
 *     fitModel calls through the REAL registry; replicate estimates must be
 *     keyed exactly ['kf','kr'], failures must be recorded (never dropped),
 *     and pre-check refusals must stay 'not-executed' with zero resampling.
 *  3. Worker — REAL handlers (handleBootstrapRequest / handleSamplingRequest)
 *     run the REAL engine; worker-path results must equal the direct-call
 *     results exactly (elapsedMs is wall-clock metadata, excluded). The
 *     sampling worker receives modelId / kf,kr / initial state / sigma / time
 *     range through the existing transport contract and returns the M6 plan.
 *
 * Errors are exercised through the existing paths, never bypassed: malformed
 * messages are ignored by the shape guard (existing convention), an unknown
 * model reaches getModel and returns MODEL_UNKNOWN, invalid config returns
 * FIT_CONFIG_INVALID, and a stub runner throw maps to WORKER_INTERNAL_ERROR
 * (labeled message-contract test only).
 *
 * Frozen probe actuals (deterministic, captured before these gates were
 * written; parametric / nResamples=5 / seed=7 / minSuccessful=3 on the fixture
 * cards with the SAME seeded noise as C3-2.1):
 *  - f1-forward-dense, sd=0.002, data seed 7: fit ok; 5/5 success, rate 1,
 *    reliable, residual-measurement; SE(kf)=0.0011553687634967328,
 *    SE(kr)=0.00032588672384941785; replicate seeds
 *    [432272186,1558470446,2547543288,1912241634,1652522330].
 *  - f5-near-equilibrium, sd=0.002, seed 7: fit ok; 4/5 success (one
 *    'invalid-quality'), rate 0.8, unreliable ['low-success-rate'], intervals
 *    suppressed as reliable=false though n=4 CIs are emitted.
 *  - f8-dilute, sd=2e-6, seed 7: original fit 'suspect'; 4/5 success (one
 *    'invalid-quality'), unreliable ['low-success-rate','suspect-original-fit'].
 *  - f6 exact-equilibrium constant data with an off-manifold start
 *    (A0=0.5+1e-6, multiStart=3): converged but quality invalid, rank 1 =>
 *    bootstrap refuses 'unidentifiable', nAttempted=0.
 *  - M6 sampling plan (kf=0.5, kr=0.02, A0=1, B0=0.8, C0=0, all sigma=0.01,
 *    t∈[0,40], budget 3, candidateCount 21): times [2,38,40],
 *    criterion=12.732371120833218, improvement=5.922418731672539,
 *    rank 2, condition 8.901598855159822, baseline [0,20,40]
 *    (logDet 6.809952389160679), 1 exchange iteration / 278 evaluations.
 */
import { readFileSync } from 'node:fs';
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
  type ExperimentDataset,
  type FitResult,
  type InitialState,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { handleBootstrapRequest } from './bootstrapWorkerCore';
import { handleSamplingRequest } from './samplingWorkerCore';
import type { BootstrapProgressMessage, BootstrapWorkerResponse } from './bootstrapProtocol';
import { isSamplingWorkerResponse, type SamplingWorkerResponse } from './samplingProtocol';
import { BootstrapClient } from './bootstrapClient';
import { SamplingClient } from './samplingClient';
import { FakeWorker } from './fakeWorker';
import { SamplingFakeWorker } from './samplingFakeWorker';

const M6 = 'reversible-bimolecular';
const SPECIES = ['A', 'B', 'C'] as const;
const T_REL = 1e-12;

interface Row {
  t: string;
  A: string;
  B: string;
  C: string;
}
interface Card {
  id: string;
  kf: string;
  kr: string;
  A0: string;
  B0: string;
  C0: string;
  rows: Row[];
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../engine/fitting/__fixtures__/m6FitScenarios.json', import.meta.url)),
    'utf8',
  ),
) as { cards: Card[] };

function card(id: string): Card {
  const c = fixture.cards.find((x) => x.id === id);
  if (!c) throw new Error(`missing fixture card ${id}`);
  return c;
}

function initialOf(c: Card): InitialState {
  return { t0: 0, values: { A: Number(c.A0), B: Number(c.B0), C: Number(c.C0) } };
}

/** Identical seeded-noise construction to C3-2.1 (species in declared order). */
function datasetOf(c: Card, sd: number, seed: number): ExperimentDataset {
  const rng = mulberry32(seed);
  return {
    id: `c324-${c.id}`,
    name: c.id,
    source: 'preset',
    synthetic: true,
    species: [...SPECIES],
    points: c.rows.map((r) => {
      const concentrations: Record<string, number> = {};
      for (const sp of SPECIES) concentrations[sp] = Number(r[sp]) + gaussian(rng) * sd;
      return { t: Number(r.t), concentrations };
    }),
    units: { time: 's', concentration: 'mol/L' },
    meta: { noiseSd: sd, dataSeed: seed },
  };
}

function fitOf(c: Card, dataset: ExperimentDataset, multiStart = 1): FitResult {
  const res = fitModel(dataset, {
    modelId: M6,
    initialState: initialOf(c),
    optimizer: { multiStart, seed: 42 },
  });
  if (!res.ok) throw new Error(`fit ${c.id}: ${res.error.code}`);
  return res.value;
}

const BOOT_CFG: BootstrapConfig = { method: 'parametric', nResamples: 5, seed: 7, minSuccessful: 3 };

function collectBootstrap(input: BootstrapInput, taskId = 1): BootstrapWorkerResponse[] {
  const posted: BootstrapWorkerResponse[] = [];
  handleBootstrapRequest({ type: 'run', taskId, input }, (r) => posted.push(r), bootstrapUncertainty);
  return posted;
}

function collectSampling(input: SamplingDesignConfig, taskId = 1): SamplingWorkerResponse[] {
  const posted: SamplingWorkerResponse[] = [];
  handleSamplingRequest({ type: 'run', taskId, input }, (r) => posted.push(r), optimizeSampling);
  return posted;
}

function bootstrapDone(posted: BootstrapWorkerResponse[]): BootstrapResult {
  const last = posted[posted.length - 1];
  expect(last).toBeDefined();
  expect(last.type).toBe('done');
  if (last.type !== 'done') throw new Error('unreachable: expected done');
  return last.result;
}

function samplingDone(posted: SamplingWorkerResponse[]): SamplingDesignResult {
  expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
  const last = posted[posted.length - 1];
  if (last.type !== 'done') throw new Error('unreachable: expected done');
  return last.result;
}

/** elapsedMs is wall-clock metadata; excluded from reproducibility by convention. */
function stripElapsed(result: BootstrapResult): Omit<BootstrapResult, 'elapsedMs'> {
  const { elapsedMs: _drop, ...rest } = result;
  return rest;
}

function directBootstrap(input: BootstrapInput): BootstrapResult {
  const res = bootstrapUncertainty(input, () => {});
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function directSampling(input: SamplingDesignConfig): SamplingDesignResult {
  const res = optimizeSampling(input);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function expectRel(actual: number, expected: number, tol = T_REL): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol * Math.max(Math.abs(expected), 1e-300));
}

function num(x: number | null, label: string): number {
  if (x === null) throw new Error(`${label} is null`);
  return x;
}

function f1Case(): { dataset: ExperimentDataset; fit: FitResult } {
  const c = card('f1-forward-dense');
  const dataset = datasetOf(c, 0.002, 7);
  return { dataset, fit: fitOf(c, dataset) };
}

// ---------------------------------------------------------------------------
// R1: registry recognition (the refit + sampling paths resolve M6 there)
// ---------------------------------------------------------------------------

describe('C3-2.4 M6 registry recognition', () => {
  it('declares species A,B,C and parameters [kf,kr] with units and logScale bounds', () => {
    const res = getModel(M6);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const m = res.value;
    expect(m.id).toBe(M6);
    expect(m.species).toEqual(['A', 'B', 'C']);
    expect(m.parameters.map((p) => p.id)).toEqual(['kf', 'kr']);
    expect(m.parameters[0].unit).toBe('L·mol⁻¹·s⁻¹');
    expect(m.parameters[1].unit).toBe('s⁻¹');
    expect(m.parameters.map((p) => p.logScale)).toEqual([true, true]);
    expect(m.parameters.map((p) => p.initial)).toEqual([0.1, 0.05]);
    for (const p of m.parameters) {
      expect(p.lower).toBe(1e-6);
      expect(p.upper).toBe(1e3);
    }
    expect(typeof m.analytical).toBe('function');
    expect(typeof m.jacobian).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// R2: bootstrap worker — real handler + real engine, real 2-parameter refits
// ---------------------------------------------------------------------------

describe('C3-2.4 bootstrap worker real-engine integration', () => {
  it('f1 well-posed: 5/5 real refits keyed [kf,kr], reliable intervals, exact worker parity', () => {
    const { dataset, fit } = f1Case();
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(fit.uncertainty.identifiable).toBe(true);
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    const posted = collectBootstrap(input);
    const progress = posted.filter((m): m is BootstrapProgressMessage => m.type === 'progress');
    expect(progress.map((m) => [m.taskId, m.completed, m.total])).toEqual([
      [1, 1, 5], [1, 2, 5], [1, 3, 5], [1, 4, 5], [1, 5, 5],
    ]);

    const r = bootstrapDone(posted);
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    expect(r.status).toBe('completed');
    expect(r.method).toBe('parametric');
    expect(r.confidence).toBe(0.95);
    expect(r.seed).toBe(7);
    expect(r.nResamples).toBe(5);
    expect(r.nAttempted).toBe(5);
    expect(r.nSuccessful).toBe(5);
    expect(r.nFailed).toBe(0);
    expect(r.failureCounts).toEqual({});
    expect(r.successRate).toBe(1);
    expect(r.intervalsReliable).toBe(true);
    expect(r.reliability.status).toBe('reliable');
    expect(r.reliability.samplingAdequate).toBe(true);
    expect(r.reliability.boundHitRisk).toBe(false);
    expect(r.reliability.suspectOriginalFit).toBe(false);
    expect(r.reliability.noiseScaleProvenance).toBe('residual-measurement');
    expect(r.reliability.reasons).toEqual([]);

    // Real 2-parameter refits: registry order, converged, finite, varying.
    expect(r.replicates).toHaveLength(5);
    expect(r.replicates.map((x) => x.seed)).toEqual([
      432272186, 1558470446, 2547543288, 1912241634, 1652522330,
    ]);
    for (const rep of r.replicates) {
      expect(rep.status).toBe('success');
      expect(rep.converged).toBe(true);
      expect(rep.qualityStatus).toBe('ok');
      expect(rep.params).not.toBeNull();
      expect(Object.keys(rep.params ?? {})).toEqual(['kf', 'kr']);
      expect(num(rep.params?.kf ?? null, 'rep.kf')).toBeGreaterThan(0);
      expect(num(rep.params?.kr ?? null, 'rep.kr')).toBeGreaterThan(0);
    }
    // Resampling produced distinct draws, not a repeated point mass.
    expect(new Set(r.replicates.map((x) => x.params?.kf)).size).toBeGreaterThan(1);

    expect(r.parameters.map((p) => p.id)).toEqual(['kf', 'kr']);
    for (const p of r.parameters) {
      expect(p.n).toBe(5);
      expect(p.estimate).toBe(fit.params[p.id]);
      expect(p.unit).toBe(fit.paramUnits[p.id]);
      expect(p.ci).not.toBeNull();
      expect(num(p.ci?.[0] ?? null, 'ci[0]')).toBeLessThanOrEqual(num(p.ci?.[1] ?? null, 'ci[1]'));
    }
    expectRel(num(r.parameters[0].standardError, 'SE(kf)'), 0.0011553687634967328);
    expectRel(num(r.parameters[1].standardError, 'SE(kr)'), 0.00032588672384941785);
    expectRel(num(r.parameters[0].ci?.[0] ?? null, 'CI(kf)lo'), 0.5000585388424004);
    expectRel(num(r.parameters[0].ci?.[1] ?? null, 'CI(kf)hi'), 0.5025443563557901);
    expectRel(num(r.parameters[1].ci?.[0] ?? null, 'CI(kr)lo'), 0.019487626101483062);
    expectRel(num(r.parameters[1].ci?.[1] ?? null, 'CI(kr)hi'), 0.020230344827484897);

    // Reproducibility: identical handler run gives the identical body.
    expect(stripElapsed(bootstrapDone(collectBootstrap(input)))).toEqual(stripElapsed(r));
  });

  it('f5 near-equilibrium: one invalid-quality refit is RECORDED (not dropped) and downgrades reliability', () => {
    const c = card('f5-near-equilibrium');
    const dataset = datasetOf(c, 0.002, 7);
    const fit = fitOf(c, dataset);
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('ok');
    expect(fit.uncertainty.identifiable).toBe(true);
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    const r = bootstrapDone(collectBootstrap(input));
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(5);
    expect(r.nSuccessful).toBe(4);
    expect(r.nFailed).toBe(1);
    expect(r.failureCounts).toEqual({ 'invalid-quality': 1 });
    expect(r.successRate).toBe(0.8);
    expect(r.replicates).toHaveLength(5);
    expect(r.replicates[2].status).toBe('failed');
    expect(r.replicates[2].failureReason).toBe('invalid-quality');
    expect(r.replicates[2].converged).toBe(true);
    expect(r.replicates[2].qualityStatus).toBe('invalid');
    expect(r.replicates[2].params).not.toBeNull();
    expect(r.replicates.filter((x) => x.status === 'success')).toHaveLength(4);

    // CIs are emitted (n=4 >= minSuccessful=3) but explicitly flagged unreliable
    // because the success rate is below warnSuccessRate — never fabricated away.
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('unreliable');
    expect(r.reliability.samplingAdequate).toBe(false);
    expect(r.reliability.suspectOriginalFit).toBe(false);
    expect(r.reliability.reasons).toEqual(['low-success-rate']);
    expect(r.reliability.noiseScaleProvenance).toBe('residual-measurement');
    for (const p of r.parameters) {
      expect(p.n).toBe(4);
      expect(p.ci).not.toBeNull();
    }
  });

  it('f8 dilute: suspect original fit is inherited; low success rate is disclosed, not hidden', () => {
    const c = card('f8-dilute');
    const dataset = datasetOf(c, 2e-6, 7);
    const fit = fitOf(c, dataset);
    expect(fit.converged).toBe(true);
    expect(fit.quality.status).toBe('suspect');
    expect(fit.uncertainty.identifiable).toBe(true);
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    const r = bootstrapDone(collectBootstrap(input));
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    expect(r.status).toBe('completed');
    expect(r.nAttempted).toBe(5);
    expect(r.nSuccessful).toBe(4);
    expect(r.nFailed).toBe(1);
    expect(r.failureCounts).toEqual({ 'invalid-quality': 1 });
    expect(r.successRate).toBe(0.8);
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('unreliable');
    expect(r.reliability.suspectOriginalFit).toBe(true);
    expect(r.reliability.samplingAdequate).toBe(false);
    expect(r.reliability.reasons).toContain('low-success-rate');
    expect(r.reliability.reasons).toContain('suspect-original-fit');
    expect(r.reliability.noiseScaleProvenance).toBe('residual-measurement');
    for (const p of r.parameters) expect(p.n).toBe(4);
  });

  it('f6 exact equilibrium off-manifold: pre-check refuses BEFORE any resampling (unidentifiable)', () => {
    const c = card('f6-exact-equilibrium');
    const dataset: ExperimentDataset = {
      id: 'c324-eq',
      name: c.id,
      source: 'preset',
      synthetic: true,
      species: [...SPECIES],
      points: c.rows.map((row) => ({
        t: Number(row.t),
        concentrations: { A: Number(row.A), B: Number(row.B), C: Number(row.C) },
      })),
      units: { time: 's', concentration: 'mol/L' },
      meta: {},
    };
    const fit = fitModel(dataset, {
      modelId: M6,
      initialState: { t0: 0, values: { A: 0.5 + 1e-6, B: 0.5, C: 0.5 } },
      optimizer: { multiStart: 3, seed: 42 },
    });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    // A constant concentration trace does not erase parameter information: the
    // fit converges but its sensitivity directions are rank-deficient.
    expect(fit.value.converged).toBe(true);
    expect(fit.value.quality.status).toBe('invalid');
    expect(fit.value.uncertainty.identifiable).toBe(false);
    expect(fit.value.uncertainty.rank).toBe(1);

    const input: BootstrapInput = { dataset, fit: fit.value, config: BOOT_CFG };
    const posted = collectBootstrap(input);
    // Refusal emits ONLY the terminal done; no progress tick means no replicate ran.
    expect(posted.map((m) => m.type)).toEqual(['done']);
    const r = bootstrapDone(posted);
    expect(stripElapsed(r)).toEqual(stripElapsed(directBootstrap(input)));

    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('unidentifiable');
    expect(r.nAttempted).toBe(0);
    expect(r.nSuccessful).toBe(0);
    expect(r.nFailed).toBe(0);
    expect(r.successRate).toBe(0);
    expect(r.failureCounts).toEqual({});
    expect(r.replicates).toEqual([]);
    expect(r.parameters).toEqual([]);
    expect(r.correlation).toEqual({});
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('not-executed');
    expect(r.reliability.reasons).toEqual(['not-executed']);
    expect(r.reliability.noiseScaleProvenance).toBe('not-assessed');
    expect(r.warnings.some((w) => w.includes('不可辨识'))).toBe(true);
  });

  it('seed reproducibility: identical seed is bit-identical; a different master seed changes every replicate draw', () => {
    const { dataset, fit } = f1Case();
    const base: BootstrapInput = { dataset, fit, config: BOOT_CFG };
    const a = directBootstrap(base);
    const b = directBootstrap(base);
    expect(stripElapsed(a)).toEqual(stripElapsed(b));
    expect(a.replicates.map((x) => x.seed)).toEqual([
      432272186, 1558470446, 2547543288, 1912241634, 1652522330,
    ]);

    const other = directBootstrap({ dataset, fit, config: { ...BOOT_CFG, seed: 8 } });
    expect(other.replicates.map((x) => x.seed)).toEqual([
      1684164658, 4151804667, 2903058494, 361245517, 3918148688,
    ]);
    expect(other.replicates.map((x) => x.seed)).not.toEqual(a.replicates.map((x) => x.seed));
    expect(num(other.parameters[0].mean, 'mean(kf) seed 8')).not.toBe(num(a.parameters[0].mean, 'mean(kf) seed 7'));
    expectRel(num(other.parameters[0].mean, 'mean(kf) seed 8'), 0.4999636250280555);
    expectRel(num(other.parameters[1].mean, 'mean(kr) seed 8'), 0.019588077931733);
  });

  it('errors pass through the existing handlers: unknown model, invalid config, stub throw', () => {
    const { dataset, fit } = f1Case();
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };

    // Unknown model: the fit's modelId reaches getModel; nothing is resampled.
    const bogus = { ...fit, modelId: 'no-such-model' } as FitResult;
    const unknown = collectBootstrap({ dataset, fit: bogus, config: BOOT_CFG });
    expect(unknown).toHaveLength(1);
    expect(unknown[0].type).toBe('error');
    if (unknown[0].type !== 'error') throw new Error('unreachable');
    expect(unknown[0].error.code).toBe('MODEL_UNKNOWN');

    // Invalid config is rejected by the engine's own validation.
    const badCfg = collectBootstrap({ dataset, fit, config: { ...BOOT_CFG, nResamples: 0 } });
    expect(badCfg).toHaveLength(1);
    if (badCfg[0].type !== 'error') throw new Error('unreachable');
    expect(badCfg[0].error.code).toBe('FIT_CONFIG_INVALID');

    // LABELED message-contract test: stub runner throw maps to WORKER_INTERNAL_ERROR.
    const thrown: BootstrapWorkerResponse[] = [];
    handleBootstrapRequest(
      { type: 'run', taskId: 5, input },
      (r) => thrown.push(r),
      () => {
        throw new Error('boom');
      },
    );
    expect(thrown).toHaveLength(1);
    expect(thrown[0].type).toBe('error');
    if (thrown[0].type !== 'error') throw new Error('unreachable');
    expect(thrown[0].taskId).toBe(5);
    expect(thrown[0].error.code).toBe('WORKER_INTERNAL_ERROR');
    expect(thrown[0].error.message).toBe('boom');
  });
});

// ---------------------------------------------------------------------------
// R3: client transport round-trip for M6 bootstrap (real handler + engine)
// ---------------------------------------------------------------------------

describe('C3-2.4 bootstrap client transport', () => {
  it('carries the M6 fit (modelId, kf/kr, initial state) through posted request → real engine → callbacks', () => {
    const { dataset, fit } = f1Case();
    const input: BootstrapInput = { dataset, fit, config: BOOT_CFG };
    const fake = new FakeWorker();
    const progress: Array<[number, number, number]> = [];
    let doneResult: BootstrapResult | null = null;
    const client = new BootstrapClient(
      {
        onProgress: (id, c, t) => progress.push([id, c, t]),
        onDone: (_id, res) => {
          doneResult = res;
        },
        onError: () => {},
      },
      () => fake,
    );

    client.start(9, input);
    expect(client.runningTaskId).toBe(9);
    expect(fake.posted).toEqual([{ type: 'run', taskId: 9, input }]);
    const postedInput = fake.posted[0].input as BootstrapInput;
    expect(postedInput.fit.modelId).toBe(M6);
    expect(Object.keys(postedInput.fit.params)).toEqual(['kf', 'kr']);
    expect(postedInput.fit.initialState.values).toEqual({ A: 1, B: 0.8, C: 0 });

    const replies: BootstrapWorkerResponse[] = [];
    handleBootstrapRequest(fake.posted[0], (r) => replies.push(r), bootstrapUncertainty);
    for (const reply of replies) fake.emit(reply);

    expect(progress).toEqual([[9, 1, 5], [9, 2, 5], [9, 3, 5], [9, 4, 5], [9, 5, 5]]);
    expect(doneResult).not.toBeNull();
    if (doneResult === null) throw new Error('expected done result');
    expect(stripElapsed(doneResult)).toEqual(stripElapsed(directBootstrap(input)));
    expect(fake.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// R4: sampling worker — M6 modelId / kf,kr / initial state / sigma / times
// ---------------------------------------------------------------------------

const SAMP_M6: SamplingDesignConfig = {
  modelId: M6,
  initialState: { t0: 0, values: { A: 1, B: 0.8, C: 0 } },
  params: { kf: 0.5, kr: 0.02 },
  observedSpecies: ['A', 'B', 'C'],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
  tRange: [0, 40],
  budget: 3,
  candidateCount: 21,
  maxIterations: 200,
};

describe('C3-2.4 sampling worker real-engine integration for M6', () => {
  it('legal M6 design: started+done, exact parity, frozen plan and full request provenance', () => {
    const posted = collectSampling(SAMP_M6);
    expect(posted.map((m) => m.type)).toEqual(['started', 'done']);
    expect(posted[0]).toEqual({ type: 'started', taskId: 1 });
    expect(isSamplingWorkerResponse(posted[1])).toBe(true);

    const worker = samplingDone(posted);
    expect(worker).toEqual(directSampling(SAMP_M6));

    expect(worker.times).toEqual([2, 38, 40]);
    expectRel(worker.criterion, 12.732371120833218);
    expect(worker.fisher.logDeterminant).toBe(worker.criterion);
    expect(worker.fisher.rank).toBe(2);
    expect(worker.fisher.identifiable).toBe(true);
    expectRel(worker.fisher.conditionNumber, 8.901598855159822);
    expect(worker.fisher.logDeterminantValid).toBe(true);
    expect(worker.baseline.times).toEqual([0, 20, 40]);
    expectRel(worker.baseline.logDeterminant, 6.809952389160679);
    expect(worker.baseline.logDeterminantValid).toBe(true);
    expectRel(worker.improvementOverBaseline ?? Number.NaN, 5.922418731672539);
    expect(worker.warnings).toEqual([]);

    // The request's modelId / kf,kr / initial state / sigma / time range were
    // used (the plan is M6-specific), and the diagnostics echo the request.
    const d = worker.diagnostics;
    expect(d.parameterIds).toEqual(['kf', 'kr']);
    expect(d.observedSpecies).toEqual(['A', 'B', 'C']);
    expect(d.candidateCount).toBe(21);
    expect(d.budget).toBe(3);
    expect(d.minTimeSeparation).toBe(0);
    expect(d.tRange).toEqual([0, 40]);
    expect(d.startsTried).toBe(2);
    expect(d.iterations).toBe(1);
    expect(d.evaluations).toBe(278);
    expect(d.termination).toBe('no-improvement');

    expect(samplingDone(collectSampling(SAMP_M6))).toEqual(worker);
  });

  it('transport carries the M6 config verbatim and returns the real engine result', () => {
    const fake = new SamplingFakeWorker();
    let doneResult: SamplingDesignResult | null = null;
    const client = new SamplingClient(
      { onStarted: () => {}, onDone: (_id, res) => { doneResult = res; }, onError: () => {} },
      () => fake,
    );
    client.start(12, SAMP_M6);
    expect(fake.posted).toEqual([{ type: 'run', taskId: 12, input: SAMP_M6 }]);
    const carried = fake.posted[0].input as SamplingDesignConfig;
    expect(carried.modelId).toBe(M6);
    expect(carried.params).toEqual({ kf: 0.5, kr: 0.02 });
    expect(carried.initialState.values).toEqual({ A: 1, B: 0.8, C: 0 });
    expect(carried.tRange).toEqual([0, 40]);

    const replies: SamplingWorkerResponse[] = [];
    handleSamplingRequest(fake.posted[0], (r) => replies.push(r), optimizeSampling);
    for (const reply of replies) fake.emit(reply);

    expect(doneResult).not.toBeNull();
    if (doneResult === null) throw new Error('expected sampling done result');
    expect(doneResult).toEqual(directSampling(SAMP_M6));
    expect(fake.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('rank-deficient M6 equilibrium design: -Infinity and warnings survive the worker protocol', () => {
    // exact binary64 equilibrium: kf*A0*B0 = 0.25*0.5*0.5 = kr*C0 = 0.125*0.5.
    const eq: SamplingDesignConfig = {
      modelId: M6,
      initialState: { t0: 0, values: { A: 0.5, B: 0.5, C: 0.5 } },
      params: { kf: 0.25, kr: 0.125 },
      observedSpecies: ['A', 'B', 'C'],
      sigma: { A: 0.01, B: 0.01, C: 0.01 },
      tRange: [0, 40],
      budget: 3,
      candidateCount: 11,
    };
    const posted = collectSampling(eq);
    const worker = samplingDone(posted);
    expect(worker).toEqual(directSampling(eq));
    expect(isSamplingWorkerResponse(posted[1])).toBe(true);

    expect(worker.criterion).toBe(-Infinity);
    expect(worker.fisher.logDeterminant).toBe(-Infinity);
    expect(worker.fisher.rank).toBe(1);
    expect(worker.fisher.identifiable).toBe(false);
    expect(worker.fisher.logDeterminantValid).toBe(false);
    expect(worker.improvementOverBaseline).toBeNull();
    expect(worker.diagnostics.parameterIds).toEqual(['kf', 'kr']);
    expect(worker.warnings.some((w) => w.includes('秩亏'))).toBe(true);
  });

  it('unknown model through the M6 sampling path returns MODEL_UNKNOWN, not a fabricated plan', () => {
    const posted = collectSampling({ ...SAMP_M6, modelId: 'no-such-model' });
    expect(posted.map((m) => m.type)).toEqual(['started', 'error']);
    if (posted[1].type !== 'error') throw new Error('unreachable');
    expect(posted[1].error.code).toBe('MODEL_UNKNOWN');
    expect(isSamplingWorkerResponse(posted[1])).toBe(true);
  });
});