import { describe, expect, it } from 'vitest';
import { fitModel, type ExperimentDataset, type InitialState } from '@/engine';
import { DEMO_DATASET } from '@/presets/datasets';
import { initialStateIsFirstObservation } from './initialStateSource';

function fit(dataset: ExperimentDataset, initialState: InitialState) {
  const res = fitModel(dataset, { modelId: 'first-order-decay', initialState });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe('initialStateIsFirstObservation', () => {
  const { dataset, initialState } = DEMO_DATASET;
  const first = dataset.points[0];
  const prefilled: InitialState = {
    t0: first.t,
    values: { A: first.concentrations.A ?? 0, B: first.concentrations.B ?? 0 },
  };

  it('detects an accepted first-row prefill', () => {
    expect(initialStateIsFirstObservation(fit(dataset, prefilled))).toBe(true);
  });

  it('ignores an independently known initial state', () => {
    expect(initialStateIsFirstObservation(fit(dataset, initialState))).toBe(false);
  });

  it('ignores data without a measurement at t0', () => {
    const later = { ...dataset, points: dataset.points.slice(1) };
    expect(initialStateIsFirstObservation(fit(later, initialState))).toBe(false);
  });
});
