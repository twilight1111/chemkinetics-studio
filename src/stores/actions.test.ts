import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runFit, runOneClickDemo } from './actions';
import { useDatasetStore } from './datasetStore';
import { useModelStore } from './modelStore';
import { useResultsStore } from './resultsStore';
import { DEMO_DATASET, PRESET_DATASETS, type PresetDataset } from '@/presets/datasets';
import * as engine from '@/engine';
import type { ExperimentDataset } from '@/engine';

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

const zeroA0Preset: PresetDataset = {
  id: 'test-zero-a0',
  label: 'zero A0',
  description: 'unidentifiable fixture',
  modelId: 'first-order-decay',
  dataset: zeroA0Dataset,
  initialState: { t0: 0, values: { A: 0, B: 1 } },
  trueParams: { k: 0.1 },
};

describe('R1-04: runOneClickDemo reports success / failure to the caller', () => {
  it('returns null and produces a fit result for the demo preset', () => {
    const error = runOneClickDemo(DEMO_DATASET);
    expect(error).toBeNull();
    const { fitResult, fitError, preview } = useResultsStore.getState();
    expect(fitError).toBeNull();
    expect(preview).not.toBeNull();
    expect(fitResult).not.toBeNull();
    if (!fitResult) return;
    expect(Math.abs(fitResult.params.k - 0.1) / 0.1).toBeLessThanOrEqual(0.05);
  });

  it('returns the concrete fit error when the data cannot identify k', () => {
    const error = runOneClickDemo(zeroA0Preset);
    expect(error).not.toBeNull();
    expect(error?.code).toBe('FIT_NOT_IDENTIFIABLE');
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError?.code).toBe('FIT_NOT_IDENTIFIABLE');
  });
});

describe('四: runFit forwards independent fit guesses to optimizer.initialParams', () => {
  const abc = PRESET_DATASETS.find((p) => p.modelId === 'consecutive-first-order');

  beforeEach(() => {
    useDatasetStore.getState().clear();
    useResultsStore.getState().clear();
    useModelStore.setState({ initialState: { t0: 0, values: {}, confirmed: false } });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes fitInitialParams (not the preview params) and still fits through the real engine', () => {
    expect(abc).toBeDefined();
    if (!abc) return;
    useDatasetStore.getState().setDataset(abc.dataset);
    useModelStore.getState().selectModel('consecutive-first-order');
    useModelStore.getState().setConfirmedInitialState(abc.initialState);
    // Preview params deliberately differ from the fit guesses.
    useModelStore.getState().setParams({ k1: 0.5, k2: 0.5 });
    useModelStore.getState().setFitInitialParam('k1', 0.08);
    useModelStore.getState().setFitInitialParam('k2', 0.03);

    const spy = vi.spyOn(engine, 'fitModel');
    runFit();

    expect(spy).toHaveBeenCalledTimes(1);
    const config = spy.mock.calls[0][1];
    expect(config.optimizer?.initialParams).toEqual({ k1: 0.08, k2: 0.03 });
    // The preview params must NOT be what drives the optimizer start.
    expect(config.optimizer?.initialParams).not.toEqual(useModelStore.getState().params);
    // Spy calls through: the real fit ran and produced a trustworthy result.
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitError).toBeNull();
    expect(fitResult).not.toBeNull();
  });
});