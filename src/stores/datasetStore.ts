import { create } from 'zustand';
import type { EngineError, ExperimentDataset } from '@/engine';

interface DatasetState {
  dataset: ExperimentDataset | null;
  importError: EngineError | null;
  setDataset: (dataset: ExperimentDataset) => void;
  setImportError: (error: EngineError | null) => void;
  clear: () => void;
}

export const useDatasetStore = create<DatasetState>((set) => ({
  dataset: null,
  importError: null,
  setDataset: (dataset) => set({ dataset, importError: null }),
  setImportError: (importError) => set({ importError }),
  clear: () => set({ dataset: null, importError: null }),
}));