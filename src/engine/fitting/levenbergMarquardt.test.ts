import { describe, expect, it } from 'vitest';
import { fitMultiParameterLM } from './levenbergMarquardt';
import { fitModel } from './index';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig } from '../types/fitting';

const IC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const grid = Array.from({ length: 31 }, (_, i) => i * 2);

function makeDataset(
  k1: number,
  k2: number,
  noiseSd: number,
  seed: number,
  ic: InitialState = IC,
  tGrid: number[] = grid,
): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [k1, k2], {
    name: 'lm-test',
    tGrid,
    noiseSd,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function config(overrides: Partial<FitConfig> = {}): FitConfig {
  return { modelId: 'consecutive-first-order', initialState: IC, ...overrides };
}

describe('fitMultiParameterLM: parameter recovery', () => {
  it('recovers both rate constants from noiseless A->B->C data', () => {
    const ds = makeDataset(0.3, 0.08, 0, 1);
    const res = fitMultiParameterLM(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k1 - 0.3)).toBeLessThanOrEqual(1e-5);
    expect(Math.abs(res.value.params.k2 - 0.08)).toBeLessThanOrEqual(1e-5);
    expect(res.value.converged).toBe(true);
    expect(res.value.optimization.method).toBe('lm');
    expect(res.value.optimization.termination).toBe('converged');
    expect(res.value.optimization.starts).toBeGreaterThanOrEqual(1);
    expect(res.value.metrics.p).toBe(2);
    expect(res.value.metrics.n).toBe(93);
    expect(res.value.observations).toEqual({ used: 93, excludedMissing: 0 });
    expect(res.value.weightMode).toBe('ols');
    expect(res.value.fittedCurve.t).toHaveLength(201);
    for (const y of res.value.fittedCurve.y) {
      expect(Math.abs(y[0] + y[1] + y[2] - 1)).toBeLessThan(1e-8);
    }
  });

  it('recovers parameters within 5% from 1% relative noise, repeatably with fixed seed', () => {
    const ds = makeDataset(0.2, 0.05, 0.01, 42);
    const r1 = fitMultiParameterLM(ds, config());
    const r2 = fitMultiParameterLM(ds, config());
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(Math.abs(r1.value.params.k1 - 0.2) / 0.2).toBeLessThanOrEqual(0.05);
    expect(Math.abs(r1.value.params.k2 - 0.05) / 0.05).toBeLessThanOrEqual(0.05);
    expect(r1.value.params.k1).toBe(r2.value.params.k1);
    expect(r1.value.params.k2).toBe(r2.value.params.k2);
    expect(r1.value.objectiveValue).toBe(r2.value.objectiveValue);
  });

  it('recovers parameters with non-zero B0 and C0', () => {
    const ic: InitialState = { t0: 0, values: { A: 0.7, B: 0.2, C: 0.1 } };
    const ds = makeDataset(0.4, 0.1, 0, 1, ic);
    const res = fitMultiParameterLM(ds, config({ initialState: ic }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k1 - 0.4)).toBeLessThanOrEqual(1e-5);
    expect(Math.abs(res.value.params.k2 - 0.1)).toBeLessThanOrEqual(1e-5);
  });

  it('recovers parameters near the degenerate point k1 = k2', () => {
    const ds = makeDataset(0.1, 0.1, 0, 1);
    const res = fitMultiParameterLM(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k1 - 0.1)).toBeLessThanOrEqual(1e-3);
    expect(Math.abs(res.value.params.k2 - 0.1)).toBeLessThanOrEqual(1e-3);
  });

  it('different initial values converge to the same optimum', () => {
    const ds = makeDataset(0.25, 0.06, 0, 1);
    const starts: Record<string, number>[] = [
      { k1: 0.01, k2: 1 },
      { k1: 1, k2: 0.01 },
      { k1: 0.5, k2: 0.5 },
    ];
    const results = starts.map((initialParams) =>
      fitMultiParameterLM(ds, config({ optimizer: { initialParams, multiStart: 1 } })),
    );
    for (const res of results) {
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(Math.abs(res.value.params.k1 - 0.25)).toBeLessThanOrEqual(1e-4);
      expect(Math.abs(res.value.params.k2 - 0.06)).toBeLessThanOrEqual(1e-4);
    }
  });

  it('counts missing observations explicitly', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    ds.points.forEach((p, i) => {
      if (i % 2 === 0) delete p.concentrations.C;
    });
    const res = fitMultiParameterLM(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.observations.excludedMissing).toBe(16);
    expect(res.value.observations.used).toBe(77);
  });
});

describe('fitMultiParameterLM: bounds, fixed parameters, weights', () => {
  it('respects user bounds when the true value lies outside them', () => {
    const ds = makeDataset(0.2, 0.5, 0, 1);
    const res = fitMultiParameterLM(ds, config({ bounds: { k2: [0.01, 0.1] } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.params.k2).toBeGreaterThanOrEqual(0.01);
    expect(res.value.params.k2).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(res.value.boundsUsed.k2).toEqual([0.01, 0.1]);
  });

  it('holds fixedParams at their configured value and fits only the rest', () => {
    const ds = makeDataset(0.3, 0.08, 0, 1);
    const res = fitMultiParameterLM(
      ds,
      config({ optimizer: { initialParams: { k2: 0.08 }, fixedParams: ['k2'] } }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.params.k2).toBe(0.08);
    expect(Math.abs(res.value.params.k1 - 0.3)).toBeLessThanOrEqual(1e-5);
    expect(res.value.metrics.p).toBe(1);
  });

  it('supports WLS with per-species error models and records provenance', () => {
    const ds = makeDataset(0.2, 0.05, 0.01, 42);
    const res = fitMultiParameterLM(
      ds,
      config({
        weights: {
          mode: 'wls',
          bySpecies: {
            A: { kind: 'relative', relSigma: 0.01 },
            B: { kind: 'relative', relSigma: 0.01 },
            C: { kind: 'relative', relSigma: 0.01 },
          },
        },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.weightMode).toBe('wls');
    expect(res.value.weightsUsed).toHaveLength(93);
    expect(res.value.weightsUsed.every((w) => w > 0 && Number.isFinite(w))).toBe(true);
    expect(Math.abs(res.value.params.k1 - 0.2) / 0.2).toBeLessThanOrEqual(0.05);
  });

  it('fits A->B through the general LM when explicitly requested', () => {
    const ab = generateSyntheticDataset(firstOrderDecay, { t0: 0, values: { A: 1, B: 0 } }, [0.1], {
      name: 'ab-lm',
      tGrid: grid,
      noiseSd: 0,
      seed: 1,
    });
    expect(ab.ok).toBe(true);
    if (!ab.ok) return;
    const viaLm = fitModel(ab.value, {
      modelId: 'first-order-decay',
      initialState: { t0: 0, values: { A: 1, B: 0 } },
      optimizer: { method: 'lm' },
    });
    expect(viaLm.ok).toBe(true);
    if (!viaLm.ok) return;
    expect(viaLm.value.optimization.method).toBe('lm');
    expect(Math.abs(viaLm.value.params.k - 0.1)).toBeLessThanOrEqual(1e-5);
  });
});

describe('fitMultiParameterLM: identifiability and validation', () => {
  it('rejects A0 = 0: k1 has no prediction sensitivity', () => {
    const ic: InitialState = { t0: 0, values: { A: 0, B: 1, C: 0 } };
    const ds = makeDataset(0.2, 0.05, 0, 1, ic);
    const res = fitMultiParameterLM(ds, config({ initialState: ic }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('rejects data whose only observations are at t0', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    ds.points.forEach((p) => {
      if (p.t > 0) p.concentrations = {};
    });
    const res = fitMultiParameterLM(ds, config());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('rejects fewer observations than free parameters', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    const single: ExperimentDataset = {
      ...ds,
      species: ['A'],
      points: [{ t: 0, concentrations: { A: 1 } }],
    };
    const res = fitMultiParameterLM(single, config());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('rejects invalid optimizer configuration', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    const cases: Partial<FitConfig>[] = [
      { optimizer: { maxIterations: 0 } },
      { optimizer: { maxEvaluations: 5 } },
      { optimizer: { multiStart: 0 } },
      { optimizer: { multiStart: 21 } },
      { optimizer: { seed: 1.5 } },
      { optimizer: { tolerance: 0 } },
      { optimizer: { method: 'trr' } },
      { optimizer: { method: 'brent' } },
      { optimizer: { fixedParams: ['nope'] } },
    ];
    for (const overrides of cases) {
      const res = fitMultiParameterLM(ds, config(overrides));
      expect(res.ok).toBe(false);
    }
  });

  it('rejects out-of-bounds or non-finite initial values', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    const badInitials: Record<string, number>[] = [{ k1: 0 }, { k1: -1 }, { k1: Number.NaN }, { k2: 1e9 }];
    for (const initialParams of badInitials) {
      const res = fitMultiParameterLM(ds, config({ optimizer: { initialParams } }));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('PARAM_OUT_OF_BOUNDS');
    }
  });

  it('rejects invalid bounds for logScale parameters', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    const res = fitMultiParameterLM(ds, config({ bounds: { k1: [0, 1] } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_BOUNDS_INVALID');
  });

  it('rejects species mismatch and observations before t0', () => {
    const ds = makeDataset(0.2, 0.05, 0, 1);
    const mismatch = fitMultiParameterLM({ ...ds, species: ['X'] }, config());
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe('DATA_SPECIES_MISMATCH');
    const early = fitMultiParameterLM(ds, config({ initialState: { t0: 10, values: { A: 1, B: 0, C: 0 } } }));
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.error.code).toBe('DATA_TIME_BEFORE_T0');
  });
});

describe('fitMultiParameterLM: starting at the optimum is convergence', () => {
  // A warm start at the optimum leaves no step that lowers the objective. It
  // used to be reported as 'stalled', i.e. not converged.
  it('re-fitting from the fitted parameters converges to the same point', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const ds = makeDataset(0.1, 0.05, 0.02, seed);
      const first = fitMultiParameterLM(ds, config({ optimizer: { multiStart: 1 } }));
      if (!first.ok) throw new Error(first.error.message);
      const again = fitMultiParameterLM(
        ds,
        config({ optimizer: { initialParams: first.value.params, multiStart: 1 } }),
      );
      if (!again.ok) throw new Error(again.error.message);
      expect(again.value.optimization.termination).toBe('converged');
      for (const id of ['k1', 'k2']) {
        const se = first.value.uncertainty.params[id].standardError ?? Number.NaN;
        expect(Math.abs(again.value.params[id] - first.value.params[id])).toBeLessThan(1e-4 * se);
      }
    }
  });

  it('a fit held by a bound is still not reported as converged', () => {
    const ds = makeDataset(0.1, 0.05, 0.02, 3);
    const res = fitMultiParameterLM(
      ds,
      config({
        bounds: { k2: [1e-6, 0.03] },
        optimizer: { initialParams: { k1: 0.1, k2: 0.03 }, multiStart: 1 },
      }),
    );
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.params.k2).toBeCloseTo(0.03, 6);
    expect(res.value.converged).toBe(false);
  });
});
