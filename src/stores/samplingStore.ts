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

function sameSpeciesList(a: SpeciesId[], b: SpeciesId[]): boolean {
  return a.length === b.length && a.every((sp, i) => sp === b[i]);
}

function sameRecord<V>(a: Record<string, V>, b: Record<string, V>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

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
  /**
   * Observed-species change in ONE atomic write: selected species (re)gain a
   * σ entry (existing value kept, suggestionSigma for newly added ones),
   * entries of deselected species are removed, retained confirmations are
   * kept. This is the UI entry point for observedSpecies changes; setConfig
   * keeps its frozen merge semantics for σ/confirmation edits.
   */
  setObservedSpecies: (species: SpeciesId[], suggestionSigma: number) => void;
  /**
   * REAL model-ID change (wired in modelStore.selectModel only when the id
   * actually changed): intersect observedSpecies with the new model's
   * species, keep the surviving σ values, and reset EVERY surviving
   * confirmation — a declaration about the previous model must never
   * silently carry over, even when the species names are identical. Species
   * that are new to the model are never auto-added.
   */
  reconcileModelIdentity: (modelSpecies: SpeciesId[]) => void;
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
  setObservedSpecies: (species, suggestionSigma) => {
    const s = get();
    const observedSpecies = [...species];
    const sigma: Record<SpeciesId, number> = {};
    const sigmaConfirmed: Record<SpeciesId, boolean> = {};
    for (const sp of observedSpecies) {
      const current = s.config.sigma[sp];
      sigma[sp] = current === undefined ? suggestionSigma : current;
      sigmaConfirmed[sp] = s.config.sigmaConfirmed[sp] === true;
    }
    if (
      sameSpeciesList(observedSpecies, s.config.observedSpecies) &&
      sameRecord(sigma, s.config.sigma) &&
      sameRecord(sigmaConfirmed, s.config.sigmaConfirmed)
    ) {
      return;
    }
    set({ config: { ...s.config, observedSpecies, sigma, sigmaConfirmed } });
  },
  reconcileModelIdentity: (modelSpecies) => {
    const s = get();
    const valid = new Set(modelSpecies);
    const observedSpecies = s.config.observedSpecies.filter((sp) => valid.has(sp));
    const sigma: Record<SpeciesId, number> = {};
    const sigmaConfirmed: Record<SpeciesId, boolean> = {};
    for (const sp of observedSpecies) {
      const current = s.config.sigma[sp];
      if (current !== undefined) sigma[sp] = current;
      // Confirmation is model-specific: a real model change always demands an
      // explicit re-declaration, even for a shared species name.
      sigmaConfirmed[sp] = false;
    }
    if (
      sameSpeciesList(observedSpecies, s.config.observedSpecies) &&
      sameRecord(sigma, s.config.sigma) &&
      sameRecord(sigmaConfirmed, s.config.sigmaConfirmed)
    ) {
      return;
    }
    set({ config: { ...s.config, observedSpecies, sigma, sigmaConfirmed } });
  },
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