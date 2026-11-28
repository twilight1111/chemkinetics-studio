import { beforeEach, describe, expect, it } from 'vitest';
import type { EngineError, ProfileLikelihoodResult } from '@/engine';
import type { ProfileSource } from '@/lib/profileSource';
import { DEFAULT_PROFILE_CONFIG, useProfileStore } from './profileStore';

const source = {
  dataset: {},
  fit: {},
  configKey: 'fit-key',
  parameter: 'k',
  confidence: 0.95,
  gridPoints: 41,
} as unknown as ProfileSource;
const result = { parameter: 'k' } as ProfileLikelihoodResult;
const error: EngineError = { code: 'WORKER_INTERNAL_ERROR', message: 'worker failed' };

function reset() {
  useProfileStore.setState({
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_PROFILE_CONFIG },
    startedAt: null,
    finishedAt: null,
  });
}
beforeEach(reset);

describe('profileStore task guards', () => {
  it('begin → progress → complete', () => {
    useProfileStore.getState().begin(1, source, 41, 100);
    useProfileStore.getState().reportProgress(1, 10, 65);
    useProfileStore.getState().complete(1, result, 200);
    const state = useProfileStore.getState();
    expect(state.status).toBe('completed');
    expect(state.result).toBe(result);
    expect(state.progress).toEqual({ completed: 10, total: 65 });
    expect(state.source).toBe(source);
  });

  it('ignores messages from stale task ids', () => {
    useProfileStore.getState().begin(2, source, 41, 100);
    useProfileStore.getState().reportProgress(1, 9, 41);
    useProfileStore.getState().complete(1, result, 200);
    useProfileStore.getState().fail(1, error, 200);
    expect(useProfileStore.getState().status).toBe('running');
    expect(useProfileStore.getState().taskId).toBe(2);
    expect(useProfileStore.getState().result).toBeNull();
  });

  it('cancel preserves progress but clears result and error', () => {
    useProfileStore.getState().begin(1, source, 41, 100);
    useProfileStore.getState().reportProgress(1, 8, 41);
    useProfileStore.getState().cancel(150);
    const state = useProfileStore.getState();
    expect(state.status).toBe('cancelled');
    expect(state.progress).toEqual({ completed: 8, total: 41 });
    expect(state.result).toBeNull();
    expect(state.error).toBeNull();
    expect(state.finishedAt).toBe(150);
  });

  it('rejectStale and invalidate clear execution state while preserving config', () => {
    useProfileStore.getState().begin(1, source, 41, 100);
    useProfileStore.getState().rejectStale(1);
    expect(useProfileStore.getState().status).toBe('idle');
    useProfileStore.getState().setConfig({ gridPoints: 81 });
    useProfileStore.getState().begin(2, source, 81, 200);
    useProfileStore.getState().invalidate();
    expect(useProfileStore.getState().status).toBe('idle');
    expect(useProfileStore.getState().source).toBeNull();
    expect(useProfileStore.getState().config.gridPoints).toBe(81);
  });
});
