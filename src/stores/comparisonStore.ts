import { create } from 'zustand';
import type { EngineError, ModelComparisonResult } from '@/engine';
import type { ComparisonSource } from '@/lib/comparisonSource';

export type ComparisonRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
export type ComparisonPhase = 'spawning' | 'fitting';

interface ComparisonState {
  status: ComparisonRunStatus;
  taskId: number | null;
  phase: ComparisonPhase | null;
  result: ModelComparisonResult | null;
  error: EngineError | null;
  /** Dataset/initial-state/candidates snapshot the run belongs to. */
  source: ComparisonSource | null;
  /** Selected candidate model ids (UI input; survives run invalidation). */
  candidateIds: string[];
  startedAt: number | null;
  finishedAt: number | null;
  setCandidateIds: (ids: string[]) => void;
  begin: (taskId: number, source: ComparisonSource, now: number) => void;
  markStarted: (taskId: number) => void;
  complete: (taskId: number, result: ModelComparisonResult, now: number) => void;
  fail: (taskId: number, error: EngineError, now: number) => void;
  cancel: (now: number) => void;
  rejectStale: (taskId: number) => void;
  /** Clears execution state only; candidate selection is preserved. */
  invalidate: () => void;
  reset: () => void;
}

/**
 * Task-id-guarded comparison run state. Execution transitions only accept the
 * ACTIVE running task, so a stale worker callback can never overwrite a newer
 * run. invalidate() clears execution state (and a stale result) but keeps the
 * user's candidate selection. Cancellation is a distinct terminal status, not
 * a failure.
 */
export const useComparisonStore = create<ComparisonState>((set, get) => ({
  status: 'idle',
  taskId: null,
  phase: null,
  result: null,
  error: null,
  source: null,
  candidateIds: [],
  startedAt: null,
  finishedAt: null,
  setCandidateIds: (ids) => {
    // De-duplicate while preserving selection order; a changed set invalidates
    // any completed result so an old table cannot be shown for a new selection.
    const next = [...new Set(ids)];
    const current = get().candidateIds;
    if (next.length === current.length && next.every((id, i) => id === current[i])) return;
    set({
      candidateIds: next,
      status: 'idle',
      taskId: null,
      phase: null,
      result: null,
      error: null,
      source: null,
      startedAt: null,
      finishedAt: null,
    });
  },
  begin: (taskId, source, now) =>
    set({
      status: 'running',
      taskId,
      phase: 'spawning',
      source,
      result: null,
      error: null,
      startedAt: now,
      finishedAt: null,
    }),
  markStarted: (taskId) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ phase: 'fitting' });
  },
  complete: (taskId, result, now) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ status: 'completed', result, phase: null, finishedAt: now });
  },
  fail: (taskId, error, now) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ status: 'error', error, result: null, phase: null, finishedAt: now });
  },
  cancel: (now) => {
    const s = get();
    if (s.status !== 'running') return;
    set({ status: 'cancelled', result: null, phase: null, finishedAt: now });
  },
  rejectStale: (taskId) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({
      status: 'idle',
      taskId: null,
      phase: null,
      result: null,
      error: null,
      source: null,
      startedAt: null,
      finishedAt: null,
    });
  },
  invalidate: () =>
    set({
      status: 'idle',
      taskId: null,
      phase: null,
      result: null,
      error: null,
      source: null,
      startedAt: null,
      finishedAt: null,
    }),
  reset: () =>
    set({
      status: 'idle',
      taskId: null,
      phase: null,
      result: null,
      error: null,
      source: null,
      candidateIds: [],
      startedAt: null,
      finishedAt: null,
    }),
}));
