import { describe, expect, it } from 'vitest';
import { err, ok, type ProfileLikelihoodConfig, type ProfileLikelihoodResult } from '@/engine';
import { handleProfileRequest, type ProfileRunFn } from './profileWorkerCore';
import type { ProfileWorkerResponse } from './profileProtocol';

const input = {
  dataset: {},
  fit: {},
  parameter: 'k',
  grid: [0.1, 0.2, 0.3],
} as unknown as ProfileLikelihoodConfig;
const result = { parameter: 'k', interval: [0.1, 0.3] } as ProfileLikelihoodResult;

function collect() {
  const posts: ProfileWorkerResponse[] = [];
  return { posts, post: (message: ProfileWorkerResponse) => posts.push(message) };
}

describe('handleProfileRequest', () => {
  it('forwards progress and one done result with the task id', () => {
    const { posts, post } = collect();
    const run: ProfileRunFn = (_input, onProgress) => {
      onProgress(1, 4);
      onProgress(4, 4);
      return ok(result);
    };
    handleProfileRequest({ type: 'run', taskId: 9, input }, post, run);
    expect(posts).toEqual([
      { type: 'progress', taskId: 9, completed: 1, total: 4 },
      { type: 'progress', taskId: 9, completed: 4, total: 4 },
      { type: 'done', taskId: 9, result },
    ]);
  });

  it('passes engine errors through unchanged', () => {
    const { posts, post } = collect();
    const run: ProfileRunFn = () => err('PROFILE_INPUT_MISMATCH', 'stale data');
    handleProfileRequest({ type: 'run', taskId: 3, input }, post, run);
    expect(posts).toEqual([{
      type: 'error',
      taskId: 3,
      error: { code: 'PROFILE_INPUT_MISMATCH', message: 'stale data' },
    }]);
  });

  it('converts unexpected throws to WORKER_INTERNAL_ERROR', () => {
    const { posts, post } = collect();
    const run: ProfileRunFn = () => { throw new Error('unexpected'); };
    handleProfileRequest({ type: 'run', taskId: 5, input }, post, run);
    expect(posts).toEqual([{
      type: 'error',
      taskId: 5,
      error: { code: 'WORKER_INTERNAL_ERROR', message: 'unexpected' },
    }]);
  });

  it('ignores malformed requests without invoking the engine', () => {
    const { posts, post } = collect();
    let called = false;
    const run: ProfileRunFn = () => {
      called = true;
      return ok(result);
    };
    handleProfileRequest({ type: 'run', taskId: 1 }, post, run);
    expect(called).toBe(false);
    expect(posts).toHaveLength(0);
  });
});
