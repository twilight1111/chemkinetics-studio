import { describe, expect, it } from 'vitest';
import type { ExperimentDataset, FitResult } from '@/engine';
import type { ProfileSource } from './profileSource';
import { isProfileSourceCurrent } from './profileSource';

const dataset = {} as ExperimentDataset;
const fit = {} as FitResult;
const source: ProfileSource = {
  dataset,
  fit,
  configKey: 'key-a',
  parameter: 'k1',
  confidence: 0.95,
  gridPoints: 41,
};
const current = {
  dataset,
  fit,
  configKey: 'key-a',
  parameter: 'k1',
  confidence: 0.95,
  gridPoints: 41,
};

describe('profile source invalidation', () => {
  it('accepts the exact same dataset, fit and analysis configuration', () => {
    expect(isProfileSourceCurrent(source, current)).toBe(true);
  });

  it.each([
    ['new dataset reference', { ...current, dataset: {} as ExperimentDataset }],
    ['new fit reference', { ...current, fit: {} as FitResult }],
    ['fit configuration changed', { ...current, configKey: 'key-b' }],
    ['profile parameter changed', { ...current, parameter: 'k2' }],
    ['confidence changed', { ...current, confidence: 0.99 }],
    ['grid resolution changed', { ...current, gridPoints: 81 }],
    ['dataset missing', { ...current, dataset: null }],
    ['fit missing', { ...current, fit: null }],
  ])('invalidates when %s', (_label, check) => {
    expect(isProfileSourceCurrent(source, check)).toBe(false);
  });
});
