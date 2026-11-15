/**
 * LM numerical-scale regression (integration review 二): the multi-parameter
 * identifiability / flatness / convergence criteria must be normalized to the
 * data's own concentration scale, never to an absolute constant. A dilute but
 * perfectly identifiable experiment must not be rejected as unidentifiable,
 * while genuinely structureless data (A-only for A -> B -> C) must still be
 * rejected at any concentration. Mirrors the scale-aware flatness already used
 * by the scalar Brent path (firstOrderFit.ts).
 */
import { describe, expect, it } from 'vitest';
import { fitModel } from './index';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';

const K1 = 0.08;
const K2 = 0.025;
const tGrid = Array.from({ length: 31 }, (_, i) => i * 2); // 0..60 s

function dataset(a0: number, noiseSd: number, seed: number, species: 'ABC' | 'A' = 'ABC'): ExperimentDataset {
  const ic: InitialState = { t0: 0, values: { A: a0, B: 0, C: 0 } };
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [K1, K2], {
    name: `lm-scale-${a0}`,
    tGrid,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  if (species === 'A') {
    return {
      ...res.value,
      species: ['A'],
      points: res.value.points.map((p) => ({ t: p.t, concentrations: { A: p.concentrations.A } })),
    };
  }
  return res.value;
}

function fit(ds: ExperimentDataset, a0: number) {
  return fitModel(ds, {
    modelId: 'consecutive-first-order',
    initialState: { t0: 0, values: { A: a0, B: 0, C: 0 } },
  });
}

function relErr(est: number, truth: number): number {
  return Math.abs(est - truth) / Math.abs(truth);
}

describe('LM scale invariance: noiseless recovery across concentration magnitudes', () => {
  // 12 orders of magnitude. The solver atol (1e-12) stays well below the smallest
  // concentration here (1e-9), so the dynamics are resolved at every scale.
  it.each([1e-9, 1e-7, 1e-5, 1e-3, 1, 1e3])('A0 = %g mol/L is identifiable and recovered', (a0) => {
    const res = fit(dataset(a0, 0, 1), a0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const f = res.value;
    expect(f.converged).toBe(true);
    expect(f.optimization.termination).toBe('converged');
    expect(relErr(f.params.k1, K1)).toBeLessThanOrEqual(1e-4);
    expect(relErr(f.params.k2, K2)).toBeLessThanOrEqual(1e-4);
    expect(f.uncertainty.identifiable).toBe(true);
    expect(f.uncertainty.rank).toBe(2);
    expect(f.quality.trustworthy).toBe(true);
  });
});

describe('LM scale invariance: dilute noisy data stays identifiable', () => {
  it('A0 = 1e-6 mol/L with 0.5% relative noise recovers both constants', () => {
    const a0 = 1e-6;
    const res = fit(dataset(a0, 0.005, 7), a0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const f = res.value;
    expect(f.converged).toBe(true);
    expect(relErr(f.params.k1, K1)).toBeLessThanOrEqual(0.02);
    expect(relErr(f.params.k2, K2)).toBeLessThanOrEqual(0.02);
    expect(f.uncertainty.identifiable).toBe(true);
  });
});

describe('LM scale invariance: structural unidentifiability is scale-independent', () => {
  it.each([1e-7, 1, 1e3])('A-only data at A0 = %g still rejects k2 at the FIT stage', (a0) => {
    const res = fit(dataset(a0, 0, 1, 'A'), a0);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(res.error.details?.parameter).toBe('k2');
  });
});