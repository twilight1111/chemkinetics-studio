import { describe, expect, it } from 'vitest';
import { fisherInformation } from './fisher';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import type { FisherInformationConfig } from '../types/uncertainty';
import type { EngineErrorCode } from '../types/errors';

const icAB = { t0: 0, values: { A: 1, B: 0 } };
const icABC = { t0: 0, values: { A: 1, B: 0, C: 0 } };

const baseAB: FisherInformationConfig = {
  modelId: 'first-order-decay',
  initialState: icAB,
  params: { k: 0.1 },
  times: [0, 5, 10],
  sigma: { A: 0.1, B: 0.2 },
};

const baseABC: FisherInformationConfig = {
  modelId: 'consecutive-first-order',
  initialState: icABC,
  params: { k1: 0.1, k2: 0.05 },
  times: [1, 2, 5, 10, 20, 40],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
};

function expectErr(res: ReturnType<typeof fisherInformation>, code: EngineErrorCode): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

function expectClose(actual: number, expected: number, relTol: number): void {
  const scale = Math.max(Math.abs(expected), 1e-300);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * scale);
}

/**
 * Hand-derived Fisher information for A -> B (single logScale parameter k):
 * A(t)=A0 e^{-kt}, B(t)=B0+A0(1-e^{-kt}); dA/dk=-t A(t), dB/dk=+t A(t);
 * working space g = k * t * A(t) for both species (signs differ, squares equal).
 */
function handFirstOrderF(
  elapsedTimes: number[],
  k: number,
  A0: number,
  wA: number,
  wB: number,
): number {
  let f = 0;
  for (const t of elapsedTimes) {
    const a = A0 * Math.exp(-k * t);
    const g = k * t * a;
    f += g * g * (wA + wB);
  }
  return f;
}

/**
 * Independent central-difference reference for A -> B -> C, deliberately using
 * a different step (1e-4 relative) than the engine's numericalJacobian (1e-6),
 * evaluated directly on the model's analytical solution.
 */
function referenceConsecutiveF(
  times: number[],
  k1: number,
  k2: number,
  sigma: Record<string, number>,
  speciesRows: number[],
): number[][] {
  const analytical = consecutiveFirstOrder.analytical;
  if (!analytical) throw new Error('consecutive model must expose analytical solution');
  const p = [k1, k2];
  const y0 = [1, 0, 0];
  const f = [
    [0, 0],
    [0, 0],
  ];
  for (const t of times) {
    const g: number[][] = speciesRows.map(() => [0, 0]);
    for (let j = 0; j < 2; j++) {
      const h = Math.abs(p[j]) * 1e-4;
      const pp = [...p];
      const pm = [...p];
      pp[j] += h;
      pm[j] -= h;
      const yp = analytical(t, y0, pp);
      const ym = analytical(t, y0, pm);
      speciesRows.forEach((row, s) => {
        g[s][j] = (p[j] * (yp[row] - ym[row])) / (2 * h);
      });
    }
    speciesRows.forEach((row, s) => {
      const w = 1 / (sigma[['A', 'B', 'C'][row]] ** 2);
      for (let u = 0; u < 2; u++) {
        for (let v = 0; v < 2; v++) f[u][v] += w * g[s][u] * g[s][v];
      }
    });
  }
  return f;
}

describe('A: first-order decay — analytical Fisher information', () => {
  it('matches the hand-computed F for both observed species', () => {
    const res = fisherInformation(baseAB);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const expected = handFirstOrderF([0, 5, 10], 0.1, 1, 1 / 0.01, 1 / 0.04);
    expect(res.value.parameterIds).toEqual(['k']);
    expect(res.value.matrix.length).toBe(1);
    expectClose(res.value.matrix[0][0], expected, 1e-12);
    expect(res.value.rank).toBe(1);
    expect(res.value.nParameters).toBe(1);
    expect(res.value.nMeasurements).toBe(6);
    expect(res.value.identifiable).toBe(true);
    expect(res.value.conditionNumber).toBe(1);
    expectClose(res.value.logDeterminant, Math.log(expected), 1e-12);
  });

  it('applies the logScale chain rule: F = k² × theta-space information', () => {
    const res = fisherInformation(baseAB);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    let thetaSpace = 0;
    for (const t of [0, 5, 10]) {
      const a = Math.exp(-0.1 * t);
      const d = t * a; // |dA/dk| = |dB/dk|
      thetaSpace += d * d * (1 / 0.01 + 1 / 0.04);
    }
    expectClose(res.value.matrix[0][0], 0.1 * 0.1 * thetaSpace, 1e-12);
  });

  it('gives exactly zero information at t = t0', () => {
    const res = fisherInformation({ ...baseAB, times: [0] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.matrix).toEqual([[0]]);
    expect(res.value.rank).toBe(0);
    expect(res.value.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.identifiable).toBe(false);
    expect(res.value.warnings.length).toBeGreaterThan(0);
  });

  it('scales entries with 1/sigma² (halving sigma quadruples the contribution)', () => {
    const r1 = fisherInformation({ ...baseAB, observedSpecies: ['A'], sigma: { A: 0.1 } });
    const r2 = fisherInformation({ ...baseAB, observedSpecies: ['A'], sigma: { A: 0.2 } });
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expectClose(r1.value.matrix[0][0], 4 * r2.value.matrix[0][0], 1e-12);
    expectClose(r1.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 100, 0), 1e-12);
    expectClose(r2.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 25, 0), 1e-12);
  });

  it('species subsets are additive: F(A,B) = F(A) + F(B)', () => {
    const both = fisherInformation(baseAB);
    const onlyA = fisherInformation({ ...baseAB, observedSpecies: ['A'], sigma: { A: 0.1 } });
    const onlyB = fisherInformation({ ...baseAB, observedSpecies: ['B'], sigma: { B: 0.2 } });
    expect(both.ok && onlyA.ok && onlyB.ok).toBe(true);
    if (!both.ok || !onlyA.ok || !onlyB.ok) return;
    expectClose(onlyA.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 100, 0), 1e-12);
    expectClose(onlyB.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 0, 25), 1e-12);
    expectClose(
      both.value.matrix[0][0],
      onlyA.value.matrix[0][0] + onlyB.value.matrix[0][0],
      1e-12,
    );
  });

  it('converts absolute times to elapsed time (t0-shift invariance)', () => {
    const shifted = fisherInformation({
      ...baseAB,
      initialState: { t0: 5, values: { A: 1, B: 0 } },
      times: [5, 10, 15],
    });
    const base = fisherInformation(baseAB);
    expect(shifted.ok && base.ok).toBe(true);
    if (!shifted.ok || !base.ok) return;
    expectClose(shifted.value.matrix[0][0], base.value.matrix[0][0], 1e-12);
  });

  it('discloses unit weights in assumptions and warnings when sigma is omitted', () => {
    const res = fisherInformation({ ...baseAB, sigma: undefined });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.assumptions).toContain('单位权重');
    expect(res.value.warnings.some((w) => w.includes('σ'))).toBe(true);
    expectClose(res.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 1, 1), 1e-12);
  });

  it('states the local-diagnostic assumptions (known IC, independent Gaussian errors)', () => {
    const res = fisherInformation(baseAB);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.assumptions).toContain('初始状态');
    expect(res.value.assumptions).toContain('独立');
    expect(res.value.assumptions).toContain('高斯');
    expect(res.value.assumptions).toContain('局部');
    expect(res.value.assumptions).toContain('t−t0');
    expect(res.value.assumptions).not.toContain('单位权重');
  });
});

describe('B: consecutive A→B→C — numerical Jacobian path', () => {
  it('produces a finite symmetric 2×2 matrix matching an independent reference', () => {
    const res = fisherInformation(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { matrix } = res.value;
    expect(res.value.parameterIds).toEqual(['k1', 'k2']);
    expect(matrix.length).toBe(2);
    expect(matrix.every((row) => row.length === 2)).toBe(true);
    expect(matrix.flat().every((x) => Number.isFinite(x))).toBe(true);
    expect(matrix[0][1]).toBe(matrix[1][0]);
    const ref = referenceConsecutiveF(baseABC.times, 0.1, 0.05, { A: 0.01, B: 0.01, C: 0.01 }, [0, 1, 2]);
    for (let u = 0; u < 2; u++) {
      for (let v = 0; v < 2; v++) expectClose(matrix[u][v], ref[u][v], 1e-6);
    }
  });

  it('is full rank for a non-degenerate design; Cholesky log-det matches ln(det)', () => {
    const res = fisherInformation(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { matrix, rank, conditionNumber, logDeterminant, identifiable } = res.value;
    expect(rank).toBe(2);
    expect(identifiable).toBe(true);
    expect(Number.isFinite(conditionNumber)).toBe(true);
    expect(conditionNumber).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(logDeterminant)).toBe(true);
    const det = matrix[0][0] * matrix[1][1] - matrix[0][1] * matrix[1][0];
    expect(det).toBeGreaterThan(0);
    expect(Math.abs(logDeterminant - Math.log(det))).toBeLessThanOrEqual(
      1e-8 * Math.max(1, Math.abs(logDeterminant)),
    );
  });

  it('honours parameterIds order in the matrix layout', () => {
    const swapped = fisherInformation({ ...baseABC, parameterIds: ['k2', 'k1'] });
    const base = fisherInformation(baseABC);
    expect(swapped.ok && base.ok).toBe(true);
    if (!swapped.ok || !base.ok) return;
    expect(swapped.value.parameterIds).toEqual(['k2', 'k1']);
    expectClose(swapped.value.matrix[0][0], base.value.matrix[1][1], 1e-12);
    expectClose(swapped.value.matrix[1][1], base.value.matrix[0][0], 1e-12);
    expectClose(swapped.value.matrix[0][1], base.value.matrix[0][1], 1e-12);
    expectClose(swapped.value.logDeterminant, base.value.logDeterminant, 1e-12);
  });

  it('restricts to the declared observed species (B only) and matches the reference', () => {
    const res = fisherInformation({ ...baseABC, observedSpecies: ['B'], sigma: { B: 0.01 } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.nMeasurements).toBe(6);
    const ref = referenceConsecutiveF(baseABC.times, 0.1, 0.05, { B: 0.01 }, [1]);
    for (let u = 0; u < 2; u++) {
      for (let v = 0; v < 2; v++) expectClose(res.value.matrix[u][v], ref[u][v], 1e-6);
    }
  });

  it('counts measurements as times × observed species', () => {
    const res = fisherInformation(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.nMeasurements).toBe(18);
    expect(res.value.nParameters).toBe(2);
  });
});

describe('C: degenerate designs and scale-robust diagnostics', () => {
  it('returns rank 0 (not an error) when every time equals t0', () => {
    const res = fisherInformation({ ...baseABC, times: [0] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.matrix).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(res.value.rank).toBe(0);
    expect(res.value.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.identifiable).toBe(false);
  });

  it('single parameter: condition number is exactly 1 and log-det is ln(F)', () => {
    const res = fisherInformation({ ...baseAB, times: [5] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.conditionNumber).toBe(1);
    expectClose(res.value.logDeterminant, Math.log(res.value.matrix[0][0]), 1e-12);
  });

  it('rank-deficient design (A only cannot see k2): exact zeros, no regularization', () => {
    const res = fisherInformation({
      ...baseABC,
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
      times: [1, 5, 10, 20],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { matrix } = res.value;
    // A(t) = exp(-k1 t) is independent of k2: the k2 row/col must stay exactly 0.
    expect(matrix[1][1]).toBe(0);
    expect(matrix[0][1]).toBe(0);
    expect(matrix[1][0]).toBe(0);
    expect(matrix[0][0]).toBeGreaterThan(0);
    expect(res.value.rank).toBe(1);
    expect(res.value.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.identifiable).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('秩亏'))).toBe(true);
  });

  it('diagnostics are invariant under sigma rescaling (no absolute-scale thresholds)', () => {
    const normal = fisherInformation(baseABC);
    const tinySigma = fisherInformation({
      ...baseABC,
      sigma: { A: 1e-8, B: 1e-8, C: 1e-8 },
    });
    expect(normal.ok && tinySigma.ok).toBe(true);
    if (!normal.ok || !tinySigma.ok) return;
    expect(tinySigma.value.rank).toBe(normal.value.rank);
    expect(tinySigma.value.identifiable).toBe(normal.value.identifiable);
    expectClose(tinySigma.value.conditionNumber, normal.value.conditionNumber, 1e-8);
    // F scales by 1e12 => log det shifts by n·ln(1e12).
    expectClose(
      tinySigma.value.logDeterminant - normal.value.logDeterminant,
      2 * Math.log(1e12),
      1e-10,
    );
  });

  it('handles extreme information scales (1e±18) without losing rank/condition diagnostics', () => {
    const huge = fisherInformation({ ...baseAB, sigma: { A: 1e-9, B: 1e-9 } });
    const tiny = fisherInformation({ ...baseAB, sigma: { A: 1e9, B: 1e9 } });
    const unit = fisherInformation({ ...baseAB, sigma: { A: 1, B: 1 } });
    expect(huge.ok && tiny.ok && unit.ok).toBe(true);
    if (!huge.ok || !tiny.ok || !unit.ok) return;
    for (const r of [huge, tiny, unit]) {
      expect(r.value.rank).toBe(1);
      expect(r.value.conditionNumber).toBe(1);
      expect(r.value.identifiable).toBe(true);
    }
    expectClose(huge.value.logDeterminant - unit.value.logDeterminant, Math.log(1e18), 1e-10);
    expectClose(unit.value.logDeterminant - tiny.value.logDeterminant, Math.log(1e18), 1e-10);
  });
});

describe('D: validation — all failures via EngineResult, no uncaught throws', () => {
  it('rejects an unknown model', () => {
    expectErr(fisherInformation({ ...baseAB, modelId: 'no-such-model' }), 'MODEL_UNKNOWN');
  });

  it('rejects an incomplete parameter vector', () => {
    expectErr(fisherInformation({ ...baseAB, params: {} }), 'PARAM_COUNT_MISMATCH');
    expectErr(
      fisherInformation({ ...baseABC, params: { k1: 0.1 } }),
      'PARAM_COUNT_MISMATCH',
    );
  });

  it('rejects unknown parameter ids in params', () => {
    expectErr(fisherInformation({ ...baseAB, params: { k: 0.1, z: 1 } }), 'FIT_CONFIG_INVALID');
  });

  it('rejects non-finite or out-of-bounds parameter values', () => {
    for (const k of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1e9]) {
      expectErr(fisherInformation({ ...baseAB, params: { k } }), 'PARAM_OUT_OF_BOUNDS');
    }
  });

  it('rejects invalid parameterIds (unknown / duplicate / empty)', () => {
    expectErr(fisherInformation({ ...baseAB, parameterIds: ['nope'] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, parameterIds: ['k', 'k'] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, parameterIds: [] }), 'FIT_CONFIG_INVALID');
  });

  it('rejects invalid observedSpecies (unknown / duplicate / empty)', () => {
    expectErr(fisherInformation({ ...baseAB, observedSpecies: ['Z'] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, observedSpecies: ['A', 'A'] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, observedSpecies: [] }), 'FIT_CONFIG_INVALID');
  });

  it('rejects invalid initial states', () => {
    expectErr(
      fisherInformation({ ...baseAB, initialState: { t0: 0, values: { A: 1 } } }),
      'INITIAL_STATE_INVALID',
    );
    expectErr(
      fisherInformation({ ...baseAB, initialState: { t0: 0, values: { A: -1, B: 0 } } }),
      'INITIAL_STATE_INVALID',
    );
    expectErr(
      fisherInformation({ ...baseAB, initialState: { t0: Number.NaN, values: { A: 1, B: 0 } } }),
      'INITIAL_STATE_INVALID',
    );
  });

  it('rejects invalid time grids (empty / non-finite / duplicate / reversed / before t0)', () => {
    expectErr(fisherInformation({ ...baseAB, times: [] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, times: [Number.NaN] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, times: [5, 5] }), 'FIT_CONFIG_INVALID');
    expectErr(fisherInformation({ ...baseAB, times: [10, 5] }), 'FIT_CONFIG_INVALID');
    expectErr(
      fisherInformation({
        ...baseAB,
        initialState: { t0: 5, values: { A: 1, B: 0 } },
        times: [1, 6],
      }),
      'DATA_TIME_BEFORE_T0',
    );
  });

  it('rejects invalid sigma (zero / negative / non-finite / missing observed species / unknown species)', () => {
    expectErr(fisherInformation({ ...baseAB, sigma: { A: 0, B: 0.2 } }), 'FIT_WEIGHTS_INVALID');
    expectErr(fisherInformation({ ...baseAB, sigma: { A: -1, B: 0.2 } }), 'FIT_WEIGHTS_INVALID');
    expectErr(
      fisherInformation({ ...baseAB, sigma: { A: Number.NaN, B: 0.2 } }),
      'FIT_WEIGHTS_INVALID',
    );
    expectErr(fisherInformation({ ...baseAB, sigma: { A: 0.1 } }), 'FIT_WEIGHTS_INVALID');
    expectErr(
      fisherInformation({ ...baseAB, sigma: { A: 0.1, B: 0.2, Z: 1 } }),
      'FIT_CONFIG_INVALID',
    );
  });

  it('reports non-finite analytical sensitivities via EngineResult (overflow)', () => {
    // dA/dk = -t·A0·e^{-kt} overflows to -Infinity for A0 = 1e308 at t = 100.
    expectErr(
      fisherInformation({
        ...baseAB,
        initialState: { t0: 0, values: { A: 1e308, B: 0 } },
        params: { k: 1e-6 },
        times: [100],
        sigma: { A: 1, B: 1 },
      }),
      'SOLVER_DIVERGED',
    );
  });

  it('reports information-matrix overflow via EngineResult (finite sensitivities, divergent sum)', () => {
    // g ≈ 3.7e199 is finite, but g² overflows double precision.
    expectErr(
      fisherInformation({
        ...baseAB,
        initialState: { t0: 0, values: { A: 1e200, B: 0 } },
        times: [10],
        sigma: { A: 1, B: 1 },
      }),
      'SOLVER_DIVERGED',
    );
  });
});

describe('M11-C: extreme sigma — weights must be finite positive, never silent zero', () => {
  it('rejects sigma whose weight underflows to zero ((1/σ)² unrepresentable)', () => {
    for (const s of [1e200, 1e308]) {
      expectErr(fisherInformation({ ...baseAB, sigma: { A: s, B: s } }), 'FIT_WEIGHTS_INVALID');
    }
  });

  it('rejects sigma whose weight overflows to Infinity ((1/σ)² unrepresentable)', () => {
    for (const s of [1e-155, 1e-200, Number.MIN_VALUE]) {
      expectErr(fisherInformation({ ...baseAB, sigma: { A: s, B: s } }), 'FIT_WEIGHTS_INVALID');
    }
  });

  it('accepts sigma=1e155 and 1e161: (1/σ)² is a representable subnormal weight, not zero', () => {
    // 1/(s*s) would overflow s² here and wrongly reject these inputs;
    // (1/s)² = 1e-310 / 1e-322 are positive IEEE 754 subnormals.
    for (const s of [1e155, 1e161]) {
      const res = fisherInformation({ ...baseAB, sigma: { A: s, B: s } });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      // w > 0 and g ≠ 0 at t = 5, 10, so the F entry must be finite and > 0.
      expect(Number.isFinite(res.value.matrix[0][0])).toBe(true);
      expect(res.value.matrix[0][0]).toBeGreaterThan(0);
      expect(res.value.rank).toBe(1);
      expect(res.value.conditionNumber).toBe(1);
      expect(res.value.identifiable).toBe(true);
      expect(res.value.logDeterminantValid).toBe(true);
      expect(Number.isFinite(res.value.logDeterminant)).toBe(true);
    }
  });

  it('accepts extreme but representable weights and keeps them effective (no silent zeroing)', () => {
    // σ = 1e-154 => w ≈ 1e308 (finite); σ = 1e154 => w ≈ 1e-308 (finite subnormal).
    const hugeWeight = fisherInformation({ ...baseAB, sigma: { A: 1e-154, B: 1e-154 } });
    const tinyWeight = fisherInformation({ ...baseAB, sigma: { A: 1e154, B: 1e154 } });
    expect(hugeWeight.ok && tinyWeight.ok).toBe(true);
    if (!hugeWeight.ok || !tinyWeight.ok) return;
    for (const r of [hugeWeight, tinyWeight]) {
      expect(Number.isFinite(r.value.matrix[0][0])).toBe(true);
      expect(r.value.matrix[0][0]).toBeGreaterThan(0);
      expect(r.value.rank).toBe(1);
      expect(r.value.conditionNumber).toBe(1);
      expect(r.value.identifiable).toBe(true);
      expect(r.value.logDeterminantValid).toBe(true);
    }
    expect(hugeWeight.value.matrix[0][0]).toBeGreaterThan(1e300);
    expect(tinyWeight.value.matrix[0][0]).toBeLessThan(1e-300);
  });

  it('leaves normal physical-scale results unchanged and the score valid', () => {
    const res = fisherInformation(baseAB);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expectClose(res.value.matrix[0][0], handFirstOrderF([0, 5, 10], 0.1, 1, 100, 25), 1e-12);
    expect(res.value.logDeterminantValid).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('σ'))).toBe(false);
  });
});