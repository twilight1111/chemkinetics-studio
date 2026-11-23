import { create } from 'zustand';
import type { EngineError, FitResult, SamplingDesignResult, SpeciesId } from '@/engine';
import type { SamplingSource } from '@/lib/samplingSource';
import { useResultsStore } from './resultsStore';

export type SamplingRunStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
export type SamplingPhase = 'spawning' | 'searching';

export interface SamplingUiConfig {
  observedSpecies: SpeciesId[];
  sigma: Record<SpeciesId, number>;
  /** UI gating state; never part of designConfigKey (plan §5.1, D2). */
  sigmaConfirmed: Record<SpeciesId, boolean>;
  tRange: [number, number];
  budget: number;
  candidateCount: number;
  minTimeSeparation: number;
  maxIterations: number;
}

export const DEFAULT_SAMPLING_CONFIG: SamplingUiConfig = {
  observedSpecies: [],
  sigma: {},
  sigmaConfirmed: {},
  tRange: [0, 60],
  budget: 6,
  candidateCount: 101,
  minTimeSeparation: 0,
  maxIterations: 100,
};

interface SamplingState {
  status: SamplingRunStatus;
  taskId: number | null;
  phase: SamplingPhase | null;
  result: SamplingDesignResult | null;
  error: EngineError | null;
  /** Dataset/fit/configKey + frozen provenance snapshot the run belongs to. */
  source: SamplingSource | null;
  config: SamplingUiConfig;
  /** Risk acknowledgment bound to the EXACT fit reference it was given for. */
  suspectAcknowledgedForFit: FitResult | null;
  startedAt: number | null;
  finishedAt: number | null;
  setConfig: (patch: Partial<SamplingUiConfig>) => void;
  setSuspectAcknowledged: (checked: boolean) => void;
  resetSuspectAcknowledgment: () => void;
  begin: (taskId: number, source: SamplingSource, now: number) => void;
  markStarted: (taskId: number) => void;
  complete: (taskId: number, result: SamplingDesignResult, now: number) => void;
  fail: (taskId: number, error: EngineError, now: number) => void;
  cancel: (now: number) => void;
  rejectStale: (taskId: number) => void;
  invalidate: () => void;
}

/**
 * Task-id-guarded sampling run state (plan §5.1/§5.1.1). Execution transitions
 * only accept the ACTIVE running task. setConfig writes user input atomically
 * and resets a species' σ confirmation ONLY when its numeric value actually
 * changed (same-value resubmits keep the confirmation). invalidate() clears
 * execution state and the fit-bound risk acknowledgment but performs ZERO
 * writes to config — σ values and their current confirmation flags survive.
 * Confirmation flips (σ or suspect) never invalidate results: they are
 * procedural gates, not math inputs; the run-time truth lives in
 * source.provenance. Cancellation is a distinct terminal status, not a failure.
 */
export const useSamplingStore = create<SamplingState>((set, get) => ({
  status: 'idle',
  taskId: null,
  phase: null,
  result: null,
  error: null,
  source: null,
  config: { ...DEFAULT_SAMPLING_CONFIG },
  suspectAcknowledgedForFit: null,
  startedAt: null,
  finishedAt: null,
  setConfig: (patch) =>
    set((s) => {
      const config: SamplingUiConfig = { ...s.config, ...patch };
      // Records merge per species: a patch touches only the species it names.
      if (patch.sigmaConfirmed) {
        config.sigmaConfirmed = { ...s.config.sigmaConfirmed, ...patch.sigmaConfirmed };
      }
      if (patch.sigma) {
        config.sigma = { ...s.config.sigma, ...patch.sigma };
        const sigmaConfirmed = { ...config.sigmaConfirmed };
        for (const sp of Object.keys(patch.sigma)) {
          // A newly added species counts as a change (undefined -> value).
          // The reset overrides any confirmation submitted in the same patch.
          if (patch.sigma[sp] !== s.config.sigma[sp]) sigmaConfirmed[sp] = false;
        }
        config.sigmaConfirmed = sigmaConfirmed;
      }
      return { config };
    }),
  setSuspectAcknowledged: (checked) =>
    set({ suspectAcknowledgedForFit: checked ? useResultsStore.getState().fitResult : null }),
  resetSuspectAcknowledgment: () => set({ suspectAcknowledgedForFit: null }),
  // begin deliberately does NOT touch config, sigmaConfirmed or the risk
  // acknowledgment: gates ④/⑤ already enforced them before this call.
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
    set({ phase: 'searching' });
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
      suspectAcknowledgedForFit: null,
    }),
}));