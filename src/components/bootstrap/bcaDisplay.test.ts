/**
 * P6-3 Stage 3: UI-side display mapping for the three interval methods.
 * Pure functions only (no DOM): component acceptance is covered by the real
 * browser pass; here we lock the mapping to engine values.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  consecutiveFirstOrder,
  err,
  fitModel,
  generateSyntheticDataset,
  runBootstrap,
  type BootstrapInput,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';
import {
  BCA_DISCLOSURE,
  BCA_REJECTION_LABEL,
  JACKKNIFE_FAILURE_LABEL,
  buildMethodRows,
  collectRejectionReasons,
  hasRejectedBca,
} from './bcaDisplay';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'bca-display',
    tGrid: Array.from({ length: 7 }, (_, i) => i * 10),
    noiseSd: 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

function run(input: BootstrapInput): BootstrapResult {
  const res = bootstrapUncertainty(input);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

describe('bcaDisplay: disclosure and labels', () => {
  it('discloses the six Parametric BCa assumptions, including "not classical BCa"', () => {
    expect(BCA_DISCLOSURE).toHaveLength(6);
    const text = BCA_DISCLOSURE.join('\n');
    expect(text).toContain('参数化重采样');
    expect(text).toContain('z₀');
    expect(text).toContain('acceleration');
    expect(text).toContain('(t, species)');
    expect(text).toContain('模型结构和噪声假设');
    expect(text).toContain('不是经典非参数 BCa');
    expect(text).toContain('不是不依赖模型假设');
  });

  it('labels every machine-readable rejection reason and jackknife failure', () => {
    const reasons = [
      'insufficient-successful',
      'non-finite-bootstrap',
      'zero-proportion',
      'jackknife-failure',
      'degenerate-acceleration',
      'non-finite-acceleration',
      'adjusted-alpha-invalid',
      'inverted-interval',
      'non-finite-interval',
    ] as const;
    for (const r of reasons) expect(BCA_REJECTION_LABEL[r]).toBeTruthy();
    for (const r of ['fit-error', 'not-converged', 'invalid-quality', 'bound-hit']) {
      expect(JACKKNIFE_FAILURE_LABEL[r]).toBeTruthy();
    }
  });
});

describe('bcaDisplay: three-method rows', () => {
  it('maps Wald / percentile / BCa and diagnostics exactly to engine values', () => {
    const { dataset, fit } = fixture();
    const result = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: true },
    });
    expect(result.status).toBe('completed');
    const rows = buildMethodRows(fit, result);
    expect(rows).toHaveLength(result.parameters.length);
    rows.forEach((row, i) => {
      const p = result.parameters[i];
      if (!p) throw new Error('missing parameter');
      expect(row.id).toBe(p.id);
      expect(row.unit).toBe(p.unit);
      expect(row.estimate).toBe(p.estimate);
      expect(row.waldCi).toEqual(fit.uncertainty.params[p.id]?.ci95 ?? null);
      expect(row.percentileCi).toBe(p.ci);
      expect(row.bcaStatus).toBe(p.bca?.status);
      expect(row.bcaCi).toBe(p.bca?.ci ?? null);
      expect(row.z0).toBe(p.bca?.z0 ?? null);
      expect(row.acceleration).toBe(p.bca?.acceleration ?? null);
      expect(row.adjustedAlpha).toBe(p.bca?.adjustedAlpha ?? null);
      expect(row.rejectionReasons).toEqual(p.bca?.rejectionReasons ?? []);
    });
    expect(hasRejectedBca(result)).toBe(false);
    expect(collectRejectionReasons(result)).toEqual([]);
  });

  it('includeBca=false yields BCa placeholders but a valid percentile interval', () => {
    const { dataset, fit } = fixture();
    const result = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: false },
    });
    const rows = buildMethodRows(fit, result);
    for (const row of rows) {
      expect(row.bcaStatus).toBe('not-computed');
      expect(row.bcaCi).toBeNull();
      expect(row.z0).toBeNull();
      expect(row.acceleration).toBeNull();
      expect(row.adjustedAlpha).toBeNull();
      expect(row.percentileCi).not.toBeNull();
    }
  });

  it('a jackknife failure rejects BCa only; percentile and Wald survive', () => {
    const { dataset, fit } = fixture();
    const res = runBootstrap(
      {
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: true },
      },
      (ds, cfg) => {
        const idx = ds.meta?.jackknifeIndex;
        if (typeof idx === 'number' && idx === 3) {
          return err('SOLVER_DIVERGED', 'forced jackknife failure');
        }
        return fitModel(ds, cfg);
      },
    );
    if (!res.ok) throw new Error(res.error.message);
    const result = res.value;
    expect(result.jackknife?.valid).toBe(false);
    expect(result.jackknife?.nFailed).toBe(1);
    const rows = buildMethodRows(fit, result);
    for (const row of rows) {
      expect(row.bcaStatus).toBe('rejected');
      expect(row.bcaCi).toBeNull();
      expect(row.rejectionReasons).toContain('jackknife-failure');
      expect(row.percentileCi).not.toBeNull();
      expect(row.waldCi).not.toBeNull();
    }
    expect(hasRejectedBca(result)).toBe(true);
    expect(collectRejectionReasons(result)).toEqual(['jackknife-failure']);
  });

  it('not-executed refuses BCa without fabricating rows and keeps Wald available', () => {
    const { dataset, fit } = fixture();
    const notConverged: FitResult = { ...fit, converged: false };
    const result = run({
      dataset,
      fit: notConverged,
      config: { method: 'parametric', nResamples: 10, seed: 1, includeBca: true },
    });
    expect(result.status).toBe('not-executed');
    const rows = buildMethodRows(fit, result);
    expect(rows).toHaveLength(Object.keys(fit.params).length);
    for (const row of rows) {
      expect(row.percentileCi).toBeNull();
      expect(row.bcaCi).toBeNull();
      expect(row.bcaStatus).toBe('not-computed');
      expect(row.waldCi).toEqual(fit.uncertainty.params[row.id]?.ci95 ?? null);
    }
    expect(hasRejectedBca(result)).toBe(false);
  });
});
