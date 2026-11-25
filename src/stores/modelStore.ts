import { create } from 'zustand';
import { getModel, type ExperimentDataset, type InitialState, type SpeciesId } from '@/engine';
import { validateInitialStateDraft } from '@/lib/initialStateDraft';
import { useResultsStore } from './resultsStore';
import { useSamplingStore } from './samplingStore';

export interface InitialStateDraft {
  /** null = empty field; negative/non-finite values are preserved as typed. */
  t0: number | null;
  values: Record<SpeciesId, number | null>;
  /** Prefill from data is only a suggestion; solving/fitting require explicit confirmation. */
  confirmed: boolean;
}

function paramDefaults(modelId: string) {
  const params: Record<string, number> = {};
  const fitInitialParams: Record<string, number> = {};
  const bounds: Record<string, [number, number]> = {};
  const res = getModel(modelId);
  if (res.ok) {
    for (const p of res.value.parameters) {
      params[p.id] = p.initial;
      fitInitialParams[p.id] = p.initial;
      bounds[p.id] = [p.lower, p.upper];
    }
  }
  return { params, fitInitialParams, bounds };
}

/** Any change to model/params/bounds/IC invalidates previously computed curves and fits. */
function invalidateResults() {
  useResultsStore.getState().clear();
}

interface ModelState {
  selectedModelId: string;
  params: Record<string, number>;
  bounds: Record<string, [number, number]>;
  /** Independent starting guesses for the fit optimizer; NOT the preview params. */
  fitInitialParams: Record<string, number>;
  initialState: InitialStateDraft;
  /** Observation weighting for fitting; OLS (unit weights) by default. */
  weightMode: 'ols' | 'wls';
  /** User-declared absolute measurement sigma (mol/L) per species for WLS. */
  speciesSigma: Record<SpeciesId, number>;
  selectModel: (id: string) => void;
  setParam: (paramId: string, value: number) => void;
  setParams: (params: Record<string, number>) => void;
  setBound: (paramId: string, bound: [number, number]) => void;
  setFitInitialParam: (paramId: string, value: number) => void;
  setWeightMode: (mode: 'ols' | 'wls') => void;
  setSpeciesSigma: (species: SpeciesId, sigma: number) => void;
  prefillFromData: (dataset: ExperimentDataset) => void;
  setInitialValue: (species: SpeciesId, value: number | null) => void;
  setT0: (t0: number | null) => void;
  confirmInitialState: () => void;
  setConfirmedInitialState: (ic: InitialState) => void;
  /** Validated confirmed InitialState, or null if unconfirmed/invalid. */
  getConfirmedInitialState: () => InitialState | null;
}

/** Fallback sigma (mol/L) offered in the UI when the user has not declared one. */
export const DEFAULT_SIGMA = 0.01;

export const useModelStore = create<ModelState>((set, get) => ({
  selectedModelId: 'first-order-decay',
  ...paramDefaults('first-order-decay'),
  initialState: { t0: 0, values: {}, confirmed: false },
  weightMode: 'ols',
  speciesSigma: {},
  selectModel: (selectedModelId) => {
    const previousModelId = get().selectedModelId;
    invalidateResults();
    set((s) => ({
      selectedModelId,
      ...paramDefaults(selectedModelId),
      initialState: { ...s.initialState, confirmed: false },
      weightMode: 'ols',
      speciesSigma: {},
    }));
    // Real model-ID change: reconcile the sampling config (prune species the
    // new model cannot observe, reset confirmations for shared species). A
    // re-selection of the same id must NOT reset legal confirmations.
    if (selectedModelId !== previousModelId) {
      const modelRes = getModel(selectedModelId);
      if (modelRes.ok) {
        useSamplingStore.getState().reconcileModelIdentity(modelRes.value.species);
      }
    }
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
  setFitInitialParam: (paramId, value) => {
    invalidateResults();
    set((s) => ({ fitInitialParams: { ...s.fitInitialParams, [paramId]: value } }));
  },
  setWeightMode: (weightMode) => {
    invalidateResults();
    set({ weightMode });
  },
  setSpeciesSigma: (species, sigma) => {
    invalidateResults();
    set((s) => ({ speciesSigma: { ...s.speciesSigma, [species]: sigma } }));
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