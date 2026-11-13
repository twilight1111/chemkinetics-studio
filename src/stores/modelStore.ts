import { create } from 'zustand';
import type { ExperimentDataset, SpeciesId } from '@/engine';

export interface InitialStateDraft {
  t0: number;
  values: Record<SpeciesId, number>;
  /** Prefill from data is only a suggestion; solving/fitting require explicit confirmation. */
  confirmed: boolean;
}

interface ModelState {
  selectedModelId: string;
  bounds: Record<string, [number, number]>;
  initialState: InitialStateDraft;
  selectModel: (id: string) => void;
  setBound: (paramId: string, bound: [number, number]) => void;
  prefillFromData: (dataset: ExperimentDataset) => void;
  setInitialValue: (species: SpeciesId, value: number) => void;
  setT0: (t0: number) => void;
  confirmInitialState: () => void;
}

export const useModelStore = create<ModelState>((set) => ({
  selectedModelId: 'first-order-decay',
  bounds: {},
  initialState: { t0: 0, values: {}, confirmed: false },
  selectModel: (selectedModelId) =>
    set((s) => ({
      selectedModelId,
      initialState: { ...s.initialState, confirmed: false },
    })),
  setBound: (paramId, bound) => set((s) => ({ bounds: { ...s.bounds, [paramId]: bound } })),
  prefillFromData: (dataset) => {
    const first = dataset.points[0];
    const values: Record<SpeciesId, number> = {};
    for (const sp of dataset.species) {
      values[sp] = first?.concentrations[sp] ?? 0;
    }
    set({ initialState: { t0: first?.t ?? 0, values, confirmed: false } });
  },
  setInitialValue: (species, value) =>
    set((s) => ({
      initialState: {
        ...s.initialState,
        values: { ...s.initialState.values, [species]: value },
        confirmed: false,
      },
    })),
  setT0: (t0) => set((s) => ({ initialState: { ...s.initialState, t0, confirmed: false } })),
  confirmInitialState: () =>
    set((s) => ({ initialState: { ...s.initialState, confirmed: true } })),
}));