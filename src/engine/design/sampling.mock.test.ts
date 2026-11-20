import { describe, expect, it, vi } from 'vitest';
import { ok } from '../types/errors';
import type { KineticModel } from '../types/model';
import type { EngineErrorCode } from '../types/errors';

/**
 * Deterministic TEST-ONLY model (never added to the production registry),
 * same construction as the P4-1 fisher.threeParam.test.ts mock: three
 * independent decays A,B,C plus pooled product D; k1,k2,k3 free (logScale),
 * kFixed fixed:true and unused. Used to verify that P4-2 excludes fixed
 * parameters from the design objective exactly as P4-1 does.
 */
const testModel = vi.hoisted((): KineticModel => ({
  id: 'test-three-param-sampling',
  name: 'Test-only three-parameter model (sampling)',
  description: 'Deterministic mock for P4-2 fixed-parameter exclusion; not a production model.',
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

import { optimizeSampling, type SamplingDesignConfig } from './sampling';
import { fisherInformation } from '../uncertainty/fisher';

const base: SamplingDesignConfig = {
  modelId: 'test-three-param-sampling',
  initialState: { t0: 0, values: { A: 1, B: 1, C: 1, D: 0 } },
  params: { k1: 0.1, k2: 0.1, k3: 0.1, kFixed: 1 },
  observedSpecies: ['A', 'B', 'C', 'D'],
  sigma: { A: 0.01, B: 0.01, C: 0.01, D: 0.01 },
  tRange: [0, 60],
  budget: 4,
  candidateCount: 31,
};

function expectErr(res: ReturnType<typeof optimizeSampling>, code: EngineErrorCode): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

describe('M12-D (mock model): fixed parameters are excluded from the design objective', () => {
  it('optimizes over the 3 free parameters only; kFixed never enters the matrix', () => {
    const res = optimizeSampling(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.parameterIds).toEqual(['k1', 'k2', 'k3']);
    expect(res.value.diagnostics.parameterIds).not.toContain('kFixed');
    expect(res.value.fisher.nParameters).toBe(3);
    expect(res.value.fisher.matrix.length).toBe(3);
    expect(res.value.fisher.matrix[0].length).toBe(3);
    expect(res.value.fisher.rank).toBe(3);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expect(Number.isFinite(res.value.criterion)).toBe(true);
    expect(res.value.times.length).toBe(4);
  });

  it('rejects explicitly listing the fixed parameter in parameterIds', () => {
    expectErr(optimizeSampling({ ...base, parameterIds: ['k1', 'kFixed'] }), 'FIT_CONFIG_INVALID');
  });

  it('still requires the full nominal parameter vector including the fixed parameter', () => {
    expectErr(
      optimizeSampling({ ...base, params: { k1: 0.1, k2: 0.1, k3: 0.1 } }),
      'PARAM_COUNT_MISMATCH',
    );
  });

  it('free-parameter permutation preserves the objective value', () => {
    const a = optimizeSampling(base);
    const b = optimizeSampling({ ...base, parameterIds: ['k3', 'k1', 'k2'] });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.diagnostics.parameterIds).toEqual(['k3', 'k1', 'k2']);
    expect(b.value.times).toEqual(a.value.times);
    expect(Math.abs(b.value.criterion - a.value.criterion)).toBeLessThanOrEqual(
      1e-10 * Math.max(1, Math.abs(a.value.criterion)),
    );
  });

  it('full-rank 3-parameter optimization is at least as good as its baseline', () => {
    const res = optimizeSampling(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.baseline.logDeterminantValid).toBe(true);
    expect(res.value.baseline.times.length).toBe(4);
    expect(res.value.improvementOverBaseline).not.toBeNull();
    const imp = res.value.improvementOverBaseline as number;
    expect(imp).toBeGreaterThanOrEqual(
      -1e-9 * Math.max(1, Math.abs(res.value.baseline.logDeterminant)),
    );
  });

  it('final design re-evaluation matches a fresh P4-1 call under the same mock', () => {
    const res = optimizeSampling(base);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fresh = fisherInformation({
      modelId: base.modelId,
      initialState: base.initialState,
      params: base.params,
      observedSpecies: base.observedSpecies,
      sigma: base.sigma,
      times: res.value.times,
    });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(res.value.fisher).toEqual(fresh.value);
    expect(res.value.criterion).toBe(fresh.value.logDeterminant);
  });

  it('is deterministic across repeated runs', () => {
    const r1 = optimizeSampling(base);
    const r2 = optimizeSampling(base);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });
});