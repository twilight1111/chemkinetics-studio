import { describe, expect, it } from 'vitest';
import {
  fitModel,
  generateSyntheticDataset,
  firstOrderDecay,
  tQuantile975,
  type FitResult,
  type InitialState,
} from '@/engine';
import { computePredictionBand } from './predictionBand';

const IC_AB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const K_TRUE = 0.1;
const T_GRID = Array.from({ length: 11 }, (_, i) => i);

function dataset(noiseSd: number, seed = 3) {
  const res = generateSyntheticDataset(firstOrderDecay, IC_AB, [K_TRUE], {
    name: 'band-test',
    tGrid: T_GRID,
    noiseSd,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function olsFit(seed = 3): FitResult {
  const res = fitModel(dataset(0.01, seed), {
    modelId: 'first-order-decay',
    initialState: IC_AB,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function wlsFit(): FitResult {
  const res = fitModel(dataset(0.0, 9), {
    modelId: 'first-order-decay',
    initialState: IC_AB,
    weights: {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.02 },
        B: { kind: 'absolute', sigma: 0.02 },
      },
    },
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function clone(fit: FitResult): FitResult {
  return {
    ...fit,
    params: { ...fit.params },
    initialState: { t0: fit.initialState.t0, values: { ...fit.initialState.values } },
    uncertainty: {
      ...fit.uncertainty,
      params: Object.fromEntries(
        Object.entries(fit.uncertainty.params).map(([k, v]) => [k, { ...v }]),
      ),
      correlation: Object.fromEntries(
        Object.entries(fit.uncertainty.correlation).map(([k, v]) => [k, { ...v }]),
      ),
    },
    quality: { ...fit.quality, reasons: [...fit.quality.reasons] },
    residuals: fit.residuals.map((r) => ({ ...r })),
    fittedCurve: { t: [...fit.fittedCurve.t], y: fit.fittedCurve.y.map((row) => [...row]) },
    weightsUsed: [...fit.weightsUsed],
  };
}

describe('computePredictionBand — OLS Delta-method band', () => {
  it('produces a symmetric pointwise band using s² and the shared t quantile', () => {
    const fit = olsFit();
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(true);
    if (!band.ok) return;

    expect(band.confidence).toBe(0.95);
    expect(band.noiseSource).toBe('ols-residual');
    expect(band.degreesOfFreedom).toBe(fit.observations.used - fit.uncertainty.nFree);
    expect(band.criticalValue).toBe(tQuantile975(band.degreesOfFreedom));
    expect(band.noiseVariance).toBe(fit.uncertainty.residualVariance as number);
    expect(band.points.length).toBeGreaterThan(2);

    for (const p of band.points) {
      expect(p.lower).toBeLessThanOrEqual(p.mean);
      expect(p.upper).toBeGreaterThanOrEqual(p.mean);
      expect(p.mean - p.lower).toBeCloseTo(p.upper - p.mean, 12);
      expect(Number.isFinite(p.lower)).toBe(true);
      expect(Number.isFinite(p.upper)).toBe(true);
    }
  });

  it('matches an independent closed-form V_pred = g²·SE² + s² for first-order decay', () => {
    const fit = olsFit();
    const band = computePredictionBand(fit, 'A');
    if (!band.ok) throw new Error(band.message);

    const k = fit.params.k;
    const a0 = fit.initialState.values.A as number;
    const se = fit.uncertainty.params.k.standardError as number;
    const s2 = fit.uncertainty.residualVariance as number;
    const tCrit = tQuantile975(band.degreesOfFreedom);
    expect(Number.isFinite(se)).toBe(true);

    // pick a strictly interior point so the sensitivity is non-zero
    const p = band.points[Math.floor(band.points.length / 2)];
    const el = p.t - fit.initialState.t0;
    expect(el).toBeGreaterThan(0);
    // analytic jacobian dA/dk = -t·A(t); verify against the model's own contract
    const g = -el * a0 * Math.exp(-k * el);
    const expectedHalf = tCrit * Math.sqrt(g * g * se * se + s2);
    expect(Math.abs(p.mean - p.lower)).toBeCloseTo(expectedHalf, 10);
  });

  it('does not extrapolate: every point lies inside the observed time range', () => {
    const fit = olsFit();
    const times = fit.residuals.map((r) => r.t);
    const tMin = Math.min(...times);
    const tMax = Math.max(...times);
    const band = computePredictionBand(fit, 'A');
    if (!band.ok) throw new Error(band.message);
    for (const p of band.points) {
      expect(p.t).toBeGreaterThanOrEqual(tMin);
      expect(p.t).toBeLessThanOrEqual(tMax);
    }
  });

  it('is deterministic for the same fit', () => {
    const fit = olsFit();
    const a = computePredictionBand(fit, 'B');
    const b = computePredictionBand(fit, 'B');
    expect(a).toEqual(b);
  });

  it('discloses the shared Student-t quantile and the s² source', () => {
    const fit = olsFit();
    const band = computePredictionBand(fit, 'A');
    if (!band.ok) throw new Error(band.message);
    expect(band.criticalValue).toBe(tQuantile975(band.degreesOfFreedom));
    expect(band.assumptions).toContain('Student-t');
    expect(band.assumptions).toContain('SSE/(n−p)');
  });
});

describe('computePredictionBand — WLS uses declared σ, not residual variance', () => {
  it('uses σ_s² recovered from the fit weights', () => {
    const fit = wlsFit();
    expect(fit.weightMode).toBe('wls');
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(true);
    if (!band.ok) return;
    expect(band.noiseSource).toBe('wls-declared');
    expect(band.noiseVariance).toBeCloseTo(0.02 * 0.02, 12);
  });

  it('refuses when a species has non-uniform declared weights (no single σ)', () => {
    const fit = clone(wlsFit());
    fit.weightsUsed[0] = fit.weightsUsed[0] * 4; // inconsistent with the species σ
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('no-noise-scale');
  });

  it('discloses that it uses Student-t (not z) and is not strict known-σ exact inference', () => {
    const fit = wlsFit();
    const band = computePredictionBand(fit, 'A');
    if (!band.ok) throw new Error(band.message);
    // Implementation really uses the shared Student-t quantile, not z=1.96.
    expect(band.criticalValue).toBe(tQuantile975(band.degreesOfFreedom));
    // The disclosure must state the same thing, so UI text cannot drift from code.
    expect(band.assumptions).toContain('用户声明');
    expect(band.assumptions).toContain('Student-t');
    expect(band.assumptions).toContain('z₁₋α/₂=1.96');
    expect(band.assumptions).toContain('已知-σ');
    expect(band.assumptions).toContain('不得被表述为严格已知-σ');
  });
});

describe('computePredictionBand — explicit refusals (never fabricates)', () => {
  it('refuses a species outside the model', () => {
    const band = computePredictionBand(olsFit(), 'Z');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('species-not-in-model');
  });

  it('refuses an unknown model id', () => {
    const fit = clone(olsFit());
    fit.modelId = 'does-not-exist';
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('unknown-model');
  });

  it('refuses a non-converged fit', () => {
    const fit = clone(olsFit());
    fit.converged = false;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('not-converged');
  });

  it('refuses an invalid-quality fit', () => {
    const fit = clone(olsFit());
    fit.quality = { status: 'invalid', trustworthy: false, reasons: ['forced'] };
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('invalid-quality');
  });

  it('refuses when parameters are unidentifiable', () => {
    const fit = clone(olsFit());
    fit.uncertainty.identifiable = false;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('unidentifiable');
  });

  it('refuses when a parameter standard error is unavailable', () => {
    const fit = clone(olsFit());
    fit.uncertainty.params.k.standardError = null;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('no-covariance');
  });

  it('refuses when the OLS residual variance is unavailable', () => {
    const fit = clone(olsFit());
    fit.uncertainty.residualVariance = null;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('no-noise-scale');
  });

  it('refuses an incomplete non-finite correlation matrix', () => {
    const fit = clone(olsFit());
    fit.uncertainty.correlation.k.k = Number.NaN;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('no-covariance');
  });

  it('refuses a non-finite parameter standard error', () => {
    const fit = clone(olsFit());
    fit.uncertainty.params.k.standardError = Number.NaN;
    const band = computePredictionBand(fit, 'A');
    expect(band.ok).toBe(false);
    if (!band.ok) expect(band.reason).toBe('no-covariance');
  });
});
