/**
 * Source-currency comparator: bootstrap results must be invalidated whenever
 * the dataset object, fit object or any fit-config ingredient changes.
 */
import { describe, expect, it } from 'vitest';
import type { ExperimentDataset, FitResult, InitialState } from '@/engine';
import { fitConfigKey, isBootstrapSourceCurrent, type FitConfigKeyInput } from './bootstrapSource';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };

function baseInput(): FitConfigKeyInput {
  return {
    modelId: 'consecutive-first-order',
    bounds: { k1: [1e-6, 10], k2: [1e-6, 10] },
    weightMode: 'ols',
    speciesSigma: {},
    fitInitialParams: { k1: 0.05, k2: 0.05 },
    ic,
  };
}

const dataset = { id: 'd1' } as unknown as ExperimentDataset;
const fit = { modelId: 'consecutive-first-order' } as unknown as FitResult;

describe('fitConfigKey', () => {
  it('is insensitive to record key insertion order', () => {
    const a = baseInput();
    const b: FitConfigKeyInput = {
      ...a,
      bounds: { k2: [1e-6, 10], k1: [1e-6, 10] },
      fitInitialParams: { k2: 0.05, k1: 0.05 },
      ic: { t0: 0, values: { B: 0, A: 1 } },
    };
    expect(fitConfigKey(a)).toBe(fitConfigKey(b));
  });

  it.each([
    ['model', (i: FitConfigKeyInput) => ({ ...i, modelId: 'first-order-decay' })],
    ['bounds', (i: FitConfigKeyInput) => ({ ...i, bounds: { ...i.bounds, k1: [1e-6, 5] as [number, number] } })],
    ['weight mode', (i: FitConfigKeyInput) => ({ ...i, weightMode: 'wls' as const })],
    ['species sigma', (i: FitConfigKeyInput) => ({ ...i, speciesSigma: { A: 0.01 } })],
    ['fit initial guess', (i: FitConfigKeyInput) => ({ ...i, fitInitialParams: { ...i.fitInitialParams, k1: 0.1 } })],
    ['IC value', (i: FitConfigKeyInput) => ({ ...i, ic: { t0: 0, values: { A: 2, B: 0 } } })],
    ['IC t0', (i: FitConfigKeyInput) => ({ ...i, ic: { t0: 1, values: { A: 1, B: 0 } } })],
    ['IC removed', (i: FitConfigKeyInput) => ({ ...i, ic: null })],
  ])('changes when %s changes', (_label, mutate) => {
    const base = baseInput();
    expect(fitConfigKey(mutate(base))).not.toBe(fitConfigKey(base));
  });
});

describe('isBootstrapSourceCurrent', () => {
  const key = fitConfigKey(baseInput());
  const source = { dataset, fit, configKey: key };

  it('accepts the exact same objects and key', () => {
    expect(isBootstrapSourceCurrent(source, { dataset, fit, configKey: key })).toBe(true);
  });

  it('rejects a structurally equal but different dataset object (re-import)', () => {
    const copy = { ...dataset };
    expect(isBootstrapSourceCurrent(source, { dataset: copy, fit, configKey: key })).toBe(false);
  });

  it('rejects a different fit object (refit)', () => {
    const copy = { ...fit };
    expect(isBootstrapSourceCurrent(source, { dataset, fit: copy, configKey: key })).toBe(false);
  });

  it('rejects a changed config key', () => {
    expect(isBootstrapSourceCurrent(source, { dataset, fit, configKey: 'other' })).toBe(false);
  });

  it('rejects when source, dataset or fit is missing', () => {
    expect(isBootstrapSourceCurrent(null, { dataset, fit, configKey: key })).toBe(false);
    expect(isBootstrapSourceCurrent(source, { dataset: null, fit, configKey: key })).toBe(false);
    expect(isBootstrapSourceCurrent(source, { dataset, fit: null, configKey: key })).toBe(false);
  });
});