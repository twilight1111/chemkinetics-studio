/**
 * P4-3 B2 (plan §7 row #7): samplingStore state machine and confirmation
 * lifecycle. Task-id guards (zero modification on mismatch, proven by state
 * object identity); cancel ≠ error; invalidate clears execution + fit-bound
 * risk acknowledgment but performs ZERO config writes; setConfig resets a
 * species confirmation only on an actual σ value change (same-value resubmits
 * keep it); confirmation flips never invalidate completed results.
 * Fit/result fixtures are real deterministic engine outputs.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fitModel,
  optimizeSampling,
  type FitResult,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { designConfigKey, type SamplingSource } from '@/lib/samplingSource';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { useResultsStore } from './resultsStore';
import { DEFAULT_SAMPLING_CONFIG, useSamplingStore } from './samplingStore';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;

function realFit(): FitResult {
  const res = fitModel(cleanPreset.dataset, {
    modelId: 'first-order-decay',
    initialState: DEMO_INITIAL_STATE,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const fitA = realFit();
const fitB = realFit();

const engineInput: SamplingDesignConfig = {
  modelId: 'consecutive-first-order',
  initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
  params: { k1: 0.1, k2: 0.05 },
  observedSpecies: ['A', 'B', 'C'],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
  tRange: [0, 60],
  budget: 6,
};

function directResult(): SamplingDesignResult {
  const res = optimizeSampling(engineInput);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const stubResult = directResult();

function makeSource(fit: FitResult): SamplingSource {
  return {
    dataset: cleanPreset.dataset,
    fit,
    configKey: designConfigKey({
      modelId: fit.modelId,
      observedSpecies: ['A', 'B'],
      sigma: { A: 0.01, B: 0.02 },
      tRange: [0, 60],
      budget: 6,
      candidateCount: 101,
      minTimeSeparation: 0,
      maxIterations: 100,
    }),
    provenance: {
      suspectAcknowledged: false,
      sigmaConfirmed: { A: true, B: true },
      fitQualityStatus: 'ok',
      fitConverged: true,
      datasetId: cleanPreset.dataset.id,
      datasetName: cleanPreset.dataset.name,
      datasetSynthetic: cleanPreset.dataset.synthetic,
      fitDatasetId: cleanPreset.dataset.id,
    },
  };
}

function resetSampling(): void {
  useSamplingStore.setState({
    status: 'idle',
    taskId: null,
    phase: null,
    result: null,
    error: null,
    source: null,
    config: {
      ...DEFAULT_SAMPLING_CONFIG,
      observedSpecies: [],
      sigma: {},
      sigmaConfirmed: {},
      tRange: [0, 60],
    },
    suspectAcknowledgedForFit: null,
    startedAt: null,
    finishedAt: null,
  });
}

function seedConfirmedConfig(): void {
  const st = useSamplingStore.getState();
  st.setConfig({ observedSpecies: ['A', 'B'], sigma: { A: 0.01, B: 0.02 }, budget: 6 });
  st.setConfig({ sigmaConfirmed: { A: true, B: true } });
}

function beginRunning(taskId = 1): SamplingSource {
  const source = makeSource(fitA);
  useSamplingStore.getState().begin(taskId, source, 1000);
  return source;
}

beforeEach(() => {
  resetSampling();
  useResultsStore.getState().clear();
});

describe('samplingStore: task-id guards (zero modification on mismatch)', () => {
  it('markStarted/complete/fail/rejectStale are no-ops when idle', () => {
    const before = useSamplingStore.getState();
    before.markStarted(1);
    before.complete(1, stubResult, 2000);
    before.fail(1, { code: 'WORKER_INTERNAL_ERROR', message: 'x' }, 2000);
    before.rejectStale(1);
    expect(useSamplingStore.getState()).toBe(before);
  });

  it('messages for a different taskId never touch the running task', () => {
    beginRunning(1);
    const before = useSamplingStore.getState();
    before.markStarted(2);
    before.complete(2, stubResult, 2000);
    before.fail(2, { code: 'WORKER_INTERNAL_ERROR', message: 'x' }, 2000);
    before.rejectStale(2);
    expect(useSamplingStore.getState()).toBe(before);
    expect(before.status).toBe('running');
    expect(before.taskId).toBe(1);
  });
});

describe('samplingStore: begin preserves every valid confirmation', () => {
  it('begin sets running/spawning/source/timestamps and keeps config + σ confirmations + risk ack', () => {
    seedConfirmedConfig();
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    const configBefore = useSamplingStore.getState().config;
    const source = beginRunning(7);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('running');
    expect(s.taskId).toBe(7);
    expect(s.phase).toBe('spawning');
    expect(s.source).toBe(source);
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
    expect(s.startedAt).toBe(1000);
    expect(s.finishedAt).toBeNull();
    expect(s.config).toBe(configBefore);
    expect(s.config.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(s.suspectAcknowledgedForFit).toBe(fitA);
  });
});

describe('samplingStore: execution transitions', () => {
  it('markStarted moves the active task to searching', () => {
    beginRunning(1);
    useSamplingStore.getState().markStarted(1);
    expect(useSamplingStore.getState().phase).toBe('searching');
  });

  it('complete stores the result exactly once and keeps the source', () => {
    const source = beginRunning(1);
    useSamplingStore.getState().complete(1, stubResult, 2000);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(stubResult);
    expect(s.source).toBe(source);
    expect(s.finishedAt).toBe(2000);
    const after = useSamplingStore.getState();
    after.complete(1, stubResult, 3000);
    expect(useSamplingStore.getState()).toBe(after);
  });

  it('fail records the error, never a result; a late complete cannot overwrite it', () => {
    beginRunning(1);
    const error = { code: 'FIT_CONFIG_INVALID' as const, message: 'bad budget' };
    useSamplingStore.getState().fail(1, error, 2000);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('error');
    expect(s.error).toBe(error);
    expect(s.result).toBeNull();
    const after = useSamplingStore.getState();
    after.complete(1, stubResult, 3000);
    expect(useSamplingStore.getState()).toBe(after);
  });

  it('cancel is a distinct terminal status, not a failure', () => {
    beginRunning(1);
    useSamplingStore.getState().cancel(2000);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('cancelled');
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
    expect(s.finishedAt).toBe(2000);
  });

  it('cancel when idle or completed is a guarded no-op', () => {
    const idle = useSamplingStore.getState();
    idle.cancel(2000);
    expect(useSamplingStore.getState()).toBe(idle);
    beginRunning(1);
    useSamplingStore.getState().complete(1, stubResult, 2000);
    const completed = useSamplingStore.getState();
    completed.cancel(3000);
    expect(useSamplingStore.getState()).toBe(completed);
  });
});

describe('samplingStore: invalidate clears execution, never config', () => {
  it('clears result/error/source/taskId/timestamps/status/phase and the risk acknowledgment', () => {
    seedConfirmedConfig();
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    beginRunning(1);
    useSamplingStore.getState().complete(1, stubResult, 2000);
    const configBefore = useSamplingStore.getState().config;
    useSamplingStore.getState().invalidate();
    const s = useSamplingStore.getState();
    expect(s.status).toBe('idle');
    expect(s.taskId).toBeNull();
    expect(s.phase).toBeNull();
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
    expect(s.source).toBeNull();
    expect(s.startedAt).toBeNull();
    expect(s.finishedAt).toBeNull();
    expect(s.suspectAcknowledgedForFit).toBeNull();
    // Zero config writes: the exact same object, σ values and confirmations intact.
    expect(s.config).toBe(configBefore);
    expect(s.config.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(s.config.sigmaConfirmed).toEqual({ A: true, B: true });
  });
});

describe('samplingStore: setConfig σ change detection', () => {
  it('same-value resubmit does NOT reset the confirmation', () => {
    seedConfirmedConfig();
    useSamplingStore.getState().setConfig({ sigma: { A: 0.01 } });
    expect(useSamplingStore.getState().config.sigmaConfirmed).toEqual({ A: true, B: true });
  });

  it('an actual value change resets ONLY that species confirmation', () => {
    seedConfirmedConfig();
    useSamplingStore.getState().setConfig({ sigma: { A: 0.05 } });
    const c = useSamplingStore.getState().config;
    expect(c.sigma).toEqual({ A: 0.05, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: false, B: true });
  });

  it('a newly added species counts as a change (confirmation false)', () => {
    seedConfirmedConfig();
    useSamplingStore.getState().setConfig({ sigma: { C: 0.01 } });
    const c = useSamplingStore.getState().config;
    expect(c.sigma.C).toBe(0.01);
    expect(c.sigmaConfirmed.C).toBe(false);
    expect(c.sigmaConfirmed.A).toBe(true);
  });

  it('non-sigma patches have no confirmation side effects', () => {
    seedConfirmedConfig();
    useSamplingStore.getState().setConfig({ budget: 8, candidateCount: 201 });
    const c = useSamplingStore.getState().config;
    expect(c.budget).toBe(8);
    expect(c.candidateCount).toBe(201);
    expect(c.sigmaConfirmed).toEqual({ A: true, B: true });
  });

  it('writes the new value and the reset confirmation in ONE atomic notification', () => {
    seedConfirmedConfig();
    const seen: { sigma: number; confirmed: boolean }[] = [];
    const unsub = useSamplingStore.subscribe((s) =>
      seen.push({ sigma: s.config.sigma.A, confirmed: s.config.sigmaConfirmed.A }),
    );
    useSamplingStore.getState().setConfig({ sigma: { A: 0.05 } });
    unsub();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ sigma: 0.05, confirmed: false });
  });

  it('σ edit then invalidate: new value survives, reset confirmation is never restored', () => {
    seedConfirmedConfig();
    beginRunning(1);
    useSamplingStore.getState().setConfig({ sigma: { A: 0.05 } });
    useSamplingStore.getState().invalidate();
    const c = useSamplingStore.getState().config;
    expect(c.sigma.A).toBe(0.05);
    expect(c.sigmaConfirmed.A).toBe(false);
    expect(c.sigma.B).toBe(0.02);
    expect(c.sigmaConfirmed.B).toBe(true);
    expect(c.budget).toBe(6);
  });

  it('flipping σ confirmations after completion neither invalidates the result nor changes the key', () => {
    seedConfirmedConfig();
    const keyBefore = designConfigKey({
      modelId: fitA.modelId,
      observedSpecies: ['A', 'B'],
      sigma: { A: 0.01, B: 0.02 },
      tRange: [0, 60],
      budget: 6,
      candidateCount: 101,
      minTimeSeparation: 0,
      maxIterations: 100,
    });
    beginRunning(1);
    useSamplingStore.getState().complete(1, stubResult, 2000);
    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: false, B: false } });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(stubResult);
    const keyAfter = designConfigKey({
      modelId: fitA.modelId,
      observedSpecies: s.config.observedSpecies,
      sigma: s.config.sigma,
      tRange: s.config.tRange,
      budget: s.config.budget,
      candidateCount: s.config.candidateCount,
      minTimeSeparation: s.config.minTimeSeparation,
      maxIterations: s.config.maxIterations,
    });
    expect(keyAfter).toBe(keyBefore);
  });
});

describe('samplingStore: suspect acknowledgment reference binding', () => {
  it('setSuspectAcknowledged(true) binds the CURRENT fitResult reference; false clears it', () => {
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    expect(useSamplingStore.getState().suspectAcknowledgedForFit).toBe(fitA);
    useSamplingStore.getState().setSuspectAcknowledged(false);
    expect(useSamplingStore.getState().suspectAcknowledgedForFit).toBeNull();
  });

  it('an acknowledgment for an old fit does NOT match a new fit reference', () => {
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    useResultsStore.getState().setFitResult(fitB, null, cleanPreset.dataset);
    const ack = useSamplingStore.getState().suspectAcknowledgedForFit;
    expect(ack).toBe(fitA);
    expect(ack).not.toBe(useResultsStore.getState().fitResult);
  });

  it('resetSuspectAcknowledgment clears only the binding', () => {
    seedConfirmedConfig();
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    beginRunning(1);
    const before = useSamplingStore.getState();
    useSamplingStore.getState().resetSuspectAcknowledgment();
    const s = useSamplingStore.getState();
    expect(s.suspectAcknowledgedForFit).toBeNull();
    expect(s.status).toBe('running');
    expect(s.taskId).toBe(1);
    expect(s.source).toBe(before.source);
    expect(s.config).toBe(before.config);
  });

  it('unchecking the risk acknowledgment mid-run does not cancel the running task', () => {
    useResultsStore.getState().setFitResult(fitA, null, cleanPreset.dataset);
    useSamplingStore.getState().setSuspectAcknowledged(true);
    beginRunning(1);
    useSamplingStore.getState().setSuspectAcknowledged(false);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('running');
    expect(s.taskId).toBe(1);
    expect(s.result).toBeNull();
  });
});

describe('samplingStore: rejectStale guards', () => {
  it('a matching running task is cleared to idle with no result and no fabricated error', () => {
    seedConfirmedConfig();
    beginRunning(1);
    const configBefore = useSamplingStore.getState().config;
    useSamplingStore.getState().rejectStale(1);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('idle');
    expect(s.taskId).toBeNull();
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
    expect(s.source).toBeNull();
    expect(s.config).toBe(configBefore);
  });

  it('rejectStale for another task never clears the active one', () => {
    beginRunning(2);
    const before = useSamplingStore.getState();
    before.rejectStale(1);
    expect(useSamplingStore.getState()).toBe(before);
    expect(before.taskId).toBe(2);
  });

  it('rejectStale outside a running state is a guarded no-op', () => {
    beginRunning(1);
    useSamplingStore.getState().complete(1, stubResult, 2000);
    const before = useSamplingStore.getState();
    before.rejectStale(1);
    expect(useSamplingStore.getState()).toBe(before);
  });
});