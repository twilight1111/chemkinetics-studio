/**
 * P5-2 C3-2.3 — M6 (A + B ⇌ C) Fisher information and D-optimal sampling
 * integration.
 *
 * The multi-time Fisher references are assembled from the SAME independent
 * fixture used by C3-2.1/C3-2.2 (frozen C2 mpmath sensitivities), not from the
 * production model. The D-optimal optimizer itself is exercised only through
 * its public entry points; its discrete greedy + Fedorov single-point exchange
 * search is treated as a LOCAL heuristic on a finite grid, never as a
 * continuous or global optimizer (asserted through the published assumptions).
 *
 * Pre-registered gates (fixed before first execution):
 * - Multi-time additivity / mapping: for f1 times [4,10,20,40],
 *   F(union) = Σ_t F(t) equals the independent fixture formula at rel ≤ 1e-12;
 *   F(A∪B) = F(A)+F(B) entrywise for disjoint time subsets; nMeasurements =
 *   times × species; parameterIds = ['kf','kr']; observing only A, only C, or
 *   both with unit weights gives F_C = F_A and F_{A,B} = 2·F_C (sign layout
 *   A,B = (−Sf,−Sr), C = (+Sf,+Sr)).
 * - Declared per-species sigma enters once in multi-time F (rel ≤ 1e-12).
 * - Working-space (logScale) semantics: multiplying every sigma by 10 leaves
 *   the D-optimal times IDENTICAL and shifts log det F by exactly 2·ln(1/100)
 *   = −9.210340371976184 (2×2); permuting parameterIds leaves the chosen times
 *   and criterion unchanged and swaps the matrix rows/columns.
 * - Rank-deficient designs are rejected without a fake score: a single time at
 *   t0 has F = 0, rank 0, logDet = −Inf, logDeterminantValid = false; the exact
 *   equilibrium card (constant trace, rank 1) keeps rank 1 / logDet = −Inf /
 *   valid = false; optimizeSampling returns a legal design with criterion
 *   −Infinity, improvementOverBaseline = null and an explicit warning that no
 *   D-optimal score exists. No regularization anywhere.
 * - Sampling-time comparison: adding informative times can only increase
 *   log det (F_union ⪰ F_subset): logDet(f1 all) > logDet(late four) >
 *   logDet(early four) strictly, with exp(Δ) > 1.
 * - Legal D-optimal plan (f1, σ = 0.01, t ∈ [0,40], budget 3, 21-node grid):
 *   exactly 3 strictly increasing grid times, budget respected, all three
 *   species measured at every time (nMeasurements = 9), rank 2, identifiable,
 *   cond < 1e8, criterion = ln det(F) (rel ≤ 1e-9), warnings empty. On this
 *   small INSTANCE the search reaches the exhaustive combinatorial maximum
 *   (gap ≤ 1e-9 over all C(21,3) = 1330 designs scored by fisherInformation);
 *   this is empirical evidence for the instance, not a global-optimality
 *   guarantee for the heuristic. criterion ≥ 12.0 and improvement over the
 *   uniform baseline ≥ 5.0 (observed 12.7324 and 5.9224). Same config twice is
 *   bit-identical.
 * - minTimeSeparation = 5 on the same grid is honoured (pairwise gaps ≥ 5) and
 *   cannot beat the unconstrained optimum (criterion ≤ unconstrained + 1e-9).
 * - The published assumptions describe a deterministic local search (贪心初始化
 *   + Fedorov-style 单点交换), state "不是全局最优保证", and never claim a
 *   continuous global optimum.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  fisherInformation,
  optimizeSampling,
  type FisherInformationConfig,
  type SamplingDesignConfig,
} from '@/engine';

interface Row {
  t: string;
  A: string;
  B: string;
  C: string;
  Sf: string;
  Sr: string;
}
interface Card {
  id: string;
  kf: string;
  kr: string;
  A0: string;
  B0: string;
  C0: string;
  rows: Row[];
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../fitting/__fixtures__/m6FitScenarios.json', import.meta.url)),
    'utf8',
  ),
) as { cards: Card[] };

const M6 = 'reversible-bimolecular';

function card(id: string): Card {
  const c = fixture.cards.find((x) => x.id === id);
  if (!c) throw new Error(`missing fixture card ${id}`);
  return c;
}

function icOf(c: Card) {
  return { t0: 0, values: { A: Number(c.A0), B: Number(c.B0), C: Number(c.C0) } };
}

function paramsOf(c: Card) {
  return { kf: Number(c.kf), kr: Number(c.kr) };
}

function relDiff(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
}

function maxAbs(m: number[][]): number {
  let mx = 0;
  for (const row of m) for (const v of row) mx = Math.max(mx, Math.abs(v));
  return mx;
}

/** Independent working-space Fisher from fixture sensitivities at the given rows. */
function independentFisher(
  c: Card,
  rows: Row[],
  wA = 1,
  wB = 1,
  wC = 1,
): number[][] {
  const kf = Number(c.kf);
  const kr = Number(c.kr);
  const wSum = wA + wB + wC;
  let sumSf2 = 0;
  let sumSr2 = 0;
  let sumSfSr = 0;
  for (const r of rows) {
    const sf = Number(r.Sf);
    const sr = Number(r.Sr);
    sumSf2 += sf * sf;
    sumSr2 += sr * sr;
    sumSfSr += sf * sr;
  }
  return [
    [kf * kf * wSum * sumSf2, kf * kr * wSum * sumSfSr],
    [kf * kr * wSum * sumSfSr, kr * kr * wSum * sumSr2],
  ];
}

function rowsAt(c: Card, times: number[]): Row[] {
  return c.rows.filter((r) => times.includes(Number(r.t)));
}

function fisherCommon(c: Card, sigma?: Record<string, number>): FisherInformationConfig {
  return {
    modelId: M6,
    initialState: icOf(c),
    params: paramsOf(c),
    observedSpecies: ['A', 'B', 'C'],
    sigma,
    times: [],
  };
}

function fisherAt(
  common: FisherInformationConfig,
  times: number[],
) {
  const res = fisherInformation({ ...common, times });
  expect(res.ok, res.ok ? '' : `fisher failed: ${res.error.code}`).toBe(true);
  if (!res.ok) throw new Error(res.error.code);
  return res.value;
}

function gridOf(tRange: [number, number], count: number): number[] {
  const [a, b] = tRange;
  const g = Array.from({ length: count }, (_, j) => a + (j / (count - 1)) * (b - a));
  g[0] = a;
  g[count - 1] = b;
  return g;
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

function det2(m: number[][]): number {
  return m[0][0] * m[1][1] - m[0][1] * m[1][0];
}

function planConfig(
  c: Card,
  overrides: Partial<SamplingDesignConfig> = {},
): SamplingDesignConfig {
  return {
    modelId: M6,
    initialState: icOf(c),
    params: paramsOf(c),
    observedSpecies: ['A', 'B', 'C'],
    sigma: { A: 0.01, B: 0.01, C: 0.01 },
    tRange: [0, 40],
    budget: 3,
    candidateCount: 21,
    maxIterations: 200,
    ...overrides,
  };
}

function planOk(cfg: SamplingDesignConfig) {
  const res = optimizeSampling(cfg);
  expect(res.ok, res.ok ? '' : `plan failed: ${res.error.code}`).toBe(true);
  if (!res.ok) throw new Error(res.error.code);
  return res.value;
}

describe('C3-2.3 multi-time Fisher equals the independent fixture formula', () => {
  it('full and subset designs match (rel <= 1e-12), nMeasurements = times × species', () => {
    const c = card('f1-forward-dense');
    const common = fisherCommon(c);
    for (const times of [[4, 10, 16, 40], [0, 4, 10, 16, 40]]) {
      const f = fisherAt(common, times);
      const ind = independentFisher(c, rowsAt(c, times));
      expect(f.parameterIds).toEqual(['kf', 'kr']);
      expect(f.nMeasurements).toBe(times.length * 3);
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          expect(relDiff(f.matrix[i][j], ind[i][j]), `F[${i}][${j}]`).toBeLessThanOrEqual(1e-12);
        }
      }
    }
  });

  it('is additive over disjoint time subsets', () => {
    const c = card('f1-forward-dense');
    const common = fisherCommon(c);
    const a = fisherAt(common, [4, 10]);
    const b = fisherAt(common, [20, 40]);
    const u = fisherAt(common, [4, 10, 20, 40]);
    const scale = maxAbs(u.matrix);
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        expect(Math.abs(u.matrix[i][j] - (a.matrix[i][j] + b.matrix[i][j]))).toBeLessThanOrEqual(
          1e-12 * scale,
        );
      }
    }
  });

  it('maps observedSpecies signs/symmetry (A = C, A+B = 2C)', () => {
    const c = card('f1-forward-dense');
    const times = [4, 10, 20];
    const common = fisherCommon(c);
    const a = fisherAt({ ...common, observedSpecies: ['A'] }, times);
    const cOnly = fisherAt({ ...common, observedSpecies: ['C'] }, times);
    const ab = fisherAt({ ...common, observedSpecies: ['A', 'B'] }, times);
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        expect(relDiff(a.matrix[i][j], cOnly.matrix[i][j])).toBeLessThanOrEqual(1e-12);
        expect(relDiff(ab.matrix[i][j], 2 * cOnly.matrix[i][j])).toBeLessThanOrEqual(1e-12);
      }
    }
    expect(a.nMeasurements).toBe(3);
    expect(ab.nMeasurements).toBe(6);
  });

  it('declared sigma enters exactly once in multi-time F (rel <= 1e-12)', () => {
    const c = card('f1-forward-dense');
    const sigma = { A: 0.02, B: 0.05, C: 0.1 };
    const times = [0.5, 4, 10, 16, 40];
    const f = fisherAt(fisherCommon(c, sigma), times);
    const ind = independentFisher(
      c,
      rowsAt(c, times),
      1 / sigma.A ** 2,
      1 / sigma.B ** 2,
      1 / sigma.C ** 2,
    );
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        expect(relDiff(f.matrix[i][j], ind[i][j]), `weighted F[${i}][${j}]`).toBeLessThanOrEqual(
          1e-12,
        );
      }
    }
  });
});

describe('C3-2.3 working-space (logScale) D-optimal semantics', () => {
  const c = card('f1-forward-dense');

  it('uniform sigma scaling leaves the design invariant and shifts logDet by 2·ln(c) (2×2)', () => {
    const a = planOk(planConfig(c));
    const b = planOk(
      planConfig(c, { sigma: { A: 0.1, B: 0.1, C: 0.1 } }),
    );
    expect(b.times).toEqual(a.times);
    const expectedShift = 2 * Math.log(1 / 100);
    expect(Math.abs(b.criterion - a.criterion - expectedShift)).toBeLessThanOrEqual(
      1e-9 * Math.abs(expectedShift),
    );
  });

  it('permuting parameterIds leaves times/criterion unchanged and swaps the matrix', () => {
    const a = planOk(planConfig(c));
    const p = planOk(planConfig(c, { parameterIds: ['kr', 'kf'] }));
    expect(p.times).toEqual(a.times);
    expect(relDiff(p.criterion, a.criterion)).toBeLessThanOrEqual(1e-12);
    expect(p.fisher.parameterIds).toEqual(['kr', 'kf']);
    expect(relDiff(p.fisher.matrix[0][0], a.fisher.matrix[1][1])).toBeLessThanOrEqual(1e-12);
    expect(relDiff(p.fisher.matrix[1][1], a.fisher.matrix[0][0])).toBeLessThanOrEqual(1e-12);
    expect(relDiff(p.fisher.matrix[0][1], a.fisher.matrix[0][1])).toBeLessThanOrEqual(1e-12);
  });
});

describe('C3-2.3 rank-deficient designs never receive a fake score', () => {
  it('a single time at t0 carries no information: rank 0, logDet −Infinity', () => {
    const f = fisherAt(fisherCommon(card('f1-forward-dense')), [0]);
    expect(f.matrix.flat().every((v) => v === 0)).toBe(true);
    expect(f.rank).toBe(0);
    expect(f.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(f.logDeterminantValid).toBe(false);
    expect(f.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(f.identifiable).toBe(false);
    expect(f.nMeasurements).toBe(3);
    expect(f.warnings.some((w) => w.includes('所有采样时刻的灵敏度为零'))).toBe(true);
  });

  it('the exact equilibrium design is rank 1 with no valid D-optimal score', () => {
    const c = card('f6-exact-equilibrium');
    const f = fisherAt(fisherCommon(c), [0, 5, 10, 20]);
    expect(f.rank).toBe(1);
    expect(f.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(f.logDeterminantValid).toBe(false);
    expect(f.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(f.identifiable).toBe(false);
  });

  it('optimizeSampling on the equilibrium card returns a legal design with criterion −Infinity', () => {
    const c = card('f6-exact-equilibrium');
    const r = planOk({
      modelId: M6,
      initialState: icOf(c),
      params: paramsOf(c),
      observedSpecies: ['A', 'B', 'C'],
      sigma: { A: 0.01, B: 0.01, C: 0.01 },
      tRange: [0, 20],
      budget: 3,
      candidateCount: 11,
    });
    expect(r.times).toHaveLength(3);
    for (let i = 1; i < r.times.length; i++) expect(r.times[i]).toBeGreaterThan(r.times[i - 1]);
    expect(r.criterion).toBe(Number.NEGATIVE_INFINITY);
    expect(r.fisher.rank).toBe(1);
    expect(r.fisher.logDeterminantValid).toBe(false);
    expect(r.improvementOverBaseline).toBeNull();
    expect(r.baseline.logDeterminantValid).toBe(false);
    expect(r.warnings.some((w) => w.includes('无可用 D-optimal 评分'))).toBe(true);
  });
});

describe('C3-2.3 sampling-time comparison and baseline improvement', () => {
  const c = card('f1-forward-dense');

  it('more informative times can only increase log det (F_union ⪰ F_subset)', () => {
    const common = fisherCommon(c);
    const all = fisherAt(common, c.rows.map((r) => Number(r.t)));
    const early = fisherAt(common, [0, 0.5, 1, 2]);
    const late = fisherAt(common, [10, 20, 30, 40]);
    expect(all.logDeterminant).toBeGreaterThan(late.logDeterminant);
    expect(late.logDeterminant).toBeGreaterThan(early.logDeterminant);
    expect(Math.exp(all.logDeterminant - early.logDeterminant)).toBeGreaterThan(1);
  });

  it('optimized plan beats the uniform baseline with a consistent determinant ratio', () => {
    const cfg = planConfig(c);
    const r = planOk(cfg);
    expect(r.criterion).toBeGreaterThan(r.baseline.logDeterminant);
    expect(r.improvementOverBaseline).not.toBeNull();
    expect(r.improvementOverBaseline!).toBeCloseTo(r.criterion - r.baseline.logDeterminant, 12);

    const base = fisherAt(
      { ...fisherCommon(c, cfg.sigma), observedSpecies: cfg.observedSpecies },
      r.baseline.times,
    );
    const ratio = det2(r.fisher.matrix) / det2(base.matrix);
    expect(relDiff(Math.log(ratio), r.improvementOverBaseline!)).toBeLessThanOrEqual(1e-9);
    expect(ratio).toBeGreaterThan(1);
    // Baseline is a legal budget-sized design on the same grid.
    expect(r.baseline.times).toHaveLength(cfg.budget);
    for (let i = 1; i < r.baseline.times.length; i++) {
      expect(r.baseline.times[i]).toBeGreaterThan(r.baseline.times[i - 1]);
    }
  });

  it('honours minTimeSeparation without exceeding the unconstrained optimum', () => {
    const unconstrained = planOk(planConfig(c));
    const sep = 5;
    const constrained = planOk(planConfig(c, { minTimeSeparation: sep }));
    expect(constrained.times).toHaveLength(3);
    for (let i = 1; i < constrained.times.length; i++) {
      expect(constrained.times[i] - constrained.times[i - 1]).toBeGreaterThanOrEqual(sep);
    }
    expect(constrained.fisher.logDeterminantValid).toBe(true);
    expect(constrained.criterion).toBeLessThanOrEqual(unconstrained.criterion + 1e-9);
  });
});

describe('C3-2.3 legal D-optimal plan and local-search disclosure', () => {
  const c = card('f1-forward-dense');
  const grid = gridOf([0, 40], 21);

  it('returns a legal, deterministic, identifiable 2-parameter plan', () => {
    const cfg = planConfig(c);
    const r = planOk(cfg);
    expect(r.times).toHaveLength(cfg.budget);
    for (let i = 1; i < r.times.length; i++) expect(r.times[i]).toBeGreaterThan(r.times[i - 1]);
    for (const t of r.times) {
      expect(grid.some((g) => g === t)).toBe(true);
    }
    expect(r.fisher.parameterIds).toEqual(['kf', 'kr']);
    expect(r.fisher.nMeasurements).toBe(cfg.budget * 3);
    expect(r.fisher.rank).toBe(2);
    expect(r.fisher.identifiable).toBe(true);
    expect(r.fisher.logDeterminantValid).toBe(true);
    expect(Number.isFinite(r.fisher.conditionNumber)).toBe(true);
    expect(r.fisher.conditionNumber).toBeLessThan(1e8);
    expect(r.criterion).toBe(r.fisher.logDeterminant);
    expect(relDiff(r.criterion, Math.log(det2(r.fisher.matrix)))).toBeLessThanOrEqual(1e-9);
    expect(r.warnings).toEqual([]);

    const again = planOk(cfg);
    expect(again.times).toEqual(r.times);
    expect(again.criterion).toBe(r.criterion);
  });

  it('reaches the exhaustive maximum on this small grid (instance evidence, not a guarantee)', () => {
    const r = planOk(planConfig(c));
    const common: FisherInformationConfig = {
      modelId: M6,
      initialState: icOf(c),
      params: paramsOf(c),
      observedSpecies: ['A', 'B', 'C'],
      sigma: { A: 0.01, B: 0.01, C: 0.01 },
      times: [],
    };
    let best = Number.NEGATIVE_INFINITY;
    let explored = 0;
    for (const combo of combinations(21, 3)) {
      const fr = fisherInformation({ ...common, times: combo.map((j) => grid[j]) });
      explored++;
      if (fr.ok && fr.value.logDeterminantValid && fr.value.logDeterminant > best) {
        best = fr.value.logDeterminant;
      }
    }
    expect(explored).toBe(1330);
    // The heuristic cannot beat the finite-grid maximum ...
    expect(r.criterion).toBeLessThanOrEqual(best + 1e-9);
    // ... and on THIS instance it attains it (gap observed 0); this is evidence
    // for one grid, explicitly not a global-optimality claim for the algorithm.
    expect(best - r.criterion).toBeLessThanOrEqual(1e-9);
    // Substantial, pre-registered empirical quality floors.
    expect(r.criterion).toBeGreaterThanOrEqual(12.0);
    expect(r.improvementOverBaseline!).toBeGreaterThanOrEqual(5.0);
  });

  it('publishes local-search assumptions and never claims a continuous global optimum', () => {
    const r = planOk(planConfig(c));
    expect(r.assumptions).toContain('贪心');
    expect(r.assumptions).toContain('Fedorov');
    expect(r.assumptions).toContain('单点交换');
    expect(r.assumptions).toContain('局部最优');
    expect(r.assumptions).toContain('不是全局最优保证');
    expect(r.assumptions).not.toContain('全局最优算法');
    expect(r.assumptions).not.toContain('连续全局');
  });
});

describe('C3-2.3 input validation for the M6 design entry point', () => {
  function expectErr(cfg: SamplingDesignConfig, code: string): void {
    const res = optimizeSampling(cfg);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe(code);
  }

  it('rejects unknown model, missing/out-of-bounds params, missing sigma, bad grid', () => {
    const c = card('f1-forward-dense');
    expectErr(planConfig(c, { modelId: 'no-such-model' }), 'MODEL_UNKNOWN');
    expectErr(planConfig(c, { params: { kf: 0.5 } }), 'PARAM_COUNT_MISMATCH');
    expectErr(planConfig(c, { params: { kf: 0, kr: 0.02 } }), 'PARAM_OUT_OF_BOUNDS');
    const noSigma = planConfig(c);
    delete (noSigma as { sigma?: unknown }).sigma;
    expectErr(noSigma, 'FIT_WEIGHTS_INVALID');
    expectErr(planConfig(c, { tRange: [10, 10] }), 'FIT_CONFIG_INVALID');
    expectErr(planConfig(c, { budget: 22 }), 'FIT_CONFIG_INVALID');
  });
});