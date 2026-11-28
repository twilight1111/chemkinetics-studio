import { create } from 'zustand';
import type { EngineError, ProfileLikelihoodResult } from '@/engine';
import type { ProfileSource } from '@/lib/profileSource';

export type ProfileRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';

export interface ProfileUiConfig {
  parameter: string;
  confidence: number;
  gridPoints: number;
}

export const DEFAULT_PROFILE_CONFIG: ProfileUiConfig = {
  parameter: '',
  confidence: 0.95,
  gridPoints: 41,
};

interface ProfileState {
  status: ProfileRunStatus;
  taskId: number | null;
  progress: { completed: number; total: number } | null;
  result: ProfileLikelihoodResult | null;
  error: EngineError | null;
  source: ProfileSource | null;
  config: ProfileUiConfig;
  startedAt: number | null;
  finishedAt: number | null;
  setConfig: (patch: Partial<ProfileUiConfig>) => void;
  begin: (taskId: number, source: ProfileSource, total: number, now: number) => void;
  reportProgress: (taskId: number, completed: number, total: number) => void;
  complete: (taskId: number, result: ProfileLikelihoodResult, now: number) => void;
  fail: (taskId: number, error: EngineError, now: number) => void;
  cancel: (now: number) => void;
  rejectStale: (taskId: number) => void;
  invalidate: () => void;
}

export const useProfileStore = create<ProfileState>((set, get) => ({
  status: 'idle',
  taskId: null,
  progress: null,
  result: null,
  error: null,
  source: null,
  config: { ...DEFAULT_PROFILE_CONFIG },
  startedAt: null,
  finishedAt: null,
  setConfig: (patch) => set((state) => ({ config: { ...state.config, ...patch } })),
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
    const state = get();
    if (state.status !== 'running' || state.taskId !== taskId) return;
    set({ progress: { completed, total } });
  },
  complete: (taskId, result, now) => {
    const state = get();
    if (state.status !== 'running' || state.taskId !== taskId) return;
    set({ status: 'completed', result, finishedAt: now });
  },
  fail: (taskId, error, now) => {
    const state = get();
    if (state.status !== 'running' || state.taskId !== taskId) return;
    set({ status: 'error', error, result: null, finishedAt: now });
  },
  cancel: (now) => {
    const state = get();
    if (state.status !== 'running') return;
    set({ status: 'cancelled', result: null, finishedAt: now });
  },
  rejectStale: (taskId) => {
    const state = get();
    if (state.status !== 'running' || state.taskId !== taskId) return;
    set({
      status: 'idle',
      taskId: null,
      progress: null,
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
      progress: null,
      result: null,
      error: null,
      source: null,
      startedAt: null,
      finishedAt: null,
    }),
}));
