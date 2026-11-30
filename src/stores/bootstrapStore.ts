import { create } from 'zustand';
import type { BootstrapResult, EngineError } from '@/engine';
import type { BootstrapSource } from '@/lib/bootstrapSource';

export type BootstrapRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';

export interface BootstrapUiConfig {
  /** Replicate generation: Gaussian parametric noise or per-species residual resampling. */
  method: 'parametric' | 'residual';
  nResamples: number;
  seed: number;
  /** Percentile CI confidence level, in (0, 1). */
  confidence: number;
  /**
   * Parametric BCa intervals (adds n observation-deletion refits). The engine
   * default is false; the UI opts in explicitly.
   */
  includeBca: boolean;
}

export const DEFAULT_BOOTSTRAP_CONFIG: BootstrapUiConfig = {
  method: 'parametric',
  nResamples: 200,
  seed: 2026,
  confidence: 0.95,
  includeBca: true,
};

interface BootstrapState {
  status: BootstrapRunStatus;
  taskId: number | null;
  progress: { completed: number; total: number } | null;
  result: BootstrapResult | null;
  error: EngineError | null;
  /** Dataset/fit/config snapshot the result belongs to; null when none valid. */
  source: BootstrapSource | null;
  config: BootstrapUiConfig;
  startedAt: number | null;
  finishedAt: number | null;
  setConfig: (patch: Partial<BootstrapUiConfig>) => void;
  begin: (taskId: number, source: BootstrapSource, total: number, now: number) => void;
  reportProgress: (taskId: number, completed: number, total: number) => void;
  complete: (taskId: number, result: BootstrapResult, now: number) => void;
  fail: (taskId: number, error: EngineError, now: number) => void;
  /** Real cancellation: keeps observed progress, discards any result. */
  cancel: (now: number) => void;
  /** Source changed (dataset/model/fit config): old results must not survive. */
  invalidate: () => void;
}

/**
 * Task-id-guarded bootstrap run state. Progress/done/error messages are only
 * accepted from the ACTIVE running task, so a superseded or cancelled task can
 * never overwrite newer state. Cancellation is a distinct terminal status — it
 * is not a sampling failure and never carries a fabricated result.
 */
export const useBootstrapStore = create<BootstrapState>((set, get) => ({
  status: 'idle',
  taskId: null,
  progress: null,
  result: null,
  error: null,
  source: null,
  config: { ...DEFAULT_BOOTSTRAP_CONFIG },
  startedAt: null,
  finishedAt: null,
  setConfig: (patch) => set((s) => ({ config: { ...s.config, ...patch } })),
  begin: (taskId, source, total, now) =>
    set({
      status: 'running',
      taskId,
      source,
      progress: { completed: 0, total },
      result: null,
      error: null,
      startedAt: now,
      finishedAt: null,
    }),
  reportProgress: (taskId, completed, total) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ progress: { completed, total } });
  },
  complete: (taskId, result, now) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ status: 'completed', result, finishedAt: now });
  },
  fail: (taskId, error, now) => {
    const s = get();
    if (s.status !== 'running' || s.taskId !== taskId) return;
    set({ status: 'error', error, result: null, finishedAt: now });
  },
  cancel: (now) => {
    const s = get();
    if (s.status !== 'running') return;
    set({ status: 'cancelled', result: null, finishedAt: now });
  },
  invalidate: () =>
    set({
      status: 'idle',
      taskId: null,
      progress: null,
      result: null,
      error: null,
      source: null,
      startedAt: null,
      finishedAt: null,
    }),
}));