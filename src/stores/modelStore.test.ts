import { beforeEach, describe, expect, it } from 'vitest';
import { getModel, parseCsv, validateInitialState, type FitResult } from '@/engine';
import { useModelStore } from './modelStore';
import { useDatasetStore } from './datasetStore';
import { useResultsStore } from './resultsStore';
import { runFit } from './actions';

const sMolar = { name: 'store', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };

beforeEach(() => {
  useModelStore.setState({ initialState: { t0: 0, values: {}, confirmed: false } });
  useDatasetStore.getState().clear();
  useResultsStore.getState().clear();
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

  it('a missing initial species blocks confirmation via validateInitialState', () => {
    const res = parseCsv('time,A,B\n0,1,\n10,0.6,0.4\n', sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    useModelStore.getState().prefillFromData(res.value);
    const { initialState } = useModelStore.getState();
    // B is absent; the engine validation must reject rather than silently use 0.
    const model = getModel('first-order-decay');
    expect(model.ok).toBe(true);
    if (!model.ok) return;
    const v = validateInitialState(model.value, { t0: initialState.t0, values: initialState.values });
    expect(v.ok).toBe(false);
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