import { describe, expect, it } from 'vitest';
import { fitFirstOrderDecay } from './firstOrderFit';
import { fitModel } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig } from '../types/fitting';

const IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const grid = Array.from({ length: 31 }, (_, i) => i * 2);

function makeDataset(
  k: number,
  noiseSd: number,
  seed: number,
  ic: InitialState = IC,
  tGrid: number[] = grid,
): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, ic, [k], {
    name: 'fit-test',
    tGrid,
    noiseSd,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function config(
  ic: InitialState = IC,
  bounds?: Record<string, [number, number]>,
): FitConfig {
  return { modelId: 'first-order-decay', initialState: ic, bounds };
}

describe('fitFirstOrderDecay', () => {
  it('recovers the preset k from noiseless data within 1e-6', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(Math.abs(fit.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    expect(fit.converged).toBe(true);
    expect(fit.metrics.rmse).toBeLessThan(1e-6);
    expect(fit.metrics.n).toBe(62);
    expect(fit.observations).toEqual({ used: 62, excludedMissing: 0 });
    expect(fit.paramUnits.k).toBe('s⁻¹');
    expect(fit.fittedCurve.t).toHaveLength(201);
    for (const y of fit.fittedCurve.y) {
      expect(Math.abs(y[0] + y[1] - 1)).toBeLessThan(1e-8);
    }
  });

  it('recovers k within 5% from 1% noisy data, repeatably with fixed seed', () => {
    const ds = makeDataset(0.1, 0.01, 42);
    const r1 = fitFirstOrderDecay(ds, config());
    const r2 = fitFirstOrderDecay(ds, config());
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(Math.abs(r1.value.params.k - 0.1) / 0.1).toBeLessThanOrEqual(0.05);
    expect(r1.value.params.k).toBe(r2.value.params.k);
    expect(r1.value.metrics.sse).toBe(r2.value.metrics.sse);
  });

  it('recovers k with non-zero B0', () => {
    const ic: InitialState = { t0: 0, values: { A: 0.8, B: 0.2 } };
    const ds = makeDataset(0.3, 0, 1, ic);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.3)).toBeLessThanOrEqual(1e-6);
  });

  it('recovers k with non-zero t0', () => {
    const ic: InitialState = { t0: 5, values: { A: 1, B: 0 } };
    const tGrid = Array.from({ length: 31 }, (_, i) => 5 + i * 2);
    const ds = makeDataset(0.2, 0, 1, ic, tGrid);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.2)).toBeLessThanOrEqual(1e-6);
    expect(res.value.initialState.t0).toBe(5);
  });

  it('counts missing observations explicitly instead of dropping them silently', () => {
    const ds = makeDataset(0.1, 0, 1);
    ds.points.forEach((p, i) => {
      if (i % 2 === 0) delete p.concentrations.B;
    });
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.observations.excludedMissing).toBe(16);
    expect(res.value.observations.used).toBe(46);
    expect(Math.abs(res.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
  });

  it('fits from A-only data', () => {
    const ds = makeDataset(0.1, 0, 1);
    const aOnly: ExperimentDataset = {
      ...ds,
      species: ['A'],
      points: ds.points.map((p) => ({ t: p.t, concentrations: { A: p.concentrations.A } })),
    };
    const res = fitFirstOrderDecay(aOnly, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.observations).toEqual({ used: 31, excludedMissing: 0 });
    expect(Math.abs(res.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
  });

  it('respects user bounds when the true k lies outside them', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config(IC, { k: [0.05, 0.08] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.params.k).toBeGreaterThanOrEqual(0.05);
    expect(res.value.params.k).toBeLessThanOrEqual(0.08 + 1e-9);
    expect(res.value.boundsUsed.k).toEqual([0.05, 0.08]);
  });

  it('rejects invalid bounds', () => {
    const ds = makeDataset(0.1, 0, 1);
    const badBounds: Record<string, [number, number]>[] = [
      { k: [0.1, 0.1] },
      { k: [0, 1] },
      { k: [-1, 1] },
      { k: [1, 0.5] },
    ];
    for (const bounds of badBounds) {
      const res = fitFirstOrderDecay(ds, config(IC, bounds));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_BOUNDS_INVALID');
    }
  });

  it('rejects an invalid initial state', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config({ t0: 0, values: { A: -1, B: 0 } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('INITIAL_STATE_INVALID');
  });

  it('rejects species mismatch', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay({ ...ds, species: ['X'] }, config());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('DATA_SPECIES_MISMATCH');
  });

  it('rejects observations earlier than t0', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config({ t0: 10, values: { A: 1, B: 0 } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('DATA_TIME_BEFORE_T0');
  });

  it('errors when every observation is missing', () => {
    const ds = makeDataset(0.1, 0, 1);
    const empty: ExperimentDataset = {
      ...ds,
      points: ds.points.map((p) => ({ t: p.t, concentrations: {} })),
    };
    const res = fitFirstOrderDecay(empty, config());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NO_VALID_OBSERVATIONS');
  });

  it('caps evaluations under a tiny budget', () => {
    const ds = makeDataset(0.1, 0.01, 42);
    const res = fitFirstOrderDecay(ds, { ...config(), maxEvaluations: 3 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.evaluations).toBeLessThanOrEqual(64 + 4 + 1);
    expect(typeof res.value.converged).toBe('boolean');
  });
});

describe('fitModel dispatch', () => {
  it('fits first-order decay and rejects unknown / unsupported models', () => {
    const ds = makeDataset(0.1, 0, 1);
    const okRes = fitModel(ds, config());
    expect(okRes.ok).toBe(true);

    const unknown = fitModel(ds, { ...config(), modelId: 'nope' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('MODEL_UNKNOWN');

    const abc = fitModel(ds, { ...config(), modelId: 'consecutive-first-order' });
    expect(abc.ok).toBe(false);
    if (!abc.ok) expect(abc.error.code).toBe('NOT_IMPLEMENTED');
  });
});