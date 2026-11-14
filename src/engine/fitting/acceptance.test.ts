/**
 * Phase-2 acceptance suite: small-sample recovery, OLS vs WLS, optimizer
 * robustness, degenerate/unidentifiable handling, and the principle that a
 * high R² (or convergence) alone does not certify fit quality.
 *
 * Tolerance policy: recovery bounds below are acceptance criteria chosen from
 * the noise level and information content BEFORE looking at fitted values
 * (roughly 3-5x the expected standard error); they are not tuned to output.
 */
import { describe, expect, it } from 'vitest';
import { fitModel } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import { datasetToCsv } from '../data/export';
import { parseCsv } from '../data/csv';
import { gaussian, mulberry32 } from '../random/mulberry32';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';

const IC_AB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const IC_ABC: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function consecutiveDataset(
  tGrid: number[],
  k1: number,
  k2: number,
  noiseSd: number,
  seed: number,
  relativeNoise = true,
): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, IC_ABC, [k1, k2], {
    name: 'acceptance',
    tGrid,
    noiseSd,
    relativeNoise,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fitConsecutive(ds: ExperimentDataset, optimizer?: FitConfig['optimizer']) {
  const res = fitModel(ds, {
    modelId: 'consecutive-first-order',
    initialState: IC_ABC,
    optimizer,
  });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function relErr(est: number, truth: number): number {
  return Math.abs(est - truth) / Math.abs(truth);
}

describe('acceptance: sample-size sweep (A -> B -> C, 1% relative noise)', () => {
  const K1 = 0.4;
  const K2 = 0.08;
  // Acceptance bounds ~3-5x the expected relative SE at each sample size.
  const cases: [number, number][] = [
    [5, 0.15],
    [8, 0.1],
    [10, 0.08],
    [20, 0.05],
    [50, 0.03],
  ];

  for (const [n, tol] of cases) {
    it(`recovers k1, k2 within ${tol * 100}% from n=${n} time points`, () => {
      const tGrid = Array.from({ length: n }, (_, i) => (40 * i) / (n - 1));
      const fit = fitConsecutive(consecutiveDataset(tGrid, K1, K2, 0.01, 42));
      expect(fit.converged).toBe(true);
      expect(fit.optimization.termination).toBe('converged');
      expect(relErr(fit.params.k1, K1)).toBeLessThanOrEqual(tol);
      expect(relErr(fit.params.k2, K2)).toBeLessThanOrEqual(tol);
      expect(fit.uncertainty.identifiable).toBe(true);
      if (n === 50) {
        // Self-contained SE-shrinkage check (independent of test order).
        const smallGrid = Array.from({ length: 5 }, (_, i) => i * 10);
        const small = fitConsecutive(consecutiveDataset(smallGrid, K1, K2, 0.01, 42));
        const seLarge1 = fit.uncertainty.params.k1.standardError;
        const seSmall1 = small.uncertainty.params.k1.standardError;
        const seLarge2 = fit.uncertainty.params.k2.standardError;
        const seSmall2 = small.uncertainty.params.k2.standardError;
        expect(seLarge1).not.toBeNull();
        expect(seSmall1).not.toBeNull();
        expect(seLarge2).not.toBeNull();
        expect(seSmall2).not.toBeNull();
        if (seLarge1 === null || seSmall1 === null) return;
        if (seLarge2 === null || seSmall2 === null) return;
        expect(seLarge1).toBeLessThan(seSmall1);
        expect(seLarge2).toBeLessThan(seSmall2);
      }
    });
  }
});

/** Heteroscedastic A->B data with independent per-species absolute noise. */
function heteroscedasticAB(
  tGrid: number[],
  k: number,
  sigmaA: number,
  sigmaB: number | 'relative5pct',
  seed: number,
): ExperimentDataset {
  const rng = mulberry32(seed);
  const analytical = firstOrderDecay.analytical;
  if (!analytical) throw new Error('firstOrderDecay must declare an analytical solution');
  const points = tGrid.map((t) => {
    const [a, b] = analytical(t, [1, 0], [k]);
    const sdB = sigmaB === 'relative5pct' ? 0.05 * Math.abs(b) : sigmaB;
    return {
      t,
      concentrations: {
        A: Math.max(0, a + gaussian(rng) * sigmaA),
        B: Math.max(0, b + gaussian(rng) * sdB),
      },
    };
  });
  return {
    id: `het-${seed}`,
    name: 'heteroscedastic',
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points,
    units: { time: 's', concentration: 'mol/L' },
  };
}

describe('acceptance: OLS vs WLS under heteroscedastic noise (A -> B)', () => {
  const K = 0.1;
  const tGrid = Array.from({ length: 11 }, (_, i) => i * 2);
  const sigmaA = 0.005;
  const sigmaB = 0.05;

  it('WLS with correctly declared sigma recovers k better than OLS on average (10 seeds)', () => {
    let sumOls = 0;
    let sumWls = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const ds = heteroscedasticAB(tGrid, K, sigmaA, sigmaB, seed);
      const ols = fitModel(ds, { modelId: 'first-order-decay', initialState: IC_AB });
      const wls = fitModel(ds, {
        modelId: 'first-order-decay',
        initialState: IC_AB,
        weights: {
          mode: 'wls',
          bySpecies: {
            A: { kind: 'absolute', sigma: sigmaA },
            B: { kind: 'absolute', sigma: sigmaB },
          },
        },
      });
      expect(ols.ok).toBe(true);
      expect(wls.ok).toBe(true);
      if (!ols.ok || !wls.ok) continue;
      sumOls += relErr(ols.value.params.k, K);
      sumWls += relErr(wls.value.params.k, K);
      expect(wls.value.weightMode).toBe('wls');
      expect(ols.value.weightMode).toBe('ols');
      // Correctly declared weights => weighted residual variance near 1.
      const s2 = wls.value.uncertainty.residualVariance;
      expect(s2).not.toBeNull();
      if (s2 !== null) {
        expect(s2).toBeGreaterThan(0.25);
        expect(s2).toBeLessThan(4);
      }
    }
    const meanOls = sumOls / 10;
    const meanWls = sumWls / 10;
    // Variance advantage is ~25x here (sigma ratio 10, equal point counts),
    // so requiring a 30% reduction in mean absolute error is conservative.
    expect(meanWls).toBeLessThan(0.7 * meanOls);
    expect(meanWls).toBeLessThan(0.05);
  });

  it('supports mixed error models per species (A absolute, B relative)', () => {
    let sumRel = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const ds = heteroscedasticAB(tGrid, K, sigmaA, 'relative5pct', seed);
      const res = fitModel(ds, {
        modelId: 'first-order-decay',
        initialState: IC_AB,
        weights: {
          mode: 'wls',
          bySpecies: {
            A: { kind: 'absolute', sigma: sigmaA },
            B: { kind: 'relative', relSigma: 0.05 },
          },
        },
      });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      sumRel += relErr(res.value.params.k, K);
    }
    expect(sumRel / 10).toBeLessThan(0.05);
  });
});

describe('acceptance: optimizer robustness (A -> B -> C)', () => {
  const K1 = 0.3;
  const K2 = 0.06;
  const tGrid = Array.from({ length: 11 }, (_, i) => i * 3);

  it('converges to the same noiseless optimum from very different initial values', () => {
    const ds = consecutiveDataset(tGrid, K1, K2, 0, 1);
    const initials: Record<string, number>[] = [
      { k1: 0.01, k2: 0.001 },
      { k1: 5, k2: 5 },
      { k1: K1, k2: K2 },
    ];
    for (const initialParams of initials) {
      const fit = fitConsecutive(ds, { multiStart: 1, initialParams });
      expect(fit.converged).toBe(true);
      expect(relErr(fit.params.k1, K1)).toBeLessThanOrEqual(1e-4);
      expect(relErr(fit.params.k2, K2)).toBeLessThanOrEqual(1e-4);
      expect(fit.objectiveValue).toBeLessThan(1e-12);
    }
  });

  it('recovers a rate constant near the upper bound without crossing it', () => {
    const ds = consecutiveDataset(tGrid, 0.49, 0.05, 0, 2);
    const res = fitModel(ds, {
      modelId: 'consecutive-first-order',
      initialState: IC_ABC,
      bounds: { k1: [1e-3, 0.5] },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.converged).toBe(true);
    expect(res.value.params.k1).toBeLessThanOrEqual(0.5);
    expect(res.value.params.k1).toBeGreaterThanOrEqual(1e-3);
    expect(relErr(res.value.params.k1, 0.49)).toBeLessThanOrEqual(1e-3);
    expect(res.value.boundsUsed.k1).toEqual([1e-3, 0.5]);
  });

  it('recovers a rate constant near the lower bound (log space)', () => {
    const ds = consecutiveDataset(tGrid, 1.5e-6, 0.3, 0, 3);
    const fit = fitConsecutive(ds);
    expect(fit.converged).toBe(true);
    expect(fit.params.k1).toBeGreaterThanOrEqual(1e-6);
    expect(relErr(fit.params.k1, 1.5e-6)).toBeLessThanOrEqual(1e-3);
    expect(relErr(fit.params.k2, 0.3)).toBeLessThanOrEqual(1e-3);
  });

  it('A -> B fitted via Brent and via general LM agree (analytical Jacobian path)', () => {
    const res = generateSyntheticDataset(firstOrderDecay, IC_AB, [0.1], {
      name: 'jac-path',
      tGrid,
      noiseSd: 0.01,
      seed: 2,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const brent = fitModel(res.value, { modelId: 'first-order-decay', initialState: IC_AB });
    const lm = fitModel(res.value, {
      modelId: 'first-order-decay',
      initialState: IC_AB,
      optimizer: { method: 'lm' },
    });
    expect(brent.ok).toBe(true);
    expect(lm.ok).toBe(true);
    if (!brent.ok || !lm.ok) return;
    expect(brent.value.optimization.method).toBe('brent');
    expect(lm.value.optimization.method).toBe('lm');
    expect(relErr(lm.value.params.k, brent.value.params.k)).toBeLessThanOrEqual(1e-6);
  });
});

describe('acceptance: unidentifiable / insufficient information', () => {
  const tGrid = Array.from({ length: 11 }, (_, i) => i * 3);

  it('rejects A-only data for A -> B -> C: k2 has no sensitivity', () => {
    const full = consecutiveDataset(tGrid, 0.4, 0.08, 0.01, 4);
    const aOnly: ExperimentDataset = {
      ...full,
      species: ['A'],
      points: full.points.map((p) => ({ t: p.t, concentrations: { A: p.concentrations.A } })),
    };
    const res = fitModel(aOnly, { modelId: 'consecutive-first-order', initialState: IC_ABC });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
      expect(res.error.message).toContain('k2');
    }
  });

  it('rejects fewer observations than free parameters', () => {
    const full = consecutiveDataset([0, 3], 0.4, 0.08, 0, 5);
    const single: ExperimentDataset = {
      ...full,
      species: ['A'],
      points: [{ t: 3, concentrations: { A: full.points[1].concentrations.A } }],
    };
    const res = fitModel(single, { modelId: 'consecutive-first-order', initialState: IC_ABC });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('degenerate k1 = k2 with noise: any identifiability flag comes with explicit warnings', () => {
    const ds = consecutiveDataset(
      Array.from({ length: 11 }, (_, i) => i * 4),
      0.1,
      0.1,
      0.01,
      4,
    );
    const fit = fitConsecutive(ds);
    const u = fit.uncertainty;
    if (!u.identifiable) {
      expect(fit.warnings.length).toBeGreaterThan(0);
    }
    // Whatever the flag, SEs must be null or strictly positive — never NaN.
    for (const id of ['k1', 'k2']) {
      const se = u.params[id].standardError;
      if (se !== null) {
        expect(Number.isFinite(se)).toBe(true);
        expect(se).toBeGreaterThan(0);
      }
    }
  });
});

describe('acceptance: high R² does not certify fit quality', () => {
  it('misspecified model on a short window: converged, R² > 0.95, but diagnostics expose systematic error', () => {
    // Truth is A -> B -> C; fitting A -> B on a window where B rises then
    // starts to fall looks excellent by R², yet B residuals are strongly
    // biased and autocorrelated — the diagnostics must reveal what R² hides.
    const tGrid = Array.from({ length: 17 }, (_, i) => i * 0.25);
    const full = consecutiveDataset(tGrid, 0.4, 0.08, 0.002, 6, false);
    const ab: ExperimentDataset = {
      ...full,
      species: ['A', 'B'],
      points: full.points.map((p) => ({
        t: p.t,
        concentrations: { A: p.concentrations.A, B: p.concentrations.B },
      })),
    };
    const res = fitModel(ab, { modelId: 'first-order-decay', initialState: IC_AB });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit: FitResult = res.value;
    expect(fit.converged).toBe(true);
    const r2 = fit.metrics.r2;
    expect(r2).not.toBeNull();
    if (r2 === null) return;
    expect(r2).toBeGreaterThan(0.95);
    const b = fit.diagnostics.bySpecies.B;
    // Systematic bias far beyond the 0.002 mol/L noise level...
    expect(Math.abs(b.mean)).toBeGreaterThan(0.01);
    // ...and smooth, strongly autocorrelated residuals (i.i.d. violated).
    const ac = b.autocorrelationLag1;
    expect(ac).not.toBeNull();
    if (ac === null) return;
    expect(ac).toBeGreaterThan(0.8);
  });
});

describe('acceptance: CSV export / re-import preserves fitting', () => {
  it('dataset -> CSV -> parse -> fit reproduces the original fit exactly', () => {
    const res = generateSyntheticDataset(firstOrderDecay, IC_AB, [0.1], {
      name: 'roundtrip',
      tGrid: Array.from({ length: 11 }, (_, i) => i * 2),
      noiseSd: 0.01,
      seed: 8,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const csv = datasetToCsv(res.value);
    const back = parseCsv(csv, { name: 'roundtrip', timeUnit: 's', concentrationUnit: 'mol/L' });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const config: FitConfig = { modelId: 'first-order-decay', initialState: IC_AB };
    const fitOriginal = fitModel(res.value, config);
    const fitRoundtrip = fitModel(back.value, config);
    expect(fitOriginal.ok).toBe(true);
    expect(fitRoundtrip.ok).toBe(true);
    if (!fitOriginal.ok || !fitRoundtrip.ok) return;
    expect(fitRoundtrip.value.params.k).toBe(fitOriginal.value.params.k);
    expect(fitRoundtrip.value.metrics.sse).toBe(fitOriginal.value.metrics.sse);
  });
});