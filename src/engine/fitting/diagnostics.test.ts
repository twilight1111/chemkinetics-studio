import { describe, expect, it } from 'vitest';
import { computeDiagnostics } from './diagnostics';
import type { ResidualPoint } from '../types/fitting';

function rp(t: number, species: string, observed: number, residual: number): ResidualPoint {
  return { t, species, observed, predicted: observed - residual, residual };
}

describe('computeDiagnostics', () => {
  it('computes pooled and per-species statistics consistently', () => {
    const residuals = [
      rp(0, 'A', 1, 0.1),
      rp(2, 'A', 0.8, -0.1),
      rp(4, 'A', 0.6, 0.2),
      rp(0, 'B', 0, -0.05),
      rp(2, 'B', 0.2, 0.05),
      rp(4, 'B', 0.4, 0),
    ];
    const d = computeDiagnostics(residuals);
    expect(d.overall.n).toBe(6);
    expect(d.overall.sse).toBeCloseTo(0.1 ** 2 + 0.1 ** 2 + 0.2 ** 2 + 0.05 ** 2 + 0.05 ** 2, 12);
    expect(d.overall.rmse).toBeCloseTo(Math.sqrt(d.overall.sse / 6), 12);
    expect(d.overall.mae).toBeCloseTo((0.1 + 0.1 + 0.2 + 0.05 + 0.05 + 0) / 6, 12);
    expect(d.overall.mean).toBeCloseTo((0.1 - 0.1 + 0.2 - 0.05 + 0.05 + 0) / 6, 12);

    expect(d.bySpecies.A.n).toBe(3);
    expect(d.bySpecies.A.mae).toBeCloseTo((0.1 + 0.1 + 0.2) / 3, 12);
    expect(d.bySpecies.B.n).toBe(3);
    expect(d.bySpecies.B.sse).toBeCloseTo(0.005, 12);
    // Pooled SSE equals the sum of per-species SSE.
    expect(d.overall.sse).toBeCloseTo(d.bySpecies.A.sse + d.bySpecies.B.sse, 12);
  });

  it('per-species R2 uses only that species observations', () => {
    const residuals = [
      rp(0, 'A', 1, 0),
      rp(2, 'A', 0.5, 0),
      rp(0, 'B', 5, 1),
      rp(2, 'B', 5, -1),
    ];
    const d = computeDiagnostics(residuals);
    expect(d.bySpecies.A.r2).toBe(1);
    // Constant B observations: R2 undefined, reported as null (not fabricated).
    expect(d.bySpecies.B.r2).toBeNull();
  });

  it('detects positive lag-1 autocorrelation for systematic residuals', () => {
    // Smooth sign-changing pattern: consecutive residuals are correlated.
    const pattern = [0.1, 0.09, 0.05, -0.02, -0.08, -0.1, -0.09, -0.05, 0.02, 0.08];
    const residuals = pattern.map((r, i) => rp(i, 'A', 1, r));
    const d = computeDiagnostics(residuals);
    expect(d.bySpecies.A.autocorrelationLag1).not.toBeNull();
    expect(d.bySpecies.A.autocorrelationLag1 as number).toBeGreaterThan(0.5);
  });

  it('reports near-zero autocorrelation for alternating residuals', () => {
    const residuals = [1, -1, 1, -1, 1, -1].map((r, i) => rp(i, 'A', 1, r * 0.01));
    const d = computeDiagnostics(residuals);
    expect(d.bySpecies.A.autocorrelationLag1 as number).toBeLessThan(0);
  });

  it('returns null autocorrelation for fewer than 3 points or zero variance', () => {
    const two = computeDiagnostics([rp(0, 'A', 1, 0.1), rp(1, 'A', 1, -0.1)]);
    expect(two.bySpecies.A.autocorrelationLag1).toBeNull();
    const flat = computeDiagnostics([rp(0, 'A', 1, 0), rp(1, 'A', 1, 0), rp(2, 'A', 1, 0)]);
    expect(flat.bySpecies.A.autocorrelationLag1).toBeNull();
    expect(flat.bySpecies.A.std).toBe(0);
  });

  it('handles empty input without throwing', () => {
    const d = computeDiagnostics([]);
    expect(d.overall.n).toBe(0);
    expect(d.overall.r2).toBeNull();
    expect(Object.keys(d.bySpecies)).toHaveLength(0);
  });

  it('std is the sample standard deviation (n-1)', () => {
    const residuals = [rp(0, 'A', 1, 1), rp(1, 'A', 1, -1)];
    const d = computeDiagnostics(residuals);
    expect(d.bySpecies.A.std).toBeCloseTo(Math.sqrt(2), 12);
  });
});