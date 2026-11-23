/**
 * P4-3 B1 (plan §7 row #3): runFit provenance wiring + load-flow lifecycle +
 * modelStore constraints. Pins the plan's audited facts:
 * - runFit success records the EXACT entry dataset reference (preset/demo too);
 * - failure leaves fitResult=null and fitDataset=null;
 * - loadPreset/runOneClickDemo pre-clear results, so reloading the same preset
 *   after a fit yields fitResult=null AND fitDataset=null (reference identity
 *   of the preset dataset is preserved, but the fit lifecycle is cleared);
 * - the store-level gap: direct setDataset without clear keeps the old fit
 *   alive, yet fitDataset no longer matches the current dataset (gate ⑥ of
 *   §5.3 would reject it as a sampling source);
 * - confirmInitialState is flag-only (values deep-equal, no invalidation);
 *   setInitialValue/setT0 invalidate fit AND provenance but never user inputs.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { ExperimentDataset } from '@/engine';
import { DEMO_DATASET, DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { loadPreset, runFit, runOneClickDemo } from './actions';
import { useDatasetStore } from './datasetStore';
import { useModelStore } from './modelStore';
import { useResultsStore } from './resultsStore';

const abc = PRESET_DATASETS.find((p) => p.id === 'preset-abc');
if (!abc) throw new Error('preset-abc missing');

/** Flat A=0 data: k is structurally unidentifiable (same fixture as actions.test.ts). */
const zeroA0Dataset: ExperimentDataset = {
  id: 'test-zero-a0',
  name: 'zero A0',
  source: 'preset',
  synthetic: true,
  species: ['A', 'B'],
  points: [
    { t: 0, concentrations: { A: 0, B: 1 } },
    { t: 10, concentrations: { A: 0, B: 1 } },
    { t: 20, concentrations: { A: 0, B: 1 } },
  ],
  units: { time: 's', concentration: 'mol/L' },
};

beforeEach(() => {
  useDatasetStore.getState().clear();
  useResultsStore.getState().clear();
  useModelStore.getState().selectModel('first-order-decay');
  useModelStore.setState({ initialState: { t0: 0, values: {}, confirmed: false } });
});

/** Successful fit on the demo dataset through the real engine. */
function fitDemo(): void {
  useDatasetStore.getState().setDataset(DEMO_DATASET.dataset);
  useModelStore.getState().selectModel('first-order-decay');
  useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
  runFit();
  const { fitResult, fitError } = useResultsStore.getState();
  expect(fitError).toBeNull();
  expect(fitResult).not.toBeNull();
}

describe('runFit wiring: success records the entry dataset reference', () => {
  it('direct runFit success → fitDataset === the dataset captured at entry', () => {
    fitDemo();
    const s = useResultsStore.getState();
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
    expect(s.fitDataset).toBe(useDatasetStore.getState().dataset);
  });

  it('preset flow (loadPreset → confirmInitialState → runFit) records the preset dataset', () => {
    loadPreset(DEMO_DATASET);
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().getConfirmedInitialState()).not.toBeNull();
    runFit();
    const s = useResultsStore.getState();
    expect(s.fitError).toBeNull();
    expect(s.fitResult).not.toBeNull();
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
  });

  it('one-click demo records the demo dataset', () => {
    const error = runOneClickDemo(DEMO_DATASET);
    expect(error).toBeNull();
    const s = useResultsStore.getState();
    expect(s.fitResult).not.toBeNull();
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
  });

  it('refit yields a NEW fit reference bound to the same dataset reference', () => {
    fitDemo();
    const firstFit = useResultsStore.getState().fitResult;
    runFit();
    const s = useResultsStore.getState();
    expect(s.fitError).toBeNull();
    expect(s.fitResult).not.toBeNull();
    expect(s.fitResult).not.toBe(firstFit);
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
  });
});

describe('runFit failure: no provenance survives', () => {
  it('engine failure clears a previous fit and leaves fitDataset=null', () => {
    fitDemo();
    const oldFit = useResultsStore.getState().fitResult;
    // Direct store-level replacement (no clear): the old fit is still present…
    useDatasetStore.getState().setDataset(zeroA0Dataset);
    useModelStore.getState().setConfirmedInitialState({ t0: 0, values: { A: 0, B: 1 } });
    // Before the failing fit runs, the old fit and its provenance must still
    // be exactly in place (setDataset/setConfirmedInitialState do not clear).
    const before = useResultsStore.getState();
    expect(before.fitResult).toBe(oldFit);
    expect(before.fitDataset).toBe(DEMO_DATASET.dataset);
    runFit();
    const s = useResultsStore.getState();
    expect(s.fitError?.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
  });

  it('missing dataset → DATA_EMPTY and fitDataset=null', () => {
    runFit();
    const s = useResultsStore.getState();
    expect(s.fitError?.code).toBe('DATA_EMPTY');
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
  });
});

describe('load flows: pre-clear pins the fit lifecycle (plan §1.4.1 D2)', () => {
  it('loadPreset reload of the SAME preset after a fit → fitResult=null, fitDataset=null', () => {
    fitDemo();
    loadPreset(DEMO_DATASET);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
    // Dataset reference identity is preserved (module constant)…
    expect(useDatasetStore.getState().dataset).toBe(DEMO_DATASET.dataset);
    // …but the fit lifecycle was cleared: sampling gate ① would demand a refit.
  });

  it('runOneClickDemo with a pre-existing old fit leaves no residue', () => {
    loadPreset(abc);
    useModelStore.getState().setConfirmedInitialState(abc.initialState);
    runFit();
    const oldFit = useResultsStore.getState().fitResult;
    expect(oldFit).not.toBeNull();
    expect(useResultsStore.getState().fitDataset).toBe(abc.dataset);

    const error = runOneClickDemo(DEMO_DATASET);
    expect(error).toBeNull();
    const s = useResultsStore.getState();
    expect(s.fitResult).not.toBeNull();
    expect(s.fitResult).not.toBe(oldFit);
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
    expect(s.fitDataset).not.toBe(abc.dataset);
    if (!s.fitResult) return;
    expect(Math.abs(s.fitResult.params.k - 0.1) / 0.1).toBeLessThanOrEqual(0.05);
  });
});

describe('store-level gap: direct setDataset without clear (gate ⑥ defense)', () => {
  it('new dataset reference → old fit survives but fitDataset ≠ current dataset', () => {
    fitDemo();
    const oldFit = useResultsStore.getState().fitResult;
    // datasetStore.setDataset itself does NOT clear results (audited, unchanged).
    useDatasetStore.getState().setDataset(abc.dataset);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(oldFit);
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
    expect(useDatasetStore.getState().dataset).toBe(abc.dataset);
    // The mismatch is exactly what sampling gate ⑥ rejects: the current fit
    // cannot be confirmed as originating from the current dataset.
    expect(s.fitDataset).not.toBe(useDatasetStore.getState().dataset);
  });

  it('same preset reference re-set → provenance still matches (data unchanged)', () => {
    fitDemo();
    const oldFit = useResultsStore.getState().fitResult;
    useDatasetStore.getState().setDataset(DEMO_DATASET.dataset);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(oldFit);
    expect(s.fitDataset).toBe(useDatasetStore.getState().dataset);
  });
});

describe('modelStore constraints: confirmation vs invalidation', () => {
  it('confirmInitialState keeps t0/values deep-equal (flag-only toggle)', () => {
    const ms = useModelStore.getState();
    ms.prefillFromData(DEMO_DATASET.dataset);
    ms.setInitialValue('A', 1);
    ms.setT0(0);
    const before = structuredClone(useModelStore.getState().initialState);
    useModelStore.getState().confirmInitialState();
    const after = useModelStore.getState().initialState;
    expect(after.confirmed).toBe(true);
    expect(after.t0).toBe(before.t0);
    expect(after.values).toEqual(before.values);
  });

  it('confirmInitialState after a fit neither changes values nor invalidates the fit', () => {
    fitDemo();
    const fit = useResultsStore.getState().fitResult;
    const before = structuredClone(useModelStore.getState().initialState);
    useModelStore.getState().confirmInitialState();
    const after = useModelStore.getState().initialState;
    expect(after.t0).toBe(before.t0);
    expect(after.values).toEqual(before.values);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(fit);
    expect(s.fitDataset).toBe(DEMO_DATASET.dataset);
  });

  it('setInitialValue after a fit invalidates fit AND provenance, but never user inputs', () => {
    useDatasetStore.getState().setDataset(DEMO_DATASET.dataset);
    const ms = useModelStore.getState();
    ms.selectModel('first-order-decay');
    // Declared AFTER selectModel (which resets sigma) and BEFORE the fit.
    ms.setSpeciesSigma('A', 0.02);
    ms.setConfirmedInitialState(DEMO_INITIAL_STATE);
    runFit();
    expect(useResultsStore.getState().fitResult).not.toBeNull();
    const paramsBefore = structuredClone(useModelStore.getState().params);
    useModelStore.getState().setInitialValue('A', 0.9);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
    // Invalidation clears results only — user configuration is untouched.
    const after = useModelStore.getState();
    expect(after.params).toEqual(paramsBefore);
    expect(after.speciesSigma).toEqual({ A: 0.02 });
    expect(after.weightMode).toBe('ols');
  });

  it('setT0 after a fit invalidates fit AND provenance', () => {
    fitDemo();
    useModelStore.getState().setT0(1);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
  });
});