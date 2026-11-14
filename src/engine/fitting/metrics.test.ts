import { describe, expect, it } from 'vitest';
import { computeMetrics } from './metrics';

describe('computeMetrics', () => {
  const residuals = [1, -1, 2, -2];
  const observed = [10, 12, 11, 13];

  it('computes SSE / RMSE / R2 correctly', () => {
    const m = computeMetrics(residuals, observed, 1);
    expect(m.sse).toBeCloseTo(10, 12);
    expect(m.rmse).toBeCloseTo(Math.sqrt(2.5), 12);
    expect(m.r2).toBeCloseTo(-1, 12);
    expect(m.n).toBe(4);
    expect(m.p).toBe(1);
  });

  it('computes MAE as the mean absolute residual', () => {
    const m = computeMetrics(residuals, observed, 1);
    expect(m.mae).toBeCloseTo((1 + 1 + 2 + 2) / 4, 12);
    expect(computeMetrics([], [], 1).mae).toBe(0);
  });

  it('computes AIC / AICc / BIC under the Gaussian least-squares assumption', () => {
    const m = computeMetrics(residuals, observed, 1);
    const base = 4 * Math.log(2.5);
    expect(m.aic).toBeCloseTo(base + 2, 12);
    expect(m.aicc).toBeCloseTo(base + 2 + 2, 12);
    expect(m.bic).toBeCloseTo(base + Math.log(4), 12);
  });

  it('returns null AICc when n - p - 1 <= 0', () => {
    const m = computeMetrics([0.1, -0.1], [1, 2], 1);
    expect(m.aicc).toBeNull();
  });

  it('returns null R2 for constant observations', () => {
    const m = computeMetrics([0.1, -0.1], [5, 5], 1);
    expect(m.r2).toBeNull();
  });

  it('handles a perfect fit honestly (SSE=0, AIC=-Infinity)', () => {
    const m = computeMetrics([0, 0, 0], [1, 2, 3], 1);
    expect(m.sse).toBe(0);
    expect(m.rmse).toBe(0);
    expect(m.r2).toBe(1);
    expect(m.aic).toBe(-Infinity);
  });

  it('handles empty input without throwing', () => {
    const m = computeMetrics([], [], 1);
    expect(m.n).toBe(0);
    expect(m.r2).toBeNull();
    expect(m.aicc).toBeNull();
  });
});