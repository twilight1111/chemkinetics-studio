import { describe, expect, it } from 'vitest';
import type { EngineError, ProfileLikelihoodConfig, ProfileLikelihoodResult } from '@/engine';
import { ProfileClient, type ProfileClientCallbacks, type ProfileWorkerLike } from './profileClient';

const input = {
  dataset: {},
  fit: {},
  parameter: 'k',
  grid: [0.1, 0.2, 0.3],
} as unknown as ProfileLikelihoodConfig;
const result = { parameter: 'k' } as ProfileLikelihoodResult;

class FakeProfileWorker implements ProfileWorkerLike {
  posted: Array<{ type: 'run'; taskId: number; input: ProfileLikelihoodConfig }> = [];
  terminateCalls = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: ((event: { message?: string }) => void) | null = null;
  postMessage(message: { type: 'run'; taskId: number; input: ProfileLikelihoodConfig }): void {
    this.posted.push(message);
  }
  terminate(): void { this.terminateCalls++; }
  emit(data: unknown): void { this.onmessage?.({ data }); }
}

function setup() {
  const workers: FakeProfileWorker[] = [];
  const progress: [number, number, number][] = [];
  const done: [number, ProfileLikelihoodResult][] = [];
  const errors: [number, EngineError][] = [];
  const callbacks: ProfileClientCallbacks = {
    onProgress: (taskId, completed, total) => progress.push([taskId, completed, total]),
    onDone: (taskId, value) => done.push([taskId, value]),
    onError: (taskId, error) => errors.push([taskId, error]),
  };
  const client = new ProfileClient(callbacks, () => {
    const worker = new FakeProfileWorker();
    workers.push(worker);
    return worker;
  });
  return { client, workers, progress, done, errors };
}

describe('ProfileClient lifecycle', () => {
  it('starts a fresh worker and routes progress/done', () => {
    const { client, workers, progress, done } = setup();
    client.start(1, input);
    expect(workers[0]?.posted).toEqual([{ type: 'run', taskId: 1, input }]);
    workers[0]?.emit({ type: 'progress', taskId: 1, completed: 2, total: 5 });
    workers[0]?.emit({ type: 'done', taskId: 1, result });
    expect(progress).toEqual([[1, 2, 5]]);
    expect(done).toEqual([[1, result]]);
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
  });

  it('routes engine errors and ignores other task ids', () => {
    const { client, workers, errors } = setup();
    client.start(2, input);
    workers[0]?.emit({ type: 'error', taskId: 1, error: { code: 'FIT_NOT_CONVERGED', message: 'old' } });
    expect(errors).toHaveLength(0);
    const error: EngineError = { code: 'PROFILE_INPUT_MISMATCH', message: 'stale' };
    workers[0]?.emit({ type: 'error', taskId: 2, error });
    expect(errors).toEqual([[2, error]]);
  });

  it('terminates on cancel and discards an in-flight stale completion', () => {
    const { client, workers, done, errors } = setup();
    client.start(3, input);
    const handler = workers[0]?.onmessage;
    client.cancel();
    handler?.({ data: { type: 'done', taskId: 3, result } });
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBeNull();
    expect(done).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('starting a new task terminates the previous worker and rejects old messages', () => {
    const { client, workers, done } = setup();
    client.start(1, input);
    const oldHandler = workers[0]?.onmessage;
    client.start(2, input);
    oldHandler?.({ data: { type: 'done', taskId: 1, result } });
    expect(workers[0]?.terminateCalls).toBe(1);
    expect(client.runningTaskId).toBe(2);
    workers[1]?.emit({ type: 'done', taskId: 2, result });
    expect(done).toEqual([[2, result]]);
  });

  it('maps worker construction failures to WORKER_INTERNAL_ERROR', () => {
    const errors: [number, EngineError][] = [];
    const client = new ProfileClient({
      onProgress: () => undefined,
      onDone: () => undefined,
      onError: (taskId, error) => errors.push([taskId, error]),
    }, () => { throw new Error('worker unavailable'); });
    client.start(4, input);
    expect(errors).toEqual([[4, { code: 'WORKER_INTERNAL_ERROR', message: 'worker unavailable' }]]);
  });
});
