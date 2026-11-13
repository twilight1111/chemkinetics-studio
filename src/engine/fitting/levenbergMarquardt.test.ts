import { expect, it } from 'vitest';
import { fitMultiParameterLM } from './levenbergMarquardt';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig } from '../types/fitting';

it('LM multi-parameter fitting is an explicit NOT_IMPLEMENTED stub (phase 2)', () => {
  const res = fitMultiParameterLM({} as ExperimentDataset, {} as FitConfig);
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
});