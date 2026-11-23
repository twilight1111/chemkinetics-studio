import { create } from 'zustand';
import type { EngineError, ExperimentDataset, FitResult, SolverResult } from '@/engine';

interface ResultsState {
  preview: SolverResult | null;
  previewError: EngineError | null;
  fitResult: FitResult | null;
  fitError: EngineError | null;
  /** Dataset reference the current fitResult was computed from; written atomically with it. */
  fitDataset: ExperimentDataset | null;
  setPreview: (result: SolverResult | null, error: EngineError | null) => void;
  setFitResult: (
    result: FitResult | null,
    error: EngineError | null,
    fitDataset?: ExperimentDataset | null,
  ) => void;
  clear: () => void;
}

export const useResultsStore = create<ResultsState>((set) => ({
  preview: null,
  previewError: null,
  fitResult: null,
  fitError: null,
  fitDataset: null,
  setPreview: (preview, previewError) => set({ preview, previewError }),
  // A null result never carries provenance, even if a dataset argument is passed.
  setFitResult: (fitResult, fitError, fitDataset = null) =>
    set({ fitResult, fitError, fitDataset: fitResult === null ? null : fitDataset }),
  clear: () =>
    set({ preview: null, previewError: null, fitResult: null, fitError: null, fitDataset: null }),
}));