import { describe, expect, it } from 'vitest';
import { buildCandidateGrid, optimizeSampling, type SamplingDesignConfig } from './sampling';
import { fisherInformation } from '../uncertainty/fisher';
import type { FisherInformationConfig } from '../types/uncertainty';
import type { EngineErrorCode } from '../types/errors';

const icAB = { t0: 0, values: { A: 1, B: 0 } };
const icABC = { t0: 0, values: { A: 1, B: 0, C: 0 } };

const baseAB: SamplingDesignConfig = {
  modelId: 'first-order-decay',
  initialState: icAB,
  params: { k: 0.1 },
  observedSpecies: ['A', 'B'],
  sigma: { A: 0.1, B: 0.2 },
  tRange: [0, 30],
  budget: 3,
};

const baseABC: SamplingDesignConfig = {
  modelId: 'consecutive-first-order',
  initialState: icABC,
  params: { k1: 0.1, k2: 0.05 },
  observedSpecies: ['A', 'B', 'C'],
  sigma: { A: 0.01, B: 0.01, C: 0.01 },
  tRange: [0, 60],
  budget: 4,
};

function expectErr(res: ReturnType<typeof optimizeSampling>, code: EngineErrorCode): void {
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe(code);
}

function expectClose(actual: number, expected: number, relTol: number): void {
  const scale = Math.max(Math.abs(expected), 1e-300);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * scale);
}

/** Independent single-time information for A→B: F = (k·t·A0·e^{-kt})²·(wA+wB). */
function handFirstOrderF(t: number, k: number, A0: number, wA: number, wB: number): number {
  const g = k * t * A0 * Math.exp(-k * t);
  return g * g * (wA + wB);
}

/** Independent grid per the spec formula (endpoints exact). */
function gridOf(tRange: [number, number], count: number): number[] {
  const [a, b] = tRange;
  const g = Array.from({ length: count }, (_, j) => a + (j / (count - 1)) * (b - a));
  g[0] = a;
  g[count - 1] = b;
  return g;
}

function separated(times: number[], minSep: number): boolean {
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] < minSep) return false;
  }
  return true;
}

function* combinations(n: number, m: number): Generator<number[]> {
  if (m > n || m < 1) return;
  const idx = Array.from({ length: m }, (_, i) => i);
  for (;;) {
    yield [...idx];
    let i = m - 1;
    while (i >= 0 && idx[i] === n - m + i) i--;
    if (i < 0) return;
    idx[i]++;
    for (let j = i + 1; j < m; j++) idx[j] = idx[j - 1] + 1;
  }
}

/** Exhaustive global optimum scored by the P4-1 engine directly (independent path). */
function exhaustiveBest(
  common: FisherInformationConfig,
  grid: number[],
  budget: number,
  minSep: number,
): { best: number; bestTimes: number[] } {
  let best = Number.NEGATIVE_INFINITY;
  let bestTimes: number[] = [];
  for (const combo of combinations(grid.length, budget)) {
    const times = combo.map((j) => grid[j]);
    if (!separated(times, minSep)) continue;
    const r = fisherInformation({ ...common, times });
    if (r.ok && r.value.logDeterminantValid && r.value.logDeterminant > best) {
      best = r.value.logDeterminant;
      bestTimes = times;
    }
  }
  return { best, bestTimes };
}

function fisherCommon(cfg: SamplingDesignConfig): FisherInformationConfig {
  return {
    modelId: cfg.modelId,
    initialState: cfg.initialState,
    params: cfg.params,
    parameterIds: cfg.parameterIds,
    observedSpecies: cfg.observedSpecies,
    sigma: cfg.sigma,
    times: [],
  };
}

describe('M12-A: input validation and candidate grid', () => {
  it('rejects an unknown model', () => {
    expectErr(optimizeSampling({ ...baseAB, modelId: 'no-such-model' }), 'MODEL_UNKNOWN');
  });

  it('rejects missing or illegal parameters', () => {
    expectErr(optimizeSampling({ ...baseAB, params: {} }), 'PARAM_COUNT_MISMATCH');
    for (const k of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1e9]) {
      expectErr(optimizeSampling({ ...baseAB, params: { k } }), 'PARAM_OUT_OF_BOUNDS');
    }
  });

  it('requires explicit sigma and rejects zero / negative / NaN / Infinity / incomplete', () => {
    expectErr(
      optimizeSampling({ ...baseAB, sigma: undefined as unknown as Record<string, number> }),
      'FIT_WEIGHTS_INVALID',
    );
    for (const s of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectErr(optimizeSampling({ ...baseAB, sigma: { A: s, B: 0.2 } }), 'FIT_WEIGHTS_INVALID');
    }
    expectErr(optimizeSampling({ ...baseAB, sigma: { A: 0.1 } }), 'FIT_WEIGHTS_INVALID');
    expectErr(optimizeSampling({ ...baseAB, sigma: { A: 1e200, B: 1e200 } }), 'FIT_WEIGHTS_INVALID');
  });

  it('rejects unknown / duplicate / empty / missing observedSpecies and unknown sigma keys', () => {
    expectErr(optimizeSampling({ ...baseAB, observedSpecies: ['Z'] }), 'FIT_CONFIG_INVALID');
    expectErr(optimizeSampling({ ...baseAB, observedSpecies: ['A', 'A'] }), 'FIT_CONFIG_INVALID');
    expectErr(optimizeSampling({ ...baseAB, observedSpecies: [] }), 'FIT_CONFIG_INVALID');
    expectErr(
      optimizeSampling({
        ...baseAB,
        observedSpecies: undefined as unknown as string[],
      }),
      'FIT_CONFIG_INVALID',
    );
    expectErr(
      optimizeSampling({ ...baseAB, sigma: { A: 0.1, B: 0.2, Z: 1 } }),
      'FIT_CONFIG_INVALID',
    );
  });

  it('rejects invalid tRange (reversed / degenerate / non-finite)', () => {
    for (const tRange of [[10, 5], [5, 5], [Number.NaN, 10], [0, Number.POSITIVE_INFINITY]] as [
      number,
      number,
    ][]) {
      expectErr(optimizeSampling({ ...baseAB, tRange }), 'FIT_CONFIG_INVALID');
    }
  });

  it('rejects tRange before t0', () => {
    expectErr(
      optimizeSampling({
        ...baseAB,
        initialState: { t0: 5, values: { A: 1, B: 0 } },
        tRange: [0, 30],
      }),
      'DATA_TIME_BEFORE_T0',
    );
  });

  it('rejects invalid budget (0 / negative / non-integer / above cap)', () => {
    for (const budget of [0, -1, 2.5, 65]) {
      expectErr(optimizeSampling({ ...baseAB, budget }), 'FIT_CONFIG_INVALID');
    }
  });

  it('rejects invalid candidateCount (below 2 / non-integer / above cap)', () => {
    for (const candidateCount of [1, 0, 2.5, 502, Number.NaN]) {
      expectErr(optimizeSampling({ ...baseAB, candidateCount }), 'FIT_CONFIG_INVALID');
    }
  });

  it('rejects budget exceeding the candidate count', () => {
    expectErr(optimizeSampling({ ...baseAB, budget: 5, candidateCount: 3 }), 'FIT_CONFIG_INVALID');
  });

  it('rejects minTimeSeparation that makes any feasible design impossible', () => {
    // Grid step 1 s on [0,10]; separation 6 s allows at most 2 points (0,6), not 3.
    expectErr(
      optimizeSampling({
        ...baseAB,
        tRange: [0, 10],
        candidateCount: 11,
        budget: 3,
        minTimeSeparation: 6,
      }),
      'FIT_CONFIG_INVALID',
    );
  });

  it('rejects extreme time scales whose grid nodes collapse to duplicates', () => {
    // ulp(1e10) ≈ 1.9e-6 > step 1e-8: interior nodes cannot be strictly increasing.
    expectErr(
      optimizeSampling({ ...baseAB, tRange: [1e10, 1e10 + 1e-6], candidateCount: 101 }),
      'FIT_CONFIG_INVALID',
    );
  });

  it('rejects invalid minTimeSeparation / maxIterations / criterion', () => {
    expectErr(optimizeSampling({ ...baseAB, minTimeSeparation: -1 }), 'FIT_CONFIG_INVALID');
    expectErr(
      optimizeSampling({ ...baseAB, minTimeSeparation: Number.NaN }),
      'FIT_CONFIG_INVALID',
    );
    for (const maxIterations of [0, 1.5, 501]) {
      expectErr(optimizeSampling({ ...baseAB, maxIterations }), 'FIT_CONFIG_INVALID');
    }
    expectErr(
      optimizeSampling({ ...baseAB, criterion: 'A-optimal' as 'D-optimal' }),
      'FIT_CONFIG_INVALID',
    );
  });

  it('rejects invalid initial states', () => {
    expectErr(
      optimizeSampling({ ...baseAB, initialState: { t0: 0, values: { A: 1 } } }),
      'INITIAL_STATE_INVALID',
    );
    expectErr(
      optimizeSampling({ ...baseAB, initialState: { t0: 0, values: { A: -1, B: 0 } } }),
      'INITIAL_STATE_INVALID',
    );
  });

  it('accepts legal boundary parameter values (lower and upper bounds)', () => {
    const low = optimizeSampling({ ...baseAB, params: { k: 1e-6 }, tRange: [0, 1e7], budget: 2 });
    const high = optimizeSampling({ ...baseAB, params: { k: 1e3 }, tRange: [0, 0.01], budget: 2 });
    expect(low.ok && high.ok).toBe(true);
    if (!low.ok || !high.ok) return;
    expect(low.value.fisher.logDeterminantValid).toBe(true);
    expect(high.value.fisher.logDeterminantValid).toBe(true);
  });

  it('buildCandidateGrid: exact endpoints, strict increase, contains interior nodes', () => {
    const res = buildCandidateGrid([0.1, 0.3], 101);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const g = res.value;
    expect(g.length).toBe(101);
    expect(g[0]).toBe(0.1);
    expect(g[100]).toBe(0.3);
    for (let j = 1; j < g.length; j++) expect(g[j]).toBeGreaterThan(g[j - 1]);
    const coarse = buildCandidateGrid([0, 30], 31);
    expect(coarse.ok).toBe(true);
    if (coarse.ok) expect(coarse.value).toContain(10);
  });
});

describe('M12-B: first-order decay — analytical optimum t* = 1/k', () => {
  it('selects the exact grid node t = 10 s when the grid contains it (k=0.1, budget=1)', () => {
    const res = optimizeSampling({ ...baseAB, budget: 1, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.times).toEqual([10]);
    const expected = Math.log(handFirstOrderF(10, 0.1, 1, 100, 25));
    expectClose(res.value.criterion, expected, 1e-12);
    expectClose(res.value.fisher.logDeterminant, expected, 1e-12);
    expect(res.value.fisher.rank).toBe(1);
    expect(res.value.fisher.conditionNumber).toBe(1);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
  });

  it('on the default 101-grid picks the analytical argmax over ALL grid nodes', () => {
    const res = optimizeSampling({ ...baseAB, budget: 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf([0, 30], 101);
    const t = res.value.times[0];
    expect(grid).toContain(t);
    expect(Math.abs(t - 10)).toBeLessThanOrEqual(0.3 + 1e-12);
    let best = Number.NEGATIVE_INFINITY;
    for (const tj of grid) {
      best = Math.max(best, handFirstOrderF(tj, 0.1, 1, 100, 25));
    }
    expectClose(res.value.criterion, Math.log(best), 1e-12);
    expectClose(res.value.criterion, Math.log(handFirstOrderF(t, 0.1, 1, 100, 25)), 1e-12);
  });

  it('scales with k: k=0.5 selects t* = 2 s exactly', () => {
    const res = optimizeSampling({
      ...baseAB,
      params: { k: 0.5 },
      tRange: [0, 10],
      budget: 1,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.times).toEqual([2]);
    expectClose(
      res.value.criterion,
      Math.log(handFirstOrderF(2, 0.5, 1, 100, 25)),
      1e-12,
    );
  });

  it('budget=2 matches the exhaustive top-2 single-time contributions', () => {
    const res = optimizeSampling({ ...baseAB, budget: 2, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf([0, 30], 31);
    const ranked = grid
      .map((t) => ({ t, f: handFirstOrderF(t, 0.1, 1, 100, 25) }))
      .sort((a, b) => b.f - a.f);
    const expectedSum = ranked[0].f + ranked[1].f;
    expectClose(res.value.criterion, Math.log(expectedSum), 1e-12);
    expect(res.value.times.sort((a, b) => a - b)).toEqual(
      [ranked[0].t, ranked[1].t].sort((a, b) => a - b),
    );
  });
});

describe('M12-C: consecutive A→B→C — two free parameters', () => {
  it('produces a full-rank design with finite, valid log-det', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.fisher.rank).toBe(2);
    expect(res.value.fisher.nParameters).toBe(2);
    expect(res.value.fisher.identifiable).toBe(true);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expect(Number.isFinite(res.value.criterion)).toBe(true);
    expect(res.value.criterion).toBe(res.value.fisher.logDeterminant);
  });

  it('never scores below the feasible uniform baseline (declared float tolerance)', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { baseline, improvementOverBaseline } = res.value;
    expect(baseline.times.length).toBe(baseABC.budget);
    expect(baseline.logDeterminantValid).toBe(true);
    expect(improvementOverBaseline).not.toBeNull();
    if (improvementOverBaseline !== null) {
      expect(improvementOverBaseline).toBeGreaterThanOrEqual(
        -1e-9 * Math.max(1, Math.abs(baseline.logDeterminant)),
      );
    }
    const grid = gridOf(baseABC.tRange, 101);
    for (const t of baseline.times) expect(grid).toContain(t);
    expect(separated(baseline.times, 0)).toBe(true);
  });

  it('parameterIds permutation leaves the objective score and design unchanged', () => {
    const perm = optimizeSampling({ ...baseABC, parameterIds: ['k2', 'k1'] });
    const ref = optimizeSampling(baseABC);
    expect(perm.ok && ref.ok).toBe(true);
    if (!perm.ok || !ref.ok) return;
    expect(perm.value.diagnostics.parameterIds).toEqual(['k2', 'k1']);
    expect(perm.value.times).toEqual(ref.value.times);
    expectClose(perm.value.criterion, ref.value.criterion, 1e-10);
  });

  it('A-only observation reports unidentifiability honestly (k2 invisible)', () => {
    const res = optimizeSampling({
      ...baseABC,
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.fisher.rank).toBe(1);
    expect(res.value.fisher.identifiable).toBe(false);
    expect(res.value.fisher.logDeterminantValid).toBe(false);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.improvementOverBaseline).toBeNull();
    expect(res.value.baseline.logDeterminantValid).toBe(false);
    expect(res.value.warnings.some((w) => w.includes('无可用 D-optimal 评分'))).toBe(true);
    expect(res.value.warnings.some((w) => w.includes('基准方案'))).toBe(true);
    // Constraints still hold for the returned (rank-deficient) design.
    expect(res.value.times.length).toBe(baseABC.budget);
    expect(separated(res.value.times, 0)).toBe(true);
  });

  it('sigma rescaling shifts log-det by n·ln(scale²) and leaves the design unchanged', () => {
    const scaled = optimizeSampling({
      ...baseABC,
      sigma: { A: 1e-5, B: 1e-5, C: 1e-5 },
    });
    const ref = optimizeSampling(baseABC);
    expect(scaled.ok && ref.ok).toBe(true);
    if (!scaled.ok || !ref.ok) return;
    expect(scaled.value.times).toEqual(ref.value.times);
    expectClose(
      scaled.value.criterion - ref.value.criterion,
      2 * Math.log(1e6),
      1e-8,
    );
  });
});

describe('M12-D: constraints, determinism, termination', () => {
  it('final times are strictly increasing, in range, on the grid, exactly budget-many', () => {
    const cfg: SamplingDesignConfig = { ...baseABC, tRange: [0.1, 0.3], candidateCount: 61 };
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf(cfg.tRange, 61);
    const { times } = res.value;
    expect(times.length).toBe(cfg.budget);
    for (let i = 0; i < times.length; i++) {
      expect(grid).toContain(times[i]);
      expect(times[i]).toBeGreaterThanOrEqual(cfg.tRange[0]);
      expect(times[i]).toBeLessThanOrEqual(cfg.tRange[1]);
      if (i > 0) expect(times[i]).toBeGreaterThan(times[i - 1]);
    }
  });

  it('honours a non-zero minimum separation', () => {
    const res = optimizeSampling({
      ...baseABC,
      tRange: [0, 60],
      candidateCount: 61,
      budget: 5,
      minTimeSeparation: 5,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.times.length).toBe(5);
    expect(separated(res.value.times, 5)).toBe(true);
    expect(res.value.diagnostics.minTimeSeparation).toBe(5);
    expect(separated(res.value.baseline.times, 5)).toBe(true);
  });

  it('is deterministic: identical inputs give byte-identical results', () => {
    const r1 = optimizeSampling(baseABC);
    const r2 = optimizeSampling(baseABC);
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(JSON.stringify(r1.value)).toBe(JSON.stringify(r2.value));
  });

  it('tries multiple distinct starts when greedy differs from uniform', () => {
    // First-order budget 3: greedy concentrates near t*=10; uniform is {0,15,30}.
    const res = optimizeSampling({ ...baseAB, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.startsTried).toBe(2);
    expect(res.value.times).not.toEqual(res.value.baseline.times);
  });

  it('reports max-iterations termination truthfully when the sweep limit binds', () => {
    const res = optimizeSampling({ ...baseABC, maxIterations: 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.iterations).toBeLessThanOrEqual(1);
    expect(res.value.diagnostics.termination).toBe('max-iterations');
    expect(res.value.warnings.some((w) => w.includes('迭代上限'))).toBe(true);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
  });

  it('reports no-improvement when the search converges within the limit', () => {
    const res = optimizeSampling({ ...baseAB, budget: 1, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.termination).toBe('no-improvement');
    expect(res.value.warnings.some((w) => w.includes('迭代上限'))).toBe(false);
  });

  it('discloses the grid, budget, separation and species/parameter context', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.value.diagnostics;
    expect(d.candidateCount).toBe(101);
    expect(d.budget).toBe(4);
    expect(d.minTimeSeparation).toBe(0);
    expect(d.tRange).toEqual([0, 60]);
    expect(d.parameterIds).toEqual(['k1', 'k2']);
    expect(d.observedSpecies).toEqual(['A', 'B', 'C']);
    expect(res.value.assumptions).toContain('局部');
    expect(res.value.assumptions).toContain('不是全局最优保证');
    expect(res.value.assumptions).toContain('边际标准误');
  });
});

describe('M12-E: exhaustive cross-validation on small grids', () => {
  it('first-order budget=2 (N=9): reaches the exhaustive global optimum', () => {
    const cfg: SamplingDesignConfig = { ...baseAB, tRange: [0, 24], candidateCount: 9, budget: 2 };
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf(cfg.tRange, 9);
    const { best } = exhaustiveBest(fisherCommon(cfg), grid, 2, 0);
    expect(Number.isFinite(best)).toBe(true);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expectClose(res.value.criterion, best, 1e-9);
    expect(separated(res.value.times, 0)).toBe(true);
    for (const t of res.value.times) expect(grid).toContain(t);
  });

  it('consecutive budget=3 (N=8): feasible and never above the exhaustive optimum', () => {
    const cfg: SamplingDesignConfig = {
      ...baseABC,
      tRange: [0, 40],
      candidateCount: 8,
      budget: 3,
    };
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf(cfg.tRange, 8);
    const { best } = exhaustiveBest(fisherCommon(cfg), grid, 3, 0);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expect(res.value.criterion).toBeLessThanOrEqual(best + 1e-9 * Math.max(1, Math.abs(best)));
    expect(res.value.criterion).toBeGreaterThanOrEqual(
      res.value.baseline.logDeterminant - 1e-9 * Math.max(1, Math.abs(res.value.baseline.logDeterminant)),
    );
    for (const t of res.value.times) expect(grid).toContain(t);
  });

  it('separation-constrained instance: heuristic stays feasible and below the constrained optimum', () => {
    // Known hard instance: greedy {9,15,21} is local; global feasible is {6,12,18}.
    const cfg: SamplingDesignConfig = {
      ...baseAB,
      tRange: [0, 24],
      candidateCount: 9,
      budget: 3,
      minTimeSeparation: 6,
    };
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf(cfg.tRange, 9);
    const { best, bestTimes } = exhaustiveBest(fisherCommon(cfg), grid, 3, 6);
    expect(separated(res.value.times, 6)).toBe(true);
    expect(res.value.criterion).toBeLessThanOrEqual(best + 1e-9 * Math.max(1, Math.abs(best)));
    // Honest disclosure: the heuristic need not reach the global optimum here.
    expect(bestTimes).toEqual([6, 12, 18]);
    expect(res.value.criterion).toBeGreaterThanOrEqual(
      res.value.baseline.logDeterminant - 1e-9 * Math.max(1, Math.abs(res.value.baseline.logDeterminant)),
    );
  });

  it('finds a design strictly better than the uniform baseline on a crafted instance', () => {
    const res = optimizeSampling({ ...baseAB, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.improvementOverBaseline).not.toBeNull();
    if (res.value.improvementOverBaseline !== null) {
      expect(res.value.improvementOverBaseline).toBeGreaterThan(0.5);
    }
  });
});

describe('M12-F: consistency with the P4-1 engine', () => {
  it('consecutive: final design re-evaluated by fisherInformation matches exactly', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fresh = fisherInformation({ ...fisherCommon(baseABC), times: res.value.times });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(res.value.fisher).toEqual(fresh.value);
    expect(res.value.criterion).toBe(fresh.value.logDeterminant);
    expect(res.value.fisher.logDeterminantValid).toBe(fresh.value.logDeterminantValid);
  });

  it('first-order: matrix, rank, kappa, log-det and validity all agree', () => {
    const res = optimizeSampling({ ...baseAB, budget: 2, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fresh = fisherInformation({ ...fisherCommon(baseAB), times: res.value.times });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(res.value.fisher.matrix).toEqual(fresh.value.matrix);
    expect(res.value.fisher.rank).toBe(fresh.value.rank);
    expect(res.value.fisher.conditionNumber).toBe(fresh.value.conditionNumber);
    expect(res.value.fisher.logDeterminant).toBe(fresh.value.logDeterminant);
    expect(res.value.fisher.logDeterminantValid).toBe(fresh.value.logDeterminantValid);
  });

  it('rank-deficient outcome: optimizer never claims a finite score the engine denies', () => {
    const cfg: SamplingDesignConfig = { ...baseABC, observedSpecies: ['A'], sigma: { A: 0.01 } };
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fresh = fisherInformation({ ...fisherCommon(cfg), times: res.value.times });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(fresh.value.logDeterminantValid).toBe(false);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.fisher.logDeterminant).toBe(fresh.value.logDeterminant);
  });
});

describe('M12-G: performance with default settings (101 candidates, budget 10)', () => {
  it('first-order decay completes quickly with cached sensitivities', () => {
    const start = Date.now();
    const res = optimizeSampling({ ...baseAB, tRange: [0, 60], budget: 10 });
    const elapsed = Date.now() - start;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    console.log(
      `[M12-G first-order] elapsed=${elapsed}ms evaluations=${res.value.diagnostics.evaluations} ` +
        `iterations=${res.value.diagnostics.iterations} termination=${res.value.diagnostics.termination}`,
    );
    expect(elapsed).toBeLessThan(5000);
    expect(res.value.diagnostics.evaluations).toBeLessThanOrEqual(250_000);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expect(res.value.times.length).toBe(10);
  });

  it('consecutive first-order completes quickly with cached sensitivities', () => {
    const start = Date.now();
    const res = optimizeSampling({ ...baseABC, tRange: [0, 120], budget: 10 });
    const elapsed = Date.now() - start;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    console.log(
      `[M12-G consecutive] elapsed=${elapsed}ms evaluations=${res.value.diagnostics.evaluations} ` +
        `iterations=${res.value.diagnostics.iterations} termination=${res.value.diagnostics.termination}`,
    );
    expect(elapsed).toBeLessThan(5000);
    expect(res.value.diagnostics.evaluations).toBeLessThanOrEqual(250_000);
    expect(res.value.fisher.rank).toBe(2);
    expect(res.value.fisher.logDeterminantValid).toBe(true);
    expect(res.value.times.length).toBe(10);
  });

  it('extreme allowed configuration stays bounded by the safety caps', () => {
    const start = Date.now();
    const res = optimizeSampling({
      ...baseABC,
      tRange: [0, 120],
      candidateCount: 501,
      budget: 64,
      maxIterations: 500,
    });
    const elapsed = Date.now() - start;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    console.log(
      `[M12-G stress] elapsed=${elapsed}ms evaluations=${res.value.diagnostics.evaluations} ` +
        `termination=${res.value.diagnostics.termination}`,
    );
    expect(elapsed).toBeLessThan(20000);
    expect(res.value.diagnostics.evaluations).toBeLessThanOrEqual(250_000);
    expect(['no-improvement', 'max-iterations', 'evaluation-limit']).toContain(
      res.value.diagnostics.termination,
    );
    expect(res.value.times.length).toBe(64);
    expect(separated(res.value.times, 0)).toBe(true);
  });
});

describe('M13-A: rank-deficient secondary score distinguishes information strength', () => {
  // A-only consecutive: F(t) = diag(g(t)²/σA², 0) with g(t) = k1·t·A0·e^{−k1·t}
  // (working space, logScale chain rule). k2 is invisible: rank stays 1.
  // The consecutive model declares no analytical Jacobian, so P4-1 evaluates
  // sensitivities by central differences (REL_STEP=1e-6 + ODE solve): the
  // hand formula is the exact limit, matrix entries agree to ~1e-8 relative,
  // while node selection (differences ≫ 1e-8) is asserted exactly.
  const aOnly: SamplingDesignConfig = {
    ...baseABC,
    observedSpecies: ['A'],
    sigma: { A: 0.01 },
  };
  const handG = (t: number): number => 0.1 * t * Math.exp(-0.1 * t);

  it('F=diag(a,0): budget=1 picks the strongest node t*=1/k1, not the first feasible one', () => {
    const res = optimizeSampling({ ...aOnly, budget: 1, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf([0, 60], 31);
    let bestT = grid[0];
    for (const t of grid) if (handG(t) > handG(bestT)) bestT = t;
    expect(bestT).toBe(10);
    expect(res.value.times).toEqual([10]);
    expect(res.value.fisher.rank).toBe(1);
    expect(res.value.fisher.matrix[0][0]).toBeGreaterThan(0);
    expect(res.value.fisher.matrix[1][1]).toBe(0);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.fisher.logDeterminantValid).toBe(false);
    expect(res.value.improvementOverBaseline).toBeNull();
  });

  it('budget=2 sums diag contributions: picks the top-2 single-time strengths', () => {
    const res = optimizeSampling({ ...aOnly, budget: 2, candidateCount: 31 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const grid = gridOf([0, 60], 31);
    const ranked = grid
      .map((t) => ({ t, a: handG(t) ** 2 / 0.01 ** 2 }))
      .sort((x, y) => y.a - x.a);
    expect(res.value.times).toEqual([ranked[0].t, ranked[1].t].sort((x, y) => x - y));
    expect(res.value.fisher.rank).toBe(1);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expectClose(res.value.fisher.matrix[0][0], ranked[0].a + ranked[1].a, 1e-8);
    expect(res.value.fisher.matrix[1][1]).toBe(0);
  });

  it('same rank, different a: the diag entry tracks the chosen time exactly', () => {
    for (const tRange of [[0, 10], [0, 5]] as [number, number][]) {
      const res = optimizeSampling({ ...aOnly, tRange, budget: 1, candidateCount: 6 });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const grid = gridOf(tRange, 6);
      let bestT = grid[0];
      for (const t of grid) if (handG(t) > handG(bestT)) bestT = t;
      expect(res.value.times).toEqual([bestT]);
      expect(res.value.fisher.rank).toBe(1);
      expectClose(res.value.fisher.matrix[0][0], handG(bestT) ** 2 / 0.01 ** 2, 1e-8);
      expect(res.value.fisher.matrix[1][1]).toBe(0);
      expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    }
  });

  it('sigma rescaling leaves the rank-deficient design unchanged', () => {
    const ref = optimizeSampling({ ...aOnly, budget: 2, candidateCount: 31 });
    const scaled = optimizeSampling({
      ...aOnly,
      budget: 2,
      candidateCount: 31,
      sigma: { A: 0.02 },
    });
    expect(ref.ok && scaled.ok).toBe(true);
    if (!ref.ok || !scaled.ok) return;
    expect(scaled.value.times).toEqual(ref.value.times);
    expect(scaled.value.fisher.rank).toBe(1);
    expect(scaled.value.criterion).toBe(Number.NEGATIVE_INFINITY);
  });

  it('zero information (underflowed F) returns rank 0 with -Infinity, never a fake score', () => {
    const res = optimizeSampling({
      ...aOnly,
      tRange: [0, 1e-200],
      candidateCount: 2,
      budget: 1,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.fisher.rank).toBe(0);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.fisher.logDeterminantValid).toBe(false);
    expect(res.value.improvementOverBaseline).toBeNull();
  });

  it('extreme sigma scales (1e±150) keep the search finite and the design optimal', () => {
    for (const s of [1e-150, 1e150]) {
      const res = optimizeSampling({ ...aOnly, sigma: { A: s }, budget: 1, candidateCount: 31 });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.value.times).toEqual([10]);
      expect(res.value.fisher.rank).toBe(1);
      expect(Number.isFinite(res.value.fisher.matrix[0][0])).toBe(true);
      expect(res.value.fisher.matrix[0][0]).toBeGreaterThan(0);
      expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    }
  });

  it('A-only budget=4: chosen design carries at least the baseline information strength', () => {
    const res = optimizeSampling(aOnly);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const strength = (ts: number[]): number => ts.reduce((acc, t) => acc + handG(t) ** 2, 0);
    expect(strength(res.value.times)).toBeGreaterThanOrEqual(
      strength(res.value.baseline.times) * (1 - 1e-9),
    );
    expect(res.value.fisher.rank).toBe(1);
    expect(res.value.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(res.value.fisher.logDeterminantValid).toBe(false);
    expect(res.value.improvementOverBaseline).toBeNull();
  });
});

describe('M13-B: ΔlogDet interpretation — determinant vs covariance vs ellipsoid volume', () => {
  it('assumptions state the three distinct ratios', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.assumptions).toContain('Fisher 行列式之比 = exp(ΔlogDet)');
    expect(res.value.assumptions).toContain('协方差行列式之比 = exp(−ΔlogDet)');
    expect(res.value.assumptions).toContain('联合置信椭球体积之比 = exp(−ΔlogDet/2)');
  });

  it('volume ratio is exp(-Δ/2), the square root of the covariance-determinant ratio', () => {
    const res = optimizeSampling(baseABC);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const delta = res.value.improvementOverBaseline;
    expect(delta).not.toBeNull();
    if (delta === null) return;
    expect(delta).toBe(res.value.fisher.logDeterminant - res.value.baseline.logDeterminant);
    expect(delta).toBeGreaterThan(0);
    const detFRatio = Math.exp(delta);
    const covDetRatio = Math.exp(-delta);
    const volumeRatio = Math.exp(-delta / 2);
    expectClose(volumeRatio, Math.sqrt(covDetRatio), 1e-12);
    expectClose(detFRatio * covDetRatio, 1, 1e-12);
    expect(volumeRatio).toBeGreaterThan(covDetRatio);
    expect(volumeRatio).toBeLessThan(1);
  });
});