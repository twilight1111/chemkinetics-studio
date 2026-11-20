import { fisherInformation } from '../uncertainty/fisher';
import { choleskyLogDet, symmetricEigenvaluesNormalized } from '../uncertainty/fisherDiagnostics';
import type { InitialState, SpeciesId } from '../types/data';
import type { FisherInformationConfig, FisherInformationResult } from '../types/uncertainty';
import { err, ok, type EngineResult } from '../types/errors';

export interface SamplingDesignConfig {
  modelId: string;
  initialState: InitialState;
  /** Full nominal parameter vector (every model parameter id), within bounds. */
  params: Record<string, number>;
  /** Free parameter ids in matrix order; same meaning as P4-1 (default: all non-fixed). */
  parameterIds?: string[];
  /** Must be explicitly provided; every listed species is measured at every selected time. */
  observedSpecies: SpeciesId[];
  /**
   * User-declared measurement sigma per observed species (mol/L), finite > 0.
   * P4-2 REQUIRES explicit sigma; the P4-1 unit-weights default is not allowed here.
   */
  sigma: Record<SpeciesId, number>;
  /** Absolute seconds [tMin, tMax], tMin < tMax, tMin >= initialState.t0. */
  tRange: [number, number];
  /** Number of sampling times to allocate; positive integer. */
  budget: number;
  /** Only D-optimality is supported. */
  criterion?: 'D-optimal';
  /** Uniform candidate grid size including both endpoints. Default 101, range [2, 501]. */
  candidateCount?: number;
  /** Minimum separation between selected times (seconds), finite >= 0. Default 0. */
  minTimeSeparation?: number;
  /** Maximum exchange sweeps per start. Default 100, range [1, 500]. */
  maxIterations?: number;
}

export interface SamplingDesignResult {
  /** Selected sampling times, strictly increasing, on the candidate grid. */
  times: number[];
  /** Natural log det F(times); -Infinity when no valid D-optimal score exists. */
  criterion: number;
  /** Independent P4-1 evaluation of the final design (authoritative score). */
  fisher: FisherInformationResult;
  /** Feasible uniform (or near-uniform) design on the same grid, independently scored. */
  baseline: {
    times: number[];
    logDeterminant: number;
    logDeterminantValid: boolean;
  };
  /** logDet(optimized) - logDet(baseline); null when either score is invalid. */
  improvementOverBaseline: number | null;
  diagnostics: {
    /** Exchange sweeps performed on the winning start. */
    iterations: number;
    /** Candidate-design scorings during greedy + exchange search (excludes precompute). */
    evaluations: number;
    /** 'no-improvement' | 'max-iterations' | 'evaluation-limit'. */
    termination: string;
    candidateCount: number;
    budget: number;
    minTimeSeparation: number;
    tRange: [number, number];
    parameterIds: string[];
    observedSpecies: SpeciesId[];
    /** Distinct initial designs actually refined by exchange. */
    startsTried: number;
  };
  assumptions: string;
  warnings: string[];
}

const DEFAULT_CANDIDATE_COUNT = 101;
const MAX_CANDIDATE_COUNT = 501;
const MAX_BUDGET = 64;
const DEFAULT_MAX_ITERATIONS = 100;
const MAX_ITERATIONS_LIMIT = 500;
/** Global synchronous-search safety cap on candidate-design scorings. */
const MAX_EVALUATIONS = 250_000;
/** Safety cap on swap/candidate trials (including constraint-rejected ones). */
const MAX_TRIALS = 2_000_000;
/** Relative improvement tolerance; swaps must beat the incumbent by more than this. */
const IMPROVE_REL_TOL = 1e-12;
/** Must match RANK_TOL in uncertainty/fisher.ts (P4-1 definition, unchanged). */
const RANK_TOL = 1e-12;

const ASSUMPTIONS_OPTIMIZER =
  '采样时间优化在离散候选网格上进行贪心初始化 + Fedorov-style 单点交换的确定性局部搜索：' +
  '结果是有限网格上的近似局部最优，不是全局最优保证。D-最优性最大化 log det F，' +
  '在局部正态近似下最小化参数联合置信椭球的体积：不保证各参数边际标准误分别下降，' +
  '不保证优化方案在真实实验中必然优于所有其他方案，不保证全局可辨识性，' +
  '名义参数偏离真实参数时最优性可能失效。所有声明观测物种在每个选中采样时刻均被测量。' +
  '改善幅度 ΔlogDet 的解读（局部正态近似下）：Fisher 行列式之比 = exp(ΔlogDet)，' +
  '协方差行列式之比 = exp(−ΔlogDet)，联合置信椭球体积之比 = exp(−ΔlogDet/2)，三者不可混用。';

/**
 * Uniform candidate grid t_j = tMin + j/(N-1)·(tMax−tMin), both endpoints
 * included exactly. Rejects (never silently repairs) grids whose floating-point
 * nodes are not strictly increasing.
 */
export function buildCandidateGrid(
  tRange: [number, number],
  candidateCount: number,
): EngineResult<number[]> {
  const [tMin, tMax] = tRange;
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMin >= tMax) {
    return err('FIT_CONFIG_INVALID', 'tRange must be finite with tMin < tMax (absolute seconds)', {
      tRange,
    });
  }
  if (
    !Number.isInteger(candidateCount) ||
    candidateCount < 2 ||
    candidateCount > MAX_CANDIDATE_COUNT
  ) {
    return err(
      'FIT_CONFIG_INVALID',
      `candidateCount must be an integer in [2, ${MAX_CANDIDATE_COUNT}]`,
      { candidateCount },
    );
  }
  const grid: number[] = [];
  for (let j = 0; j < candidateCount; j++) {
    grid.push(tMin + (j / (candidateCount - 1)) * (tMax - tMin));
  }
  grid[0] = tMin;
  grid[candidateCount - 1] = tMax;
  for (let j = 1; j < candidateCount; j++) {
    if (grid[j] <= grid[j - 1]) {
      return err(
        'FIT_CONFIG_INVALID',
        'Candidate grid nodes are not strictly increasing: time range too small for candidateCount at floating-point resolution',
        { tRange, candidateCount, index: j },
      );
    }
  }
  return ok(grid);
}

interface DesignScore {
  rank: number;
  logDet: number;
  valid: boolean;
  /**
   * Search-only secondary score for the rank-deficient phase: log(trace(F)),
   * computed as log(Σλ_normalized) + log(α) so extreme scales neither overflow
   * nor underflow. Distinguishes same-rank designs by total information
   * strength (F=diag(a,0): larger a wins). NEVER a D-optimality score: it is
   * not log det F and is never exposed as criterion/logDeterminant.
   */
  logTrace: number;
}

/** Fresh sum of cached per-candidate matrices; null when accumulation overflows. */
function sumMatrices(matrices: number[][][], n: number): number[][] | null {
  const sum = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (const m of matrices) {
    for (let u = 0; u < n; u++) {
      for (let v = 0; v < n; v++) {
        const next = sum[u][v] + m[u][v];
        if (!Number.isFinite(next)) return null;
        sum[u][v] = next;
      }
    }
  }
  return sum;
}

/**
 * Mirrors the P4-1 diagnostic pipeline exactly (same pure helpers, same
 * relative rank cutoff, no regularization). The final design is additionally
 * re-evaluated by fisherInformation() itself, so any divergence is surfaced.
 */
function scoreSum(sum: number[][]): DesignScore {
  const n = sum.length;
  let alpha = 0;
  for (let u = 0; u < n; u++) {
    for (let v = 0; v < n; v++) alpha = Math.max(alpha, Math.abs(sum[u][v]));
  }
  if (alpha === 0) {
    return { rank: 0, logDet: Number.NEGATIVE_INFINITY, valid: false, logTrace: Number.NEGATIVE_INFINITY };
  }
  const normalized = sum.map((row) => row.map((x) => x / alpha));
  const eigenvalues = symmetricEigenvaluesNormalized(normalized);
  const lambdaMax = eigenvalues[n - 1];
  const rank = eigenvalues.filter((l) => l > RANK_TOL * lambdaMax).length;
  // trace(F) = α·Σλ can overflow/underflow; the log form stays finite for any
  // representable α > 0. Σλ ≥ 1 for PSD F (α is attained on the diagonal).
  const logTrace = Math.log(eigenvalues.reduce((acc, l) => acc + l, 0)) + Math.log(alpha);
  if (rank < n) {
    return { rank, logDet: Number.NEGATIVE_INFINITY, valid: false, logTrace };
  }
  const logDetNormalized = choleskyLogDet(normalized);
  if (logDetNormalized === null) {
    return { rank, logDet: Number.NEGATIVE_INFINITY, valid: false, logTrace };
  }
  return {
    rank,
    logDet: logDetNormalized + n * Math.log(alpha),
    valid: true,
    logTrace,
  };
}

/**
 * Rank-first objective: higher numerical rank always wins; at equal rank,
 * full-rank designs compare by log det (valid scores only), rank-deficient
 * designs by log(trace(F)) information strength (search heuristic only).
 * Strict improvement with a relative tolerance; ties keep the incumbent,
 * which makes every search decision deterministic.
 */
function better(a: DesignScore, b: DesignScore, n: number): boolean {
  if (a.rank !== b.rank) return a.rank > b.rank;
  const tol = (x: number) => IMPROVE_REL_TOL * Math.max(1, Math.abs(x));
  if (a.rank === n) {
    if (a.valid !== b.valid) return a.valid;
    if (!a.valid) return false;
    return a.logDet > b.logDet + tol(b.logDet);
  }
  return a.logTrace > b.logTrace + tol(b.logTrace);
}

function separationOk(indices: number[], grid: number[], minSep: number): boolean {
  for (let i = 1; i < indices.length; i++) {
    if (grid[indices[i]] - grid[indices[i - 1]] < minSep) return false;
  }
  return true;
}

/**
 * Maximum number of additional grid points placeable alongside `selected`
 * under the minimum-separation constraint. Earliest-first packing is optimal
 * for cardinality on a line; selected points act as blockers. Two-pointer
 * scan, O(grid + selected).
 */
function maxAdditional(selected: number[], grid: number[], minSep: number): number {
  const m = selected.length;
  let count = 0;
  let last = Number.NEGATIVE_INFINITY;
  let si = 0;
  for (let j = 0; j < grid.length; j++) {
    while (si < m && selected[si] < j) si++;
    if (si < m && selected[si] === j) continue;
    const t = grid[j];
    if (si > 0 && t - grid[selected[si - 1]] < minSep) continue;
    if (si < m && grid[selected[si]] - t < minSep) continue;
    if (t - last >= minSep) {
      count++;
      last = t;
    }
  }
  return count;
}

function sortedInsert(indices: number[], c: number): number[] {
  const out = [...indices, c];
  out.sort((a, b) => a - b);
  return out;
}

/** Uniform grid indices; null when the minimum separation makes them infeasible. */
function uniformIndices(grid: number[], budget: number, minSep: number): number[] | null {
  const last = grid.length - 1;
  const indices =
    budget === 1
      ? [Math.floor(last / 2)]
      : Array.from({ length: budget }, (_, i) => Math.round((i * last) / (budget - 1)));
  return separationOk(indices, grid, minSep) ? indices : null;
}

/** Leftmost feasible packing; always exists once capacity >= budget was verified. */
function leftmostIndices(grid: number[], budget: number, minSep: number): number[] {
  const indices: number[] = [];
  let prev = Number.NEGATIVE_INFINITY;
  for (let j = 0; j < grid.length && indices.length < budget; j++) {
    if (grid[j] - prev >= minSep) {
      indices.push(j);
      prev = grid[j];
    }
  }
  return indices;
}

interface SearchContext {
  grid: number[];
  matrices: number[][][];
  n: number;
  budget: number;
  minSep: number;
  maxIterations: number;
  evaluations: number;
  trials: number;
  capHit: boolean;
}

function workAvailable(ctx: SearchContext): boolean {
  if (ctx.evaluations >= MAX_EVALUATIONS || ctx.trials >= MAX_TRIALS) {
    ctx.capHit = true;
    return false;
  }
  return true;
}

function scoreOf(ctx: SearchContext, indices: number[]): DesignScore | null {
  if (!workAvailable(ctx)) return null;
  ctx.evaluations++;
  const sum = sumMatrices(
    indices.map((j) => ctx.matrices[j]),
    ctx.n,
  );
  return sum === null ? null : scoreSum(sum);
}

/**
 * Rank-first greedy with feasibility lookahead: a candidate is only accepted
 * when the remaining budget can still be placed (maxAdditional), so the
 * greedy never paints itself into a corner.
 */
function greedyStart(ctx: SearchContext): number[] | null {
  const selected: number[] = [];
  while (selected.length < ctx.budget) {
    let bestIdx = -1;
    let bestScore: DesignScore | null = null;
    const remaining = ctx.budget - selected.length - 1;
    for (let c = 0; c < ctx.grid.length; c++) {
      if (!workAvailable(ctx)) return null;
      ctx.trials++;
      if (selected.includes(c)) continue;
      const trial = sortedInsert(selected, c);
      if (!separationOk(trial, ctx.grid, ctx.minSep)) continue;
      if (maxAdditional(trial, ctx.grid, ctx.minSep) < remaining) continue;
      const score = scoreOf(ctx, trial);
      if (score === null) continue;
      if (bestScore === null || better(score, bestScore, ctx.n)) {
        bestIdx = c;
        bestScore = score;
      }
    }
    if (bestIdx < 0) return null;
    selected.push(bestIdx);
    selected.sort((a, b) => a - b);
  }
  return selected;
}

interface ExchangeOutcome {
  indices: number[];
  score: DesignScore;
  iterations: number;
  termination: string;
}

/** Fedorov-style single-point exchange: best improving swap per sweep. */
function exchange(ctx: SearchContext, start: number[]): ExchangeOutcome | null {
  let current = [...start];
  let currentScore = scoreOf(ctx, current);
  if (currentScore === null) return null;
  let iterations = 0;
  let termination = 'no-improvement';
  while (iterations < ctx.maxIterations) {
    iterations++;
    let best: { indices: number[]; score: DesignScore } | null = null;
    for (let p = 0; p < current.length; p++) {
      for (let c = 0; c < ctx.grid.length; c++) {
        if (!workAvailable(ctx)) {
          return { indices: current, score: currentScore, iterations, termination: 'evaluation-limit' };
        }
        ctx.trials++;
        if (current.includes(c)) continue;
        const trial = sortedInsert(current.filter((_, i) => i !== p), c);
        if (!separationOk(trial, ctx.grid, ctx.minSep)) continue;
        const score = scoreOf(ctx, trial);
        if (score === null) continue;
        if (better(score, currentScore, ctx.n) && (best === null || better(score, best.score, ctx.n))) {
          best = { indices: trial, score };
        }
      }
    }
    if (best === null) {
      termination = 'no-improvement';
      break;
    }
    current = best.indices;
    currentScore = best.score;
    if (iterations === ctx.maxIterations) termination = 'max-iterations';
  }
  return { indices: current, score: currentScore, iterations, termination };
}

/**
 * P4-2 D-optimal sampling time optimization on a discrete candidate grid.
 * Per-candidate Fisher contributions are precomputed by calling the P4-1
 * fisherInformation() engine itself (identical species/params/sigma/working
 * space/sensitivity definitions; no second formula). The final design is
 * re-evaluated by fisherInformation() as an independent consistency check.
 */
export function optimizeSampling(
  config: SamplingDesignConfig,
): EngineResult<SamplingDesignResult> {
  if (config.criterion !== undefined && config.criterion !== 'D-optimal') {
    return err('FIT_CONFIG_INVALID', "Only criterion 'D-optimal' is supported", {
      criterion: config.criterion,
    });
  }
  const budget = config.budget;
  if (!Number.isInteger(budget) || budget < 1 || budget > MAX_BUDGET) {
    return err('FIT_CONFIG_INVALID', `budget must be a positive integer in [1, ${MAX_BUDGET}]`, {
      budget,
    });
  }
  const minSep = config.minTimeSeparation ?? 0;
  if (!Number.isFinite(minSep) || minSep < 0) {
    return err('FIT_CONFIG_INVALID', 'minTimeSeparation must be finite and >= 0', {
      minTimeSeparation: minSep,
    });
  }
  const maxIterations = config.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  if (
    !Number.isInteger(maxIterations) ||
    maxIterations < 1 ||
    maxIterations > MAX_ITERATIONS_LIMIT
  ) {
    return err(
      'FIT_CONFIG_INVALID',
      `maxIterations must be an integer in [1, ${MAX_ITERATIONS_LIMIT}]`,
      { maxIterations },
    );
  }
  const candidateCount = config.candidateCount ?? DEFAULT_CANDIDATE_COUNT;
  const gridRes = buildCandidateGrid(config.tRange, candidateCount);
  if (!gridRes.ok) return gridRes;
  const grid = gridRes.value;

  if (config.observedSpecies === undefined) {
    return err('FIT_CONFIG_INVALID', 'observedSpecies must be explicitly provided for P4-2');
  }
  if (config.sigma === undefined) {
    return err(
      'FIT_WEIGHTS_INVALID',
      'P4-2 requires explicit per-species sigma; the P4-1 unit-weights default is not allowed for design optimization',
    );
  }
  if (budget > grid.length) {
    return err('FIT_CONFIG_INVALID', 'budget exceeds the number of candidate times', {
      budget,
      candidateCount: grid.length,
    });
  }
  if (maxAdditional([], grid, minSep) < budget) {
    return err(
      'FIT_CONFIG_INVALID',
      'Candidate grid cannot accommodate the budget under minTimeSeparation; no feasible design exists',
      { budget, minTimeSeparation: minSep, candidateCount: grid.length },
    );
  }

  const common: FisherInformationConfig = {
    modelId: config.modelId,
    initialState: config.initialState,
    params: config.params,
    parameterIds: config.parameterIds,
    observedSpecies: config.observedSpecies,
    sigma: config.sigma,
    times: [],
  };

  // Precompute F(t_j) with the P4-1 engine itself. The first call also performs
  // the full P4-1 validation (model, IC, params, sigma, t0); any error aborts.
  const firstRes = fisherInformation({ ...common, times: [grid[0]] });
  if (!firstRes.ok) return firstRes;
  const probe = firstRes.value;
  const matrices: number[][][] = [probe.matrix];
  for (let j = 1; j < grid.length; j++) {
    const res = fisherInformation({ ...common, times: [grid[j]] });
    if (!res.ok) return res;
    matrices.push(res.value.matrix);
  }
  const n = probe.nParameters;

  const ctx: SearchContext = {
    grid,
    matrices,
    n,
    budget,
    minSep,
    maxIterations,
    evaluations: 0,
    trials: 0,
    capHit: false,
  };

  const starts: number[][] = [];
  const greedy = greedyStart(ctx);
  if (greedy !== null) starts.push(greedy);
  const uniform = uniformIndices(grid, budget, minSep);
  const fallback = uniform ?? leftmostIndices(grid, budget, minSep);
  const key = (idx: number[]) => idx.join(',');
  if (!starts.some((s) => key(s) === key(fallback))) starts.push(fallback);

  let best: ExchangeOutcome | null = null;
  let startsTried = 0;
  for (const start of starts) {
    if (ctx.capHit) break;
    const outcome = exchange(ctx, start);
    if (outcome === null) continue;
    startsTried++;
    if (best === null || better(outcome.score, best.score, n)) {
      best = outcome;
    }
  }
  if (best === null) {
    // Search caps hit before any start completed: return the feasible fallback
    // design, scored authoritatively by the P4-1 engine (never a fake score).
    const fbRes = fisherInformation({ ...common, times: fallback.map((j) => grid[j]) });
    if (!fbRes.ok) return fbRes;
    best = {
      indices: fallback,
      score: {
        rank: fbRes.value.rank,
        logDet: fbRes.value.logDeterminant,
        valid: fbRes.value.logDeterminantValid,
        logTrace: Number.NEGATIVE_INFINITY,
      },
      iterations: 0,
      termination: 'evaluation-limit',
    };
  }
  const termination = ctx.capHit ? 'evaluation-limit' : best.termination;

  const finalTimes = best.indices.map((j) => grid[j]);
  const finalRes = fisherInformation({ ...common, times: finalTimes });
  if (!finalRes.ok) return finalRes;
  const fisher = finalRes.value;

  const baselineTimes = fallback.map((j) => grid[j]);
  const baselineRes = fisherInformation({ ...common, times: baselineTimes });
  const baseline = baselineRes.ok
    ? {
        times: baselineTimes,
        logDeterminant: baselineRes.value.logDeterminant,
        logDeterminantValid: baselineRes.value.logDeterminantValid,
      }
    : { times: baselineTimes, logDeterminant: Number.NEGATIVE_INFINITY, logDeterminantValid: false };

  const warnings: string[] = [...fisher.warnings];
  if (!baselineRes.ok) {
    warnings.push(
      `基准方案 Fisher 评估失败（${baselineRes.error.code}）：基准无有效 D-optimal 评分，不报告数值改善幅度。`,
    );
  } else if (!baseline.logDeterminantValid) {
    warnings.push('基准方案秩亏或 Cholesky 失败，无有效 D-optimal 评分：不报告数值改善幅度或百分比提升。');
  }
  if (!fisher.logDeterminantValid) {
    warnings.push(
      '所有初始方案与交换搜索均未获得满秩 Fisher 信息矩阵：无可用 D-optimal 评分（criterion=−Infinity）。' +
        '返回的设计满足全部约束，但不能声称提高了参数联合估计精度。',
    );
  }
  if (termination === 'max-iterations') {
    warnings.push(
      `达到最大交换迭代上限（maxIterations=${maxIterations}）：返回当前最佳设计，未确认收敛至网格局部最优。`,
    );
  } else if (termination === 'evaluation-limit') {
    warnings.push(
      `达到搜索安全上限（${MAX_EVALUATIONS} 次评分 / ${MAX_TRIALS} 次尝试）：搜索提前终止，返回当前最佳设计，未确认收敛至网格局部最优。`,
    );
  }

  const improvementOverBaseline =
    fisher.logDeterminantValid && baseline.logDeterminantValid
      ? fisher.logDeterminant - baseline.logDeterminant
      : null;

  return ok({
    times: finalTimes,
    criterion: fisher.logDeterminant,
    fisher,
    baseline,
    improvementOverBaseline,
    diagnostics: {
      iterations: best.iterations,
      evaluations: ctx.evaluations,
      termination,
      candidateCount: grid.length,
      budget,
      minTimeSeparation: minSep,
      tRange: config.tRange,
      parameterIds: fisher.parameterIds,
      observedSpecies: config.observedSpecies,
      startsTried,
    },
    assumptions: `${ASSUMPTIONS_OPTIMIZER}${probe.assumptions}`,
    warnings,
  });
}