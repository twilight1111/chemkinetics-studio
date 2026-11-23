/**
 * Sampling worker-side handler tests. The handler is pure (injected runner),
 * so the message contract is verified in node; integration tests drive the
 * REAL accepted P4-2 engine through the handler and assert the worker path
 * produces exactly the direct-call result (no reimplementation, no
 * transformation). Also pins the exactly-once termination guarantee when
 * posting a terminal message itself throws.
 */
import { describe, expect, it } from 'vitest';
import {
  optimizeSampling,
  ok,
  err,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { handleSamplingRequest, type SamplingRunFn } from './samplingWorkerCore';
import type { SamplingWorkerResponse } from './samplingProtocol';

const config: SamplingDesignConfig = {
  modelId: 'consecutive-first-order',
  initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
  params: { k1: 0.1, k2: 0.05 },
  observedSpecies: ['A', 'B', 'C'],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
  tRange: [0, 60],
  budget: 6,
};

const stubResult = { times: [0, 30, 60] } as SamplingDesignResult;

function collect(): { posts: SamplingWorkerResponse[]; post: (m: SamplingWorkerResponse) => void } {
  const posts: SamplingWorkerResponse[] = [];
  return { posts, post: (m) => posts.push(m) };
}

function request(taskId = 1, input: SamplingDesignConfig = config) {
  return { type: 'run', taskId, input };
}

describe('handleSamplingRequest: message contract', () => {
  it('emits started before the search and exactly one done with the task id', () => {
    const { posts, post } = collect();
    const order: string[] = [];
    const run: SamplingRunFn = () => {
      order.push('run');
      return ok(stubResult);
    };
    handleSamplingRequest(request(7), (m) => {
      order.push(m.type);
      post(m);
    }, run);
    expect(order).toEqual(['started', 'run', 'done']);
    expect(posts).toEqual([
      { type: 'started', taskId: 7 },
      { type: 'done', taskId: 7, result: stubResult },
    ]);
  });

  it('passes engine errors through unchanged after started', () => {
    const { posts, post } = collect();
    const run: SamplingRunFn = () => err('FIT_WEIGHTS_INVALID', 'sigma missing');
    handleSamplingRequest(request(2), post, run);
    expect(posts).toEqual([
      { type: 'started', taskId: 2 },
      {
        type: 'error',
        taskId: 2,
        error: { code: 'FIT_WEIGHTS_INVALID', message: 'sigma missing' },
      },
    ]);
  });

  it('converts an unexpected throw into WORKER_INTERNAL_ERROR, never a result', () => {
    const { posts, post } = collect();
    const run: SamplingRunFn = () => {
      throw new Error('unexpected crash');
    };
    handleSamplingRequest(request(3), post, run);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({ type: 'started', taskId: 3 });
    const msg = posts[1];
    expect(msg?.type).toBe('error');
    if (msg?.type === 'error') {
      expect(msg.taskId).toBe(3);
      expect(msg.error.code).toBe('WORKER_INTERNAL_ERROR');
      expect(msg.error.message).toBe('unexpected crash');
    }
  });

  it('handles non-Error throws', () => {
    const { posts, post } = collect();
    const run: SamplingRunFn = () => {
      throw 'string failure';
    };
    handleSamplingRequest(request(4), post, run);
    const msg = posts[1];
    expect(msg?.type).toBe('error');
    if (msg?.type === 'error') expect(msg.error.message).toBe('string failure');
  });

  it.each([
    ['null', null],
    ['request without input', { type: 'run', taskId: 1 }],
    ['non-integer taskId', { type: 'run', taskId: 1.5, input: config }],
    ['string taskId', { type: 'run', taskId: '1', input: config }],
    ['empty input', { type: 'run', taskId: 1, input: {} }],
    ['input missing sigma', { type: 'run', taskId: 1, input: { ...config, sigma: undefined } }],
    ['input missing tRange', { type: 'run', taskId: 1, input: { ...config, tRange: undefined } }],
    ['wrong direction', { type: 'done', taskId: 1, result: stubResult }],
    ['unknown type', { type: 'stop', taskId: 1 }],
  ])('ignores %s without calling the runner', (_label, msg) => {
    const { posts, post } = collect();
    let called = false;
    const run: SamplingRunFn = () => {
      called = true;
      return ok(stubResult);
    };
    handleSamplingRequest(msg, post, run);
    expect(called).toBe(false);
    expect(posts).toHaveLength(0);
  });
});

describe('handleSamplingRequest: exactly-once termination', () => {
  it('a throwing done post yields a single WORKER_INTERNAL_ERROR, no duplicate terminal', () => {
    const delivered: SamplingWorkerResponse[] = [];
    const post = (m: SamplingWorkerResponse): void => {
      if (m.type === 'done') throw new Error('clone failed');
      delivered.push(m);
    };
    handleSamplingRequest(request(5), post, () => ok(stubResult));
    expect(delivered.map((m) => m.type)).toEqual(['started', 'error']);
    const msg = delivered[1];
    if (msg?.type === 'error') {
      expect(msg.error.code).toBe('WORKER_INTERNAL_ERROR');
      expect(msg.error.message).toBe('clone failed');
    }
  });

  it('a throwing started post still delivers exactly one terminal error', () => {
    const delivered: SamplingWorkerResponse[] = [];
    const post = (m: SamplingWorkerResponse): void => {
      if (m.type === 'started') throw new Error('post broken');
      delivered.push(m);
    };
    handleSamplingRequest(request(6), post, () => ok(stubResult));
    expect(delivered.map((m) => m.type)).toEqual(['error']);
  });

  it('when every post throws, the failure propagates (worker-global onerror path), nothing fabricated', () => {
    const post = (): void => {
      throw new Error('post broken');
    };
    expect(() => handleSamplingRequest(request(7), post, () => ok(stubResult))).toThrow('post broken');
  });

  it('a throwing run after started yields exactly one error terminal', () => {
    const { posts, post } = collect();
    const run: SamplingRunFn = () => {
      throw new Error('mid-search crash');
    };
    handleSamplingRequest(request(8), post, run);
    const terminals = posts.filter((m) => m.type === 'done' || m.type === 'error');
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.type).toBe('error');
  });
});

describe('handleSamplingRequest: real engine integration', () => {
  it('produces exactly the direct engine result, field by field', () => {
    const direct = optimizeSampling(config);
    if (!direct.ok) throw new Error(direct.error.message);

    const { posts, post } = collect();
    handleSamplingRequest(request(9), post, optimizeSampling);

    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({ type: 'started', taskId: 9 });
    const done = posts[1];
    if (done?.type !== 'done') throw new Error('expected done message');
    expect(done.taskId).toBe(9);
    expect(done.result).toEqual(direct.value);
    expect(done.result.times).toHaveLength(config.budget);
    expect(done.result.fisher.identifiable).toBe(true);
  });

  it('rank-deficient design is a real done result with invalid score, not an error', () => {
    const rdConfig: SamplingDesignConfig = {
      ...config,
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
    };
    const direct = optimizeSampling(rdConfig);
    if (!direct.ok) throw new Error(direct.error.message);

    const { posts, post } = collect();
    handleSamplingRequest(request(10, rdConfig), post, optimizeSampling);

    const done = posts.find((m) => m.type === 'done');
    if (done?.type !== 'done') throw new Error('expected done message');
    expect(done.result).toEqual(direct.value);
    expect(done.result.fisher.identifiable).toBe(false);
    expect(done.result.fisher.logDeterminantValid).toBe(false);
    expect(done.result.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(done.result.improvementOverBaseline).toBeNull();
  });

  it('real engine validation errors pass through unchanged (invalid budget)', () => {
    const badConfig: SamplingDesignConfig = { ...config, budget: 0 };
    const { posts, post } = collect();
    handleSamplingRequest(request(11, badConfig), post, optimizeSampling);
    expect(posts[0]).toEqual({ type: 'started', taskId: 11 });
    const msg = posts[1];
    expect(msg?.type).toBe('error');
    if (msg?.type === 'error') {
      expect(msg.error.code).toBe('FIT_CONFIG_INVALID');
    }
    expect(posts).toHaveLength(2);
  });

  it('same input twice through the handler is reproducible', () => {
    const results: SamplingDesignResult[] = [];
    for (const taskId of [1, 2]) {
      const { posts, post } = collect();
      handleSamplingRequest(request(taskId), post, optimizeSampling);
      const done = posts.find((m) => m.type === 'done');
      if (done?.type !== 'done') throw new Error('expected done');
      results.push(done.result);
    }
    expect(results[0]).toEqual(results[1]);
  });
});