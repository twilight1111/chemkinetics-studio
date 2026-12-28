import { describe, expect, it } from 'vitest';
import { fitModel } from './index';
import { getModel } from '../models/registry';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';

const AB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const ABC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function data(modelId: string, ic: InitialState, params: number[], seed: number): ExperimentDataset {
  const model = getModel(modelId);
  if (!model.ok) throw new Error(model.error.message);
  const res = generateSyntheticDataset(model.value, ic, params, {
    name: 'bound',
    tGrid: Array.from({ length: 31 }, (_, i) => i * 2),
    noiseSd: 0.01,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(ds: ExperimentDataset, cfg: FitConfig): FitResult {
  const res = fitModel(ds, cfg);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const boundWarnings = (f: FitResult) => f.warnings.filter((w) => w.includes('停在拟合'));

describe('estimates held by a fitting bound', () => {
  it('A -> B: true k above the upper bound is never reported as trustworthy', () => {
    const ds = data('first-order-decay', AB, [0.1], 3);
    for (const [lo, hi, side] of [
      [1e-6, 0.05, '上界'],
      [0.2, 10, '下界'],
    ] as const) {
      const f = fit(ds, { modelId: 'first-order-decay', initialState: AB, bounds: { k: [lo, hi] } });
      expect(boundWarnings(f)).toHaveLength(1);
      expect(boundWarnings(f)[0]).toContain(side);
      expect(f.quality.status).not.toBe('ok');
      expect(f.quality.trustworthy).toBe(false);
    }
  });

  it('A -> B -> C: names the parameter that is held', () => {
    const ds = data('consecutive-first-order', ABC, [0.1, 0.05], 3);
    const f = fit(ds, {
      modelId: 'consecutive-first-order',
      initialState: ABC,
      bounds: { k2: [1e-6, 0.03] },
      optimizer: { initialParams: { k1: 0.1, k2: 0.02 }, multiStart: 1 },
    });
    expect(boundWarnings(f)).toHaveLength(1);
    expect(boundWarnings(f)[0]).toContain('参数 k2');
  });

  it('stays silent for interior estimates', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const f = fit(data('first-order-decay', AB, [0.1], seed), {
        modelId: 'first-order-decay',
        initialState: AB,
      });
      expect(boundWarnings(f)).toEqual([]);
      expect(f.quality.status).toBe('ok');
    }
  });

  it('stays silent when the data agree with the bound (reverse rate really zero)', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const f = fit(data('first-order-decay', AB, [0.1], seed), {
        modelId: 'reversible-first-order',
        initialState: AB,
        optimizer: { multiStart: 1 },
      });
      expect(boundWarnings(f)).toEqual([]);
    }
  });
});
