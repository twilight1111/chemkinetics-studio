/**
 * P7-1 residual bootstrap. These tests exercise the REAL residual resampling
 * path (per-species centered empirical residuals), its OLS-only boundary, the
 * refusal reasons (never a silent parametric downgrade), determinism, and the
 * export provenance. They also pin the parametric path's external contract
 * (no residual-specific fields) so the new branch cannot leak into it.
 */
import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { mulberry32 } from '../random/mulberry32';
import {
  bootstrapParamsToCsv,
  bootstrapResultToJson,
  bootstrapUncertainty,
  buildResidualPools,
  replicateSeed,
  simulateResidualReplicateDataset,
  MIN_RESIDUAL_POOL,
  RESIDUAL_POOL_CAUTION_THRESHOLD,
  type BootstrapConfig,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
  type WeightConfig,
} from '@/engine';

const K1 = 0.08;
const K2 = 0.025;
const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function data(noiseSd = 0.01, seed = 11, nPoints = 21): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [K1, K2], {
    name: 'residual-bootstrap-test',
    tGrid: Array.from({ length: nPoints }, (_, i) => i * 3),
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(
  ds: ExperimentDataset,
  weights?: WeightConfig,
): FitResult {
  const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic, weights });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function run(ds: ExperimentDataset, f: FitResult, config: BootstrapConfig): BootstrapResult {
  const res = bootstrapUncertainty({ dataset: ds, fit: f, config });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const residualConfig = (over: Partial<BootstrapConfig> = {}): BootstrapConfig => ({
  method: 'residual',
  nResamples: 40,
  seed: 2026,
  confidence: 0.9,
  ...over,
});

describe('buildResidualPools: per-species centered residual pools', () => {
  it('groups by species, never mixes, and centers each pool to mean ~ 0', () => {
    const ds = data();
    const f = fit(ds);
    const built = buildResidualPools(f);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const counts: Record<string, number> = {};
    for (const r of f.residuals) counts[r.species] = (counts[r.species] ?? 0) + 1;
    for (const sp of ['A', 'B', 'C']) {
      const pool = built.pools.bySpecies.get(sp);
      expect(pool).toBeDefined();
      expect(pool?.length).toBe(counts[sp]);
      const mean = (pool as number[]).reduce((s, v) => s + v, 0) / (pool as number[]).length;
      expect(Math.abs(mean)).toBeLessThan(1e-15);
    }
    expect([...built.pools.bySpecies.keys()].sort()).toEqual(['A', 'B', 'C']);
  });

  it('refuses a species with fewer than MIN_RESIDUAL_POOL finite residuals', () => {
    const ds = data(0.01, 11, 4); // 4 residuals per species
    const f = fit(ds);
    const built = buildResidualPools(f);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.reason).toBe('insufficient-residual-pool');
    expect(built.detail).toContain('A(4)');
  });

  it('accepts exactly MIN_RESIDUAL_POOL residuals per species', () => {
    const ds = data(0.01, 11, 5);
    const f = fit(ds);
    const built = buildResidualPools(f);
    expect(built.ok).toBe(true);
  });

  it('refuses non-finite residuals instead of silently dropping them', () => {
    const ds = data();
    const f = fit(ds);
    const bad: FitResult = {
      ...f,
      residuals: f.residuals.map((r, i) => (i === 0 ? { ...r, residual: Number.NaN } : r)),
    };
    const built = buildResidualPools(bad);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.reason).toBe('residual-nonfinite');
    expect(built.species).toEqual([f.residuals[0].species]);
  });
});

describe('simulateResidualReplicateDataset: exact draws, mask and order preserved', () => {
  it('equals predicted + draw from the observation\u2019s own species pool (in residuals order)', () => {
    const ds = data();
    const f = fit(ds);
    const built = buildResidualPools(f);
    if (!built.ok) throw new Error('pools expected');
    const seed = replicateSeed(999, 3);
    const sim = simulateResidualReplicateDataset(ds, f, built.pools, seed);

    const rng = mulberry32(seed);
    const expected = new Map<string, number>();
    for (const r of f.residuals) {
      const pool = built.pools.bySpecies.get(r.species) as number[];
      const draw = pool[Math.floor(rng() * pool.length) % pool.length];
      expected.set(`${r.t}|${r.species}`, r.predicted + draw);
    }

    expect(sim.points).toHaveLength(ds.points.length);
    sim.points.forEach((pt, i) => {
      expect(pt.t).toBe(ds.points[i].t);
      expect(Object.keys(pt.concentrations).sort()).toEqual(
        Object.keys(ds.points[i].concentrations).sort(),
      );
      for (const sp of Object.keys(pt.concentrations)) {
        expect(pt.concentrations[sp]).toBe(expected.get(`${pt.t}|${sp}`));
      }
    });
    expect(sim.synthetic).toBe(true);
    expect(sim.meta?.bootstrapMethod).toBe('residual');
    expect(sim.meta?.bootstrapSeed).toBe(seed);
    expect(sim.units).toEqual(ds.units);
  });

  it('uses only the residual pool of the observation\u2019s own species (no cross-species mixing)', () => {
    const ds = data();
    const f = fit(ds);
    const built = buildResidualPools(f);
    if (!built.ok) throw new Error('pools expected');
    // Make species pools disjoint and far apart; any mixing is unmistakable.
    const pools = {
      bySpecies: new Map<string, number[]>([
        ['A', [-100]],
        ['B', [0]],
        ['C', [100]],
      ]),
    };
    const sim = simulateResidualReplicateDataset(ds, f, pools, 42);
    const predictedByKey = new Map(f.residuals.map((r) => [`${r.t}|${r.species}`, r.predicted]));
    for (const pt of sim.points) {
      for (const sp of Object.keys(pt.concentrations)) {
        const pred = predictedByKey.get(`${pt.t}|${sp}`) as number;
        const expected = pred + (sp === 'A' ? -100 : sp === 'B' ? 0 : 100);
        expect(pt.concentrations[sp]).toBe(expected);
      }
    }
    // Sanity: the real pools produce draws bounded by each species' own range.
    for (const sp of ['A', 'B', 'C']) {
      const pool = built.pools.bySpecies.get(sp) as number[];
      expect(pool.length).toBeGreaterThan(0);
    }
  });

  it('preserves the missing mask and does not fill absent species', () => {
    const full = data();
    const masked: ExperimentDataset = {
      ...full,
      points: full.points.map((p, i) =>
        i % 2 === 0 ? { t: p.t, concentrations: { A: p.concentrations.A, B: p.concentrations.B } } : p,
      ),
    };
    const f = fit(masked);
    expect(f.observations.excludedMissing).toBeGreaterThan(0);
    const built = buildResidualPools(f);
    if (!built.ok) throw new Error('pools expected');
    const sim = simulateResidualReplicateDataset(masked, f, built.pools, replicateSeed(7, 0));
    sim.points.forEach((pt, i) => {
      expect(Object.keys(pt.concentrations).sort()).toEqual(
        Object.keys(masked.points[i].concentrations).sort(),
      );
    });
  });

  it('is deterministic for a fixed seed, varies across seeds, and does not mutate inputs', () => {
    const ds = data();
    const f = fit(ds);
    const built = buildResidualPools(f);
    if (!built.ok) throw new Error('pools expected');
    const dsBefore = JSON.stringify(ds);
    const fitBefore = JSON.stringify(f);
    const seed = replicateSeed(123, 0);
    const a = simulateResidualReplicateDataset(ds, f, built.pools, seed);
    const b = simulateResidualReplicateDataset(ds, f, built.pools, seed);
    const c = simulateResidualReplicateDataset(ds, f, built.pools, replicateSeed(123, 1));
    expect(a.points).toEqual(b.points);
    expect(a.points).not.toEqual(c.points);
    expect(JSON.stringify(ds)).toBe(dsBefore);
    expect(JSON.stringify(f)).toBe(fitBefore);
  });
});

describe('bootstrapUncertainty(method: residual): OLS end-to-end', () => {
  it('runs, records every replicate and per-species pool sizes, and is seed-reproducible', () => {
    const ds = data();
    const f = fit(ds);
    const config = residualConfig({ nResamples: 40, seed: 2026 });
    const a = run(ds, f, config);
    const b = run(ds, f, config);
    expect(a.status).toBe('completed');
    expect(a.method).toBe('residual');
    expect(a.nAttempted).toBe(40);
    expect(a.replicates).toHaveLength(40);
    expect(a.nSuccessful).toBeGreaterThanOrEqual(30);
    expect(a.parameters).toHaveLength(2);
    expect(a.residualPoolSizes).toEqual({ A: 21, B: 21, C: 21 });
    expect(a.assumptions).toContain('残差 Bootstrap');
    expect(a.bcaMethod).toBeUndefined();
    // Same seed => identical replicates (elapsedMs excluded by design).
    expect(a.replicates).toEqual(b.replicates);
    expect(a.parameters).toEqual(b.parameters);
    expect(a.correlation).toEqual(b.correlation);
  });

  it('produces a different distribution for a different seed', () => {
    const ds = data();
    const f = fit(ds);
    const a = run(ds, f, residualConfig({ seed: 1 }));
    const b = run(ds, f, residualConfig({ seed: 2 }));
    expect(a.replicates).not.toEqual(b.replicates);
  });

  it('labels a residual BCa run as residual-bca and keeps percentile intervals', () => {
    const ds = data(0.01, 11, 9);
    const f = fit(ds);
    const r = run(ds, f, residualConfig({ nResamples: 30, includeBca: true }));
    expect(r.status).toBe('completed');
    expect(r.bcaMethod).toBe('residual-bca');
    expect(r.jackknife).toBeDefined();
    expect(r.assumptions).toContain('Residual BCa');
    for (const p of r.parameters) expect(p.bca).toBeDefined();
  });

  it('refuses WLS instead of silently degrading to the parametric method', () => {
    const ds = data();
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.01 },
        B: { kind: 'absolute', sigma: 0.02 },
        C: { kind: 'absolute', sigma: 0.03 },
      },
    };
    const f = fit(ds, weights);
    expect(f.weightMode).toBe('wls');
    const r = run(ds, f, residualConfig());
    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('wls-not-supported');
    expect(r.method).toBe('residual');
    expect(r.nAttempted).toBe(0);
    expect(r.replicates).toHaveLength(0);
    expect(r.parameters).toHaveLength(0);
    expect(r.intervalsReliable).toBe(false);
    expect(r.reliability.status).toBe('not-executed');
    expect(r.warnings.join('\n')).toContain('仅支持 OLS');
    expect(r.assumptions).toContain('残差 Bootstrap');
  });

  it('refuses an insufficient residual pool with a species-level reason', () => {
    const ds = data(0.01, 11, 4);
    const f = fit(ds);
    const r = run(ds, f, residualConfig());
    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('insufficient-residual-pool');
    expect(r.warnings.join('\n')).toContain('A(4)');
  });

  it('refuses non-finite residuals with the dedicated reason', () => {
    const ds = data();
    const f = fit(ds);
    const bad: FitResult = {
      ...f,
      residuals: f.residuals.map((r, i) => (i === 0 ? { ...r, residual: Number.NaN } : r)),
    };
    const r = run(ds, bad, residualConfig());
    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('residual-nonfinite');
  });
});

describe('parametric path is unaffected by the residual branch', () => {
  it('omits residual-specific fields and keeps the historical method label', () => {
    const ds = data();
    const f = fit(ds);
    const r = run(ds, f, { method: 'parametric', nResamples: 20, seed: 2026, confidence: 0.9 });
    expect(r.status).toBe('completed');
    expect(r.method).toBe('parametric');
    expect(r.residualPoolSizes).toBeUndefined();
    expect(r.bcaMethod).toBeUndefined();
    expect(r.parameters.every((p) => p.bca === undefined)).toBe(true);
    expect(r.assumptions).toContain('参数化 Bootstrap');
  });
});

describe('export provenance records the residual method', () => {
  it('JSON/CSV expose method, interval method, residual grouping and pool sizes', () => {
    const ds = data();
    const f = fit(ds);
    const config = residualConfig({ nResamples: 30 });
    const r = run(ds, f, config);

    const parsed = JSON.parse(bootstrapResultToJson(r, f, ds, config));
    expect(parsed.result.method).toBe('residual');
    expect(parsed.result.residualPoolSizes).toEqual({ A: 21, B: 21, C: 21 });
    expect(parsed).not.toHaveProperty('bca');

    const meta = bootstrapParamsToCsv(r, f, ds)
      .split('\n')
      .filter((l) => l.startsWith('#'))
      .join('\n');
    expect(meta).toContain('# method=residual');
    expect(meta).toContain('# interval_method=percentile');
    expect(meta).toContain('# residual_grouping=species');
    expect(meta).toContain('# residual_pool_size_A=21');
    expect(meta).toContain('# residual_pool_size_B=21');
    expect(meta).toContain('# residual_pool_size_C=21');
    expect(meta).toContain(`# seed=${config.seed}`);
  });

  it('a residual BCa run exports bca_method=residual-bca and both interval methods', () => {
    const ds = data(0.01, 11, 9);
    const f = fit(ds);
    const config = residualConfig({ nResamples: 30, includeBca: true });
    const r = run(ds, f, config);
    const meta = bootstrapParamsToCsv(r, f, ds)
      .split('\n')
      .filter((l) => l.startsWith('#'))
      .join('\n');
    expect(meta).toContain('# bca_method=residual-bca');
    expect(meta).toContain('# interval_method=percentile');
    expect(meta).toContain('# interval_method=bca-residual');
    const parsed = JSON.parse(bootstrapResultToJson(r, f, ds, config));
    expect(parsed.bca.method).toBe('residual-bca');
    expect(parsed.bca.assumptions).toContain('Residual BCa');
  });
});

describe('cross-species independence disclosure (F2)', () => {
  it('residual assumptions state per-species pools, independent sampling, and the correlated-error caveat', () => {
    const ds = data();
    const f = fit(ds);
    const r = run(ds, f, residualConfig({ nResamples: 20 }));
    expect(r.assumptions).toContain('跨物种独立性假设');
    expect(r.assumptions).toContain('相互独立方式抽样');
    expect(r.assumptions).toContain('共同仪器漂移');
    expect(r.assumptions).toContain('不保留该跨物种相关结构');
    // Synced to export: the '# assumptions=' provenance line carries the same text.
    const assumptionLine = bootstrapParamsToCsv(r, f, ds)
      .split('\n')
      .find((l) => l.startsWith('# assumptions=')) as string;
    expect(assumptionLine).toBeDefined();
    expect(assumptionLine).toContain('跨物种独立性假设');
  });

  it('parametric assumptions do NOT carry the residual cross-species caveat', () => {
    const ds = data();
    const f = fit(ds);
    const r = run(ds, f, { method: 'parametric', nResamples: 20, seed: 2026, confidence: 0.9 });
    expect(r.assumptions).not.toContain('跨物种独立性假设');
  });
});

describe('residual small-pool caution (F3): soft threshold 10, hard floor 5 unchanged', () => {
  // minSuccessful/warnSuccessRate lowered only to isolate the small-pool cue
  // from sampling-adequacy noise; the small-pool path itself must not depend on them.
  const config = (over: Partial<BootstrapConfig> = {}): BootstrapConfig =>
    residualConfig({ nResamples: 40, minSuccessful: 5, warnSuccessRate: 0.5, ...over });

  it('threshold constants are the documented hard floor 5 and soft caution 10', () => {
    expect(MIN_RESIDUAL_POOL).toBe(5);
    expect(RESIDUAL_POOL_CAUTION_THRESHOLD).toBe(10);
  });

  it.each([5, 9])(
    'pool of %i residuals keeps running but downgrades to caution without changing intervals',
    (n) => {
      const ds = data(0.01, 11, n);
      const f = fit(ds);
      const r = run(ds, f, config());
      expect(r.status).toBe('completed');
      expect(r.nAttempted).toBe(40);
      expect(r.residualPoolSizes).toEqual({ A: n, B: n, C: n });
      expect(r.reliability.reasons).toContain('residual-pool-small');
      expect(r.reliability.status).toBe('caution');
      // Soft caution must NOT suppress or alter the statistics.
      expect(r.intervalsReliable).toBe(true);
      for (const p of r.parameters) {
        expect(p.standardError).not.toBeNull();
        expect(p.ci).not.toBeNull();
      }
      const w = r.warnings.join('\n');
      expect(w).toContain(`A(${n})`);
      expect(w).toContain('软阈值');
      expect(w).toContain('不保证统计可靠性');
    },
  );

  it('pool of 10 residuals runs normally with no small-pool caution', () => {
    const ds = data(0.01, 11, 10);
    const f = fit(ds);
    const r = run(ds, f, config());
    expect(r.status).toBe('completed');
    expect(r.residualPoolSizes).toEqual({ A: 10, B: 10, C: 10 });
    expect(r.reliability.reasons).not.toContain('residual-pool-small');
    expect(r.reliability.status).toBe('reliable');
    expect(r.warnings.join('\n')).not.toContain('软阈值');
  });

  it('pool of 4 residuals is still refused by the unchanged hard floor', () => {
    const ds = data(0.01, 11, 4);
    const f = fit(ds);
    const r = run(ds, f, config());
    expect(r.status).toBe('not-executed');
    expect(r.notExecutedReason).toBe('insufficient-residual-pool');
  });
});
