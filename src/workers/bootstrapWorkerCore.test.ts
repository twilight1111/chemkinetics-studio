/**
 * Worker-side handler tests. The handler is pure (injected runner), so the
 * message contract is verified in node; one integration test drives the REAL
 * accepted engine through the handler and asserts the worker path produces
 * exactly the direct-call result (no reimplementation, no transformation).
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  consecutiveFirstOrder,
  fitModel,
  generateSyntheticDataset,
  ok,
  err,
  type BootstrapInput,
  type BootstrapResult,
  type EngineResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';
import { handleBootstrapRequest, type BootstrapRunFn } from './bootstrapWorkerCore';
import type { BootstrapWorkerResponse } from './bootstrapProtocol';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'worker-core-test',
    tGrid: Array.from({ length: 21 }, (_, i) => i * 3),
    noiseSd: 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

function collect(): { posts: BootstrapWorkerResponse[]; post: (m: BootstrapWorkerResponse) => void } {
  const posts: BootstrapWorkerResponse[] = [];
  return { posts, post: (m) => posts.push(m) };
}

const stubResult = { status: 'completed' } as BootstrapResult;

describe('handleBootstrapRequest: message contract', () => {
  it('forwards every real progress tick and the done result with the task id', () => {
    const { posts, post } = collect();
    const run: BootstrapRunFn = (_input, onProgress) => {
      onProgress(1, 3);
      onProgress(2, 3);
      onProgress(3, 3);
      return ok(stubResult);
    };
    handleBootstrapRequest({ type: 'run', taskId: 7, input: { dataset: {}, fit: {}, config: {} } }, post, run);
    expect(posts).toEqual([
      { type: 'progress', taskId: 7, completed: 1, total: 3 },
      { type: 'progress', taskId: 7, completed: 2, total: 3 },
      { type: 'progress', taskId: 7, completed: 3, total: 3 },
      { type: 'done', taskId: 7, result: stubResult },
    ]);
  });

  it('passes engine errors through unchanged (e.g. pre-check refusal)', () => {
    const { posts, post } = collect();
    const run: BootstrapRunFn = () => err('BOOTSTRAP_INPUT_MISMATCH', 'dataset/fit mismatch');
    handleBootstrapRequest({ type: 'run', taskId: 2, input: { dataset: {}, fit: {}, config: {} } }, post, run);
    expect(posts).toEqual([
      {
        type: 'error',
        taskId: 2,
        error: { code: 'BOOTSTRAP_INPUT_MISMATCH', message: 'dataset/fit mismatch' },
      },
    ]);
  });

  it('converts an unexpected throw into WORKER_INTERNAL_ERROR, never a result', () => {
    const { posts, post } = collect();
    const run: BootstrapRunFn = () => {
      throw new Error('unexpected crash');
    };
    handleBootstrapRequest({ type: 'run', taskId: 3, input: { dataset: {}, fit: {}, config: {} } }, post, run);
    expect(posts).toHaveLength(1);
    const msg = posts[0];
    expect(msg?.type).toBe('error');
    if (msg?.type === 'error') {
      expect(msg.taskId).toBe(3);
      expect(msg.error.code).toBe('WORKER_INTERNAL_ERROR');
      expect(msg.error.message).toBe('unexpected crash');
    }
  });

  it('handles non-Error throws', () => {
    const { posts, post } = collect();
    const run: BootstrapRunFn = () => {
      throw 'string failure';
    };
    handleBootstrapRequest({ type: 'run', taskId: 4, input: { dataset: {}, fit: {}, config: {} } }, post, run);
    const msg = posts[0];
    expect(msg?.type).toBe('error');
    if (msg?.type === 'error') expect(msg.error.message).toBe('string failure');
  });

  it.each([
    ['null', null],
    ['malformed request', { type: 'run', taskId: 1 }],
    ['wrong direction', { type: 'done', taskId: 1, result: stubResult }],
    ['unknown type', { type: 'stop', taskId: 1 }],
  ])('ignores %s without calling the runner', (_label, msg) => {
    const { posts, post } = collect();
    let called = false;
    const run: BootstrapRunFn = () => {
      called = true;
      return ok(stubResult);
    };
    handleBootstrapRequest(msg, post, run);
    expect(called).toBe(false);
    expect(posts).toHaveLength(0);
  });
});

describe('handleBootstrapRequest: real engine integration', () => {
  it('produces exactly the direct engine result (same seed) and real progress', () => {
    const { dataset, fit } = fixture();
    const input: BootstrapInput = {
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 20, seed: 2026 },
    };
    const direct = bootstrapUncertainty(input);
    if (!direct.ok) throw new Error(direct.error.message);

    const { posts, post } = collect();
    handleBootstrapRequest({ type: 'run', taskId: 9, input }, post, bootstrapUncertainty);

    const progress = posts.filter((m) => m.type === 'progress');
    expect(progress).toHaveLength(20);
    expect(progress[progress.length - 1]).toEqual({ type: 'progress', taskId: 9, completed: 20, total: 20 });

    const done = posts.filter((m) => m.type === 'done');
    expect(done).toHaveLength(1);
    const viaWorker = done[0];
    if (viaWorker?.type !== 'done') throw new Error('expected done message');
    expect(viaWorker.taskId).toBe(9);
    // elapsedMs is wall-clock metadata, excluded from reproducibility by design.
    const { elapsedMs: _a, ...workerBody } = viaWorker.result;
    const { elapsedMs: _b, ...directBody } = direct.value;
    expect(workerBody).toEqual(directBody);
    expect(viaWorker.result.status).toBe('completed');
    expect(viaWorker.result.nAttempted).toBe(20);
  });

  it('passes includeBca through, reports unified progress, and matches the direct call', () => {
    const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
      name: 'worker-core-bca',
      tGrid: Array.from({ length: 7 }, (_, i) => i * 10),
      noiseSd: 0.002,
      relativeNoise: true,
      seed: 11,
    });
    if (!dsRes.ok) throw new Error(dsRes.error.message);
    const fitRes = fitModel(dsRes.value, {
      modelId: 'consecutive-first-order',
      initialState: ic,
    });
    if (!fitRes.ok) throw new Error(fitRes.error.message);
    const input: BootstrapInput = {
      dataset: dsRes.value,
      fit: fitRes.value,
      config: { method: 'parametric', nResamples: 5, seed: 2026, includeBca: true },
    };
    const direct = bootstrapUncertainty(input);
    if (!direct.ok) throw new Error(direct.error.message);
    const n = fitRes.value.residuals.length;
    expect(n).toBe(21);

    const { posts, post } = collect();
    handleBootstrapRequest({ type: 'run', taskId: 11, input }, post, bootstrapUncertainty);

    const progress = posts.filter((m) => m.type === 'progress');
    expect(progress).toHaveLength(5 + n);
    expect(progress[progress.length - 1]).toEqual({
      type: 'progress',
      taskId: 11,
      completed: 5 + n,
      total: 5 + n,
    });
    expect(progress.every((m) => m.type === 'progress' && m.total === 5 + n)).toBe(true);

    const done = posts.find((m) => m.type === 'done');
    if (done?.type !== 'done') throw new Error('expected done message');
    const { elapsedMs: _a, ...workerBody } = done.result;
    const { elapsedMs: _b, ...directBody } = direct.value;
    expect(workerBody).toEqual(directBody);
    expect(done.result.jackknife).toBeDefined();
    expect(done.result.bcaMethod).toBe('parametric-bca');
  });

  it('includeBca pre-check refusal emits ONLY the terminal done: no fake progress, no BCa/jackknife keys', () => {
    const { dataset, fit } = fixture();
    // A non-converged original fit is not a valid resampling center: the engine
    // refuses BEFORE any resampling, so no replicate and no jackknife refit runs.
    const nonConverged: FitResult = { ...fit, converged: false };
    const input: BootstrapInput = {
      dataset,
      fit: nonConverged,
      config: { method: 'parametric', nResamples: 10, seed: 2026, includeBca: true },
    };
    const { posts, post } = collect();
    handleBootstrapRequest({ type: 'run', taskId: 21, input }, post, bootstrapUncertainty);

    // A refusal must not fabricate progress: the only message is the terminal done.
    expect(posts.map((m) => m.type)).toEqual(['done']);
    const done = posts[0];
    if (done?.type !== 'done') throw new Error('expected done message');
    expect(done.taskId).toBe(21);
    expect(done.result.status).toBe('not-executed');
    expect(done.result.notExecutedReason).toBe('fit-not-converged');
    expect(done.result.nAttempted).toBe(0);
    expect(done.result.nSuccessful).toBe(0);
    expect(done.result.parameters).toEqual([]);
    expect(done.result.replicates).toEqual([]);
    expect(done.result.reliability.status).toBe('not-executed');
    // No partial BCa is fabricated: neither jackknife summary nor method label exist.
    expect(done.result.jackknife).toBeUndefined();
    expect(done.result.bcaMethod).toBeUndefined();
  });

  it('same input twice through the handler is reproducible', () => {
    const { dataset, fit } = fixture();
    const input: BootstrapInput = {
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 10, seed: 77 },
    };
    const results: EngineResult<BootstrapResult>[] = [];
    for (const taskId of [1, 2]) {
      const { posts, post } = collect();
      handleBootstrapRequest({ type: 'run', taskId, input }, post, bootstrapUncertainty);
      const done = posts.find((m) => m.type === 'done');
      if (done?.type !== 'done') throw new Error('expected done');
      results.push(ok(done.result));
    }
    const a = results[0];
    const b = results[1];
    if (!a?.ok || !b?.ok) throw new Error('expected ok results');
    const { elapsedMs: _a, ...bodyA } = a.value;
    const { elapsedMs: _b, ...bodyB } = b.value;
    expect(bodyA).toEqual(bodyB);
  });
});