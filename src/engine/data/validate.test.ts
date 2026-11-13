import { describe, expect, it } from 'vitest';
import { checkObservationsForModel, validateDataset, validateInitialState } from './validate';
import { firstOrderDecay } from '../models/firstOrderDecay';
import type { DataPoint, ExperimentDataset } from '../types/data';

function makeDs(points: DataPoint[], species: string[] = ['A', 'B']): ExperimentDataset {
  return {
    id: 'x',
    name: 'x',
    source: 'csv-import',
    synthetic: false,
    species,
    points,
    units: { time: 's', concentration: 'mol/L' },
  };
}

const goodPoints: DataPoint[] = [
  { t: 0, concentrations: { A: 1, B: 0 } },
  { t: 10, concentrations: { A: 0.9, B: 0.1 } },
];

describe('validateDataset', () => {
  it('accepts a valid dataset', () => {
    expect(validateDataset(makeDs(goodPoints)).ok).toBe(true);
  });

  it('rejects fewer than 2 points', () => {
    const res = validateDataset(makeDs([goodPoints[0]]));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_EMPTY');
  });

  it('rejects unsorted times', () => {
    const res = validateDataset(makeDs([goodPoints[1], goodPoints[0]]));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
  });

  it('rejects duplicate times', () => {
    const res = validateDataset(makeDs([goodPoints[0], { ...goodPoints[1], t: 0 }]));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_DUPLICATE_TIME');
  });

  it('rejects negative concentrations', () => {
    const res = validateDataset(
      makeDs([goodPoints[0], { t: 10, concentrations: { A: -0.1, B: 0.1 } }]),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_NEGATIVE_CONCENTRATION');
  });
});

describe('validateInitialState', () => {
  it('accepts a complete non-negative initial state', () => {
    expect(
      validateInitialState(firstOrderDecay, { t0: 0, values: { A: 1, B: 0 } }).ok,
    ).toBe(true);
  });

  it('rejects a missing species', () => {
    const res = validateInitialState(firstOrderDecay, { t0: 0, values: { A: 1 } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('INITIAL_STATE_INVALID');
  });

  it('rejects negative values and negative t0', () => {
    for (const ic of [
      { t0: 0, values: { A: -1, B: 0 } },
      { t0: -1, values: { A: 1, B: 0 } },
    ]) {
      const res = validateInitialState(firstOrderDecay, ic);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.error.code).toBe('INITIAL_STATE_INVALID');
    }
  });
});

describe('checkObservationsForModel', () => {
  const ic = { t0: 0, values: { A: 1, B: 0 } };

  it('rejects species not in the model', () => {
    const res = checkObservationsForModel(makeDs(goodPoints, ['A', 'X']), firstOrderDecay, ic);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_SPECIES_MISMATCH');
  });

  it('rejects observations earlier than t0', () => {
    const res = checkObservationsForModel(makeDs(goodPoints), firstOrderDecay, {
      t0: 5,
      values: { A: 1, B: 0 },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_TIME_BEFORE_T0');
  });

  it('accepts compatible data', () => {
    expect(checkObservationsForModel(makeDs(goodPoints), firstOrderDecay, ic).ok).toBe(true);
  });
});