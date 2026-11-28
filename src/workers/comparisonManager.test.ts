import { beforeEach, describe, expect, it } from 'vitest';
import {
  compareModels,
  type EngineError,
  type ExperimentDataset,
  type ModelComparisonResult,
} from '@/engine';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { useComparisonStore } from '@/stores/comparisonStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { ComparisonFakeWorker } from './comparisonFakeWorker';
import {
  activeComparisonTaskId,
  cancelComparison,
  disposeComparison,
  isComparisonSourceLive,
  startComparison,
  type ComparisonPrecheck,
} from './comparisonManager';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanDataset: ExperimentDataset = foundClean.dataset;

const passPrecheck: ComparisonPrecheck = () => null;

let workers: ComparisonFakeWorker[] = [];
const factory = () => {
  const w = new ComparisonFakeWorker();
  workers.push(w);
  return w;
};

function resetComparison(): void {
  useComparisonStore.setState({
    status: 'idle',
    taskId: null,
    phase: null,
    result: null,
    error: null,
    source: null,
    candidateIds: [],
    startedAt: null,
    finishedAt: null,
  });
}

function seedValid(): void {
  useDatasetStore.getState().setDataset(cleanDataset);
  useModelStore.getState().selectModel('first-order-decay');
  useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
  useComparisonStore
    .getState()
    .setCandidateIds(['first-order-decay', 'reversible-first-order']);
}

function doneResult(w: ComparisonFakeWorker | undefined): ModelComparisonResult {
  const req = w?.posted[0]?.request;
  if (!req) throw new Error('no posted request');
  const res = compareModels(req);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function expectRejected(
  res: ReturnType<typeof startComparison>,
  code: EngineError['code'],
): EngineError {
  if (res.ok) throw new Error('expected gate rejection, got a started task');
  expect(res.error.code).toBe(code);
  expect(workers).toHaveLength(0);
  expect(useComparisonStore.getState().status).toBe('idle');
  expect(useComparisonStore.getState().source).toBeNull();
  return res.error;
}

beforeEach(() => {
  disposeComparison();
  workers = [];
  resetComparison();
  useDatasetStore.setState({ dataset: null, importError: null });
});

describe('startComparison gates', () => {
  it('① rejects when no dataset is loaded', () => {
    useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
    useComparisonStore.getState().setCandidateIds(['first-order-decay', 'reversible-first-order']);
    expectRejected(startComparison(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });

  it('② rejects without a confirmed initial state', () => {
    useDatasetStore.getState().setDataset(cleanDataset);
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0); // touching the draft unconfirms it
    useComparisonStore.getState().setCandidateIds(['first-order-decay', 'reversible-first-order']);
    expectRejected(startComparison(passPrecheck, factory), 'INITIAL_STATE_INVALID');
  });

  it('③ rejects fewer than two candidates', () => {
    useDatasetStore.getState().setDataset(cleanDataset);
    useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
    useComparisonStore.getState().setCandidateIds(['first-order-decay']);
    expectRejected(startComparison(passPrecheck, factory), 'FIT_CONFIG_INVALID');
  });

  it('④ rejects an unknown candidate model id', () => {
    useDatasetStore.getState().setDataset(cleanDataset);
    useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
    useComparisonStore.getState().setCandidateIds(['first-order-decay', 'no-such-model']);
    expectRejected(startComparison(passPrecheck, factory), 'MODEL_UNKNOWN');
  });

  it('⑤ surfaces an injected precheck error without spawning a worker', () => {
    seedValid();
    const res = startComparison(
      () => ({ code: 'FIT_CONFIG_INVALID', message: 'blocked' }),
      factory,
    );
    expectRejected(res, 'FIT_CONFIG_INVALID');
  });
});

describe('startComparison lifecycle', () => {
  it('starts a task, freezes the source, and posts the request', () => {
    seedValid();
    const res = startComparison(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    expect(workers).toHaveLength(1);
    expect(workers[0].posted[0]).toMatchObject({ type: 'run', taskId: res.taskId });
    const s = useComparisonStore.getState();
    expect(s.status).toBe('running');
    expect(s.phase).toBe('spawning');
    expect(s.source).not.toBeNull();
    expect(s.source!.candidates.map((c) => c.modelId)).toEqual([
      'first-order-decay',
      'reversible-first-order',
    ]);
    expect(isComparisonSourceLive()).toBe(true);
    expect(activeComparisonTaskId()).toBe(res.taskId);
  });

  it('marks the fitting phase on the started message', () => {
    seedValid();
    const res = startComparison(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    workers[0].emit({ type: 'started', taskId: res.taskId });
    expect(useComparisonStore.getState().phase).toBe('fitting');
  });

  it('completes when the source is still current', () => {
    seedValid();
    const res = startComparison(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    const result = doneResult(workers[0]);
    workers[0].emit({ type: 'done', taskId: res.taskId, result });
    const s = useComparisonStore.getState();
    expect(s.status).toBe('completed');
    expect(s.result).toBe(result);
    expect(s.finishedAt).not.toBeNull();
    expect(workers[0].terminateCalls).toBe(1);
  });

  it('rejects a stale done (dataset changed mid-run) with no result', () => {
    seedValid();
    const res = startComparison(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    const result = doneResult(workers[0]);
    // Dataset reference changes while the task is still running.
    useDatasetStore.getState().setDataset({ ...cleanDataset, id: 'other' });
    expect(isComparisonSourceLive()).toBe(false);
    workers[0].emit({ type: 'done', taskId: res.taskId, result });
    const s = useComparisonStore.getState();
    expect(s.status).toBe('idle');
    expect(s.result).toBeNull();
    expect(s.error).toBeNull();
  });

  it('a superseding run wins; the late old-task done is ignored', () => {
    seedValid();
    const first = startComparison(passPrecheck, factory);
    if (!first.ok) throw new Error(first.error.message);
    const firstResult = doneResult(workers[0]);
    const second = startComparison(passPrecheck, factory);
    if (!second.ok) throw new Error(second.error.message);
    expect(workers).toHaveLength(2);
    expect(workers[0].terminateCalls).toBe(1);
    // Late delivery from the superseded worker.
    workers[0].emit({ type: 'done', taskId: first.taskId, result: firstResult });
    expect(useComparisonStore.getState().status).toBe('running');
    // The active worker completes the newer task.
    const secondResult = doneResult(workers[1]);
    workers[1].emit({ type: 'done', taskId: second.taskId, result: secondResult });
    expect(useComparisonStore.getState().status).toBe('completed');
    expect(useComparisonStore.getState().result).toBe(secondResult);
  });

  it('cancel terminates the worker and marks the run cancelled', () => {
    seedValid();
    const res = startComparison(passPrecheck, factory);
    if (!res.ok) throw new Error(res.error.message);
    const result = doneResult(workers[0]);
    cancelComparison();
    expect(workers[0].terminateCalls).toBe(1);
    expect(useComparisonStore.getState().status).toBe('cancelled');
    // A late done after cancel must not resurrect a result.
    workers[0].emit({ type: 'done', taskId: res.taskId, result });
    const s = useComparisonStore.getState();
    expect(s.status).toBe('cancelled');
    expect(s.result).toBeNull();
  });

  it('dispose terminates a running worker and marks it cancelled', () => {
    seedValid();
    startComparison(passPrecheck, factory);
    disposeComparison();
    expect(workers[0].terminateCalls).toBe(1);
    expect(activeComparisonTaskId()).toBeNull();
  });
});
