import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { validateDataset } from '../data/validate';
import { gaussian, mulberry32 } from '../random/mulberry32';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitResult, WeightConfig } from '../types/fitting';
import {
  estimateNoiseScale,
  replicateSeed,
  simulateReplicateDataset,
  type NoiseModel,
} from './resample';

const K1 = 0.08;
const K2 = 0.025;
const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const tGrid = Array.from({ length: 21 }, (_, i) => i * 3); // 0..60 s

function data(noiseSd: number, seed: number): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [K1, K2], {
    name: 'resample-test',
    tGrid,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(ds: ExperimentDataset, weights?: WeightConfig): FitResult {
  const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic, weights });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe('replicateSeed: deterministic, index/master dependent, chunk-invariant', () => {
  it('is a pure function of (masterSeed, index)', () => {
    expect(replicateSeed(123, 5)).toBe(replicateSeed(123, 5));
  });
  it('varies with the replicate index and the master seed', () => {
    expect(replicateSeed(123, 5)).not.toBe(replicateSeed(123, 6));
    expect(replicateSeed(123, 5)).not.toBe(replicateSeed(124, 5));
  });
  it('produces unsigned 32-bit integers', () => {
    for (let i = 0; i < 50; i++) {
      const s = replicateSeed(2026, i);
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(0xffffffff);
    }
  });
  it('is invariant to chunking: a block of seeds equals the individually computed seeds', () => {
    const block = Array.from({ length: 12 }, (_, i) => replicateSeed(77, i + 40));
    const individual = [40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51].map((i) =>
      replicateSeed(77, i),
    );
    expect(block).toEqual(individual);
  });
});

describe('estimateNoiseScale', () => {
  it('OLS: homoscedastic s = sqrt(SSE/(n-p)) from the fitted residuals', () => {
    const f = fit(data(0.01, 1));
    const noise = estimateNoiseScale(f);
    expect(noise).not.toBeNull();
    if (!noise) return;
    expect(noise.mode).toBe('ols');
    const n = f.residuals.length;
    const p = f.uncertainty.nFree;
    let sse = 0;
    for (const r of f.residuals) sse += r.residual * r.residual;
    const expected = Math.sqrt(sse / (n - p));
    expect(noise.olsSigma).toBeCloseTo(expected, 12);
    expect(noise.sigma).toHaveLength(n);
    for (const s of noise.sigma) expect(s).toBeCloseTo(expected, 12);
  });

  it('WLS: recovers the user-declared sigma_i = 1/sqrt(w_i), never from residuals', () => {
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.01 },
        B: { kind: 'absolute', sigma: 0.02 },
        C: { kind: 'absolute', sigma: 0.03 },
      },
    };
    const f = fit(data(0.01, 1), weights);
    const noise = estimateNoiseScale(f);
    expect(noise).not.toBeNull();
    if (!noise) return;
    expect(noise.mode).toBe('wls');
    expect(noise.olsSigma).toBeNull();
    expect(noise.sigma).toHaveLength(f.weightsUsed.length);
    noise.sigma.forEach((s, i) => expect(s).toBeCloseTo(1 / Math.sqrt(f.weightsUsed[i]), 12));
    // The declared sigmas are recovered exactly (absolute error model).
    const sigmas = new Set(noise.sigma.map((s) => Number(s.toFixed(6))));
    expect(sigmas.has(0.01)).toBe(true);
    expect(sigmas.has(0.02)).toBe(true);
    expect(sigmas.has(0.03)).toBe(true);
  });

  it('OLS: returns null when n - p <= 0 (noise scale not estimable)', () => {
    // Exactly two observations (A, B at one time) for two free parameters.
    const analytical = consecutiveFirstOrder.analytical;
    if (!analytical) throw new Error('consecutiveFirstOrder must declare an analytical solution');
    const y = analytical(30, [1, 0, 0], [K1, K2]);
    const ds: ExperimentDataset = {
      id: 'two-obs',
      name: 'two-obs',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B'],
      points: [{ t: 30, concentrations: { A: y[0], B: y[1] } }],
      units: { time: 's', concentration: 'mol/L' },
    };
    const f = fit(ds);
    expect(f.uncertainty.nFree).toBe(2);
    expect(f.residuals.length).toBe(2);
    expect(estimateNoiseScale(f)).toBeNull();
  });

  it('OLS: exactly-zero residuals give sigma = 0 (pure estimator; the entry gates it)', () => {
    const f = fit(data(0.01, 1));
    const zero: FitResult = {
      ...f,
      residuals: f.residuals.map((r) => ({ ...r, observed: r.predicted, residual: 0 })),
    };
    const noise = estimateNoiseScale(zero);
    expect(noise).not.toBeNull();
    if (!noise) return;
    expect(noise.olsSigma).toBe(0);
    expect(noise.sigma.every((s) => s === 0)).toBe(true);
  });

  it('WLS: a zero weight yields sigma = Infinity (non-finite; the entry gates it)', () => {
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.02 },
        B: { kind: 'absolute', sigma: 0.02 },
        C: { kind: 'absolute', sigma: 0.02 },
      },
    };
    const f = fit(data(0.01, 1), weights);
    const bad: FitResult = {
      ...f,
      weightsUsed: f.weightsUsed.map((w, i) => (i === 0 ? 0 : w)),
    };
    const noise = estimateNoiseScale(bad);
    expect(noise).not.toBeNull();
    if (!noise) return;
    expect(noise.sigma[0]).toBe(Number.POSITIVE_INFINITY);
  });

  it('OLS: NaN residuals propagate to a non-finite sigma (the entry gates it)', () => {
    const f = fit(data(0.01, 1));
    const bad: FitResult = {
      ...f,
      residuals: f.residuals.map((r, i) => (i === 0 ? { ...r, residual: Number.NaN } : r)),
    };
    const noise = estimateNoiseScale(bad);
    expect(noise).not.toBeNull();
    if (!noise) return;
    expect(Number.isNaN(noise.olsSigma)).toBe(true);
  });
});

describe('simulateReplicateDataset', () => {
  it('reproduces predicted + sigma * gaussian(seed) exactly, in residuals order', () => {
    const ds = data(0.01, 1);
    const f = fit(ds);
    const noise = estimateNoiseScale(f);
    if (!noise) throw new Error('noise scale unavailable');
    const seed = replicateSeed(999, 3);
    const sim = simulateReplicateDataset(ds, f, noise, seed);

    const rng = mulberry32(seed);
    const expected = new Map<string, number>();
    f.residuals.forEach((r, i) => {
      expected.set(`${r.t}|${r.species}`, r.predicted + noise.sigma[i] * gaussian(rng));
    });

    expect(sim.points).toHaveLength(ds.points.length);
    sim.points.forEach((pt, i) => {
      expect(pt.t).toBe(ds.points[i].t);
      expect(Object.keys(pt.concentrations).sort()).toEqual(
        Object.keys(ds.points[i].concentrations).sort(),
      );
      for (const sp of Object.keys(pt.concentrations)) {
        expect(pt.concentrations[sp]).toBe(expected.get(`${pt.t}|${sp}`));
      }
    });
    expect(sim.units).toEqual(ds.units);
    expect(sim.synthetic).toBe(true);
  });

  it('is deterministic for a fixed seed and varies across seeds', () => {
    const ds = data(0.02, 5);
    const f = fit(ds);
    const noise = estimateNoiseScale(f);
    if (!noise) throw new Error('noise scale unavailable');
    const a = simulateReplicateDataset(ds, f, noise, replicateSeed(42, 0));
    const b = simulateReplicateDataset(ds, f, noise, replicateSeed(42, 0));
    const c = simulateReplicateDataset(ds, f, noise, replicateSeed(42, 1));
    expect(a.points).toEqual(b.points);
    expect(a.points).not.toEqual(c.points);
  });

  it('preserves the observation missing mask (absent species stay absent)', () => {
    const full = data(0.01, 2);
    const masked: ExperimentDataset = {
      ...full,
      species: ['A', 'B', 'C'],
      points: full.points.map((p, i) =>
        i % 2 === 0
          ? { t: p.t, concentrations: { A: p.concentrations.A, B: p.concentrations.B } }
          : p,
      ),
    };
    const f = fit(masked);
    expect(f.observations.excludedMissing).toBeGreaterThan(0);
    const noise = estimateNoiseScale(f);
    if (!noise) throw new Error('noise scale unavailable');
    const sim = simulateReplicateDataset(masked, f, noise, replicateSeed(7, 0));
    sim.points.forEach((pt, i) => {
      expect(Object.keys(pt.concentrations).sort()).toEqual(
        Object.keys(masked.points[i].concentrations).sort(),
      );
    });
  });

  it('does NOT clamp negative simulated concentrations (keeps the Gaussian noise intact)', () => {
    const ds = data(0.05, 3);
    const f = fit(ds);
    const noise = estimateNoiseScale(f);
    if (!noise) throw new Error('noise scale unavailable');
    let sawNegative = false;
    for (let b = 0; b < 12 && !sawNegative; b++) {
      const sim = simulateReplicateDataset(ds, f, noise, replicateSeed(2026, b));
      for (const pt of sim.points) {
        for (const sp of Object.keys(pt.concentrations)) {
          const v = pt.concentrations[sp];
          if (v !== undefined && v < 0) sawNegative = true;
        }
      }
    }
    expect(sawNegative).toBe(true);
  });
});

describe('simulated negative concentrations: internal bootstrap vs import boundary', () => {
  it('negatives are accepted by the refit path, rejected by import validation, and provenance-marked', () => {
    const ds = data(0.01, 7);
    const f = fit(ds);
    // Large sigma relative to the near-zero early B/C means guarantees negative
    // Gaussian draws; this is the statistically correct uncensored behavior.
    const noise: NoiseModel = { mode: 'ols', sigma: f.residuals.map(() => 0.5), olsSigma: 0.5 };
    let sim: ExperimentDataset | null = null;
    for (let b = 0; b < 20 && sim === null; b++) {
      const candidate = simulateReplicateDataset(ds, f, noise, replicateSeed(555, b));
      const hasNegative = candidate.points.some((p) =>
        Object.values(p.concentrations).some((v) => v !== undefined && v < 0),
      );
      if (hasNegative) sim = candidate;
    }
    expect(sim).not.toBeNull();
    if (!sim) return;

    // Provenance: always flagged synthetic with bootstrap metadata.
    expect(sim.synthetic).toBe(true);
    expect(sim.meta?.bootstrapMethod).toBe('parametric');
    expect(typeof sim.meta?.bootstrapSeed).toBe('number');

    // The user-facing import validation REJECTS negative concentrations...
    const imported = validateDataset(sim);
    expect(imported.ok).toBe(false);
    if (!imported.ok) expect(imported.error.code).toBe('DATA_NEGATIVE_CONCENTRATION');

    // ...while the internal refit path (fitModel) accepts them: it applies only
    // model/species/t0 compatibility checks, never the CSV-import validation.
    const refit = fitModel(sim, {
      modelId: 'consecutive-first-order',
      initialState: ic,
      optimizer: { method: 'lm', initialParams: f.params, multiStart: 1, seed: 1 },
    });
    expect(refit.ok).toBe(true);
  });
});