import { create } from 'zustand';
import { getModel, type ExperimentDataset, type InitialState, type SpeciesId } from '@/engine';
import { validateInitialStateDraft } from '@/lib/initialStateDraft';
import { useResultsStore } from './resultsStore';

export interface InitialStateDraft {
  /** null = empty field; negative/non-finite values are preserved as typed. */
  t0: number | null;
  values: Record<SpeciesId, number | null>;
  /** Prefill from data is only a suggestion; solving/fitting require explicit confirmation. */
  confirmed: boolean;
}

function paramDefaults(modelId: string) {
  const params: Record<string, number> = {};
  const bounds: Record<string, [number, number]> = {};
  const res = getModel(modelId);
  if (res.ok) {
    for (const p of res.value.parameters) {
      params[p.id] = p.initial;
      bounds[p.id] = [p.lower, p.upper];
    }
  }
  return { params, bounds };
}

/** Any change to model/params/bounds/IC invalidates previously computed curves and fits. */
function invalidateResults() {
  useResultsStore.getState().clear();
}

interface ModelState {
  selectedModelId: string;
  params: Record<string, number>;
  bounds: Record<string, [number, number]>;
  initialState: InitialStateDraft;
  selectModel: (id: string) => void;
  setParam: (paramId: string, value: number) => void;
  setParams: (params: Record<string, number>) => void;
  setBound: (paramId: string, bound: [number, number]) => void;
  prefillFromData: (dataset: ExperimentDataset) => void;
  setInitialValue: (species: SpeciesId, value: number | null) => void;
  setT0: (t0: number | null) => void;
  confirmInitialState: () => void;
  setConfirmedInitialState: (ic: InitialState) => void;
  /** Validated confirmed InitialState, or null if unconfirmed/invalid. */
  getConfirmedInitialState: () => InitialState | null;
}

export const useModelStore = create<ModelState>((set, get) => ({
  selectedModelId: 'first-order-decay',
  ...paramDefaults('first-order-decay'),
  initialState: { t0: 0, values: {}, confirmed: false },
  selectModel: (selectedModelId) => {
    invalidateResults();
    set((s) => ({
      selectedModelId,
      ...paramDefaults(selectedModelId),
      initialState: { ...s.initialState, confirmed: false },
    }));
  },
  setParam: (paramId, value) => {
    invalidateResults();
    set((s) => ({ params: { ...s.params, [paramId]: value } }));
  },
  setParams: (params) => {
    invalidateResults();
    set({ params: { ...params } });
  },
  setBound: (paramId, bound) => {
    invalidateResults();
    set((s) => ({ bounds: { ...s.bounds, [paramId]: bound } }));
  },
  prefillFromData: (dataset) => {
    invalidateResults();
    const first = dataset.points[0];
    const values: Record<SpeciesId, number> = {};
    for (const sp of dataset.species) {
      const v = first?.concentrations[sp];
      // A species missing at t0 is left absent (never zero-filled): the user must
      // explicitly provide its initial concentration before confirmation passes.
      if (v !== undefined) values[sp] = v;
    }
    set({ initialState: { t0: first?.t ?? 0, values, confirmed: false } });
  },
  setInitialValue: (species, value) => {
    invalidateResults();
    set((s) => ({
      initialState: {
        ...s.initialState,
        values: { ...s.initialState.values, [species]: value },
        confirmed: false,
      },
    }));
  },
  setT0: (t0) => {
    invalidateResults();
    set((s) => ({ initialState: { ...s.initialState, t0, confirmed: false } }));
  },
  confirmInitialState: () =>
    set((s) => {
      const modelRes = getModel(s.selectedModelId);
      // Confirmation is gated by the unified validator: illegal input (empty,
      // negative, non-finite) can never become a confirmed initial state.
      const valid = modelRes.ok && validateInitialStateDraft(modelRes.value, s.initialState).valid;
      return { initialState: { ...s.initialState, confirmed: valid } };
    }),
  setConfirmedInitialState: (ic) =>
    set({ initialState: { t0: ic.t0, values: { ...ic.values }, confirmed: true } }),
  getConfirmedInitialState: () => {
    const s = get();
    if (!s.initialState.confirmed) return null;
    const modelRes = getModel(s.selectedModelId);
    if (!modelRes.ok) return null;
    return validateInitialStateDraft(modelRes.value, s.initialState).ic;
  },
}));