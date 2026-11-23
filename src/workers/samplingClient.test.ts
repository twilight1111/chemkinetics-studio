/**
 * SamplingClient lifecycle tests with SamplingFakeWorker: real terminate-based
 * cancellation, task-id race guards, synchronous construction/postMessage
 * exception capture, exactly-once completion, dispose safety. One integration
 * test wires the fake worker to the real handler + accepted P4-2 engine, so
 * the full protocol path is exercised in node without a browser Worker.
 */
import { describe, expect, it } from 'vitest';
import {
  optimizeSampling,
  type EngineError,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { SamplingClient, type SamplingClientCallbacks } from './samplingClient';
import { SamplingFakeWorker } from './samplingFakeWorker';
import { handleSamplingRequest } from './samplingWorkerCore';

const input: SamplingDesignConfig = {
  modelId: 'consecutive-first-order',
  initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
  params: { k1: 0.1, k2: 0.05 },
  observedSpecies: ['A', 'B', 'C'],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
  tRange: [0, 60],
  budget: 6,
};

// The done shape guard checks the full result structure, so lifecycle tests
// use a REAL deterministic engine result as the done fixture.
function directResult(): SamplingDesignResult {
  const res = optimizeSampling(input);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const stubResult = directResult();

interface Recorded {
  started: number[];
  done: [number, SamplingDesignResult][];
  errors: [number, EngineError][];
}

function setup() {
  const workers: SamplingFakeWorker[] = [];
  const rec: Recorded = { started: [], done: [], errors: [] };
  const callbacks: SamplingClientCallbacks = {
    onStarted: (t) => rec.started.push(t),
    onDone: (t, r) => rec.done.push([t, r]),
    onError: (t, e) => rec.errors.push([t, e]),
  };
  const client = new SamplingClient(callbacks, () => {
    const w = new SamplingFakeWorker();
    workers.push(w);
    return w;
  });
  return { client, workers, rec };
}

describe('SamplingClient: start and message routing', () => {
  it('posts a run request with the task id and input to a fresh worker', () => {
    const { client, workers } = setup();
    client.start(1, input);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.posted).toEqual([{ type: 'run', taskId: 1, input }]);
    expect(client.runningTaskId).toBe(1);
  });

  it('routes the real started event without terminating the worker', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.emit({ type: 'started', taskId: 1 });
    expect(rec.started).toEqual([1]);
    expect(workers[0]?.terminateCalls).toBe(0);
    expect(client.runningTaskId).toBe(1);
  });

  it('routes done to callbacks, terminates the worker, and completes exactly once', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const w = workers[0];
    w?.emit({ type: 'started', taskId: 1 });
    w?.emit({ type: 'done', taskId: 1, result: stubResult });
    // Late duplicates after completion must not fire a second terminal.
    w?.emit({ type: 'done', taskId: 1, result: stubResult });
    w?.emit({ type: 'error', taskId: 1, error: { code: 'WORKER_INTERNAL_ERROR', message: 'late' } });
    expect(rec.done).toEqual([[1, stubResult]]);
    expect(rec.errors).toHaveLength(0);
    expect(w?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('routes engine errors, terminates the worker, and ends exactly once', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const error: EngineError = { code: 'FIT_CONFIG_INVALID', message: 'bad budget' };
    const w = workers[0];
    w?.emit({ type: 'error', taskId: 1, error });
    w?.emit({ type: 'done', taskId: 1, result: stubResult });
    expect(rec.errors).toEqual([[1, error]]);
    expect(rec.done).toHaveLength(0);
    expect(w?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('ignores malformed messages (including any progress-shaped message)', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const w = workers[0];
    w?.emit(null);
    w?.emit({ type: 'nonsense', taskId: 1 });
    w?.emit({ type: 'done', taskId: 1 });
    w?.emit({ type: 'error', taskId: 1, error: { code: 42 } });
    w?.emit({ type: 'done', taskId: 1.5, result: stubResult });
    w?.emit({ type: 'progress', taskId: 1, completed: 1, total: 2 });
    expect(rec.started).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(w?.terminateCalls).toBe(0);
  });

  it('ignores messages from other task ids', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const w = workers[0];
    w?.emit({ type: 'started', taskId: 999 });
    w?.emit({ type: 'done', taskId: 999, result: stubResult });
    w?.emit({ type: 'error', taskId: 999, error: { code: 'WORKER_INTERNAL_ERROR', message: 'x' } });
    expect(rec.started).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(w?.terminateCalls).toBe(0);
  });
});

describe('SamplingClient: cancellation is real termination', () => {
  it('cancel terminates the worker and emits no result and no error', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.emit({ type: 'started', taskId: 1 });
    client.cancel();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
  });

  it('a done message already in flight for a cancelled task is discarded', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const inflight = workers[0]?.onmessage;
    client.cancel();
    // Simulate a message dispatched before terminate took effect.
    inflight?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    inflight?.({ data: { type: 'error', taskId: 1, error: { code: 'WORKER_INTERNAL_ERROR', message: 'late' } } });
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
  });

  it('cancel when idle is a safe no-op', () => {
    const { client, workers, rec } = setup();
    client.cancel();
    expect(workers).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
  });
});

describe('SamplingClient: duplicate start and task races', () => {
  it('starting a new task terminates the old worker (supersede)', () => {
    const { client, workers } = setup();
    client.start(1, input);
    client.start(2, input);
    expect(workers).toHaveLength(2);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(workers[1]?.posted[0]?.taskId).toBe(2);
    expect(client.runningTaskId).toBe(2);
  });

  it('restarting the same task id supersedes the previous worker cleanly', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    client.start(1, input);
    expect(workers).toHaveLength(2);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBe(1);
    workers[1]?.emit({ type: 'done', taskId: 1, result: stubResult });
    expect(rec.done).toEqual([[1, stubResult]]);
  });

  it('old-task messages arriving after a new task started never overwrite it', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldHandler = workers[0]?.onmessage;
    client.start(2, input);
    oldHandler?.({ data: { type: 'started', taskId: 1 } });
    oldHandler?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    oldHandler?.({ data: { type: 'error', taskId: 1, error: { code: 'WORKER_INTERNAL_ERROR', message: 'late' } } });
    expect(rec.started).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(2);
    workers[1]?.emit({ type: 'done', taskId: 2, result: stubResult });
    expect(rec.done).toEqual([[2, stubResult]]);
  });
});

describe('SamplingClient: synchronous exceptions and crashes', () => {
  it('worker construction failure becomes WORKER_INTERNAL_ERROR, no zombie task', () => {
    const rec: Recorded = { started: [], done: [], errors: [] };
    const callbacks: SamplingClientCallbacks = {
      onStarted: (t) => rec.started.push(t),
      onDone: (t, r) => rec.done.push([t, r]),
      onError: (t, e) => rec.errors.push([t, e]),
    };
    let fail = true;
    const workers: SamplingFakeWorker[] = [];
    const client = new SamplingClient(callbacks, () => {
      if (fail) throw new Error('worker construction failed');
      const w = new SamplingFakeWorker();
      workers.push(w);
      return w;
    });
    client.start(1, input);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[0]).toBe(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(rec.errors[0]?.[1].message).toBe('worker construction failed');
    expect(client.runningTaskId).toBeNull();
    // The client recovers: a later start with a working factory succeeds.
    fail = false;
    client.start(2, input);
    expect(client.runningTaskId).toBe(2);
    workers[0]?.emit({ type: 'done', taskId: 2, result: stubResult });
    expect(rec.done).toEqual([[2, stubResult]]);
  });

  it('postMessage synchronous throw becomes WORKER_INTERNAL_ERROR and terminates', () => {
    const { client, workers, rec } = setup();
    const w = new SamplingFakeWorker();
    w.throwOnPost = new Error('DataCloneError');
    const failing = new SamplingClient(
      {
        onStarted: (t) => rec.started.push(t),
        onDone: (t, r) => rec.done.push([t, r]),
        onError: (t, e) => rec.errors.push([t, e]),
      },
      () => {
        workers.push(w);
        return w;
      },
    );
    failing.start(1, input);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(rec.errors[0]?.[1].message).toBe('DataCloneError');
    expect(w.terminateCalls).toBe(1);
    expect(failing.runningTaskId).toBeNull();
    expect(w.posted).toHaveLength(0);
    expect(client.runningTaskId).toBeNull();
  });

  it('worker onerror becomes WORKER_INTERNAL_ERROR and terminates', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.onerror?.({ message: 'script error' });
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(rec.errors[0]?.[1].message).toBe('script error');
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('worker onerror without a message uses a truthful default', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.onerror?.({});
    expect(rec.errors[0]?.[1].message).toBe('Sampling worker crashed');
  });

  it('a late onerror after completion does not fire a second terminal', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const crash = workers[0]?.onerror;
    workers[0]?.emit({ type: 'done', taskId: 1, result: stubResult });
    crash?.({ message: 'late crash' });
    expect(rec.done).toHaveLength(1);
    expect(rec.errors).toHaveLength(0);
  });
});

describe('SamplingClient: dispose', () => {
  it('dispose terminates the running worker and blocks further starts', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    client.dispose();
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(rec.done).toHaveLength(0);
    client.start(2, input);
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

describe('SamplingClient: worker instance identity (same-taskId restart)', () => {
  it('rejects a late done injected from the old worker after a same-taskId restart', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldHandler = workers[0]?.onmessage;
    client.start(1, input);
    oldHandler?.({ data: { type: 'started', taskId: 1 } });
    oldHandler?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    expect(rec.started).toHaveLength(0);
    expect(rec.done).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(workers[1]?.terminateCalls).toBe(0);
  });

  it('rejects a late error injected from the old worker after a same-taskId restart', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldHandler = workers[0]?.onmessage;
    client.start(1, input);
    oldHandler?.({
      data: { type: 'error', taskId: 1, error: { code: 'WORKER_INTERNAL_ERROR', message: 'old task' } },
    });
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(workers[1]?.terminateCalls).toBe(0);
  });

  it('a late onerror from the old worker does not terminate the new worker (same taskId)', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldCrash = workers[0]?.onerror;
    client.start(1, input);
    oldCrash?.({ message: 'old worker crash' });
    expect(rec.errors).toHaveLength(0);
    expect(workers[1]?.terminateCalls).toBe(0);
    expect(client.runningTaskId).toBe(1);
  });

  it('the new worker still completes normally after a same-taskId restart', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    client.start(1, input);
    workers[1]?.emit({ type: 'started', taskId: 1 });
    workers[1]?.emit({ type: 'done', taskId: 1, result: stubResult });
    expect(rec.started).toEqual([1]);
    expect(rec.done).toEqual([[1, stubResult]]);
    expect(workers[1]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });
});

describe('SamplingClient: onmessageerror', () => {
  it('maps messageerror to WORKER_INTERNAL_ERROR, terminates, and detaches all handlers', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.emitMessageError('deserialization failed');
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]?.[0]).toBe(1);
    expect(rec.errors[0]?.[1].code).toBe('WORKER_INTERNAL_ERROR');
    expect(rec.errors[0]?.[1].message).toBe('deserialization failed');
    expect(rec.done).toHaveLength(0);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
    expect(workers[0]?.onmessage).toBeNull();
    expect(workers[0]?.onerror).toBeNull();
    expect(workers[0]?.onmessageerror).toBeNull();
  });

  it('uses a truthful default message when none is provided', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    workers[0]?.emitMessageError();
    expect(rec.errors[0]?.[1].message).toBe('Sampling worker message deserialization failed');
  });

  it('a late done after messageerror does not fire the success callback', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const inflight = workers[0]?.onmessage;
    workers[0]?.emitMessageError('broken message');
    inflight?.({ data: { type: 'done', taskId: 1, result: stubResult } });
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(1);
  });

  it('a late onerror after messageerror does not fire a second error', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const crash = workers[0]?.onerror;
    workers[0]?.emitMessageError('broken message');
    crash?.({ message: 'late crash' });
    expect(rec.errors).toHaveLength(1);
  });

  it('an old worker messageerror never affects the new worker (different taskId)', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldMsgError = workers[0]?.onmessageerror;
    client.start(2, input);
    oldMsgError?.({ message: 'old worker message error' });
    expect(rec.errors).toHaveLength(0);
    expect(workers[1]?.terminateCalls).toBe(0);
    expect(client.runningTaskId).toBe(2);
    workers[1]?.emit({ type: 'done', taskId: 2, result: stubResult });
    expect(rec.done).toEqual([[2, stubResult]]);
  });

  it('an old worker messageerror never affects the new worker (same taskId)', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const oldMsgError = workers[0]?.onmessageerror;
    client.start(1, input);
    oldMsgError?.({ message: 'old worker message error' });
    expect(rec.errors).toHaveLength(0);
    expect(workers[1]?.terminateCalls).toBe(0);
    expect(client.runningTaskId).toBe(1);
  });
});

describe('SamplingClient: done result shape guard', () => {
  const asRec = (o: object) => o as unknown as Record<string, unknown>;
  const malformedDone: [string, (r: SamplingDesignResult) => void][] = [
    ['missing times', (r) => Reflect.deleteProperty(r, 'times')],
    ['times not an array', (r) => { asRec(r).times = '0,30,60'; }],
    ['times element not a number', (r) => { r.times = [0, '30'] as unknown as number[]; }],
    ['missing criterion', (r) => Reflect.deleteProperty(r, 'criterion')],
    ['criterion wrong type', (r) => { asRec(r).criterion = '-Infinity'; }],
    ['missing fisher', (r) => Reflect.deleteProperty(r, 'fisher')],
    ['fisher null', (r) => { asRec(r).fisher = null; }],
    ['fisher.identifiable missing', (r) => Reflect.deleteProperty(r.fisher, 'identifiable')],
    ['fisher.identifiable wrong type', (r) => { asRec(r.fisher).identifiable = 'true'; }],
    ['fisher.logDeterminantValid missing', (r) => Reflect.deleteProperty(r.fisher, 'logDeterminantValid')],
    ['fisher.rank wrong type', (r) => { asRec(r.fisher).rank = '2'; }],
    ['fisher.matrix not nested arrays', (r) => { asRec(r.fisher).matrix = [1, 2]; }],
    ['fisher.warnings wrong type', (r) => { asRec(r.fisher).warnings = 'none'; }],
    ['missing baseline', (r) => Reflect.deleteProperty(r, 'baseline')],
    ['baseline.logDeterminantValid missing', (r) => Reflect.deleteProperty(r.baseline, 'logDeterminantValid')],
    ['baseline.logDeterminant wrong type', (r) => { asRec(r.baseline).logDeterminant = null; }],
    ['improvementOverBaseline wrong type', (r) => { asRec(r).improvementOverBaseline = '0.5'; }],
    ['missing diagnostics', (r) => Reflect.deleteProperty(r, 'diagnostics')],
    ['diagnostics.termination wrong type', (r) => { asRec(r.diagnostics).termination = 3; }],
    ['diagnostics.tRange wrong length', (r) => { asRec(r.diagnostics).tRange = [0]; }],
    ['diagnostics.observedSpecies wrong element type', (r) => { asRec(r.diagnostics).observedSpecies = [1]; }],
    ['missing assumptions', (r) => Reflect.deleteProperty(r, 'assumptions')],
    ['assumptions wrong type', (r) => { asRec(r).assumptions = 42; }],
    ['warnings not an array', (r) => { asRec(r).warnings = 'warn'; }],
    ['warnings element wrong type', (r) => { asRec(r).warnings = [1]; }],
  ];

  it.each(malformedDone)('rejects a done result with %s', (_label, mutate) => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const bad = structuredClone(stubResult);
    mutate(bad);
    workers[0]?.emit({ type: 'done', taskId: 1, result: bad });
    expect(rec.done).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(client.runningTaskId).toBe(1);
    expect(workers[0]?.terminateCalls).toBe(0);
  });

  it('accepts legitimate non-finite scores and null improvement (no scientific re-validation)', () => {
    const { client, workers, rec } = setup();
    client.start(1, input);
    const r = structuredClone(stubResult);
    r.criterion = Number.NEGATIVE_INFINITY;
    r.fisher.logDeterminant = Number.NEGATIVE_INFINITY;
    r.fisher.conditionNumber = Number.POSITIVE_INFINITY;
    r.improvementOverBaseline = null;
    workers[0]?.emit({ type: 'done', taskId: 1, result: r });
    expect(rec.done).toHaveLength(1);
    expect(rec.done[0]?.[1].criterion).toBe(Number.NEGATIVE_INFINITY);
  });

  it('accepts a real rank-deficient engine result end to end', () => {
    const rdInput: SamplingDesignConfig = { ...input, observedSpecies: ['A'], sigma: { A: 0.01 } };
    const direct = optimizeSampling(rdInput);
    if (!direct.ok) throw new Error(direct.error.message);
    const { client, workers, rec } = setup();
    client.start(1, rdInput);
    workers[0]?.emit({ type: 'done', taskId: 1, result: direct.value });
    expect(rec.done).toEqual([[1, direct.value]]);
    expect(rec.done[0]?.[1].fisher.identifiable).toBe(false);
  });
});

describe('SamplingClient: full protocol path with the real engine', () => {
  it('start → started → done delivers exactly the direct engine result', () => {
    const direct = optimizeSampling(input);
    if (!direct.ok) throw new Error(direct.error.message);

    const rec: Recorded = { started: [], done: [], errors: [] };
    const client = new SamplingClient(
      {
        onStarted: (t) => rec.started.push(t),
        onDone: (t, r) => rec.done.push([t, r]),
        onError: (t, e) => rec.errors.push([t, e]),
      },
      () => {
        const w = new SamplingFakeWorker();
        const post = w.postMessage.bind(w);
        // Wire the fake worker to the real handler + accepted engine: the
        // synchronous search runs inside postMessage, as in a real worker.
        w.postMessage = (msg) => {
          post(msg);
          handleSamplingRequest(msg, (r) => w.emit(r), optimizeSampling);
        };
        return w;
      },
    );
    client.start(1, input);
    expect(rec.started).toEqual([1]);
    expect(rec.errors).toHaveLength(0);
    expect(rec.done).toHaveLength(1);
    expect(rec.done[0]?.[0]).toBe(1);
    expect(rec.done[0]?.[1]).toEqual(direct.value);
    expect(client.runningTaskId).toBeNull();
  });
});