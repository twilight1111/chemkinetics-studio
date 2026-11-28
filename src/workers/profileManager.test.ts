import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fitModel,
  firstOrderDecay,
  generateSyntheticDataset,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
  type ProfileLikelihoodResult,
} from '@/engine';
import { DEFAULT_PROFILE_CONFIG, useProfileStore } from '@/stores/profileStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import {
  activeProfileTaskId,
  cancelProfile,
  disposeProfile,
  startProfile,
} from './profileManager';
import type { ProfileRunRequest } from './profileProtocol';
import type { ProfileWorkerFactory, ProfileWorkerLike } from './profileClient';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };

class FakeProfileWorker implements ProfileWorkerLike {
  posted: ProfileRunRequest[] = [];
  terminateCalls = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: ((event: { message?: string }) => void) | null = null;
  postMessage(message: ProfileRunRequest): void { this.posted.push(message); }
  terminate(): void { this.terminateCalls++; }
  emit(data: unknown): void { this.onmessage?.({ data }); }
}

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const datasetResult = generateSyntheticDataset(firstOrderDecay, ic, [0.08], {
    name: 'profile-manager-test',
    tGrid: Array.from({ length: 13 }, (_, index) => index * 2),
    noiseSd: 0.003,
    relativeNoise: true,
    seed: 33,
  });
  if (!datasetResult.ok) throw new Error(datasetResult.error.message);
  const fitResult = fitModel(datasetResult.value, {
    modelId: 'first-order-decay',
    initialState: ic,
  });
  if (!fitResult.ok) throw new Error(fitResult.error.message);
  return { dataset: datasetResult.value, fit: fitResult.value };
}

function resetStores(dataset: ExperimentDataset | null = null, fit: FitResult | null = null) {
  disposeProfile();
  useDatasetStore.setState({ dataset, importError: null });
  useResultsStore.setState({
    preview: null,
    previewError: null,
    fitResult: fit,
    fitError: null,
    fitDataset: fit ? dataset : null,
  });
  useModelStore.setState({
    selectedModelId: 'first-order-decay',
    bounds: fit?.boundsUsed ?? { k: [1e-5, 1] as [number, number] },
    fitInitialParams: fit?.params ?? { k: 0.08 },
    weightMode: 'ols',
    speciesSigma: {},
  });
  useProfileStore.setState({
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_PROFILE_CONFIG, parameter: 'k', gridPoints: 9 },
    startedAt: null,
    finishedAt: null,
  });
}

const stubResult = { parameter: 'k', intervalStatus: 'closed' } as ProfileLikelihoodResult;

beforeEach(() => {
  const data = fixture();
  resetStores(data.dataset, data.fit);
});
afterEach(() => disposeProfile());

describe('profileManager', () => {
  it('starts a worker using the current dataset/fit and generated bounded grid', () => {
    const worker = new FakeProfileWorker();
    const factory: ProfileWorkerFactory = () => worker;
    const started = startProfile(factory);
    expect(started.ok).toBe(true);
    expect(worker.posted).toHaveLength(1);
    const request = worker.posted[0];
    expect(request?.type).toBe('run');
    if (!request) return;
    expect(request.input.dataset).toBe(useDatasetStore.getState().dataset);
    expect(request.input.fit).toBe(useResultsStore.getState().fitResult);
    expect(request.input.parameter).toBe('k');
    expect(request.input.grid).toHaveLength(9);
    expect(request.input.grid[0]!).toBeCloseTo(request.input.fit.boundsUsed.k[0], 12);
    expect(request.input.grid[8]!).toBeCloseTo(request.input.fit.boundsUsed.k[1], 12);
    expect(useProfileStore.getState().status).toBe('running');
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('completed');
    expect(useProfileStore.getState().result).toBe(stubResult);
  });

  it('rejects a fit whose stored dataset provenance is not the current dataset', () => {
    useResultsStore.setState({ fitDataset: null });
    const worker = new FakeProfileWorker();
    const started = startProfile(() => worker);
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error.code).toBe('PROFILE_INPUT_MISMATCH');
    expect(worker.posted).toHaveLength(0);
  });

  it('rejects a result if profile configuration changes while the worker is running', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    useProfileStore.getState().setConfig({ parameter: 'stale-parameter' });
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('idle');
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('cancels by terminating the worker without accepting a later result', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    disposeProfile();
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(worker.terminateCalls).toBe(1);
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('reflects a worker engine error into the store', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    const error = { code: 'FIT_NOT_CONVERGED' as const, message: 'boom' };
    worker.emit({ type: 'error', taskId: request.taskId, error });
    const state = useProfileStore.getState();
    expect(state.status).toBe('error');
    expect(state.error).toEqual(error);
    expect(state.result).toBeNull();
    expect(state.finishedAt).not.toBeNull();
  });

  it('reflects worker progress into the store', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    worker.emit({ type: 'progress', taskId: request.taskId, completed: 3, total: 9 });
    expect(useProfileStore.getState().status).toBe('running');
    expect(useProfileStore.getState().progress).toEqual({ completed: 3, total: 9 });
  });

  it('cancelProfile terminates the worker and marks the task cancelled without a result', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    cancelProfile();
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    const state = useProfileStore.getState();
    expect(state.status).toBe('cancelled');
    expect(state.result).toBeNull();
    expect(worker.terminateCalls).toBe(1);
  });

  it('handles rapid successive tasks without crosstalk', () => {
    const workers: FakeProfileWorker[] = [];
    const factory: ProfileWorkerFactory = () => {
      const worker = new FakeProfileWorker();
      workers.push(worker);
      return worker;
    };
    const first = startProfile(factory);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = startProfile();
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(workers).toHaveLength(2);
    const [firstWorker, secondWorker] = workers;
    expect(firstWorker.terminateCalls).toBe(1);
    const request = secondWorker.posted[0];
    if (!request) throw new Error('missing worker request');
    // A late completion from the superseded task is ignored.
    firstWorker.emit({ type: 'done', taskId: first.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('running');
    expect(useProfileStore.getState().taskId).toBe(second.taskId);
    // The current task completes normally.
    secondWorker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('completed');
    expect(useProfileStore.getState().result).toBe(stubResult);
  });

  it('rejects a result after the current dataset changes mid-run', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    const original = useDatasetStore.getState().dataset;
    if (!original) throw new Error('missing dataset');
    useDatasetStore.setState({ dataset: { ...original } });
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('idle');
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('rejects a result after the reference fit is replaced mid-run', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    const fit = useResultsStore.getState().fitResult;
    if (!fit) throw new Error('missing fit');
    useResultsStore.setState({ fitResult: { ...fit } });
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('idle');
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('rejects a result after the profile configuration changes mid-run', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    const request = worker.posted[0];
    if (!request) throw new Error('missing worker request');
    useProfileStore.getState().setConfig({ gridPoints: 15 });
    worker.emit({ type: 'done', taskId: request.taskId, result: stubResult });
    expect(useProfileStore.getState().status).toBe('idle');
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('disposeProfile terminates the running worker and releases the client', () => {
    const worker = new FakeProfileWorker();
    startProfile(() => worker);
    expect(activeProfileTaskId()).not.toBeNull();
    disposeProfile();
    expect(worker.terminateCalls).toBe(1);
    expect(activeProfileTaskId()).toBeNull();
    expect(useProfileStore.getState().status).toBe('cancelled');
  });

  it('tracks the active task id and clears it on completion', () => {
    const worker = new FakeProfileWorker();
    const started = startProfile(() => worker);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(activeProfileTaskId()).toBe(started.taskId);
    worker.emit({ type: 'done', taskId: started.taskId, result: stubResult });
    expect(activeProfileTaskId()).toBeNull();
  });
});
