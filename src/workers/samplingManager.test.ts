/**
 * P4-3 B2 (plan §7 row #6): manager integration tests with real stores +
 * SamplingFakeWorker factory. Seven start gates in §5.3 order (④ reference-
 * bound suspect acknowledgment, ⑤ full σ confirmation, ⑥ fitDataset identity);
 * provenance frozen after gates / before begin; onDone three-layer verification
 * including races (a)–(k), (f1) σ value edit vs (f2) confirmation-only flips;
 * the headline A→B supersede race with a late old-task done.
 * Fit fixtures are real fitModel outputs; quality variants are shallow clones
 * of a real fit with quality/converged overridden to exercise gate INPUT states
 * (never fabricated success results). Done fixtures are real optimizeSampling
 * outputs for the exact posted input, so the Stage A shape guard passes.
 * Gate ⑦ uses an injected precheck stand-in: the real samplingValidation is
 * Stage C and is NOT implemented here.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fitModel,
  optimizeSampling,
  type EngineError,
  type ExperimentDataset,
  type FitQualityStatus,
  type FitResult,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import { DEFAULT_SAMPLING_CONFIG, useSamplingStore } from '@/stores/samplingStore';
import { SamplingFakeWorker } from './samplingFakeWorker';
import {
  activeSamplingTaskId,
  cancelSampling,
  disposeSampling,
  isSamplingSourceLive,
  startSampling,
  type SamplingPrecheck,
} from './samplingManager';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;
const foundAbc = PRESET_DATASETS.find((p) => p.id === 'preset-abc');
if (!foundAbc) throw new Error('preset-abc missing');
const abcPreset = foundAbc;

function realFit(): FitResult {
  const res = fitModel(cleanPreset.dataset, {
    modelId: 'first-order-decay',
    initialState: DEMO_INITIAL_STATE,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

/** Gate-input fixture: a real fit with quality/converged overridden. */
function withQuality(fit: FitResult, status: FitQualityStatus, converged = true): FitResult {
  return {
    ...fit,
    converged,
    quality: {
      status,
      trustworthy: status === 'ok' && converged,
      reasons: status === 'ok' ? [] : ['测试科学疑点'],
    },
  };
}

const passPrecheck: SamplingPrecheck = () => null;

let workers: SamplingFakeWorker[] = [];
const factory = () => {
  const w = new SamplingFakeWorker();
  workers.push(w);
  return w;
};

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

function seedOkFit(): { dataset: ExperimentDataset; fit: FitResult } {
  const dataset = cleanPreset.dataset;
  const fit = realFit();
  useDatasetStore.getState().setDataset(dataset);
  useResultsStore.getState().setFitResult(fit, null, dataset);
  return { dataset, fit };
}

function seedConfig(
  sigma: Record<string, number> = { A: 0.01, B: 0.01 },
  confirmed: Record<string, boolean> = { A: true, B: true },
): void {
  const st = useSamplingStore.getState();
  st.setConfig({
    observedSpecies: ['A', 'B'],
    sigma,
    tRange: [0, 60],
    budget: 6,
    candidateCount: 101,
    minTimeSeparation: 0,
    maxIterations: 100,
  });
  st.setConfig({ sigmaConfirmed: confirmed });
}

function startOk(): { taskId: number; dataset: ExperimentDataset; fit: FitResult } {
  const { dataset, fit } = seedOkFit();
  seedConfig();
  const res = startSampling(passPrecheck, factory);
  if (!res.ok) throw new Error(res.error.message);
  return { taskId: res.taskId, dataset, fit };
}

/** Real deterministic engine result for the exact input posted to a worker. */
function doneResult(w: SamplingFakeWorker | undefined): SamplingDesignResult {
  const input = w?.posted[0]?.input;
  if (!input) throw new Error('no posted input');
  const res = optimizeSampling(input);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function expectRejected(res: ReturnType<typeof startSampling>, code: EngineError['code']): EngineError {
  if (res.ok) throw new Error('expected gate rejection, got a started task');
  expect(res.error.code).toBe(code);
  expect(workers).toHaveLength(0);
  expect(useSamplingStore.getState().status).toBe('idle');
  expect(useSamplingStore.getState().source).toBeNull();
  return res.error;
}

beforeEach(() => {
  disposeSampling();
  workers = [];
  resetSampling();
  useDatasetStore.setState({ dataset: null, importError: null });
  useResultsStore.getState().clear();
});

describe('samplingManager: gate ① fit must exist', () => {
  it('rejects when there is no fit', () => {
    useDatasetStore.getState().setDataset(cleanPreset.dataset);
    seedConfig();
    expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });
});

describe('samplingManager: gate ② convergence', () => {
  it('rejects a non-converged fit with FIT_NOT_CONVERGED', () => {
    const { dataset, fit } = seedOkFit();
    useResultsStore.getState().setFitResult(withQuality(fit, 'ok', false), null, dataset);
    seedConfig();
    expectRejected(startSampling(passPrecheck, factory), 'FIT_NOT_CONVERGED');
  });
});

describe('samplingManager: gate ③ invalid quality', () => {
  it('rejects an invalid fit and surfaces its reasons', () => {
    const { dataset, fit } = seedOkFit();
    useResultsStore.getState().setFitResult(withQuality(fit, 'invalid'), null, dataset);
    seedConfig();
    const error = expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain('测试科学疑点');
  });
});

describe('samplingManager: gate ④ suspect acknowledgment reference binding', () => {
  it('rejects a suspect fit without acknowledgment', () => {
    const { dataset, fit } = seedOkFit();
    useResultsStore.getState().setFitResult(withQuality(fit, 'suspect'), null, dataset);
    seedConfig();
    const error = expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain('科学疑点');
  });

  it('an acknowledgment bound to an OLD suspect fit does not authorize a NEW suspect fit', () => {
    const { dataset, fit } = seedOkFit();
    const suspect1 = withQuality(fit, 'suspect');
    useResultsStore.getState().setFitResult(suspect1, null, dataset);
    seedConfig();
    useSamplingStore.getState().setSuspectAcknowledged(true);
    expect(useSamplingStore.getState().suspectAcknowledgedForFit).toBe(suspect1);
    // A new suspect fit arrives; NO effect clears the old acknowledgment.
    const suspect2 = withQuality(realFit(), 'suspect');
    useResultsStore.getState().setFitResult(suspect2, null, dataset);
    expect(useSamplingStore.getState().suspectAcknowledgedForFit).toBe(suspect1);
    expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
    // Re-acknowledging binds the CURRENT fit and the gate passes.
    useSamplingStore.getState().setSuspectAcknowledged(true);
    const res = startSampling(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    expect(useSamplingStore.getState().status).toBe('running');
  });

  it('an acknowledgment bound to the current suspect fit passes', () => {
    const { dataset, fit } = seedOkFit();
    const suspect = withQuality(fit, 'suspect');
    useResultsStore.getState().setFitResult(suspect, null, dataset);
    seedConfig();
    useSamplingStore.getState().setSuspectAcknowledged(true);
    const res = startSampling(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    expect(useSamplingStore.getState().source?.provenance.suspectAcknowledged).toBe(true);
    expect(useSamplingStore.getState().source?.provenance.fitQualityStatus).toBe('suspect');
  });

  it('gate ④ runs before gate ⑤ (suspect unconfirmed beats unconfirmed σ)', () => {
    const { dataset, fit } = seedOkFit();
    useResultsStore.getState().setFitResult(withQuality(fit, 'suspect'), null, dataset);
    seedConfig({ A: 0.01, B: 0.01 }, { A: false, B: false });
    expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });
});

describe('samplingManager: gate ⑤ full σ confirmation at start', () => {
  it('rejects when any observed species is unconfirmed, naming it', () => {
    seedOkFit();
    seedConfig({ A: 0.01, B: 0.01 }, { A: true, B: false });
    const error = expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
    expect(error.message).toContain('B');
    expect(error.message).not.toContain('A、');
  });

  it('rejects σ = 0', () => {
    seedOkFit();
    seedConfig({ A: 0, B: 0.01 });
    expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
  });

  it('rejects negative σ', () => {
    seedOkFit();
    seedConfig({ A: -0.01, B: 0.01 });
    expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
  });

  it('rejects non-finite σ', () => {
    seedOkFit();
    seedConfig({ A: Number.NaN, B: 0.01 });
    expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
  });

  it('rejects a missing σ for an observed species even if marked confirmed', () => {
    seedOkFit();
    seedConfig({ A: 0.01 }, { A: true, B: true });
    const error = expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
    expect(error.message).toContain('B');
  });

  it('gate ⑤ runs before gate ⑥ (unconfirmed σ beats a dataset mismatch)', () => {
    const { fit } = seedOkFit();
    useDatasetStore.getState().setDataset(abcPreset.dataset);
    expect(useResultsStore.getState().fitResult).toBe(fit);
    seedConfig({ A: 0.01, B: 0.01 }, { A: true, B: false });
    expectRejected(startSampling(passPrecheck, factory), 'FIT_WEIGHTS_INVALID');
  });
});

describe('samplingManager: gate ⑥ fitDataset identity', () => {
  it('rejects when the current dataset is a different reference than fitDataset', () => {
    seedOkFit();
    seedConfig();
    useDatasetStore.getState().setDataset(abcPreset.dataset);
    const error = expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
    expect(error.message).toContain('无法确认当前拟合来源于当前数据集');
  });

  it('rejects when fitDataset is null (fit recorded without provenance)', () => {
    const { fit } = seedOkFit();
    useResultsStore.getState().setFitResult(fit, null);
    seedConfig();
    expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });

  it('rejects when the current dataset is null', () => {
    seedOkFit();
    seedConfig();
    useDatasetStore.getState().clear();
    expectRejected(startSampling(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });
});

describe('samplingManager: gate ⑦ injected precheck (Stage C contract)', () => {
  it('returns the precheck error verbatim and never spawns a worker', () => {
    seedOkFit();
    seedConfig();
    const precheckError: EngineError = { code: 'FIT_CONFIG_INVALID', message: '预检拒绝：预算超出网格容量' };
    const res = startSampling(() => precheckError, factory);
    if (res.ok) throw new Error('expected precheck rejection');
    expect(res.error).toBe(precheckError);
    expect(workers).toHaveLength(0);
    expect(useSamplingStore.getState().status).toBe('idle');
  });

  it('the precheck receives the fully constructed engine input', () => {
    const { fit } = seedOkFit();
    seedConfig();
    let seen: SamplingDesignConfig | null = null;
    const res = startSampling((input) => {
      seen = input;
      return null;
    }, factory);
    if (!res.ok) throw new Error(res.error.message);
    // Assignment happened inside the callback; escape TS flow-narrowing to null.
    const captured = seen as SamplingDesignConfig | null;
    expect(captured).not.toBeNull();
    expect(captured?.initialState).toBe(fit.initialState);
    expect(captured?.modelId).toBe(fit.modelId);
    expect(captured?.observedSpecies).toEqual(['A', 'B']);
    expect(captured?.sigma).toEqual({ A: 0.01, B: 0.01 });
    expect(captured?.budget).toBe(6);
  });
});

describe('samplingManager: engine input anchored to the fit', () => {
  it('posts modelId/initialState/params from the fit, config fields from the store', () => {
    const { taskId, fit } = startOk();
    const posted = workers[0]?.posted[0];
    expect(posted?.type).toBe('run');
    expect(posted?.taskId).toBe(taskId);
    expect(posted?.input.modelId).toBe(fit.modelId);
    expect(posted?.input.initialState).toBe(fit.initialState);
    expect(posted?.input.params).toBe(fit.params);
    expect(posted?.input.tRange).toEqual([0, 60]);
    expect(posted?.input.candidateCount).toBe(101);
    expect(posted?.input.minTimeSeparation).toBe(0);
    expect(posted?.input.maxIterations).toBe(100);
  });

  it('never reads the modelStore draft initial state', () => {
    const { fit } = seedOkFit();
    seedConfig();
    useModelStore.setState({ initialState: { t0: 5, values: { A: 99, B: 99 }, confirmed: true } });
    const res = startSampling(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    expect(workers[0]?.posted[0]?.input.initialState).toBe(fit.initialState);
    expect(workers[0]?.posted[0]?.input.initialState.values.A).not.toBe(99);
  });
});

describe('samplingManager: provenance snapshot', () => {
  it('captures the full snapshot after gates pass, frozen before begin', () => {
    const { taskId, dataset } = startOk();
    const s = useSamplingStore.getState();
    expect(s.status).toBe('running');
    expect(s.taskId).toBe(taskId);
    const prov = s.source?.provenance;
    expect(prov).toBeDefined();
    if (!prov) return;
    expect(prov.suspectAcknowledged).toBe(false);
    expect(prov.fitQualityStatus).toBe('ok');
    expect(prov.fitConverged).toBe(true);
    expect(prov.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(prov.datasetId).toBe(dataset.id);
    expect(prov.datasetName).toBe(dataset.name);
    expect(prov.datasetSynthetic).toBe(dataset.synthetic);
    expect(prov.fitDatasetId).toBe(dataset.id);
    expect(Object.isFrozen(prov)).toBe(true);
    expect(Object.isFrozen(prov.sigmaConfirmed)).toBe(true);
  });

  it('later confirmation flips never mutate the captured snapshot', () => {
    startOk();
    const snapshot = structuredClone(useSamplingStore.getState().source?.provenance);
    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: false, B: false } });
    useSamplingStore.getState().setSuspectAcknowledged(false);
    expect(useSamplingStore.getState().source?.provenance).toEqual(snapshot);
  });

  it('a rejected start captures no source at all', () => {
    seedOkFit();
    seedConfig({ A: 0.01, B: 0.01 }, { A: false, B: false });
    startSampling(passPrecheck, factory);
    expect(useSamplingStore.getState().source).toBeNull();
  });
});

describe('samplingManager: run lifecycle', () => {
  it('the real started event moves the phase to searching', () => {
    const { taskId } = startOk();
    expect(useSamplingStore.getState().phase).toBe('spawning');
    workers[0]?.emit({ type: 'started', taskId });
    expect(useSamplingStore.getState().phase).toBe('searching');
  });

  it('a current-source done completes with the exact result and terminates the worker', () => {
    const { taskId } = startOk();
    const result = doneResult(workers[0]);
    workers[0]?.emit({ type: 'done', taskId, result });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(result);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(activeSamplingTaskId()).toBeNull();
    expect(isSamplingSourceLive()).toBe(true);
  });

  it('an engine error lands as error, not a result; a late done cannot overwrite it', () => {
    const { taskId } = startOk();
    const error: EngineError = { code: 'FIT_CONFIG_INVALID', message: 'engine rejected' };
    workers[0]?.emit({ type: 'error', taskId, error });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('error');
    expect(s.error).toBe(error);
    expect(s.result).toBeNull();
    const after = useSamplingStore.getState();
    workers[0]?.emit({ type: 'done', taskId, result: doneResult(workers[0]) });
    expect(useSamplingStore.getState()).toBe(after);
  });

  it('task ids increase monotonically across starts', () => {
    const first = startOk();
    const second = startSampling(passPrecheck, factory);
    if (!second.ok) throw new Error(second.error.message);
    expect(second.taskId).toBeGreaterThan(first.taskId);
  });
});

describe('samplingManager: onDone layer 2 — stale source rejected, never stored', () => {
  function expectStaleRejection(mutate: () => void): void {
    const { taskId } = startOk();
    const result = doneResult(workers[0]);
    mutate();
    workers[0]?.emit({ type: 'done', taskId, result });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('idle');
    expect(s.taskId).toBeNull();
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
    expect(s.source).toBeNull();
  }

  it('(a) dataset replaced mid-run', () => {
    expectStaleRejection(() => useDatasetStore.getState().setDataset(abcPreset.dataset));
  });

  it('(b) dataset cleared mid-run', () => {
    expectStaleRejection(() => useDatasetStore.getState().clear());
  });

  it('(c) fit replaced mid-run (new reference)', () => {
    expectStaleRejection(() => {
      const fit = useResultsStore.getState().fitResult;
      if (!fit) throw new Error('no fit');
      useResultsStore.getState().setFitResult({ ...fit }, null, cleanPreset.dataset);
    });
  });

  it('(d) fit cleared mid-run', () => {
    expectStaleRejection(() =>
      useResultsStore.getState().setFitResult(null, { code: 'FIT_CONFIG_INVALID', message: 'cleared' }),
    );
  });

  it('(e) math config change mid-run (budget)', () => {
    expectStaleRejection(() => useSamplingStore.getState().setConfig({ budget: 8 }));
  });

  it('(f1) σ VALUE edit mid-run changes the key and is rejected', () => {
    expectStaleRejection(() => useSamplingStore.getState().setConfig({ sigma: { A: 0.02 } }));
  });

  it('(g) fitDataset mismatch mid-run (fit and dataset references unchanged)', () => {
    expectStaleRejection(() => {
      const fit = useResultsStore.getState().fitResult;
      if (!fit) throw new Error('no fit');
      useResultsStore.getState().setFitResult(fit, null, abcPreset.dataset);
    });
  });

  it('(f2) confirmation-only flips mid-run complete normally with the snapshot intact', () => {
    const { taskId } = startOk();
    const snapshot = structuredClone(useSamplingStore.getState().source?.provenance);
    const result = doneResult(workers[0]);
    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: false, B: false } });
    useSamplingStore.getState().setSuspectAcknowledged(false);
    workers[0]?.emit({ type: 'done', taskId, result });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(result);
    expect(s.source?.provenance).toEqual(snapshot);
  });

  it('(k) after a stale rejection a fresh start completes normally', () => {
    const first = startOk();
    useSamplingStore.getState().setConfig({ budget: 8 });
    workers[0]?.emit({ type: 'done', taskId: first.taskId, result: doneResult(workers[0]) });
    expect(useSamplingStore.getState().status).toBe('idle');
    const second = startSampling(passPrecheck, factory);
    if (!second.ok) throw new Error(second.error.message);
    workers[1]?.emit({ type: 'done', taskId: second.taskId, result: doneResult(workers[1]) });
    expect(useSamplingStore.getState().status).toBe('completed');
  });
});

describe('samplingManager: onDone layer 1 — wrong task or non-running state', () => {
  it('(h) a done for a wrong taskId leaves the running task untouched (zero writes)', () => {
    const { taskId } = startOk();
    const before = useSamplingStore.getState();
    workers[0]?.emit({ type: 'done', taskId: taskId + 1000, result: doneResult(workers[0]) });
    expect(useSamplingStore.getState()).toBe(before);
    expect(before.status).toBe('running');
    expect(before.taskId).toBe(taskId);
  });

  it('(h2) a done arriving after a direct store invalidate is silently discarded', () => {
    const { taskId } = startOk();
    const result = doneResult(workers[0]);
    // Simulates the panel-effect path clearing the store without a result.
    useSamplingStore.getState().invalidate();
    const after = useSamplingStore.getState();
    workers[0]?.emit({ type: 'done', taskId, result });
    expect(useSamplingStore.getState()).toBe(after);
    expect(after.status).toBe('idle');
    expect(after.result).toBeNull();
  });

  it('(j) a done dispatched before cancellation never resurrects a result', () => {
    const { taskId } = startOk();
    const inflight = workers[0]?.onmessage;
    const result = doneResult(workers[0]);
    cancelSampling();
    inflight?.({ data: { type: 'done', taskId, result } });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('cancelled');
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
  });

  it('(i) a superseded task’s late done is dropped; the new task completes', () => {
    const first = startOk();
    const oldHandler = workers[0]?.onmessage;
    const oldResult = doneResult(workers[0]);
    const second = startSampling(passPrecheck, factory);
    if (!second.ok) throw new Error(second.error.message);
    expect(workers[0]?.terminateCalls).toBe(1);
    oldHandler?.({ data: { type: 'done', taskId: first.taskId, result: oldResult } });
    const mid = useSamplingStore.getState();
    expect(mid.status).toBe('running');
    expect(mid.taskId).toBe(second.taskId);
    expect(mid.result).toBeNull();
    const newResult = doneResult(workers[1]);
    workers[1]?.emit({ type: 'done', taskId: second.taskId, result: newResult });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(newResult);
    expect(s.result).not.toBe(oldResult);
  });
});

describe('samplingManager: headline race — A running, σ edited, B started, A’s late done', () => {
  it('the old task can never overwrite the new task', () => {
    const a = startOk();
    const oldHandler = workers[0]?.onmessage;
    const aResult = doneResult(workers[0]);
    // σ value edit changes the math key (task A’s source is now stale) and
    // resets A’s confirmation — B may only start after re-confirming (gate ⑤).
    useSamplingStore.getState().setConfig({ sigma: { A: 0.02 } });
    expect(useSamplingStore.getState().config.sigmaConfirmed.A).toBe(false);
    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: true } });
    const b = startSampling(passPrecheck, factory);
    if (!b.ok) throw new Error(b.error.message);
    expect(b.taskId).not.toBe(a.taskId);
    expect(workers[0]?.terminateCalls).toBe(1);
    // A’s done arrives late through the OLD worker’s captured handler.
    oldHandler?.({ data: { type: 'done', taskId: a.taskId, result: aResult } });
    const mid = useSamplingStore.getState();
    expect(mid.status).toBe('running');
    expect(mid.taskId).toBe(b.taskId);
    expect(mid.result).toBeNull();
    // B completes with ITS OWN result; A’s result never appears.
    const bResult = doneResult(workers[1]);
    workers[1]?.emit({ type: 'done', taskId: b.taskId, result: bResult });
    const s = useSamplingStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(bResult);
    expect(s.result).not.toBe(aResult);
    expect(s.source?.fit).toBe(useResultsStore.getState().fitResult);
  });
});

describe('samplingManager: cancellation and disposal', () => {
  it('cancel terminates the worker, is not a failure, and discards late messages', () => {
    const { taskId } = startOk();
    const inflight = workers[0]?.onmessage;
    cancelSampling();
    expect(workers[0]?.terminateCalls).toBe(1);
    const s = useSamplingStore.getState();
    expect(s.status).toBe('cancelled');
    expect(s.error).toBeNull();
    expect(s.result).toBeNull();
    expect(activeSamplingTaskId()).toBeNull();
    inflight?.({ data: { type: 'done', taskId, result: doneResult(workers[0]) } });
    expect(useSamplingStore.getState().status).toBe('cancelled');
    expect(useSamplingStore.getState().result).toBeNull();
  });

  it('cancel when idle is a no-op', () => {
    cancelSampling();
    expect(useSamplingStore.getState().status).toBe('idle');
    expect(workers).toHaveLength(0);
  });

  it('dispose while running cancels the task and terminates the worker', () => {
    startOk();
    disposeSampling();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(useSamplingStore.getState().status).toBe('cancelled');
    expect(activeSamplingTaskId()).toBeNull();
  });

  it('dispose when idle is safe and repeatable (StrictMode)', () => {
    disposeSampling();
    disposeSampling();
    expect(useSamplingStore.getState().status).toBe('idle');
    expect(workers).toHaveLength(0);
  });
});

describe('samplingManager: isSamplingSourceLive', () => {
  it('tracks dataset/fit/config identity and ignores confirmation flips', () => {
    startOk();
    workers[0]?.emit({ type: 'done', taskId: useSamplingStore.getState().taskId, result: doneResult(workers[0]) });
    expect(isSamplingSourceLive()).toBe(true);
    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: false, B: false } });
    expect(isSamplingSourceLive()).toBe(true);
    useSamplingStore.getState().setConfig({ sigma: { A: 0.02 } });
    expect(isSamplingSourceLive()).toBe(false);
    useSamplingStore.getState().setConfig({ sigma: { A: 0.01 } });
    expect(isSamplingSourceLive()).toBe(true);
    useDatasetStore.getState().setDataset(abcPreset.dataset);
    expect(isSamplingSourceLive()).toBe(false);
  });
});