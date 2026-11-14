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

  it('caps total objective evaluations under a valid budget', () => {
    const ds = makeDataset(0.1, 0.01, 42);
    const res = fitFirstOrderDecay(ds, { ...config(), maxEvaluations: 70 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.evaluations).toBeLessThanOrEqual(70);
    expect(typeof res.value.converged).toBe('boolean');
  });

  it('uses at most the default budget of 266 evaluations', () => {
    const ds = makeDataset(0.1, 0.01, 42);
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.evaluations).toBeLessThanOrEqual(266);
  });

  it('rejects invalid evaluation budgets instead of silently reinterpreting them', () => {
    const ds = makeDataset(0.1, 0, 1);
    for (const maxEvaluations of [3, 66, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = fitFirstOrderDecay(ds, { ...config(), maxEvaluations });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_CONFIG_INVALID');
    }
  });

  it('rejects invalid tolerance', () => {
    const ds = makeDataset(0.1, 0, 1);
    for (const tolerance of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = fitFirstOrderDecay(ds, { ...config(), tolerance });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_CONFIG_INVALID');
    }
  });
});

describe('R1-02: identifiability (convergence is not identifiability)', () => {
  it('rejects A0 = 0: predictions are independent of k', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 1 } };
    const ds = makeDataset(0.1, 0, 1, ic);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('rejects A0 = 0 even with noisy B observations', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 1 } };
    const ds = makeDataset(0.1, 0.01, 42, ic);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('rejects data whose only valid observations are at t0', () => {
    const ds = makeDataset(0.1, 0, 1);
    ds.points.forEach((p) => {
      if (p.t > 0) p.concentrations = {};
    });
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('still fits normally when observations extend beyond t0', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(true);
  });
});

describe('R2-01: low-concentration data remains identifiable (scale-aware flatness)', () => {
  it('recovers k from noiseless A0 = 1e-7 mol/L data (review counterexample)', () => {
    const ic: InitialState = { t0: 0, values: { A: 1e-7, B: 0 } };
    const ds = makeDataset(0.1, 0, 1, ic);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    expect(res.value.converged).toBe(true);
    expect(res.value.metrics.n).toBe(62);
  });

  it('recovers k from noiseless A0 = 1e-4 mol/L data with non-zero B0', () => {
    const ic: InitialState = { t0: 0, values: { A: 1e-4, B: 2e-5 } };
    const ds = makeDataset(0.3, 0, 1, ic);
    const res = fitFirstOrderDecay(ds, config(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.3)).toBeLessThanOrEqual(1e-6);
  });
});

describe('fitModel dispatch', () => {
  it('fits first-order decay and rejects unknown models', () => {
    const ds = makeDataset(0.1, 0, 1);
    const okRes = fitModel(ds, config());
    expect(okRes.ok).toBe(true);

    const unknown = fitModel(ds, { ...config(), modelId: 'nope' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('MODEL_UNKNOWN');
  });

  it('routes consecutive-first-order to the general LM (observed species only)', () => {
    const ds = makeDataset(0.1, 0, 1);
    // A,B data (no C column) is fit from the observed species, like A-only
    // data in the Brent path; dispatch must reach LM, not the old stub.
    const abc = fitModel(ds, {
      ...config(),
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
    });
    expect(abc.ok).toBe(true);
    if (!abc.ok) return;
    expect(abc.value.optimization.method).toBe('lm');
  });

  it('rejects dataset species unknown to the model', () => {
    const ds = makeDataset(0.1, 0, 1);
    const bad = fitModel({ ...ds, species: ['X'] }, {
      ...config(),
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('DATA_SPECIES_MISMATCH');
  });

  it('reserves the TRR interface as NOT_IMPLEMENTED', () => {
    const ds = makeDataset(0.1, 0, 1);
    const trr = fitModel(ds, { ...config(), optimizer: { method: 'trr' } });
    expect(trr.ok).toBe(false);
    if (!trr.ok) expect(trr.error.code).toBe('NOT_IMPLEMENTED');
  });
});