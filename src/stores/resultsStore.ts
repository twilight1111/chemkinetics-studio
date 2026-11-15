import { create } from 'zustand';
import type { EngineError, FitResult, SolverResult } from '@/engine';

interface ResultsState {
  preview: SolverResult | null;
  previewError: EngineError | null;
  fitResult: FitResult | null;
  fitError: EngineError | null;
  setPreview: (result: SolverResult | null, error: EngineError | null) => void;
  setFitResult: (result: FitResult | null, error: EngineError | null) => void;
  clear: () => void;
}

export const useResultsStore = create<ResultsState>((set) => ({
  preview: null,
  previewError: null,
  fitResult: null,
  fitError: null,
  setPreview: (preview, previewError) => set({ preview, previewError }),
  setFitResult: (fitResult, fitError) => set({ fitResult, fitError }),
  clear: () => set({ preview: null, previewError: null, fitResult: null, fitError: null }),
}));