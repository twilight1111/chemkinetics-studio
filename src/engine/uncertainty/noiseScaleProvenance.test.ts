/**
 * Near-zero-noise reliability regression (final P3 sign-off fix).
 *
 * Defect: on pure/near-pure data the OLS residual scale s = sqrt(SSE/(n-p)) is
 * tiny but NONZERO (floating-point roundoff + solver/optimizer tolerance), so
 * the degenerate gate (s === 0) did not fire and 100%-successful bootstraps
 * were advertised 'reliable' with SEs like 6e-14 — numerical artifacts, not
 * measurement uncertainty.
 *
 * Fix under test: assessNoiseScale classifies the OLS scale RELATIVE to the
 * concentration scale (never an absolute concentration threshold):
 *   rel <= 1e-8 (NUMERICAL_DOMINATED_REL, the DOPRI5 default rtol / Brent
 *   sqrt(eps) order)  -> 'residual-numerical'  -> unreliable, explicit warning;
 *   1e-8 < rel <= 1e-6 (AMBIGUOUS_NOISE_REL) -> 'residual-ambiguous' -> caution,
 *   results kept with provenance/limitation disclosure;
 *   rel > 1e-6 -> 'residual-measurement' -> unchanged behavior.
 * WLS sigma is user-declared ('declared') and is not assessed.
 *
 * The refit double isolates the provenance effect at 100% success (the exact
 * acceptance scenario); real-engine runs prove the end-to-end behavior.
 */
import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { ok } from '../types/errors';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitResult, WeightConfig } from '../types/fitting';
import type { BootstrapResult } from '../types/uncertainty';
import { bootstrapUncertainty, runBootstrap, type RefitFn } from './bootstrap';
import {
  AMBIGUOUS_NOISE_REL,
  NUMERICAL_DOMINATED_REL,
  assessNoiseScale,
  estimateNoiseScale,
} from './resample';

const K1 = 0.08;
const K2 = 0.025;
const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const icAB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const icDilute: InitialState = { t0: 0, values: { A: 1e-9, B: 0, C: 0 } };
const icDiluteAB: InitialState = { t0: 0, values: { A: 1e-9, B: 0 } };
const tGrid = Array.from({ length: 21 }, (_, i) => i * 3); // 0..60 s
const tGrid100 = Array.from({ length: 51 }, (_, i) => i * 2); // 0..100 s

function make(
  model: typeof consecutiveFirstOrder | typeof firstOrderDecay,
  initial: InitialState,
  k: number[],
  noiseSd: number,
  seed: number,
  relativeNoise: boolean,
  grid: number[] = tGrid,
): ExperimentDataset {
  const res = generateSyntheticDataset(model, initial, k, {
    name: 'noise-provenance',
    tGrid: grid,
    noiseSd,
    relativeNoise,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fitOf(ds: ExperimentDataset, modelId: string, initial: InitialState, weights?: WeightConfig): FitResult {
  const res = fitModel(ds, { modelId, initialState: initial, weights });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const pureAB = make(firstOrderDecay, icAB, [0.1], 0, 7, true, tGrid100);
const pureABfit = fitOf(pureAB, 'first-order-decay', icAB);
const pureABC = make(consecutiveFirstOrder, ic, [K1, K2], 0, 420, false);
const pureABCfit = fitOf(pureABC, 'consecutive-first-order', ic);
const normal = make(consecutiveFirstOrder, ic, [K1, K2], 0.01, 11, false);
const normalFit = fitOf(normal, 'consecutive-first-order', ic);
const dilute = make(consecutiveFirstOrder, icDilute, [K1, K2], 1e-11, 430, false);
const diluteFit = fitOf(dilute, 'consecutive-first-order', icDilute);
const ambiguous = make(consecutiveFirstOrder, ic, [K1, K2], 1e-7, 55, true);
const ambiguousFit = fitOf(ambiguous, 'consecutive-first-order', ic);

function wlsWeights(ds: ExperimentDataset, sigma: number): WeightConfig {
  const byObservation: { t: number; species: string; weight: number }[] = [];
  for (const pt of ds.points) {
    for (const sp of ds.species) {
      if (pt.concentrations[sp] !== undefined) {
        byObservation.push({ t: pt.t, species: sp, weight: 1 / (sigma * sigma) });
      }
    }
  }
  return { mode: 'wls', byObservation };
}

function assessment(f: FitResult) {
  const noise = estimateNoiseScale(f);
  if (!noise) throw new Error('noise scale not estimable');
  return assessNoiseScale(f, noise);
}

/** All-success refit double: isolates provenance from sampling failures. */
function successDouble(base: FitResult): RefitFn {
  return () => ok(base);
}

function runDouble(ds: ExperimentDataset, f: FitResult, n = 50): BootstrapResult {
  const res = runBootstrap(
    { dataset: ds, fit: f, config: { method: 'parametric', nResamples: n, seed: 2026 } },
    successDouble(f),
  );
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function runReal(ds: ExperimentDataset, f: FitResult, n: number, seed = 2026): BootstrapResult {
  const res = bootstrapUncertainty({
    dataset: ds,
    fit: f,
    config: { method: 'parametric', nResamples: n, seed },
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe('assessNoiseScale: relative provenance classification', () => {
  it('pure A->B data (Brent tolerance residue) is numerical-dominated', () => {
    const a = assessment(pureABfit);
    expect(a.provenance).toBe('residual-numerical');
    expect(a.relativeNoise).not.toBeNull();
    expect(a.relativeNoise!).toBeLessThanOrEqual(NUMERICAL_DOMINATED_REL);
    expect(a.concentrationScale).toBeCloseTo(1, 5);
  });

  it('pure A->B->C data (roundoff-level residuals) is numerical-dominated', () => {
    const a = assessment(pureABCfit);
    expect(a.provenance).toBe('residual-numerical');
    expect(a.relativeNoise!).toBeLessThanOrEqual(NUMERICAL_DOMINATED_REL);
  });

  it('normal measurement noise stays residual-measurement', () => {
    const a = assessment(normalFit);
    expect(a.provenance).toBe('residual-measurement');
    expect(a.relativeNoise!).toBeGreaterThan(AMBIGUOUS_NOISE_REL);
  });

  it('dilute 1e-9 mol/L data with real 1e-11 noise is NOT flagged (relative criterion)', () => {
    const a = assessment(diluteFit);
    expect(a.provenance).toBe('residual-measurement');
    expect(a.concentrationScale).toBeLessThan(1e-8); // genuinely dilute scale
    expect(a.relativeNoise!).toBeGreaterThan(AMBIGUOUS_NOISE_REL);
    expect(a.relativeNoise!).toBeLessThan(0.1); // ~1% relative noise
  });

  it('near-numerical 1e-7 relative noise falls in the ambiguous band', () => {
    const a = assessment(ambiguousFit);
    expect(a.provenance).toBe('residual-ambiguous');
    expect(a.relativeNoise!).toBeGreaterThan(NUMERICAL_DOMINATED_REL);
    expect(a.relativeNoise!).toBeLessThanOrEqual(AMBIGUOUS_NOISE_REL);
  });

  it('scale invariance: pure data at 1e-9 mol/L is still numerical-dominated', () => {
    const ds = make(firstOrderDecay, icDiluteAB, [0.1], 0, 7, true, tGrid100);
    const f = fitOf(ds, 'first-order-decay', icDiluteAB);
    const a = assessment(f);
    expect(a.concentrationScale).toBeLessThan(1e-8);
    expect(a.provenance).toBe('residual-numerical');
  });

  it('WLS sigma is user-declared and not assessed', () => {
    const f = fitOf(normal, 'consecutive-first-order', ic, wlsWeights(normal, 0.01));
    const a = assessment(f);
    expect(a.provenance).toBe('declared');
    expect(a.relativeNoise).toBeNull();
  });
});

describe('runBootstrap: provenance drives reliability at 100% success (refit double)', () => {
  it('DEFECT CASE: all replicates succeed on pure data, yet intervals are NOT reliable', () => {
    const b = runDouble(pureAB, pureABfit);
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBe(50);
    expect(b.successRate).toBe(1);
    expect(b.reliability.samplingAdequate).toBe(true);
    expect(b.reliability.boundHitRisk).toBe(false);
    expect(b.reliability.noiseScaleProvenance).toBe('residual-numerical');
    expect(b.intervalsReliable).toBe(false);
    expect(b.reliability.status).toBe('unreliable');
    expect(b.reliability.reasons).toContain('noise-scale-numerical');
    expect(b.warnings.some((w) => w.includes('数值误差') && w.includes('unreliable'))).toBe(true);
  });

  it('ambiguous noise keeps results but downgrades to caution with disclosure', () => {
    const b = runDouble(ambiguous, ambiguousFit);
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBe(50);
    expect(b.reliability.noiseScaleProvenance).toBe('residual-ambiguous');
    expect(b.intervalsReliable).toBe(true); // results kept, not suppressed
    expect(b.reliability.status).toBe('caution');
    expect(b.reliability.reasons).toEqual(['noise-scale-ambiguous']);
    const w = b.warnings.find((x) => x.includes('无法可靠区分'));
    expect(w).toBeDefined();
    expect(w!).toContain('残差估计'); // noise-scale source disclosed
    expect(w!).toContain('caution');
    for (const p of b.parameters) expect(p.ci).not.toBeNull();
  });

  it('normal noise: reliable with empty reasons (unchanged behavior)', () => {
    const b = runDouble(normal, normalFit);
    expect(b.reliability.status).toBe('reliable');
    expect(b.reliability.reasons).toEqual([]);
    expect(b.reliability.noiseScaleProvenance).toBe('residual-measurement');
    expect(b.intervalsReliable).toBe(true);
  });

  it('dilute data with real noise: reliable (no absolute-threshold false positive)', () => {
    const b = runDouble(dilute, diluteFit);
    expect(b.reliability.status).toBe('reliable');
    expect(b.reliability.noiseScaleProvenance).toBe('residual-measurement');
    expect(b.intervalsReliable).toBe(true);
  });

  it('WLS declared sigma: behavior unchanged, provenance declared', () => {
    const f = fitOf(normal, 'consecutive-first-order', ic, wlsWeights(normal, 0.01));
    const b = runDouble(normal, f);
    expect(b.reliability.status).toBe('reliable');
    expect(b.reliability.noiseScaleProvenance).toBe('declared');
  });

  it('not-executed results carry not-assessed provenance', () => {
    const bad: FitResult = { ...normalFit, converged: false };
    const res = runBootstrap(
      { dataset: normal, fit: bad, config: { method: 'parametric', nResamples: 10, seed: 1 } },
      successDouble(normalFit),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.status).toBe('not-executed');
    expect(res.value.reliability.noiseScaleProvenance).toBe('not-assessed');
  });
});

describe('runBootstrap: real-engine regressions (pure / dilute / normal)', () => {
  it('pure A->B data: tiny SEs are disclosed as numerical, never reliable', () => {
    const b = runReal(pureAB, pureABfit, 40);
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBeGreaterThanOrEqual(35);
    expect(b.reliability.noiseScaleProvenance).toBe('residual-numerical');
    expect(b.reliability.status).toBe('unreliable');
    expect(b.intervalsReliable).toBe(false);
    expect(b.reliability.reasons).toContain('noise-scale-numerical');
    for (const p of b.parameters) {
      if (p.standardError !== null) {
        expect(Number.isFinite(p.standardError)).toBe(true);
        expect(p.standardError).toBeLessThan(1e-6); // numerical-artifact magnitude
      }
    }
    expect(b.warnings.some((w) => w.includes('数值误差'))).toBe(true);
  });

  it('pure A->B->C data: numerical reason added alongside sampling failures', () => {
    const b = runReal(pureABC, pureABCfit, 40, 421);
    expect(b.status).toBe('completed');
    expect(b.reliability.noiseScaleProvenance).toBe('residual-numerical');
    expect(b.reliability.status).toBe('unreliable');
    expect(b.reliability.reasons).toContain('noise-scale-numerical');
    expect(b.intervalsReliable).toBe(false);
  });

  it('dilute 1e-9 mol/L + 1e-11 noise: CIs still reliable and cover the truth', () => {
    const b = runReal(dilute, diluteFit, 60, 431);
    expect(b.status).toBe('completed');
    expect(b.reliability.status).toBe('reliable');
    expect(b.reliability.noiseScaleProvenance).toBe('residual-measurement');
    expect(b.intervalsReliable).toBe(true);
    for (const [id, truth] of [
      ['k1', K1],
      ['k2', K2],
    ] as const) {
      const p = b.parameters.find((x) => x.id === id);
      expect(p).toBeDefined();
      expect(p!.ci).not.toBeNull();
      if (p!.ci) {
        expect(p!.ci[0]).toBeLessThanOrEqual(truth);
        expect(p!.ci[1]).toBeGreaterThanOrEqual(truth);
      }
    }
  });

  it('normal noise: reliable, reasons empty, CIs cover the truth (unchanged)', () => {
    const b = runReal(normal, normalFit, 60, 2026);
    expect(b.status).toBe('completed');
    expect(b.reliability.status).toBe('reliable');
    expect(b.reliability.reasons).toEqual([]);
    expect(b.intervalsReliable).toBe(true);
    for (const [id, truth] of [
      ['k1', K1],
      ['k2', K2],
    ] as const) {
      const p = b.parameters.find((x) => x.id === id);
      expect(p!.ci).not.toBeNull();
      if (p!.ci) {
        expect(p!.ci[0]).toBeLessThanOrEqual(truth);
        expect(p!.ci[1]).toBeGreaterThanOrEqual(truth);
      }
    }
  });

  it('ambiguous-band data: provenance disclosed regardless of sampling outcome', () => {
    const b = runReal(ambiguous, ambiguousFit, 40, 56);
    expect(b.status).toBe('completed');
    expect(b.reliability.noiseScaleProvenance).toBe('residual-ambiguous');
    expect(b.reliability.reasons).toContain('noise-scale-ambiguous');
    expect(['caution', 'unreliable']).toContain(b.reliability.status);
    expect(b.warnings.some((w) => w.includes('无法可靠区分'))).toBe(true);
  });

  it('same seed on pure data remains reproducible (excluding elapsedMs)', () => {
    const a = runReal(pureAB, pureABfit, 30, 99);
    const b = runReal(pureAB, pureABfit, 30, 99);
    const { elapsedMs: _a, ...ra } = a;
    const { elapsedMs: _b, ...rb } = b;
    expect(ra).toEqual(rb);
  });
});