/**
 * Parametric bootstrap core (phase 3 v1). These tests replace the former
 * NOT_IMPLEMENTED stub assertion with real behavior tests. Known-parameter
 * simulated data validates the statistics; a deterministic refit double
 * validates failure counting/classification without relying on random failures.
 */
import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { err, ok } from '../types/errors';
import type { ExperimentDataset, InitialState, SpeciesId } from '../types/data';
import type { FitResult, WeightConfig } from '../types/fitting';
import type { BootstrapConfig, BootstrapResult } from '../types/uncertainty';
import { bootstrapUncertainty, runBootstrap, type RefitFn } from './bootstrap';

const K1 = 0.08;
const K2 = 0.025;
const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const tGrid = Array.from({ length: 21 }, (_, i) => i * 3); // 0..60 s

function synthetic(
  noiseSd: number,
  seed: number,
  k: [number, number] = [K1, K2],
  species: SpeciesId[] = ['A', 'B', 'C'],
): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, k, {
    name: 'bootstrap-test',
    tGrid,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  const ds = res.value;
  if (species.length === 3) return ds;
  return {
    ...ds,
    species,
    points: ds.points.map((p) => {
      const c: Record<string, number> = {};
      for (const sp of species) {
        const v = p.concentrations[sp];
        if (v !== undefined) c[sp] = v;
      }
      return { t: p.t, concentrations: c };
    }),
  };
}

function fitOf(ds: ExperimentDataset, weights?: WeightConfig): FitResult {
  const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic, weights });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function run(ds: ExperimentDataset, f: FitResult, config: BootstrapConfig): BootstrapResult {
  const res = bootstrapUncertainty({ dataset: ds, fit: f, config });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function pstats(b: BootstrapResult, id: string) {
  const p = b.parameters.find((x) => x.id === id);
  if (!p) throw new Error(`missing parameter stats for ${id}`);
  return p;
}

function ciWidth(b: BootstrapResult, id: string): number {
  const p = pstats(b, id);
  if (!p.ci) throw new Error(`no CI for ${id}`);
  return p.ci[1] - p.ci[0];
}

describe('parametric bootstrap: low-noise data', () => {
  it('high success rate, narrow percentile CIs covering the true constants', () => {
    const ds = synthetic(0.002, 11);
    const f = fitOf(ds);
    expect(f.uncertainty.identifiable).toBe(true);
    const b = run(ds, f, { method: 'parametric', nResamples: 80, seed: 2026 });
    expect(b.status).toBe('completed');
    expect(b.nAttempted).toBe(80);
    expect(b.replicates).toHaveLength(80); // never silently dropped
    expect(b.nSuccessful).toBeGreaterThanOrEqual(70);
    expect(b.successRate).toBeGreaterThanOrEqual(0.9);
    expect(b.intervalsReliable).toBe(true);
    for (const [id, truth] of [
      ['k1', K1],
      ['k2', K2],
    ] as const) {
      const p = pstats(b, id);
      expect(p.ci).not.toBeNull();
      if (p.ci) {
        expect(p.ci[0]).toBeLessThanOrEqual(truth);
        expect(p.ci[1]).toBeGreaterThanOrEqual(truth);
      }
      expect(p.standardError).not.toBeNull();
      expect(p.n).toBe(b.nSuccessful);
    }
    expect(ciWidth(b, 'k1') / K1).toBeLessThan(0.2);
  });
});

describe('parametric bootstrap: high-noise data', () => {
  it('produces wider CIs than low noise and still covers the truth', () => {
    const dsLow = synthetic(0.002, 11);
    const dsHigh = synthetic(0.1, 12);
    const fHigh = fitOf(dsHigh);
    expect(fHigh.uncertainty.identifiable).toBe(true);
    const bLow = run(dsLow, fitOf(dsLow), { method: 'parametric', nResamples: 80, seed: 2026 });
    const bHigh = run(dsHigh, fHigh, { method: 'parametric', nResamples: 80, seed: 2026 });
    expect(ciWidth(bHigh, 'k1')).toBeGreaterThan(ciWidth(bLow, 'k1'));
    expect(ciWidth(bHigh, 'k2')).toBeGreaterThan(ciWidth(bLow, 'k2'));
    const p1 = pstats(bHigh, 'k1');
    if (p1.ci) {
      expect(p1.ci[0]).toBeLessThanOrEqual(K1);
      expect(p1.ci[1]).toBeGreaterThanOrEqual(K1);
    }
    expect(bHigh.replicates).toHaveLength(80);
  });
});

describe('parametric bootstrap: M03a rate constants close (k1 ~ k2)', () => {
  it('stays identifiable and both CIs cover the close truths', () => {
    const k: [number, number] = [0.05, 0.048];
    const ds = synthetic(0.005, 21, k);
    const f = fitOf(ds);
    expect(f.uncertainty.identifiable).toBe(true);
    const b = run(ds, f, { method: 'parametric', nResamples: 80, seed: 31 });
    expect(b.status).toBe('completed');
    for (const [id, truth] of [
      ['k1', k[0]],
      ['k2', k[1]],
    ] as const) {
      const p = pstats(b, id);
      expect(p.ci).not.toBeNull();
      if (p.ci) {
        expect(p.ci[0]).toBeLessThanOrEqual(truth);
        expect(p.ci[1]).toBeGreaterThanOrEqual(truth);
      }
    }
  });
});

describe('parametric bootstrap: M03b truly highly correlated (product-only)', () => {
  it('C-only data is identifiable yet strongly correlates k1/k2 (C is symmetric in the two rates)', () => {
    // Observing only the product C: C(t) is symmetric under k1 <-> k2, so the two
    // rates trade off along a narrow valley (local rho ~ -0.98). The model stays
    // locally identifiable (cond ~ 1e2 << 1e8); the bootstrap must reproduce that
    // strong negative correlation empirically. This is distinct from M03a (close
    // but well-separated rates observed in full), which is only mildly correlated.
    const ds = synthetic(0.01, 22, [K1, K2], ['C']);
    const f = fitOf(ds);
    expect(f.uncertainty.identifiable).toBe(true);
    const b = run(ds, f, { method: 'parametric', nResamples: 100, seed: 32 });
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBeGreaterThanOrEqual(90);
    expect(b.intervalsReliable).toBe(true);
    const rho = b.correlation.k1?.k2 ?? null;
    expect(rho).not.toBeNull();
    if (rho !== null) expect(Math.abs(rho)).toBeGreaterThan(0.8);
    for (const [id, truth] of [
      ['k1', K1],
      ['k2', K2],
    ] as const) {
      const p = pstats(b, id);
      expect(p.ci).not.toBeNull();
      if (p.ci) {
        expect(p.ci[0]).toBeLessThanOrEqual(truth);
        expect(p.ci[1]).toBeGreaterThanOrEqual(truth);
      }
    }
  });
});

describe('parametric bootstrap: unidentifiable model is refused at pre-check', () => {
  it('returns not-executed (distinct from failed) with no fabricated CIs', () => {
    // Two observations (A, B at one time) for two free parameters => n - p = 0.
    const analytical = consecutiveFirstOrder.analytical;
    if (!analytical) throw new Error('consecutiveFirstOrder must declare an analytical solution');
    const y = analytical(30, [1, 0, 0], [K1, K2]);
    const ds: ExperimentDataset = {
      id: 'unidentifiable',
      name: 'unidentifiable',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B'],
      points: [{ t: 30, concentrations: { A: y[0], B: y[1] } }],
      units: { time: 's', concentration: 'mol/L' },
    };
    const f = fitOf(ds);
    expect(f.uncertainty.identifiable).toBe(false);
    const b = run(ds, f, { method: 'parametric', nResamples: 50, seed: 1 });
    expect(b.status).toBe('not-executed');
    expect(b.notExecutedReason).toBe('unidentifiable');
    expect(b.nAttempted).toBe(0);
    expect(b.replicates).toHaveLength(0);
    expect(b.parameters).toHaveLength(0);
    expect(b.nFailed).toBe(0); // not-executed is NOT a replicate failure
    expect(b.intervalsReliable).toBe(false);
    expect(b.warnings.length).toBeGreaterThan(0);
  });
});

describe('parametric bootstrap: missing-data mask', () => {
  it('runs end-to-end with missing observations and covers the truth', () => {
    const full = synthetic(0.01, 41);
    const masked: ExperimentDataset = {
      ...full,
      points: full.points.map((p, i) =>
        i % 3 === 0 ? { t: p.t, concentrations: { A: p.concentrations.A } } : p,
      ),
    };
    const f = fitOf(masked);
    expect(f.observations.excludedMissing).toBeGreaterThan(0);
    expect(f.uncertainty.identifiable).toBe(true);
    const b = run(masked, f, { method: 'parametric', nResamples: 60, seed: 42 });
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBeGreaterThanOrEqual(50);
    const p = pstats(b, 'k1');
    if (p.ci) {
      expect(p.ci[0]).toBeLessThanOrEqual(K1);
      expect(p.ci[1]).toBeGreaterThanOrEqual(K1);
    }
  });
});

describe('parametric bootstrap: concentration/time units', () => {
  it('display units do not change the canonical bootstrap result', () => {
    const ds = synthetic(0.01, 51);
    const dsAlt: ExperimentDataset = {
      ...ds,
      units: { time: 'min', concentration: 'mmol/L' },
    };
    const cfg: BootstrapConfig = { method: 'parametric', nResamples: 60, seed: 52 };
    const b1 = run(ds, fitOf(ds), cfg);
    const b2 = run(dsAlt, fitOf(dsAlt), cfg);
    expect(b2.parameters).toEqual(b1.parameters);
    expect(b2.correlation).toEqual(b1.correlation);
    expect(b2.nSuccessful).toBe(b1.nSuccessful);
    expect(b2.replicates.map((r) => r.params)).toEqual(b1.replicates.map((r) => r.params));
  });
});

describe('parametric bootstrap: WLS uses the declared measurement sigma', () => {
  it('runs end-to-end under WLS and covers the truth', () => {
    const ds = synthetic(0.02, 111);
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.02 },
        B: { kind: 'absolute', sigma: 0.02 },
        C: { kind: 'absolute', sigma: 0.02 },
      },
    };
    const f = fitOf(ds, weights);
    expect(f.weightMode).toBe('wls');
    const b = run(ds, f, { method: 'parametric', nResamples: 60, seed: 112 });
    expect(b.status).toBe('completed');
    expect(b.nSuccessful).toBeGreaterThanOrEqual(50);
    const p = pstats(b, 'k1');
    if (p.ci) {
      expect(p.ci[0]).toBeLessThanOrEqual(K1);
      expect(p.ci[1]).toBeGreaterThanOrEqual(K1);
    }
  });
});

describe('parametric bootstrap: partial failures via a deterministic double', () => {
  const ds = synthetic(0.01, 61);
  const base = fitOf(ds);
  // Sequential call counter == replicate index (runBootstrap calls in order).
  function makeDouble(): RefitFn {
    let call = 0;
    return () => {
      const b = call++;
      if (b % 5 === 0) return err('FIT_NOT_CONVERGED', 'double: solver failure');
      if (b % 5 === 1)
        return ok({
          ...base,
          converged: false,
          optimization: { ...base.optimization, termination: 'max-iterations' },
        });
      if (b % 5 === 2) return ok({ ...base, quality: { ...base.quality, status: 'invalid' } });
      if (b % 5 === 3)
        return ok({ ...base, params: { ...base.params, k1: base.boundsUsed.k1[0] } });
      return ok(base);
    };
  }

  it('counts and classifies every failure; flags bound-hits without calling them failures', () => {
    const res = runBootstrap({ dataset: ds, fit: base, config: { method: 'parametric', nResamples: 50, seed: 7 } }, makeDouble());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const b = res.value;
    expect(b.nAttempted).toBe(50);
    expect(b.replicates).toHaveLength(50); // no silent discard
    expect(b.nSuccessful).toBe(20);
    expect(b.nFailed).toBe(30);
    expect(b.successRate).toBeCloseTo(0.4, 12);
    expect(b.failureCounts).toEqual({
      FIT_NOT_CONVERGED: 10,
      'not-converged': 10,
      'invalid-quality': 10,
    });
    // The 10 bound-hit replicates are successes, flagged separately.
    const boundSuccess = b.replicates.filter((r) => r.status === 'success' && r.boundHit);
    expect(boundSuccess).toHaveLength(10);
    expect(boundSuccess.every((r) => r.boundHitParams.includes('k1'))).toBe(true);
    expect(pstats(b, 'k1').boundHitRate).toBeCloseTo(0.5, 12);
    expect(b.intervalsReliable).toBe(false);
    // Default minSuccessful = 30 > 20 successful => CIs suppressed, not fabricated.
    expect(pstats(b, 'k1').ci).toBeNull();
    expect(b.warnings.some((w) => w.includes('成功抽样数 20'))).toBe(true);
    expect(b.warnings.some((w) => w.includes('触界'))).toBe(true);
  });

  it('emits CIs above minSuccessful but flags them unreliable when success-rate is low', () => {
    const res = runBootstrap(
      { dataset: ds, fit: base, config: { method: 'parametric', nResamples: 50, seed: 7, minSuccessful: 10 } },
      makeDouble(),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const b = res.value;
    expect(b.nSuccessful).toBe(20);
    expect(pstats(b, 'k1').ci).not.toBeNull(); // 20 >= 10
    expect(b.intervalsReliable).toBe(false); // successRate 0.4 < 0.9
    expect(b.warnings.some((w) => w.includes('成功率'))).toBe(true);
  });
});

describe('parametric bootstrap: reproducibility', () => {
  it('same master seed reproduces the result bit-for-bit (excluding elapsedMs)', () => {
    const ds = synthetic(0.01, 71);
    const f = fitOf(ds);
    const cfg: BootstrapConfig = { method: 'parametric', nResamples: 60, seed: 1234 };
    const b1 = run(ds, f, cfg);
    const b2 = run(ds, f, cfg);
    const strip = (b: BootstrapResult) => {
      const { elapsedMs, ...rest } = b;
      void elapsedMs;
      return rest;
    };
    expect(strip(b2)).toEqual(strip(b1));
  });

  it('a different master seed changes the replicate draws', () => {
    const ds = synthetic(0.01, 71);
    const f = fitOf(ds);
    const b1 = run(ds, f, { method: 'parametric', nResamples: 40, seed: 1234 });
    const b2 = run(ds, f, { method: 'parametric', nResamples: 40, seed: 5678 });
    expect(b2.replicates.map((r) => r.params)).not.toEqual(b1.replicates.map((r) => r.params));
  });
});

describe('parametric bootstrap: distinct from the P2 local approximation', () => {
  it('labels the distinction and keeps bootstrap CIs separate from local ci95', () => {
    const ds = synthetic(0.02, 81);
    const f = fitOf(ds);
    const b = run(ds, f, { method: 'parametric', nResamples: 60, seed: 82 });
    expect(b.assumptions).toContain('局部正态近似');
    expect(b.assumptions).toContain('不可混为一谈');
    expect(b.assumptions).toContain('不是无条件可靠');
    expect(pstats(b, 'k1').ci).not.toBeNull();
    expect(f.uncertainty.params.k1.ci95).not.toBeNull();
  });
});

describe('parametric bootstrap: progress feedback', () => {
  it('reports completed/total after every replicate', () => {
    const ds = synthetic(0.01, 101);
    const f = fitOf(ds);
    const calls: [number, number][] = [];
    const res = bootstrapUncertainty(
      { dataset: ds, fit: f, config: { method: 'parametric', nResamples: 20, seed: 1 } },
      (c, t) => calls.push([c, t]),
    );
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(20);
    expect(calls[0]).toEqual([1, 20]);
    expect(calls[19]).toEqual([20, 20]);
  });
});

describe('parametric bootstrap: configuration validation', () => {
  const ds = synthetic(0.01, 91);
  const f = fitOf(ds);
  const bad: [string, BootstrapConfig][] = [
    ['nResamples 0', { method: 'parametric', nResamples: 0, seed: 1 }],
    ['nResamples fractional', { method: 'parametric', nResamples: 1.5, seed: 1 }],
    ['seed fractional', { method: 'parametric', nResamples: 10, seed: 1.5 }],
    ['confidence 0', { method: 'parametric', nResamples: 10, seed: 1, confidence: 0 }],
    ['confidence 1', { method: 'parametric', nResamples: 10, seed: 1, confidence: 1 }],
    ['minSuccessful 1', { method: 'parametric', nResamples: 10, seed: 1, minSuccessful: 1 }],
    ['warnSuccessRate 0', { method: 'parametric', nResamples: 10, seed: 1, warnSuccessRate: 0 }],
    ['refit.multiStart 0', { method: 'parametric', nResamples: 10, seed: 1, refit: { multiStart: 0 } }],
    ['refit.multiStart 21', { method: 'parametric', nResamples: 10, seed: 1, refit: { multiStart: 21 } }],
  ];
  it.each(bad)('rejects %s', (_label, config) => {
    const res = bootstrapUncertainty({ dataset: ds, fit: f, config });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('FIT_CONFIG_INVALID');
  });

  it('reserves the residual method as NOT_IMPLEMENTED', () => {
    const res = bootstrapUncertainty({
      dataset: ds,
      fit: f,
      config: { method: 'residual', nResamples: 10, seed: 1 },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
  });
});

describe('parametric bootstrap: single-parameter A -> B (first-order-decay)', () => {
  // The original A -> B fit uses bounded Brent; the bootstrap refits through the
  // general LM path (fitModel with method 'lm'). This exercises the nFree = 1
  // branch end-to-end: noise scale (n - 1), warm-start refit, bound-hit in log
  // space, percentile CI and reproducibility.
  const icAB: InitialState = { t0: 0, values: { A: 1, B: 0 } };
  const kTrue = 0.1;
  function dataAB(seed: number): ExperimentDataset {
    const res = generateSyntheticDataset(firstOrderDecay, icAB, [kTrue], {
      name: 'boot-ab',
      tGrid,
      noiseSd: 0.01,
      relativeNoise: false,
      seed,
    });
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  }
  it('refits via LM, covers the true k, and reproduces bit-for-bit', () => {
    const ds = dataAB(301);
    const fr = fitModel(ds, { modelId: 'first-order-decay', initialState: icAB });
    expect(fr.ok).toBe(true);
    if (!fr.ok) return;
    const f = fr.value;
    expect(f.uncertainty.identifiable).toBe(true);
    expect(f.uncertainty.nFree).toBe(1);
    const cfg: BootstrapConfig = { method: 'parametric', nResamples: 60, seed: 302 };
    const b = run(ds, f, cfg);
    expect(b.status).toBe('completed');
    expect(b.nAttempted).toBe(60);
    expect(b.nSuccessful).toBeGreaterThanOrEqual(50);
    expect(b.intervalsReliable).toBe(true);
    const p = pstats(b, 'k');
    expect(p.ci).not.toBeNull();
    if (p.ci) {
      expect(p.ci[0]).toBeLessThanOrEqual(kTrue);
      expect(p.ci[1]).toBeGreaterThanOrEqual(kTrue);
    }
    const b2 = run(ds, f, cfg);
    expect(b2.replicates.map((r) => r.params)).toEqual(b.replicates.map((r) => r.params));
  });
});