import { describe, expect, it } from 'vitest';
import {
  buildObservationWeights,
  DEFAULT_RELATIVE_FLOOR,
  resolveWeights,
} from './weights';
import { fitFirstOrderDecay } from './firstOrderFit';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, WeightConfig } from '../types/fitting';

const SPECIES = ['A', 'B'];
const IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const grid = Array.from({ length: 31 }, (_, i) => i * 2);

function makeDataset(
  k: number,
  noiseSd: number,
  seed: number,
  relativeNoise = true,
): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, IC, [k], {
    name: 'wls-test',
    tGrid: grid,
    noiseSd,
    relativeNoise,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function config(weights?: WeightConfig): FitConfig {
  return { modelId: 'first-order-decay', initialState: IC, weights };
}

describe('resolveWeights', () => {
  it('defaults to OLS with unit weights when config is absent', () => {
    const res = resolveWeights(undefined, SPECIES);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mode).toBe('ols');
    const w = buildObservationWeights(res.value, [
      { t: 0, species: 'A', observed: 1 },
      { t: 2, species: 'B', observed: 0.2 },
    ]);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.value).toEqual([
      { sigma: 1, weight: 1 },
      { sigma: 1, weight: 1 },
    ]);
  });

  it('rejects an unknown mode', () => {
    const res = resolveWeights({ mode: 'gls' as 'ols' }, SPECIES);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
  });

  it('rejects non-positive or non-finite absolute sigma', () => {
    for (const sigma of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = resolveWeights(
        { mode: 'wls', bySpecies: { A: { kind: 'absolute', sigma } } },
        SPECIES,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
    }
  });

  it('rejects non-positive or non-finite relative relSigma', () => {
    for (const relSigma of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = resolveWeights(
        { mode: 'wls', bySpecies: { B: { kind: 'relative', relSigma } } },
        SPECIES,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
    }
  });

  it('rejects unknown species in bySpecies and byObservation', () => {
    const r1 = resolveWeights(
      { mode: 'wls', bySpecies: { X: { kind: 'absolute', sigma: 0.01 } } },
      SPECIES,
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error.code).toBe('FIT_WEIGHTS_INVALID');
    const r2 = resolveWeights(
      { mode: 'wls', byObservation: [{ t: 0, species: 'X', weight: 1 }] },
      SPECIES,
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.code).toBe('FIT_WEIGHTS_INVALID');
  });

  it('rejects duplicate, non-finite or non-positive observation weights', () => {
    const dup = resolveWeights(
      {
        mode: 'wls',
        byObservation: [
          { t: 0, species: 'A', weight: 1 },
          { t: 0, species: 'A', weight: 2 },
        ],
      },
      SPECIES,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('FIT_WEIGHTS_INVALID');
    for (const weight of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = resolveWeights(
        { mode: 'wls', byObservation: [{ t: 0, species: 'A', weight }] },
        SPECIES,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
    }
  });

  it('rejects an invalid relativeFloor', () => {
    for (const relativeFloor of [0, -1, Number.NaN]) {
      const res = resolveWeights({ mode: 'ols', relativeFloor }, SPECIES);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
    }
  });

  it('rejects an unknown error model kind at runtime', () => {
    const res = resolveWeights(
      {
        mode: 'wls',
        bySpecies: { A: { kind: 'poisson' } as unknown as { kind: 'absolute'; sigma: number } },
      },
      SPECIES,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
  });
});

describe('buildObservationWeights', () => {
  const obs = [
    { t: 0, species: 'A', observed: 1 },
    { t: 2, species: 'A', observed: 0.5 },
    { t: 0, species: 'B', observed: 0 },
  ];

  it('absolute error model gives constant sigma and w = 1/sigma^2', () => {
    const resolved = resolveWeights(
      { mode: 'wls', bySpecies: { A: { kind: 'absolute', sigma: 0.02 }, B: { kind: 'absolute', sigma: 0.01 } } },
      SPECIES,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const w = buildObservationWeights(resolved.value, obs);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.value[0].sigma).toBe(0.02);
    expect(w.value[0].weight).toBeCloseTo(1 / 0.02 ** 2, 10);
    expect(w.value[2].weight).toBeCloseTo(1 / 0.01 ** 2, 10);
  });

  it('relative error model scales sigma with |observed| and floors at zero', () => {
    const resolved = resolveWeights(
      { mode: 'wls', bySpecies: { A: { kind: 'relative', relSigma: 0.05 }, B: { kind: 'relative', relSigma: 0.05 } } },
      SPECIES,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const w = buildObservationWeights(resolved.value, obs);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.value[0].sigma).toBeCloseTo(0.05, 12);
    expect(w.value[1].sigma).toBeCloseTo(0.025, 12);
    expect(w.value[2].sigma).toBe(DEFAULT_RELATIVE_FLOOR);
    expect(w.value[2].weight).toBe(1 / DEFAULT_RELATIVE_FLOOR ** 2);
  });

  it('explicit observation weights override the species error model', () => {
    const resolved = resolveWeights(
      {
        mode: 'wls',
        bySpecies: { A: { kind: 'absolute', sigma: 0.02 }, B: { kind: 'absolute', sigma: 0.01 } },
        byObservation: [{ t: 2, species: 'A', weight: 100 }],
      },
      SPECIES,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const w = buildObservationWeights(resolved.value, obs);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.value[1].weight).toBe(100);
    expect(w.value[1].sigma).toBeCloseTo(0.1, 12);
    expect(w.value[0].weight).toBeCloseTo(2500, 8);
  });

  it('errors when a WLS observation has neither error model nor explicit weight', () => {
    const resolved = resolveWeights(
      { mode: 'wls', bySpecies: { A: { kind: 'absolute', sigma: 0.02 } } },
      SPECIES,
    );
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const w = buildObservationWeights(resolved.value, obs);
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error.code).toBe('FIT_WEIGHTS_INVALID');
  });
});

describe('fitFirstOrderDecay with weights', () => {
  it('records OLS provenance by default (unit weights, mode, objective)', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.weightMode).toBe('ols');
    expect(res.value.weightsUsed).toHaveLength(res.value.residuals.length);
    for (const w of res.value.weightsUsed) expect(w).toBe(1);
    expect(res.value.objectiveValue).toBeCloseTo(res.value.metrics.sse, 12);
  });

  it('recovers k under WLS with absolute per-species sigma and records weights', () => {
    const ds = makeDataset(0.1, 0, 1);
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: { A: { kind: 'absolute', sigma: 0.01 }, B: { kind: 'absolute', sigma: 0.02 } },
    };
    const res = fitFirstOrderDecay(ds, config(weights));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    expect(res.value.weightMode).toBe('wls');
    expect(res.value.weightsUsed).toHaveLength(62);
    for (let i = 0; i < res.value.residuals.length; i++) {
      const sp = res.value.residuals[i].species;
      const expected = sp === 'A' ? 1 / 0.01 ** 2 : 1 / 0.02 ** 2;
      expect(res.value.weightsUsed[i]).toBeCloseTo(expected, 6);
    }
    // Objective identity: SSE_w = sum w_i * residual_i^2 at the fitted k.
    let recomputed = 0;
    for (let i = 0; i < res.value.residuals.length; i++) {
      recomputed += res.value.weightsUsed[i] * res.value.residuals[i].residual ** 2;
    }
    expect(res.value.objectiveValue).toBeCloseTo(recomputed, 10);

    // With real residuals the weighted objective differs from the physical SSE.
    const noisy = fitFirstOrderDecay(makeDataset(0.1, 0.01, 42), config(weights));
    expect(noisy.ok).toBe(true);
    if (!noisy.ok) return;
    expect(noisy.value.objectiveValue).toBeGreaterThan(1);
    expect(noisy.value.metrics.sse).toBeLessThan(0.01);
    expect(noisy.value.objectiveValue).not.toBeCloseTo(noisy.value.metrics.sse, 6);
  });

  it('propagates invalid weight configuration as FIT_WEIGHTS_INVALID', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config({ mode: 'wls', bySpecies: { A: { kind: 'absolute', sigma: -1 } } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
  });

  it('propagates missing species coverage as FIT_WEIGHTS_INVALID', () => {
    const ds = makeDataset(0.1, 0, 1);
    const res = fitFirstOrderDecay(ds, config({ mode: 'wls', bySpecies: { A: { kind: 'absolute', sigma: 0.01 } } }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_WEIGHTS_INVALID');
  });

  it('WLS with the correct relative error model recovers k at least as well as OLS on average', () => {
    // Relative 5% noise: OLS over-weights the large-concentration observations
    // (early A, late B) whose absolute noise is largest. WLS with the declared
    // relative sigma corrects this. Compare mean recovery error over 20 seeds.
    const kTrue = 0.1;
    const relSigma = 0.05;
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'relative', relSigma },
        B: { kind: 'relative', relSigma },
      },
    };
    let olsErr = 0;
    let wlsErr = 0;
    const nSeeds = 20;
    for (let seed = 1; seed <= nSeeds; seed++) {
      const ds = makeDataset(kTrue, relSigma, seed, true);
      const ols = fitFirstOrderDecay(ds, config());
      const wls = fitFirstOrderDecay(ds, config(weights));
      expect(ols.ok && wls.ok).toBe(true);
      if (!ols.ok || !wls.ok) return;
      olsErr += Math.abs(ols.value.params.k - kTrue) / kTrue;
      wlsErr += Math.abs(wls.value.params.k - kTrue) / kTrue;
    }
    expect(wlsErr / nSeeds).toBeLessThan(olsErr / nSeeds);
  });
});