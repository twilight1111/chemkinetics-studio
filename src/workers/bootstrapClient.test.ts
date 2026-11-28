/**
 * BootstrapClient lifecycle tests with a FakeWorker: real terminate-based
 * cancellation, task-id race guards, progress throttling, dispose safety.
 */
import { describe, expect, it } from 'vitest';
import type { BootstrapInput, BootstrapResult, EngineError } from '@/engine';
import {
  BootstrapClient,
  type BootstrapClientCallbacks,
  type WorkerLike,
} from './bootstrapClient';
import { FakeWorker } from './fakeWorker';

const input = {
  dataset: {},
  fit: {},
  config: { method: 'parametric', nResamples: 10, seed: 1 },
} as unknown as BootstrapInput;

const stubResult = { status: 'completed', nResamples: 10 } as BootstrapResult;

interface Recorded {
  progress: [number, number, number][];
  done: [number, BootstrapResult][];
  errors: [number, EngineError][];
}

function setup(nResamples = 10) {
  const workers: FakeWorker[] = [];
  const rec: Recorded = { progress: [], done: [], errors: [] };
  const callbacks: BootstrapClientCallbacks = {
    onProgress: (t, c, total) => rec.progress.push([t, c, total]),
    onDone: (t, r) => rec.done.push([t, r]),
    onError: (t, e) => rec.errors.push([t, e]),
  };
  const client = new BootstrapClient(callbacks, () => {
    const w = new FakeWorker();
    workers.push(w);
    return w;
  });
  const cfg = { ...input, config: { ...input.config, nResamples } };
  return { client, workers, rec, input: cfg };
}

describe('BootstrapClient: start and message routing', () => {
  it('posts a run request with the task id and input to a fresh worker', () => {
    const { client, workers, input: inp } = setup();
    client.start(1, inp);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.posted).toEqual([{ type: 'run', taskId: 1, input: inp }]);
    expect(client.runningTaskId).toBe(1);
  });

  it('routes progress/done to callbacks and terminates the worker on done', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const w = workers[0];
    w?.emit({ type: 'progress', taskId: 1, completed: 5, total: 10 });
    w?.emit({ type: 'progress', taskId: 1, completed: 10, total: 10 });
    w?.emit({ type: 'done', taskId: 1, result: stubResult });
    expect(rec.progress).toEqual([
      [1, 5, 10],
      [1, 10, 10],
    ]);
    expect(rec.done).toEqual([[1, stubResult]]);
    expect(w?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('routes engine errors and terminates the worker', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const error: EngineError = { code: 'BOOTSTRAP_INPUT_MISMATCH', message: 'mismatch' };
    workers[0]?.emit({ type: 'error', taskId: 1, error });
    expect(rec.errors).toEqual([[1, error]]);
    expect(rec.done).toHaveLength(0);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('ignores malformed messages and messages from other task ids', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const w = workers[0];
    w?.emit(null);
    w?.emit({ type: 'done', taskId: 999, result: stubResult });
    w?.emit({ type: 'progress', taskId: 999, completed: 1, total: 10 });
    w?.emit({ type: 'nonsense', taskId: 1 });
    expect(rec.progress).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(w?.terminateCalls).toBe(0);
  });

  it('throttles intermediate progress but always forwards the final tick', () => {
    const { client, workers, rec, input: inp } = setup(1000);
    client.start(1, inp);
    const w = workers[0];
    for (let i = 1; i <= 1000; i++) {
      w?.emit({ type: 'progress', taskId: 1, completed: i, total: 1000 });
    }
    // step = floor(1000/200) = 5 → at most ~200 forwarded updates
    expect(rec.progress.length).toBeLessThanOrEqual(201);
    expect(rec.progress.length).toBeGreaterThan(0);
    expect(rec.progress[rec.progress.length - 1]).toEqual([1, 1000, 1000]);
  });
});

describe('BootstrapClient: cancellation is real termination', () => {
  it('cancel terminates the worker and emits no result and no error', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    workers[0]?.emit({ type: 'progress', taskId: 1, completed: 4, total: 10 });
    client.cancel();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
  });

  it('a done message already in flight for a cancelled task is discarded', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const inflight = workers[0]?.onmessage;
    client.cancel();
    // Simulate a message dispatched before terminate took effect.
    inflight?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    expect(rec.done).toHaveLength(0);
  });

  it('cancel when idle is a safe no-op', () => {
    const { client, workers, rec } = setup();
    client.cancel();
    expect(workers).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
  });
});

describe('BootstrapClient: task races', () => {
  it('starting a new task terminates the old worker', () => {
    const { client, workers, input: inp } = setup();
    client.start(1, inp);
    client.start(2, inp);
    expect(workers).toHaveLength(2);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(workers[1]?.posted[0]?.taskId).toBe(2);
    expect(client.runningTaskId).toBe(2);
  });

  it('old-task done arriving after a new task started never overwrites it', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const oldHandler = workers[0]?.onmessage;
    client.start(2, inp);
    oldHandler?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    oldHandler?.({ data: { type: 'progress', taskId: 1, completed: 10, total: 10 } });
    expect(rec.done).toHaveLength(0);
    expect(rec.progress).toHaveLength(0);
    expect(client.runningTaskId).toBe(2);
    workers[1]?.emit({ type: 'done', taskId: 2, result: stubResult });
    expect(rec.done).toEqual([[2, stubResult]]);
  });

  it('old-task error after supersede is discarded', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    const oldHandler = workers[0]?.onmessage;
    client.start(2, inp);
    oldHandler?.({
      data: { type: 'error', taskId: 1, error: { code: 'WORKER_INTERNAL_ERROR', message: 'late' } },
    });
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(2);
  });
});

describe('BootstrapClient: worker crash and dispose', () => {
  it('worker onerror becomes WORKER_INTERNAL_ERROR and terminates', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    workers[0]?.onerror?.({ message: 'script error' });
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('dispose terminates the running worker and blocks further starts', () => {
    const { client, workers, rec, input: inp } = setup();
    client.start(1, inp);
    client.dispose();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(rec.done).toHaveLength(0);
    client.start(2, inp);
    expect(workers).toHaveLength(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('dispose when idle is a safe no-op (StrictMode unmount/remount)', () => {
    const { client, workers } = setup();
    client.dispose();
    client.dispose();
    expect(workers).toHaveLength(0);
  });
});

/**
 * WP3 (Batch B-Review): the bootstrap client must end the task with a single
 * WORKER_INTERNAL_ERROR — never leave it running forever — when worker
 * construction, handler wiring or postMessage throws synchronously, and when a
 * message fails to deserialize (onmessageerror). This mirrors the hardened
 * SamplingClient contract; the bootstrap path previously lacked it, so a
 * synchronous throw during start() left the store stuck in 'running'.
 */
describe('BootstrapClient: synchronous start failures never leave a permanent running task', () => {
  const inp = { ...input };

  function recordingClient(factory: () => WorkerLike) {
    const rec: Recorded = { progress: [], done: [], errors: [] };
    const client = new BootstrapClient(
      {
        onProgress: (t, c, total) => rec.progress.push([t, c, total]),
        onDone: (t, r) => rec.done.push([t, r]),
        onError: (t, e) => rec.errors.push([t, e]),
      },
      factory,
    );
    return { client, rec };
  }

  it('createWorker throwing ends the task with WORKER_INTERNAL_ERROR', () => {
    const { client, rec } = recordingClient(() => {
      throw new Error('worker construction failed');
    });
    expect(() => client.start(1, inp)).not.toThrow();
    expect(client.runningTaskId).toBeNull();
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(rec.errors[0]?.[1].message).toContain('worker construction failed');
  });

  it('postMessage throwing terminates the worker and ends the task with WORKER_INTERNAL_ERROR', () => {
    const worker = new FakeWorker();
    worker.postMessage = () => {
      throw new Error('DataCloneError: not cloneable');
    };
    const { client, rec } = recordingClient(() => worker);
    expect(() => client.start(1, inp)).not.toThrow();
    expect(worker.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
  });

  it('onmessageerror ends the task with WORKER_INTERNAL_ERROR', () => {
    const worker = new FakeWorker();
    const { client, rec } = recordingClient(() => worker);
    client.start(1, inp);
    worker.onmessageerror?.({ message: 'message deserialization failed' });
    expect(client.runningTaskId).toBeNull();
    expect(worker.terminateCalls).toBe(1);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
  });
});