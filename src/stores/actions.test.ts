import { describe, expect, it } from 'vitest';
import { runOneClickDemo } from './actions';
import { useResultsStore } from './resultsStore';
import { DEMO_DATASET, type PresetDataset } from '@/presets/datasets';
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