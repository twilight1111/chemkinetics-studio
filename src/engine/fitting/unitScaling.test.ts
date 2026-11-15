import { describe, expect, it } from 'vitest';
import { computeMetrics } from './metrics';
import { firstOrderDecay } from '../models/firstOrderDecay';

/**
 * P1-R2 Task C: unit-scaling relations used to diagnose display issues. The
 * engine always computes in canonical s / mol/L; these lock how metrics scale
 * when the same physical result is expressed in other units, and that the
 * physical prediction curve is invariant under a time-unit change.
 */
describe('concentration scaling mol/L -> mmol/L (x1000)', () => {
  const residuals = [0.001, -0.002, 0.0005, 0.003];
  const observed = [1, 0.8, 0.6, 0.4];
  const base = computeMetrics(residuals, observed, 1);
  const scaled = computeMetrics(
    residuals.map((r) => r * 1000),
    observed.map((y) => y * 1000),
    1,
  );

  it('SSE scales by 1000^2 = 1e6', () => {
    expect(scaled.sse).toBeCloseTo(base.sse * 1e6, 6);
  });

  it('RMSE scales by 1000', () => {
    expect(scaled.rmse).toBeCloseTo(base.rmse * 1000, 9);
  });

  it('R2 is scale-invariant', () => {
    expect(scaled.r2).toBeCloseTo(base.r2 as number, 12);
  });

  it('residual = observed - predicted scales linearly by 1000', () => {
    const predicted = observed.map((y, i) => y - residuals[i]);
    const scaledObs = observed.map((y) => y * 1000);
    const scaledPred = predicted.map((p) => p * 1000);
    for (let i = 0; i < residuals.length; i++) {
      const baseResid = observed[i] - predicted[i];
      const scaledResid = scaledObs[i] - scaledPred[i];
      expect(scaledResid).toBeCloseTo(baseResid * 1000, 9);
    }
  });
});

describe('time scaling s -> min: physical predictions invariant, k value x60', () => {
  it('A(t_s, k_s) == A(t_s/60, 60*k_s) for both species', () => {
    const kS = 0.01; // s^-1
    const kMin = kS * 60; // same physical rate in min^-1
    for (const tS of [0, 60, 120, 180, 240, 300]) {
      const [a1, b1] = firstOrderDecay.analytical!(tS, [1, 0], [kS]);
      const [a2, b2] = firstOrderDecay.analytical!(tS / 60, [1, 0], [kMin]);
      expect(a1).toBeCloseTo(a2, 12);
      expect(b1).toBeCloseTo(b2, 12);
    }
  });

  it('the 06 physical rate 0.01 s^-1 equals 0.6 min^-1', () => {
    expect(0.01 * 60).toBeCloseTo(0.6, 12);
  });
});