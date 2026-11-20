import { describe, expect, it, vi } from 'vitest';
import { ok } from '../types/errors';
import type { KineticModel } from '../types/model';
import type { FisherInformationConfig } from '../types/uncertainty';
import type { EngineErrorCode } from '../types/errors';

/**
 * Deterministic TEST-ONLY model (never added to the production registry):
 * three independent decays A,B,C plus a pooled product D = D0 + (A0-A) + (B0-B) + (C0-C).
 * All three k are logScale; a fourth parameter kFixed is fixed and unused, to
 * exercise fixed-parameter exclusion. Sensitivities are hand-derivable:
 *   dA/dk1 = -t*A(t), dB/dk2 = -t*B(t), dC/dk3 = -t*C(t),
 *   dD/dkj = +t*(species j)(t), all other entries zero.
 */
const testModel = vi.hoisted((): KineticModel => ({
  id: 'test-three-param',
  name: 'Test-only three-parameter model',
  description: 'Deterministic mock for P4-1 round-2 verification; not a production model.',
  species: ['A', 'B', 'C', 'D'],
  parameters: [
    { id: 'k1', label: 'k1', unit: 's⁻¹', initial: 0.1, lower: 1e-6, upper: 1e3, logScale: true },
    { id: 'k2', label: 'k2', unit: 's⁻¹', initial: 0.1, lower: 1e-6, upper: 1e3, logScale: true },
    { id: 'k3', label: 'k3', unit: 's⁻¹', initial: 0.1, lower: 1e-6, upper: 1e3, logScale: true },
    { id: 'kFixed', label: 'kFixed', unit: 's⁻¹', initial: 1, lower: 0, upper: 10, fixed: true },
  ],
  rhs: (_t, y, p) => [
    -p[0] * y[0],
    -p[1] * y[1],
    -p[2] * y[2],
    p[0] * y[0] + p[1] * y[1] + p[2] * y[2],
  ],
  analytical: (t, y0, p) => {
    const a = y0[0] * Math.exp(-p[0] * t);
    const b = y0[1] * Math.exp(-p[1] * t);
    const c = y0[2] * Math.exp(-p[2] * t);
    return [a, b, c, y0[3] + (y0[0] - a) + (y0[1] - b) + (y0[2] - c)];
  },
  jacobian: (t, y0, p) => {
    const a = y0[0] * Math.exp(-p[0] * t);
    const b = y0[1] * Math.exp(-p[1] * t);
    const c = y0[2] * Math.exp(-p[2] * t);
    return [
      [-t * a, 0, 0, 0],
      [0, -t * b, 0, 0],
      [0, 0, -t * c, 0],
      [t * a, t * b, t * c, 0],
    ];
  },
}));

vi.mock('../models/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/registry')>();
  return {
    ...actual,
    getModel: (id: string) => (id === testModel.id ? ok(testModel) : actual.getModel(id)),
  };
});

import { fisherInformation } from './fisher';

const ks: [number, number, number] = [0.1, 0.1, 0.1];
const y0abc: [number, number, number] = [1, 1, 1];

const base: FisherInformationConfig = {
  modelId: 'test-three-param',
  initialState: { t0: 0, values: { A: 1, B: 1, C: 1, D: 0 } },
  params: { k1: 0.1, k2: 0.1, k3: 0.1, kFixed: 1 },
  times: [1, 5, 10],
  sigma: { A: 0.01, B: 0.01, C: 0.01, D: 0.01 },
};

type Sigma4 = Record<'A' | 'B' | 'C' | 'D', number>;

/** Independent hand-derived F: working-space g_j(t) = k_j * t * y0_j * exp(-k_j t). */
function handF(times: number[], observed: string[], sigma: Sigma4): number[][] {
  const f = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const t of times) {
    const g = ks.map((k, j) => k * t * y0abc[j] * Math.exp(-k * t));
    for (const sp of observed) {
      if (sp === 'D') {
        const w = 1 / sigma.D ** 2;
        for (let u = 0; u < 3; u++) {
          for (let v = 0; v < 3; v++) f[u][v] += w * g[u] * g[v];
        }
      } else {
        const j = ['A', 'B', 'C'].indexOf(sp);
        const w = 1 / sigma[sp as 'A' | 'B' | 'C'] ** 2;
        f[j][j] += w * g[j] * g[j];
      }
    }
  }
  return f;
}

function expectClose(actual: number, expected: number, relTol: number): void {
  const scale = Math.max(Math.abs(expected), 1e-300);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * scale);
}

function expectErr(res: ReturnType<typeof fisherInformation>, code: EngineErrorCode): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

function sarrusDet(m: number[][]): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

describe('M11-A: three free parameters — full pipeline on a deterministic mock model', () => {
  it('matches the hand-derived coupled 3×3 Fisher matrix entry by entry', () => {
    const res = fisherInformation(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { matrix } = res.value;
    expect(res.value.parameterIds).toEqual(['k1', 'k2', 'k3']);
    expect(res.value.nParameters).toBe(3);
    expect(res.value.nMeasurements).toBe(12);
    const ref = handF([1, 5, 10], ['A', 'B', 'C', 'D'], base.sigma as Sigma4);
    for (let u = 0; u < 3; u++) {
      expect(matrix[u].length).toBe(3);
      for (let v = 0; v < 3; v++) {
        expect(Number.isFinite(matrix[u][v])).toBe(true);
        expectClose(matrix[u][v], ref[u][v], 1e-12);
        expect(matrix[u][v]).toBe(matrix[v][u]);
      }
    }
    // D couples all three parameters: off-diagonals must be strictly positive.
    expect(matrix[0][1]).toBeGreaterThan(0);
    expect(matrix[0][2]).toBeGreaterThan(0);
    expect(matrix[1][2]).toBeGreaterThan(0);
  });

  it('full rank: rank=3, log-det matches independent Sarrus determinant, score valid', () => {
    const res = fisherInformation(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { matrix, rank, conditionNumber, logDeterminant, identifiable, logDeterminantValid } =
      res.value;
    expect(rank).toBe(3);
    expect(identifiable).toBe(true);
    expect(logDeterminantValid).toBe(true);
    expect(Number.isFinite(conditionNumber)).toBe(true);
    expect(conditionNumber).toBeGreaterThanOrEqual(1);
    const det = sarrusDet(matrix);
    expect(det).toBeGreaterThan(0);
    expect(Math.abs(logDeterminant - Math.log(det))).toBeLessThanOrEqual(
      1e-8 * Math.max(1, Math.abs(logDeterminant)),
    );
  });

  it('independently verifies the spectral condition number on a diagonal 3×3 design', () => {
    // A,B,C only, single time, unequal sigma: F = diag(g²/σ_j²), kappa = (σmax/σmin)².
    const sigma: Sigma4 = { A: 0.01, B: 0.02, C: 0.04, D: 0.01 };
    const res = fisherInformation({
      ...base,
      times: [5],
      observedSpecies: ['A', 'B', 'C'],
      sigma,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const g = 0.1 * 5 * Math.exp(-0.5);
    const diag = [g * g / 0.01 ** 2, g * g / 0.02 ** 2, g * g / 0.04 ** 2];
    for (let j = 0; j < 3; j++) {
      expectClose(res.value.matrix[j][j], diag[j], 1e-12);
      for (let v = 0; v < 3; v++) {
        if (v !== j) expect(res.value.matrix[j][v]).toBe(0);
      }
    }
    expect(res.value.rank).toBe(3);
    expectClose(res.value.conditionNumber, (0.04 / 0.01) ** 2, 1e-12); // exactly 16
    expectClose(
      res.value.logDeterminant,
      diag.reduce((acc, x) => acc + Math.log(x), 0),
      1e-12,
    );
    expect(res.value.identifiable).toBe(true);
    expect(res.value.logDeterminantValid).toBe(true);
  });

  it('parameter order permutation permutes the matrix and preserves rank/kappa/log-det', () => {
    const order = ['k3', 'k1', 'k2'];
    const perm = fisherInformation({ ...base, parameterIds: order });
    const ref = fisherInformation(base);
    expect(perm.ok && ref.ok).toBe(true);
    if (!perm.ok || !ref.ok) return;
    expect(perm.value.parameterIds).toEqual(order);
    const idx = order.map((id) => ['k1', 'k2', 'k3'].indexOf(id));
    for (let u = 0; u < 3; u++) {
      for (let v = 0; v < 3; v++) {
        expectClose(perm.value.matrix[u][v], ref.value.matrix[idx[u]][idx[v]], 1e-12);
      }
    }
    expect(perm.value.rank).toBe(ref.value.rank);
    expectClose(perm.value.conditionNumber, ref.value.conditionNumber, 1e-12);
    expectClose(perm.value.logDeterminant, ref.value.logDeterminant, 1e-12);
    expect(perm.value.identifiable).toBe(ref.value.identifiable);
    expect(perm.value.logDeterminantValid).toBe(true);
  });

  it('excludes the fixed parameter by default and rejects listing it explicitly', () => {
    const res = fisherInformation(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.parameterIds).not.toContain('kFixed');
    expectErr(
      fisherInformation({ ...base, parameterIds: ['k1', 'kFixed'] }),
      'FIT_CONFIG_INVALID',
    );
    // params must still cover the FULL model vector including the fixed parameter.
    expectErr(
      fisherInformation({ ...base, params: { k1: 0.1, k2: 0.1, k3: 0.1 } }),
      'PARAM_COUNT_MISMATCH',
    );
  });
});

describe('M11-B: condition number boundary around CONDITION_LIMIT = 1e8', () => {
  // Diagonal design: single time t=5, equal k and y0 => equal g; F = g²·diag(1/σ_j²).
  // Power-of-two sigma ratios give EXACT condition numbers after normalization.
  const diagConfig = (sigmaC: number): FisherInformationConfig => ({
    ...base,
    times: [5],
    observedSpecies: ['A', 'B', 'C'],
    sigma: { A: 1, B: 1, C: sigmaC, D: 1 },
  });

  it('kappa < 1e8 (exactly 2^26): identifiable, no ill-conditioning warning', () => {
    const res = fisherInformation(diagConfig(1 / 8192));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(3);
    expect(res.value.conditionNumber).toBe(2 ** 26); // 67108864 < 1e8, exact
    expect(res.value.identifiable).toBe(true);
    expect(res.value.logDeterminantValid).toBe(true);
    expect(Number.isFinite(res.value.logDeterminant)).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('条件数'))).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('秩亏'))).toBe(false);
  });

  it('kappa > 1e8 (exactly 2^28): NOT identifiable, explicit warning, score still finite', () => {
    const res = fisherInformation(diagConfig(1 / 16384));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(3);
    expect(res.value.conditionNumber).toBe(2 ** 28); // 268435456 > 1e8, exact
    expect(res.value.identifiable).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('条件数'))).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('秩亏'))).toBe(false);
    // Ill-conditioned but positive definite: the score exists, only the
    // identifiability flag is downgraded.
    expect(res.value.logDeterminantValid).toBe(true);
    expect(Number.isFinite(res.value.logDeterminant)).toBe(true);
  });

  it('kappa at the 1e8 boundary: flags stay consistent with the returned kappa', () => {
    const res = fisherInformation(diagConfig(1e-4));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const kappa = res.value.conditionNumber;
    expect(res.value.rank).toBe(3);
    expect(Math.abs(kappa / 1e8 - 1)).toBeLessThanOrEqual(1e-12);
    expect(res.value.identifiable).toBe(kappa < 1e8);
    expect(res.value.warnings.some((w) => w.includes('条件数'))).toBe(kappa >= 1e8);
    expect(res.value.logDeterminantValid).toBe(true);
  });

  it('rank-deficient 3-parameter design stays rank<n with infinite kappa (boundary-independent)', () => {
    // Observe only A: k2 and k3 are invisible => two exact zero rows/cols.
    const res = fisherInformation({
      ...base,
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rank).toBe(1);
    expect(res.value.matrix[1][1]).toBe(0);
    expect(res.value.matrix[2][2]).toBe(0);
    expect(res.value.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(res.value.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.logDeterminantValid).toBe(false);
    expect(res.value.identifiable).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('秩亏'))).toBe(true);
  });
});