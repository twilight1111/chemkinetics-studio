import { describe, expect, it, vi } from 'vitest';
import type { ComparisonRequest, ModelComparisonResult } from '@/engine';
import { ComparisonClient } from './comparisonClient';
import { ComparisonFakeWorker } from './comparisonFakeWorker';

const REQUEST: ComparisonRequest = {
  dataset: {
    id: 'd',
    name: 'd',
    source: 'preset',
    synthetic: true,
    species: ['A'],
    points: [{ t: 0, concentrations: { A: 1 } }],
    units: { time: 's', concentration: 'mol/L' },
  },
  initialState: { t0: 0, values: { A: 1 } },
  candidates: [{ modelId: 'first-order-decay' }],
};

function doneResult(): ModelComparisonResult {
  return {
    assumption: '假设',
    n: 5,
    species: ['A'],
    observationFingerprint: 'fp',
    initialStateFingerprint: 'ic',
    entries: [
      {
        modelId: 'first-order-decay',
        modelName: 'M1',
        rank: 'trusted',
        rankIndex: 1,
        exclusions: [],
        warnings: [],
        fit: null,
        criteria: { n: 5, p: 1, k: 2, sse: 0.1, rmse: 0.2, aic: 1, aicc: 1.5, bic: 1.2 },
        deltas: { aic: 0, aicc: 0, bic: 0 },
        weight: 1,
      },
    ],
    metric: 'aicc',
    metricFallbackReason: null,
    weightLabel: 'AICc 权重',
    weightSum: 1,
    notes: [],
  };
}

function setup() {
  const workers: ComparisonFakeWorker[] = [];
  const onStarted = vi.fn();
  const onDone = vi.fn();
  const onError = vi.fn();
  const client = new ComparisonClient(
    { onStarted, onDone, onError },
    () => {
      const w = new ComparisonFakeWorker();
      workers.push(w);
      return w;
    },
  );
  return { client, workers, onStarted, onDone, onError };
}

describe('ComparisonClient lifecycle', () => {
  it('posts a run request and reports the active task', () => {
    const { client, workers } = setup();
    client.start(1, REQUEST);
    expect(workers).toHaveLength(1);
    expect(workers[0].posted).toEqual([{ type: 'run', taskId: 1, request: REQUEST }]);
    expect(client.runningTaskId).toBe(1);
  });

  it('forwards started and done, then terminates the worker', () => {
    const { client, workers, onStarted, onDone } = setup();
    client.start(1, REQUEST);
    workers[0].emit({ type: 'started', taskId: 1 });
    expect(onStarted).toHaveBeenCalledWith(1);
    const result = doneResult();
    workers[0].emit({ type: 'done', taskId: 1, result });
    expect(onDone).toHaveBeenCalledWith(1, result);
    expect(workers[0].terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('forwards an engine error message', () => {
    const { client, workers, onError } = setup();
    client.start(2, REQUEST);
    workers[0].emit({
      type: 'error',
      taskId: 2,
      error: { code: 'FIT_CONFIG_INVALID', message: 'x' },
    });
    expect(onError).toHaveBeenCalledWith(2, { code: 'FIT_CONFIG_INVALID', message: 'x' });
    expect(client.runningTaskId).toBeNull();
  });

  it('ignores a done message whose taskId is stale', () => {
    const { client, workers, onDone } = setup();
    client.start(5, REQUEST);
    workers[0].emit({ type: 'done', taskId: 4, result: doneResult() });
    expect(onDone).not.toHaveBeenCalled();
    expect(client.runningTaskId).toBe(5);
  });

  it('superseding start detaches and terminates the previous worker', () => {
    const { client, workers, onDone } = setup();
    client.start(1, REQUEST);
    client.start(2, REQUEST);
    expect(workers[0].terminateCalls).toBe(1);
    // The old worker's handlers were detached: nothing reaches the client.
    workers[0].emit({ type: 'done', taskId: 1, result: doneResult() });
    expect(onDone).not.toHaveBeenCalled();
    const result = doneResult();
    workers[1].emit({ type: 'done', taskId: 2, result });
    expect(onDone).toHaveBeenCalledWith(2, result);
  });

  it('maps onerror / onmessageerror to a single WORKER_INTERNAL_ERROR', () => {
    const a = setup();
    a.client.start(1, REQUEST);
    a.workers[0].emitError('crash');
    expect(a.onError).toHaveBeenCalledWith(1, {
      code: 'WORKER_INTERNAL_ERROR',
      message: 'crash',
    });
    expect(a.client.runningTaskId).toBeNull();

    const b = setup();
    b.client.start(1, REQUEST);
    b.workers[0].emitMessageError('deserialize');
    expect(b.onError).toHaveBeenCalledWith(1, {
      code: 'WORKER_INTERNAL_ERROR',
      message: 'deserialize',
    });
  });

  it('maps a synchronous postMessage throw to WORKER_INTERNAL_ERROR', () => {
    const w = new ComparisonFakeWorker();
    w.throwOnPost = new Error('clone');
    const onError = vi.fn();
    const c = new ComparisonClient(
      { onStarted: vi.fn(), onDone: vi.fn(), onError },
      () => w,
    );
    c.start(9, REQUEST);
    expect(onError).toHaveBeenCalledWith(9, { code: 'WORKER_INTERNAL_ERROR', message: 'clone' });
    expect(c.runningTaskId).toBeNull();
  });

  it('cancel terminates the worker and clears the active task', () => {
    const { client, workers } = setup();
    client.start(1, REQUEST);
    client.cancel();
    expect(workers[0].terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('dispose terminates and makes future start a no-op', () => {
    const { client, workers } = setup();
    client.start(1, REQUEST);
    client.dispose();
    expect(workers[0].terminateCalls).toBe(1);
    client.start(2, REQUEST);
    expect(workers).toHaveLength(1);
    expect(client.runningTaskId).toBeNull();
  });
});
