import { beforeEach, describe, expect, it } from 'vitest';
import { getModel, parseCsv, type FitResult } from '@/engine';
import { validateInitialStateDraft } from '@/lib/initialStateDraft';
import { PRESET_DATASETS } from '@/presets/datasets';
import { useModelStore } from './modelStore';
import { useDatasetStore } from './datasetStore';
import { useResultsStore } from './resultsStore';
import { DEFAULT_SAMPLING_CONFIG, useSamplingStore } from './samplingStore';
import { loadPreset, runFit } from './actions';

const sMolar = { name: 'store', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };

beforeEach(() => {
  useModelStore.setState({ initialState: { t0: 0, values: {}, confirmed: false } });
  useDatasetStore.getState().clear();
  useResultsStore.getState().clear();
  useSamplingStore.setState({
    config: {
      ...DEFAULT_SAMPLING_CONFIG,
      observedSpecies: [],
      sigma: {},
      sigmaConfirmed: {},
    },
  });
});

describe('P1-R2 Task A: prefill must not zero-fill a missing initial species', () => {
  it('leaves a species missing at t0 undefined so the user must provide it', () => {
    const res = parseCsv('time,A,B\n0,1,\n10,0.6,0.4\n20,0.3,0.7\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useModelStore.getState().prefillFromData(res.value);
    const { values } = useModelStore.getState().initialState;
    expect(values.A).toBe(1);
    // Missing B at t0 must NOT become 0; it stays absent until the user provides it.
    expect(values.B).toBeUndefined();
  });

  it('still prefills species that are present at t0', () => {
    const res = parseCsv('time,A,B\n0,1,0\n10,0.6,0.4\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useModelStore.getState().prefillFromData(res.value);
    const { values, t0 } = useModelStore.getState().initialState;
    expect(t0).toBe(0);
    expect(values.A).toBe(1);
    expect(values.B).toBe(0); // explicit zero in data is a real value, kept as-is
  });

  it('a missing initial species blocks confirmation via the unified draft validation', () => {
    const res = parseCsv('time,A,B\n0,1,\n10,0.6,0.4\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useModelStore.getState().prefillFromData(res.value);
    const { initialState } = useModelStore.getState();
    // B is absent; validation must reject rather than silently use 0.
    const model = getModel('first-order-decay');
    expect(model.ok).toBe(true);
    if (!model.ok) return;
    const v = validateInitialStateDraft(model.value, initialState);
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    // Attempting to confirm must not yield a usable confirmed state.
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });
});

describe('P1-R2 Task A: a failed fit clears stale results (no stale result masquerading)', () => {
  it('runFit on A0=0 data returns FIT_NOT_IDENTIFIABLE and nulls any previous fitResult', () => {
    const res = parseCsv('time,A,B\n0,0,1\n10,0,1\n20,0,1\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useDatasetStore.getState().setDataset(res.value);
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setConfirmedInitialState({ t0: 0, values: { A: 0, B: 1 } });
    // Seed a stale successful-looking result that must not survive a failed fit.
    useResultsStore
      .getState()
      .setFitResult({ params: { k: 0.123 } } as unknown as FitResult, null);
    runFit();
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError?.code).toBe('FIT_NOT_IDENTIFIABLE');
  });
});

describe('P1-1.2: illegal initial-state input is preserved, never auto-zeroed (store)', () => {
  it('preserves a negative A0 as typed and blocks confirmation', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', -1);
    useModelStore.getState().setInitialValue('B', 0);
    // The illegal value must survive as typed — not coerced to 0.
    expect(useModelStore.getState().initialState.values.A).toBe(-1);
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });

  it('preserves an empty A0 (null) and blocks confirmation', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', null);
    useModelStore.getState().setInitialValue('B', 0);
    expect(useModelStore.getState().initialState.values.A).toBeNull(); // NOT 0
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });

  it('preserves a negative t0 and blocks confirmation', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(-5);
    useModelStore.getState().setInitialValue('A', 1);
    useModelStore.getState().setInitialValue('B', 0);
    expect(useModelStore.getState().initialState.t0).toBe(-5);
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });

  it('preserves a non-finite A0 (NaN) and blocks confirmation', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', NaN);
    useModelStore.getState().setInitialValue('B', 0);
    expect(useModelStore.getState().initialState.values.A).toBeNaN();
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });

  it('a valid draft confirms and yields a usable numeric InitialState', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', 1);
    useModelStore.getState().setInitialValue('B', 0);
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(true);
    expect(useModelStore.getState().getConfirmedInitialState()).toEqual({
      t0: 0,
      values: { A: 1, B: 0 },
    });
  });

  it('prefill is only a suggestion: it never confirms on its own', () => {
    const res = parseCsv('time,A,B\n0,1,0\n10,0.6,0.4\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().prefillFromData(res.value);
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });

  it('a failed re-confirmation preserves the typed value and yields no usable confirmed state', () => {
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', 1);
    useModelStore.getState().setInitialValue('B', 0);
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().getConfirmedInitialState()).toEqual({
      t0: 0,
      values: { A: 1, B: 0 },
    });
    // User types an illegal value: it must be preserved (no auto-restore to 1).
    useModelStore.getState().setInitialValue('A', -1);
    expect(useModelStore.getState().initialState.values.A).toBe(-1);
    useModelStore.getState().confirmInitialState();
    // The failed validation must not overwrite the typed value nor leave a
    // usable confirmed state behind (no garbage masquerading as confirmed).
    expect(useModelStore.getState().initialState.values.A).toBe(-1);
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();
  });
});

describe('P1-1.3: illegal-input rules are identical regardless of dataset species', () => {
  // Case A: the CSV HAS an A column. Case B: the CSV LACKS an A column.
  // A is still a model species in both, so an illegal A0 must be rejected the
  // same way: preserved as typed, confirmation blocked, fit blocked.
  const cases: Array<[string, string]> = [
    ['with A column', 'time,A,B\n0,1,0\n10,0.6,0.4\n20,0.3,0.7\n'],
    ['without A column', 'time,B\n0,0\n10,0.4\n20,0.7\n'],
  ];

  it.each(cases)('Case %s: negative A0 preserved, confirm + fit blocked', (_label, csv) => {
    const res = parseCsv(csv, sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useDatasetStore.getState().setDataset(res.value);
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', -1);
    useModelStore.getState().setInitialValue('B', 0);

    expect(useModelStore.getState().initialState.values.A).toBe(-1); // no auto-restore/auto-zero
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();

    runFit();
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError?.code).toBe('INITIAL_STATE_INVALID');
  });

  it.each(cases)('Case %s: empty A0 preserved, confirm + fit blocked', (_label, csv) => {
    const res = parseCsv(csv, sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useDatasetStore.getState().setDataset(res.value);
    useModelStore.getState().selectModel('first-order-decay');
    useModelStore.getState().setT0(0);
    useModelStore.getState().setInitialValue('A', null);
    useModelStore.getState().setInitialValue('B', 0);

    expect(useModelStore.getState().initialState.values.A).toBeNull();
    useModelStore.getState().confirmInitialState();
    expect(useModelStore.getState().initialState.confirmed).toBe(false);
    expect(useModelStore.getState().getConfirmedInitialState()).toBeNull();

    runFit();
    expect(useResultsStore.getState().fitResult).toBeNull();
    expect(useResultsStore.getState().fitError?.code).toBe('INITIAL_STATE_INVALID');
  });
});

describe('四: fitInitialParams are independent fit guesses, reset on model switch', () => {
  it('defaults to spec.initial and never cross-contaminates the preview params', () => {
    useModelStore.getState().selectModel('consecutive-first-order');
    expect(useModelStore.getState().fitInitialParams).toEqual({ k1: 0.1, k2: 0.05 });
    expect(useModelStore.getState().params).toEqual({ k1: 0.1, k2: 0.05 });

    // Editing the preview param must not move the fit guess.
    useModelStore.getState().setParam('k1', 0.5);
    expect(useModelStore.getState().params.k1).toBe(0.5);
    expect(useModelStore.getState().fitInitialParams.k1).toBe(0.1);

    // Editing the fit guess must not move the preview param.
    useModelStore.getState().setFitInitialParam('k2', 0.03);
    expect(useModelStore.getState().fitInitialParams.k2).toBe(0.03);
    expect(useModelStore.getState().params.k2).toBe(0.05);
  });

  it('resets fit guesses to the new model spec on selectModel', () => {
    useModelStore.getState().selectModel('consecutive-first-order');
    useModelStore.getState().setFitInitialParam('k1', 0.08);
    expect(useModelStore.getState().fitInitialParams.k1).toBe(0.08);

    useModelStore.getState().selectModel('first-order-decay');
    expect(useModelStore.getState().fitInitialParams).toEqual({ k: 0.1 });
  });
});

function seedSampling(
  observed: string[],
  sigma: Record<string, number>,
  confirmed: Record<string, boolean>,
): void {
  useSamplingStore.setState((s) => ({
    config: { ...s.config, observedSpecies: observed, sigma, sigmaConfirmed: confirmed },
  }));
}

describe('D-S6-01: real model-identity entry points reconcile the sampling config', () => {
  it('D: re-selecting the SAME model id keeps legal confirmations (no spurious reset)', () => {
    useModelStore.getState().selectModel('reversible-first-order');
    seedSampling(['A', 'B'], { A: 0.01, B: 0.02 }, { A: true, B: true });
    useModelStore.getState().selectModel('reversible-first-order');
    const c = useSamplingStore.getState().config;
    expect(c.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: true, B: true });
  });

  it('M: a different model id with an IDENTICAL species set still resets confirmations', () => {
    const a = getModel('first-order-decay');
    const b = getModel('reversible-first-order');
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.species).toEqual(a.value.species); // same species names, different model

    useModelStore.getState().selectModel('first-order-decay');
    seedSampling(['A', 'B'], { A: 0.01, B: 0.02 }, { A: true, B: true });
    useModelStore.getState().selectModel('reversible-first-order');
    const c = useSamplingStore.getState().config;
    expect(c.observedSpecies).toEqual(['A', 'B']);
    expect(c.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: false, B: false });
  });

  it('L: M2→M1→M2 without the design page never revives the old C confirmation', () => {
    useModelStore.getState().selectModel('consecutive-first-order');
    seedSampling(['A', 'B', 'C'], { A: 0.01, B: 0.02, C: 0.03 }, { A: true, B: true, C: true });

    useModelStore.getState().selectModel('reversible-first-order');
    let c = useSamplingStore.getState().config;
    expect(c.observedSpecies).toEqual(['A', 'B']);
    expect(c.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: false, B: false });

    useModelStore.getState().selectModel('consecutive-first-order');
    c = useSamplingStore.getState().config;
    expect(c.observedSpecies).toEqual(['A', 'B']);
    expect(c.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: false, B: false });
    expect(c.sigma.C).toBeUndefined();
    expect(c.sigmaConfirmed.C).toBeUndefined();
  });

  it('N: a preset that switches model identity triggers the same reconciliation', () => {
    useModelStore.getState().selectModel('first-order-decay');
    seedSampling(['A', 'B'], { A: 0.01, B: 0.02 }, { A: true, B: true });
    const abc = PRESET_DATASETS.find((p) => p.id === 'preset-abc');
    if (!abc) throw new Error('preset-abc missing');
    loadPreset(abc);
    expect(useModelStore.getState().selectedModelId).toBe('consecutive-first-order');
    const c = useSamplingStore.getState().config;
    expect(c.observedSpecies).toEqual(['A', 'B']);
    expect(c.sigma).toEqual({ A: 0.01, B: 0.02 });
    expect(c.sigmaConfirmed).toEqual({ A: false, B: false });
  });
});