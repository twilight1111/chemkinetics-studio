import { describe, expect, it, vi } from 'vitest';

/**
 * M11-D regression: force the defensive branch "rank = n but Cholesky fails"
 * by mocking ONLY choleskyLogDet (eigenvalue diagnostics stay real). With
 * RANK_TOL = 1e-12 >> machine epsilon this branch is numerically unreachable
 * for normalized PSD matrices, so a mock is the only deterministic way to
 * pin its return semantics.
 */
vi.mock('./fisherDiagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./fisherDiagnostics')>();
  return { ...actual, choleskyLogDet: () => null };
});

import { fisherInformation } from './fisher';
import type { FisherInformationConfig } from '../types/uncertainty';

const baseAB: FisherInformationConfig = {
  modelId: 'first-order-decay',
  initialState: { t0: 0, values: { A: 1, B: 0 } },
  params: { k: 0.1 },
  times: [0, 5, 10],
  sigma: { A: 0.1, B: 0.2 },
};

const baseABC: FisherInformationConfig = {
  modelId: 'consecutive-first-order',
  initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
  params: { k1: 0.1, k2: 0.05 },
  times: [1, 2, 5, 10, 20, 40],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
};

describe('M11-D: rank = n but Cholesky fails — return semantics', () => {
  it('never fakes a finite log-det; keeps real rank/kappa; separates identifiability from score validity', () => {
    const res = fisherInformation(baseAB);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Local identifiability diagnostics are untouched by the Cholesky failure.
    expect(res.value.rank).toBe(1);
    expect(res.value.conditionNumber).toBe(1);
    expect(res.value.identifiable).toBe(true);
    // The D-optimality score is explicitly invalid.
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.logDeterminantValid).toBe(false);
    // The accumulated matrix itself is still the real, finite information matrix.
    expect(Number.isFinite(res.value.matrix[0][0])).toBe(true);
    expect(res.value.matrix[0][0]).toBeGreaterThan(0);
    expect(res.value.warnings.some((w) => w.includes('Cholesky'))).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('评分不可用'))).toBe(true);
  });

  it('multi-parameter full-rank design: same semantics with real kappa > 1', () => {
    const res = fisherInformation(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(2);
    expect(Number.isFinite(res.value.conditionNumber)).toBe(true);
    expect(res.value.conditionNumber).toBeGreaterThan(1);
    expect(res.value.identifiable).toBe(true);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.logDeterminantValid).toBe(false);
  });

  it('rank-deficient design: Cholesky is never reached; diagnostics unchanged', () => {
    const res = fisherInformation({
      ...baseABC,
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
      times: [1, 5, 10, 20],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(1);
    expect(res.value.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.logDeterminantValid).toBe(false);
    expect(res.value.identifiable).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('秩亏'))).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('Cholesky'))).toBe(false);
  });

  it('zero-information design: rank 0, score invalid, no Cholesky warning', () => {
    const res = fisherInformation({ ...baseAB, times: [0] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(0);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.logDeterminantValid).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('Cholesky'))).toBe(false);
  });

  it('optimizer guard invariant: logDeterminantValid === Number.isFinite(logDeterminant)', () => {
    const cases = [
      baseAB,
      baseABC,
      { ...baseAB, times: [0] },
      { ...baseABC, observedSpecies: ['A'], sigma: { A: 0.01 } },
    ];
    for (const config of cases) {
      const res = fisherInformation(config);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.value.logDeterminantValid).toBe(Number.isFinite(res.value.logDeterminant));
    }
  });
});