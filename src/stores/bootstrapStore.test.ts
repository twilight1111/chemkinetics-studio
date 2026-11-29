/**
 * Bootstrap store guards: only the active running task may mutate state;
 * cancellation is a distinct terminal status (no result, not a failure);
 * invalidation clears everything tied to a stale source.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { BootstrapResult, EngineError } from '@/engine';
import type { BootstrapSource } from '@/lib/bootstrapSource';
import { DEFAULT_BOOTSTRAP_CONFIG, useBootstrapStore } from './bootstrapStore';

const source = { dataset: {}, fit: {}, configKey: 'k' } as unknown as BootstrapSource;
const result = { status: 'completed', nSuccessful: 10 } as BootstrapResult;
const error: EngineError = { code: 'WORKER_INTERNAL_ERROR', message: 'boom' };

function reset() {
  useBootstrapStore.setState({
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { ...DEFAULT_BOOTSTRAP_CONFIG },
    startedAt: null,
    finishedAt: null,
  });
}

beforeEach(reset);

describe('bootstrapStore: UI defaults', () => {
  it('enables Parametric BCa explicitly (engine default stays false)', () => {
    expect(DEFAULT_BOOTSTRAP_CONFIG.includeBca).toBe(true);
  });
});

describe('bootstrapStore: normal run', () => {
  it('begin → progress → complete', () => {
    const s = useBootstrapStore.getState();
    s.begin(1, source, 10, 100);
    expect(useBootstrapStore.getState().status).toBe('running');
    expect(useBootstrapStore.getState().progress).toEqual({ completed: 0, total: 10 });
    useBootstrapStore.getState().reportProgress(1, 4, 10);
    expect(useBootstrapStore.getState().progress).toEqual({ completed: 4, total: 10 });
    useBootstrapStore.getState().complete(1, result, 200);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('completed');
    expect(st.result).toBe(result);
    expect(st.finishedAt).toBe(200);
    expect(st.source).toBe(source);
  });

  it('begin → fail records the error and no result', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().fail(1, error, 150);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('error');
    expect(st.error).toBe(error);
    expect(st.result).toBeNull();
  });

  it('setConfig merges without touching run state', () => {
    useBootstrapStore.getState().setConfig({ nResamples: 500 });
    const st = useBootstrapStore.getState();
    expect(st.config).toEqual({ ...DEFAULT_BOOTSTRAP_CONFIG, nResamples: 500 });
    expect(st.status).toBe('idle');
  });
});

describe('bootstrapStore: stale task guards', () => {
  it('progress/done/error from a non-active task id are ignored', () => {
    useBootstrapStore.getState().begin(2, source, 10, 100);
    useBootstrapStore.getState().reportProgress(1, 9, 10);
    useBootstrapStore.getState().complete(1, result, 150);
    useBootstrapStore.getState().fail(1, error, 150);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('running');
    expect(st.taskId).toBe(2);
    expect(st.progress).toEqual({ completed: 0, total: 10 });
    expect(st.result).toBeNull();
  });

  it('messages arriving after completion are ignored', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().complete(1, result, 150);
    useBootstrapStore.getState().reportProgress(1, 10, 10);
    useBootstrapStore.getState().fail(1, error, 160);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('completed');
    expect(st.error).toBeNull();
    expect(st.progress).toEqual({ completed: 0, total: 10 });
  });

  it('a new task supersedes the old one; old done cannot overwrite new state', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().begin(2, source, 20, 110);
    useBootstrapStore.getState().complete(1, result, 120);
    expect(useBootstrapStore.getState().status).toBe('running');
    expect(useBootstrapStore.getState().taskId).toBe(2);
    const result2 = { status: 'completed', nSuccessful: 20 } as BootstrapResult;
    useBootstrapStore.getState().complete(2, result2, 130);
    expect(useBootstrapStore.getState().result).toBe(result2);
  });
});

describe('bootstrapStore: cancellation semantics', () => {
  it('cancel keeps observed progress, discards result, is not a failure', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().reportProgress(1, 6, 10);
    useBootstrapStore.getState().cancel(140);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('cancelled');
    expect(st.progress).toEqual({ completed: 6, total: 10 });
    expect(st.result).toBeNull();
    expect(st.error).toBeNull();
    expect(st.finishedAt).toBe(140);
  });

  it('done/error arriving after cancel are ignored (no fabricated result)', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().cancel(140);
    useBootstrapStore.getState().complete(1, result, 150);
    useBootstrapStore.getState().fail(1, error, 150);
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('cancelled');
    expect(st.result).toBeNull();
    expect(st.error).toBeNull();
  });

  it('cancel when not running is a no-op', () => {
    useBootstrapStore.getState().cancel(100);
    expect(useBootstrapStore.getState().status).toBe('idle');
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().complete(1, result, 150);
    useBootstrapStore.getState().cancel(160);
    expect(useBootstrapStore.getState().status).toBe('completed');
    expect(useBootstrapStore.getState().result).toBe(result);
  });
});

describe('bootstrapStore: invalidation', () => {
  it('invalidate clears result, source, progress and error', () => {
    useBootstrapStore.getState().begin(1, source, 10, 100);
    useBootstrapStore.getState().complete(1, result, 150);
    useBootstrapStore.getState().invalidate();
    const st = useBootstrapStore.getState();
    expect(st.status).toBe('idle');
    expect(st.result).toBeNull();
    expect(st.source).toBeNull();
    expect(st.progress).toBeNull();
    expect(st.taskId).toBeNull();
    // config survives invalidation (user settings, not results)
    expect(st.config).toEqual(DEFAULT_BOOTSTRAP_CONFIG);
  });
});