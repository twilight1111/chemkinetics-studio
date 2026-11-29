/**
 * Manager integration tests: real stores + FakeWorker factory. Covers the
 * entry gate, task supersede races, real cancellation, source invalidation
 * and unmount-safe disposal.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  consecutiveFirstOrder,
  fitModel,
  generateSyntheticDataset,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';
import { useBootstrapStore, DEFAULT_BOOTSTRAP_CONFIG } from '@/stores/bootstrapStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import {
  activeBootstrapTaskId,
  cancelBootstrap,
  disposeBootstrap,
  isBootstrapSourceLive,
  startBootstrap,
} from './bootstrapManager';
import { FakeWorker } from './fakeWorker';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'manager-test',
    tGrid: Array.from({ length: 15 }, (_, i) => i * 4),
    noiseSd: 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

let workers: FakeWorker[] = [];
const factory = () => {
  const w = new FakeWorker();
  workers.push(w);
  return w;
};

const stubResult = { status: 'completed', nSuccessful: 10 } as BootstrapResult;

beforeEach(() => {
  disposeBootstrap();
  workers = [];
  useBootstrapStore.setState({
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_BOOTSTRAP_CONFIG, nResamples: 10 },
    startedAt: null,
    finishedAt: null,
  });
  useDatasetStore.setState({ dataset: null, importError: null });
  useResultsStore.setState({ preview: null, previewError: null, fitResult: null, fitError: null });
  useModelStore.setState({
    selectedModelId: 'consecutive-first-order',
    weightMode: 'ols',
    speciesSigma: {},
    bounds: { k1: [1e-6, 10], k2: [1e-6, 10] },
    fitInitialParams: { k1: 0.05, k2: 0.05 },
  });
});

describe('bootstrapManager: entry gate', () => {
  it('refuses to start without a dataset and fit', () => {
    const res = startBootstrap(factory);
    expect(res.ok).toBe(false);
    expect(useBootstrapStore.getState().status).toBe('idle');
    expect(workers).toHaveLength(0);
  });

  it('refuses when only a dataset exists (no fit yet)', () => {
    useDatasetStore.setState({ dataset: fixture().dataset });
    const res = startBootstrap(factory);
    expect(res.ok).toBe(false);
    expect(workers).toHaveLength(0);
  });
});

describe('bootstrapManager: run lifecycle', () => {
  it('starts a parametric task, forwards progress and completes', () => {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('running');
    expect(st.taskId).toBe(res.taskId);
    expect(activeBootstrapTaskId()).toBe(res.taskId);
    const posted = workers[0]?.posted[0];
    expect(posted?.type).toBe('run');
    expect(posted?.input.config.method).toBe('parametric');
    expect(posted?.input.config.nResamples).toBe(10);
    expect(posted?.input.dataset).toBe(dataset);
    expect(posted?.input.fit).toBe(fit);

    workers[0]?.emit({ type: 'progress', taskId: res.taskId, completed: 5, total: 10 });
    expect(useBootstrapStore.getState().progress).toEqual({ completed: 5, total: 10 });
    workers[0]?.emit({ type: 'done', taskId: res.taskId, result: stubResult });
    const done = useBootstrapStore.getState();
    expect(done.status).toBe('completed');
    expect(done.result).toBe(stubResult);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(isBootstrapSourceLive()).toBe(true);
  });

  it('forwards includeBca and counts jackknife refits in the initial total', () => {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    const posted = workers[0]?.posted[0];
    if (posted?.type !== 'run') throw new Error('expected run message');
    expect(posted.input.config.includeBca).toBe(true);
    expect(useBootstrapStore.getState().progress).toEqual({
      completed: 0,
      total: 10 + fit.residuals.length,
    });
  });

  it('includeBca=false keeps the historical total and passes it through', () => {
    useBootstrapStore.setState({
      config: { ...DEFAULT_BOOTSTRAP_CONFIG, nResamples: 10, includeBca: false },
    });
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    const posted = workers[0]?.posted[0];
    if (posted?.type !== 'run') throw new Error('expected run message');
    expect(posted.input.config.includeBca).toBe(false);
    expect(useBootstrapStore.getState().progress).toEqual({ completed: 0, total: 10 });
  });

  it('worker engine error lands in the store as error, not a result', () => {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    workers[0]?.emit({
      type: 'error',
      taskId: res.taskId,
      error: { code: 'BOOTSTRAP_INPUT_MISMATCH', message: 'mismatch' },
    });
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('error');
    expect(st.error?.code).toBe('BOOTSTRAP_INPUT_MISMATCH');
    expect(st.result).toBeNull();
  });
});

describe('bootstrapManager: cancellation and races', () => {
  function startRunning() {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    return { taskId: res.taskId, fit };
  }

  it('cancel terminates the worker, keeps progress, produces no result', () => {
    const { taskId } = startRunning();
    workers[0]?.emit({ type: 'progress', taskId, completed: 4, total: 10 });
    const inflight = workers[0]?.onmessage;
    cancelBootstrap();
    expect(workers[0]?.terminateCalls).toBe(1);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('cancelled');
    expect(st.progress).toEqual({ completed: 4, total: 10 });
    expect(st.result).toBeNull();
    expect(st.error).toBeNull();
    expect(activeBootstrapTaskId()).toBeNull();
    // A done message dispatched before termination must not resurrect a result.
    inflight?.({ data: { type: 'done', taskId, result: stubResult } });
    expect(useBootstrapStore.getState().status).toBe('cancelled');
    expect(useBootstrapStore.getState().result).toBeNull();
  });

  it('a new task after cancel is unaffected by the old task’s late messages', () => {
    const { taskId: oldTask, fit } = startRunning();
    const oldHandler = workers[0]?.onmessage;
    cancelBootstrap();
    const newTask = startBootstrap(factory);
    if (!newTask.ok) throw new Error(newTask.error.message);
    expect(newTask.taskId).not.toBe(oldTask);
    oldHandler?.({ data: { type: 'done', taskId: oldTask, result: stubResult } });
    oldHandler?.({ data: { type: 'progress', taskId: oldTask, completed: 10, total: 10 } });
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('running');
    expect(st.taskId).toBe(newTask.taskId);
    expect(st.result).toBeNull();
    expect(st.progress).toEqual({ completed: 0, total: 10 + fit.residuals.length });
  });

  it('cancel during the jackknife/BCa phase discards the in-flight BCa result', () => {
    const { taskId, fit } = startRunning();
    const n = fit.residuals.length;
    // Progress inside the unified budget: bootstrap replicates done, jackknife now running.
    workers[0]?.emit({ type: 'progress', taskId, completed: 10 + 3, total: 10 + n });
    expect(useBootstrapStore.getState().progress).toEqual({ completed: 13, total: 10 + n });
    const inflight = workers[0]?.onmessage;
    cancelBootstrap();
    expect(workers[0]?.terminateCalls).toBe(1);
    // A terminal done that would have carried jackknife + bcaMethod must NOT be written.
    const bcaResult = {
      status: 'completed',
      nSuccessful: 10,
      jackknife: { nSuccessful: n, nFailed: 0, valid: true },
      bcaMethod: 'parametric-bca',
    } as unknown as BootstrapResult;
    inflight?.({ data: { type: 'done', taskId, result: bcaResult } });
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('cancelled');
    expect(st.result).toBeNull();
    expect(st.progress).toEqual({ completed: 13, total: 10 + n });
  });

  it('a new task started after a cancelled BCa run is unaffected by the old task’s late BCa done', () => {
    const { taskId: oldTask, fit } = startRunning();
    const oldHandler = workers[0]?.onmessage;
    cancelBootstrap();
    const newTask = startBootstrap(factory);
    if (!newTask.ok) throw new Error(newTask.error.message);
    const bcaResult = {
      status: 'completed',
      jackknife: { valid: true },
      bcaMethod: 'parametric-bca',
    } as unknown as BootstrapResult;
    oldHandler?.({ data: { type: 'done', taskId: oldTask, result: bcaResult } });
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('running');
    expect(st.taskId).toBe(newTask.taskId);
    expect(st.result).toBeNull();
    expect(st.progress).toEqual({ completed: 0, total: 10 + fit.residuals.length });
  });

  it('a pre-check refusal completes normally: no fabricated progress, terminal not-executed result, no stuck running', () => {
    const { taskId, fit } = startRunning();
    const n = fit.residuals.length;
    const refused = {
      status: 'not-executed',
      notExecutedReason: 'fit-not-converged',
      nAttempted: 0,
      parameters: [],
    } as unknown as BootstrapResult;
    // A refusal emits no progress tick; the store must not invent one.
    workers[0]?.emit({ type: 'done', taskId, result: refused });
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('completed');
    expect(st.result).toBe(refused);
    expect(st.error).toBeNull();
    expect(st.progress).toEqual({ completed: 0, total: 10 + n });
    expect(activeBootstrapTaskId()).toBeNull();
    expect(workers[0]?.terminateCalls).toBe(1);
  });

  it('starting over a running task terminates the old worker and guards its messages', () => {
    const { taskId: oldTask } = startRunning();
    const oldHandler = workers[0]?.onmessage;
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    expect(workers[0]?.terminateCalls).toBe(1);
    oldHandler?.({ data: { type: 'done', taskId: oldTask, result: stubResult } });
    expect(useBootstrapStore.getState().status).toBe('running');
    expect(useBootstrapStore.getState().taskId).toBe(res.taskId);
  });

  it('cancel when idle is a no-op', () => {
    cancelBootstrap();
    expect(useBootstrapStore.getState().status).toBe('idle');
    expect(workers).toHaveLength(0);
  });
});

describe('bootstrapManager: source invalidation', () => {
  it('dataset re-import, refit or config change invalidates the stored source', () => {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    workers[0]?.emit({ type: 'done', taskId: res.taskId, result: stubResult });
    expect(isBootstrapSourceLive()).toBe(true);

    useResultsStore.setState({ fitResult: { ...fit } });
    expect(isBootstrapSourceLive()).toBe(false);
    useResultsStore.setState({ fitResult: fit });
    expect(isBootstrapSourceLive()).toBe(true);

    useDatasetStore.setState({ dataset: { ...dataset } });
    expect(isBootstrapSourceLive()).toBe(false);
    useDatasetStore.setState({ dataset });
    expect(isBootstrapSourceLive()).toBe(true);

    useModelStore.setState({ bounds: { k1: [1e-6, 5], k2: [1e-6, 10] } });
    expect(isBootstrapSourceLive()).toBe(false);
    useModelStore.setState({ bounds: { k1: [1e-6, 10], k2: [1e-6, 10] } });
    expect(isBootstrapSourceLive()).toBe(true);

    useModelStore.setState({ weightMode: 'wls' });
    expect(isBootstrapSourceLive()).toBe(false);
  });
});

describe('bootstrapManager: disposal', () => {
  it('dispose while running cancels the task and terminates the worker', () => {
    const { dataset, fit } = fixture();
    useDatasetStore.setState({ dataset });
    useResultsStore.setState({ fitResult: fit });
    const res = startBootstrap(factory);
    if (!res.ok) throw new Error(res.error.message);
    disposeBootstrap();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(useBootstrapStore.getState().status).toBe('cancelled');
    expect(activeBootstrapTaskId()).toBeNull();
  });

  it('dispose when idle is safe and repeatable (StrictMode)', () => {
    disposeBootstrap();
    disposeBootstrap();
    expect(useBootstrapStore.getState().status).toBe('idle');
    expect(workers).toHaveLength(0);
  });
});