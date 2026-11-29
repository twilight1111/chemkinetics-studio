/**
 * P6-3 Stage 2: Parametric BCa integration inside runBootstrap.
 *
 * Locks the engine contract:
 *   - includeBca defaults to false; the historical result shape is unchanged.
 *   - Enabling BCa never changes a percentile field for the same seed.
 *   - Progress is unified: total = nResamples + nJackknife.
 *   - A. WLS jackknife weights are index-aligned and drop exactly one entry.
 *   - B. Each deletion removes one scalar observation, keeps the time grid and
 *        never mutates the original dataset.
 *   - C. Any jackknife failure rejects BCa only; the percentile CI survives and
 *        the reason is traceable. No NaN/Infinity appears in official results.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  consecutiveFirstOrder,
  err,
  fitModel,
  generateSyntheticDataset,
  ok,
  runBootstrap,
  type BootstrapInput,
  type BootstrapParameterStats,
  type BootstrapResult,
  type ExperimentDataset,
  type FitConfig,
  type FitResult,
  type InitialState,
  type RefitFn,
} from '@/engine';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(opts?: { points?: number; noiseSd?: number }): {
  dataset: ExperimentDataset;
  fit: FitResult;
} {
  const count = opts?.points ?? 7;
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'bca-integration',
    tGrid: Array.from({ length: count }, (_, i) => i * 10),
    noiseSd: opts?.noiseSd ?? 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

function run(input: BootstrapInput, refit: RefitFn = fitModel): BootstrapResult {
  const res = runBootstrap(input, refit);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

function expectSamePercentile(a: BootstrapParameterStats, b: BootstrapParameterStats): void {
  expect(b.id).toBe(a.id);
  expect(b.unit).toBe(a.unit);
  expect(b.estimate).toBe(a.estimate);
  expect(b.n).toBe(a.n);
  expect(b.mean).toBe(a.mean);
  expect(b.standardError).toBe(a.standardError);
  expect(b.bias).toBe(a.bias);
  expect(b.min).toBe(a.min);
  expect(b.max).toBe(a.max);
  expect(b.boundHitRate).toBe(a.boundHitRate);
  if (a.ci === null) {
    expect(b.ci).toBeNull();
  } else {
    expect(b.ci).not.toBeNull();
    expect(b.ci?.[0]).toBe(a.ci[0]);
    expect(b.ci?.[1]).toBe(a.ci[1]);
  }
}

interface CapturedRefit {
  index: number;
  dataset: ExperimentDataset;
  config: FitConfig;
}

/** Real refits, while capturing every dataset/config handed to the jackknife. */
function capturingRefit(captured: CapturedRefit[]): RefitFn {
  return (ds, cfg) => {
    const idx = ds.meta?.jackknifeIndex;
    if (typeof idx === 'number') captured.push({ index: idx, dataset: ds, config: cfg });
    return fitModel(ds, cfg);
  };
}

describe('bootstrap BCa integration: backward compatibility', () => {
  it('defaults to includeBca=false: no bca/jackknife keys, historical assumptions', () => {
    const { dataset, fit } = fixture();
    const off = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 5, seed: 1 },
    });
    expect(off.status).toBe('completed');
    expect('jackknife' in off).toBe(false);
    expect('bcaMethod' in off).toBe(false);
    expect(off.assumptions).not.toContain('Parametric BCa');
    for (const p of off.parameters) expect('bca' in p).toBe(false);
  });

  it('explicit includeBca=false is identical to the default', () => {
    const { dataset, fit } = fixture();
    const a = run({ dataset, fit, config: { method: 'parametric', nResamples: 8, seed: 3 } });
    const b = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 8, seed: 3, includeBca: false },
    });
    expect(b.assumptions).toBe(a.assumptions);
    expect(b.replicates).toEqual(a.replicates);
    expect(b.parameters).toEqual(a.parameters);
  });

  it('rejects a non-boolean includeBca', () => {
    const { dataset, fit } = fixture();
    const res = runBootstrap(
      {
        dataset,
        fit,
        config: {
          method: 'parametric',
          nResamples: 5,
          seed: 1,
          includeBca: 'yes' as unknown as boolean,
        },
      },
      fitModel,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_CONFIG_INVALID');
  });
});

describe('bootstrap BCa integration: percentile isolation', () => {
  it('enabling BCa leaves every percentile field bit-for-bit identical', () => {
    const { dataset, fit } = fixture();
    const off = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: false },
    });
    const on = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: true },
    });
    expect(on.replicates).toEqual(off.replicates);
    expect(on.nAttempted).toBe(off.nAttempted);
    expect(on.nSuccessful).toBe(off.nSuccessful);
    expect(on.nFailed).toBe(off.nFailed);
    expect(on.successRate).toBe(off.successRate);
    expect(on.failureCounts).toEqual(off.failureCounts);
    expect(on.correlation).toEqual(off.correlation);
    expect(on.intervalsReliable).toBe(off.intervalsReliable);
    expect(on.reliability).toEqual(off.reliability);
    // Existing warnings are preserved in order; BCa warnings are appended.
    expect(on.warnings.slice(0, off.warnings.length)).toEqual(off.warnings);

    expect(on.parameters.map((p) => p.id)).toEqual(off.parameters.map((p) => p.id));
    for (let i = 0; i < off.parameters.length; i++) {
      const a = off.parameters[i];
      const b = on.parameters[i];
      if (!a || !b) throw new Error('parameter list mismatch');
      expectSamePercentile(a, b);
      expect('bca' in a).toBe(false);
      expect(b.bca).toBeDefined();
    }
    expect(on.assumptions.startsWith(off.assumptions)).toBe(true);
  });

  it('reports one unified progress: total = nResamples + nObservations', () => {
    const { dataset, fit } = fixture();
    const n = fit.residuals.length;
    expect(n).toBe(21);

    const onTicks: [number, number][] = [];
    runBootstrap(
      { dataset, fit, config: { method: 'parametric', nResamples: 6, seed: 5, includeBca: true } },
      fitModel,
      (completed, total) => onTicks.push([completed, total]),
    );
    expect(onTicks).toHaveLength(6 + n);
    expect(onTicks.every(([, total]) => total === 6 + n)).toBe(true);
    expect(onTicks.map(([completed]) => completed)).toEqual(
      Array.from({ length: 6 + n }, (_, i) => i + 1),
    );

    const offTicks: [number, number][] = [];
    runBootstrap(
      { dataset, fit, config: { method: 'parametric', nResamples: 6, seed: 5 } },
      fitModel,
      (completed, total) => offTicks.push([completed, total]),
    );
    expect(offTicks).toHaveLength(6);
    expect(offTicks.every(([, total]) => total === 6)).toBe(true);
  });
});

describe('bootstrap BCa integration: end-to-end', () => {
  it('computes a finite Parametric BCa interval covering the true parameters', () => {
    const { dataset, fit } = fixture();
    const r = run({
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 120, seed: 2026, includeBca: true },
    });
    expect(r.bcaMethod).toBe('parametric-bca');
    expect(r.jackknife).toBeDefined();
    expect(r.jackknife?.deletionUnit).toBe('observation');
    expect(r.jackknife?.nObservations).toBe(fit.residuals.length);
    expect(r.jackknife?.nSuccessful).toBe(fit.residuals.length);
    expect(r.jackknife?.valid).toBe(true);

    for (const p of r.parameters) {
      expect(p.bca?.status).toBe('ok');
      const b = p.bca;
      if (!b) throw new Error('missing bca');
      expect(b.ci).not.toBeNull();
      expect(b.z0).not.toBeNull();
      expect(b.acceleration).not.toBeNull();
      expect(b.rejectionReasons).toEqual([]);
      expect(b.adjustedAlpha?.[0]).toBeGreaterThan(0);
      expect(b.adjustedAlpha?.[1]).toBeLessThan(1);
      expect(b.adjustedAlpha?.[0]).toBeLessThan(b.adjustedAlpha?.[1] ?? 0);
    }
    const k1 = r.parameters.find((p) => p.id === 'k1');
    const k2 = r.parameters.find((p) => p.id === 'k2');
    if (!k1?.bca?.ci || !k2?.bca?.ci) throw new Error('missing BCa CI');
    expect(k1.bca.ci[0]).toBeLessThanOrEqual(0.08);
    expect(k1.bca.ci[1]).toBeGreaterThanOrEqual(0.08);
    expect(k2.bca.ci[0]).toBeLessThanOrEqual(0.025);
    expect(k2.bca.ci[1]).toBeGreaterThanOrEqual(0.025);
  });

  it('is reproducible for a fixed seed including jackknife and BCa', () => {
    const { dataset, fit } = fixture();
    const input: BootstrapInput = {
      dataset,
      fit,
      config: { method: 'parametric', nResamples: 20, seed: 77, includeBca: true },
    };
    const a = bootstrapUncertainty(input);
    const b = bootstrapUncertainty(input);
    if (!a.ok || !b.ok) throw new Error('expected ok results');
    const { elapsedMs: _ea, ...bodyA } = a.value;
    const { elapsedMs: _eb, ...bodyB } = b.value;
    expect(bodyB).toEqual(bodyA);
  });
});

describe('bootstrap BCa integration: A. WLS weight alignment', () => {
  it('drops exactly the deleted observation weight and keeps the rest unchanged', () => {
    const { dataset, fit: olsFit } = fixture();
    // Constant WLS weights share the OLS optimum; warm-start it from the OLS
    // estimate so this fixture tests weight alignment, not multi-start search.
    const wlsRes = fitModel(dataset, {
      modelId: 'consecutive-first-order',
      initialState: ic,
      weights: {
        mode: 'wls',
        bySpecies: {
          A: { kind: 'absolute', sigma: 0.01 },
          B: { kind: 'absolute', sigma: 0.01 },
          C: { kind: 'absolute', sigma: 0.01 },
        },
      },
      optimizer: { method: 'lm', initialParams: olsFit.params, multiStart: 1 },
    });
    if (!wlsRes.ok) throw new Error(wlsRes.error.message);
    const wfit = wlsRes.value;
    expect(wfit.weightMode).toBe('wls');
    const n = wfit.residuals.length;

    const snapshot = JSON.stringify(dataset);
    const captured: CapturedRefit[] = [];
    const on = run(
      {
        dataset,
        fit: wfit,
        config: { method: 'parametric', nResamples: 3, seed: 9, includeBca: true },
      },
      capturingRefit(captured),
    );
    if (on.status !== 'completed') {
      throw new Error(
        `WLS bootstrap not executed: ${String(on.notExecutedReason)}; warnings=${on.warnings.join(' | ')}`,
      );
    }
    expect(captured).toHaveLength(n);

    const expectedFor = (skip: number) =>
      wfit.residuals
        .map((r, j) => ({ t: r.t, species: r.species, weight: wfit.weightsUsed[j] }))
        .filter((_, j) => j !== skip);

    for (const c of captured) {
      const weights = c.config.weights;
      expect(weights?.mode).toBe('wls');
      const byObs = weights?.byObservation ?? [];
      const expected = expectedFor(c.index);
      expect(byObs).toHaveLength(expected.length);
      expect(byObs).toHaveLength(n - 1);
      byObs.forEach((o, k) => {
        const e = expected[k];
        if (!e) throw new Error('unexpected weight entry');
        expect(o.t).toBe(e.t);
        expect(o.species).toBe(e.species);
        expect(o.weight).toBe(e.weight);
        expect(Number.isFinite(o.weight)).toBe(true);
        expect(o.weight).toBeGreaterThan(0);
      });
    }

    // The deletion boundaries are all exercised: first, middle, last.
    const indices = captured.map((c) => c.index);
    for (const i of [0, Math.floor((n - 1) / 2), n - 1]) expect(indices).toContain(i);
    expect(JSON.stringify(dataset)).toBe(snapshot);
  });
});

describe('bootstrap BCa integration: B. jackknife dataset structure', () => {
  it('deletes one scalar observation, keeps the time grid and never mutates the input', () => {
    const { dataset, fit } = fixture();
    const snapshot = JSON.stringify(dataset);
    const captured: CapturedRefit[] = [];
    run(
      {
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 2, seed: 4, includeBca: true },
      },
      capturingRefit(captured),
    );
    expect(captured).toHaveLength(fit.residuals.length);

    for (const c of captured) {
      const residual = fit.residuals[c.index];
      if (!residual) throw new Error('missing residual');
      // Full ODE time grid: same point count and identical times.
      expect(c.dataset.points).toHaveLength(dataset.points.length);
      expect(c.dataset.points.map((p) => p.t)).toEqual(dataset.points.map((p) => p.t));

      const pi = dataset.points.findIndex((p) => p.t === residual.t);
      expect(pi).toBeGreaterThanOrEqual(0);
      const originalPoint = dataset.points[pi];
      const deletedPoint = c.dataset.points[pi];
      if (!originalPoint || !deletedPoint) throw new Error('missing point');
      // Target scalar removed; no zero fill.
      expect(deletedPoint.concentrations[residual.species]).toBeUndefined();
      // Every OTHER species at the same time is retained unchanged.
      const otherSpecies = dataset.species.filter((sp) => sp !== residual.species);
      expect(otherSpecies.length).toBeGreaterThan(0);
      for (const sp of otherSpecies) {
        expect(deletedPoint.concentrations[sp]).toBe(originalPoint.concentrations[sp]);
      }
      // All other time points are untouched.
      dataset.points.forEach((p, k) => {
        if (k !== pi) expect(c.dataset.points[k]).toEqual(p);
      });
      expect(c.dataset.meta?.jackknifeIndex).toBe(c.index);
    }
    expect(JSON.stringify(dataset)).toBe(snapshot);
  });
});

describe('bootstrap BCa integration: C. failure isolation', () => {
  it('a jackknife refit error rejects BCa only; percentile CI and reasons survive', () => {
    const { dataset, fit } = fixture();
    const failAt = 3;
    const double: RefitFn = (ds, cfg) => {
      if (ds.meta?.jackknifeIndex === failAt) {
        return err('SOLVER_DIVERGED', 'double: deletion refit failed');
      }
      return fitModel(ds, cfg);
    };
    const on = run(
      {
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 60, seed: 2026, includeBca: true },
      },
      double,
    );
    const off = run(
      {
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 60, seed: 2026, includeBca: false },
      },
      double,
    );

    expect(on.jackknife).toBeDefined();
    expect(on.jackknife?.valid).toBe(false);
    expect(on.jackknife?.nFailed).toBe(1);
    expect(on.jackknife?.failureCounts).toEqual({ SOLVER_DIVERGED: 1 });
    const failedRecord = on.jackknife?.records.find((r) => r.index === failAt);
    expect(failedRecord?.status).toBe('failed');
    expect(failedRecord?.failureCode).toBe('SOLVER_DIVERGED');

    for (let i = 0; i < on.parameters.length; i++) {
      const p = on.parameters[i];
      const o = off.parameters[i];
      if (!p || !o) throw new Error('parameter list mismatch');
      // Percentile is unaffected by the jackknife failure (D8).
      expectSamePercentile(o, p);
      expect(p.bca?.status).toBe('rejected');
      expect(p.bca?.ci).toBeNull();
      expect(p.bca?.rejectionReasons).toContain('jackknife-failure');
      // No NaN / Infinity in any officially reported number.
      const nums = [
        p.mean,
        p.standardError,
        p.bias,
        p.min,
        p.max,
        p.bca?.z0,
        p.bca?.acceleration,
      ];
      for (const v of nums) if (v !== null && v !== undefined) expect(Number.isFinite(v)).toBe(true);
      if (p.ci) {
        expect(Number.isFinite(p.ci[0])).toBe(true);
        expect(Number.isFinite(p.ci[1])).toBe(true);
      }
    }
  });

  it('a jackknife bound hit is recorded and rejects BCa without touching percentile', () => {
    const { dataset, fit } = fixture();
    const hitAt = 5;
    const lo = fit.boundsUsed.k1?.[0];
    if (lo === undefined) throw new Error('missing k1 bounds');
    const double: RefitFn = (ds, cfg) => {
      if (ds.meta?.jackknifeIndex === hitAt) {
        return ok({ ...fit, params: { ...fit.params, k1: lo } });
      }
      return fitModel(ds, cfg);
    };
    const on = run(
      {
        dataset,
        fit,
        config: { method: 'parametric', nResamples: 40, seed: 2026, includeBca: true },
      },
      double,
    );
    const rec = on.jackknife?.records.find((r) => r.index === hitAt);
    expect(rec?.status).toBe('failed');
    expect(rec?.failureReason).toBe('bound-hit');
    expect(rec?.boundHit).toBe(true);
    expect(on.jackknife?.boundHitObservations).toBe(1);
    for (const p of on.parameters) {
      expect(p.bca?.status).toBe('rejected');
      expect(p.bca?.ci).toBeNull();
      expect(p.bca?.rejectionReasons).toContain('jackknife-failure');
    }
  });
});
