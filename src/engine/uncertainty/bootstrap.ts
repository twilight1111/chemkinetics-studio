import { getModel } from '../models/registry';
import { fitModel } from '../fitting';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult, WeightConfig } from '../types/fitting';
import type {
  BootstrapConfig,
  BootstrapFailureReason,
  BootstrapInput,
  BootstrapParameterStats,
  BootstrapReplicate,
  BootstrapResult,
} from '../types/uncertainty';
import {
  estimateNoiseScale,
  replicateSeed,
  simulateReplicateDataset,
} from './resample';
import { mean, pearsonCorrelation, quantileSorted, sampleSd } from './bootstrapStats';

/**
 * Refit seam. The public entry point uses the real fitModel; tests inject a
 * deterministic double to exercise failure counting and classification without
 * relying on random optimizer failures. The bootstrap never modifies fitModel.
 */
export type RefitFn = (
  dataset: ExperimentDataset,
  config: FitConfig,
) => EngineResult<FitResult>;

const DEFAULT_CONFIDENCE = 0.95;
const DEFAULT_MIN_SUCCESSFUL = 30;
const DEFAULT_WARN_SUCCESS_RATE = 0.9;
const DEFAULT_BOUND_HIT_WARN_RATE = 0.05;
const MAX_RESAMPLES = 100000;
/** Working-space absolute tolerance for declaring a parameter on its bound. */
const BOUND_TOL = 1e-9;

const ASSUMPTIONS =
  '参数化 Bootstrap（第一版）：以原始拟合预测值为真值均值，按噪声模型独立重采样高斯噪声并重新拟合，得到参数的经验分布。' +
  'OLS 假设同方差，噪声尺度 s=√(SSE/(n−p)) 由拟合残差估计；WLS 使用用户声明的测量标准差 σ_i=1/√w_i（不由残差估计）。' +
  '每次抽样由 master seed 与 replicate index 派生独立种子，warm-start（multiStart=1）从原始最优值重新拟合，保留原始时间点、初始状态、缺失掩码、权重与参数边界。' +
  'Bootstrap 标准误为经验分布的样本标准差，置信区间取 [α/2, 1−α/2] 百分位数。' +
  '这是全局重采样诊断，与 P2 的局部正态近似（JᵀWJ 信息矩阵）SE/CI 本质不同，二者不可混为一谈。' +
  '百分位区间为一阶精度，对偏态/有偏分布可能失准（BCa 留待后续）；参数触界会截断区间；失败抽样若非随机会使区间有偏。' +
  'Bootstrap 区间不是无条件可靠的真实参数区间。';

interface ResolvedConfig {
  confidence: number;
  minSuccessful: number;
  warnSuccessRate: number;
  boundHitWarnRate: number;
  multiStart: number;
}

/** Parametric bootstrap (phase 3 v1). Calls fitModel; does not modify it. */
export function bootstrapUncertainty(
  input: BootstrapInput,
  onProgress?: (completed: number, total: number) => void,
): EngineResult<BootstrapResult> {
  return runBootstrap(input, fitModel, onProgress);
}

/**
 * Core bootstrap with an injectable refit function. Pre-checks identifiability
 * (refusing unidentifiable models before any resampling), runs nResamples
 * warm-start refits, records every replicate (successes and failures), and
 * summarizes the parameter distribution, correlation and success-rate rules.
 */
export function runBootstrap(
  input: BootstrapInput,
  refit: RefitFn,
  onProgress?: (completed: number, total: number) => void,
): EngineResult<BootstrapResult> {
  const start = Date.now();
  const { dataset, fit, config } = input;

  const resolved = resolveConfig(config);
  if (!resolved.ok) return resolved;
  const { confidence, minSuccessful, warnSuccessRate, boundHitWarnRate, multiStart } = resolved.value;

  if (config.method === 'residual') {
    return err(
      'NOT_IMPLEMENTED',
      'Residual bootstrap is reserved; phase 3 v1 implements the parametric bootstrap',
    );
  }

  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) return modelRes;
  const logScale = new Map<string, boolean>();
  for (const spec of modelRes.value.parameters) logScale.set(spec.id, spec.logScale === true);
  const freeIds = Object.keys(fit.uncertainty.params);

  // Pre-check: refuse unidentifiable models BEFORE resampling. This is
  // "not-executed", distinct from per-replicate "failed"; no CI is fabricated.
  if (!fit.uncertainty.identifiable) {
    return ok(notExecuted(config, confidence, 'unidentifiable', fit, start));
  }
  const noise = estimateNoiseScale(fit);
  if (noise === null) {
    return ok(notExecuted(config, confidence, 'noise-scale-unavailable', fit, start));
  }

  const baseConfig: FitConfig = {
    modelId: fit.modelId,
    initialState: fit.initialState,
    bounds: fit.boundsUsed,
    weights: reconstructWeights(fit),
    optimizer: {
      method: 'lm',
      initialParams: fit.params,
      multiStart,
      ...(config.refit?.maxIterations !== undefined
        ? { maxIterations: config.refit.maxIterations }
        : {}),
      ...(config.refit?.maxEvaluations !== undefined
        ? { maxEvaluations: config.refit.maxEvaluations }
        : {}),
      ...(config.refit?.tolerance !== undefined ? { tolerance: config.refit.tolerance } : {}),
    },
  };

  const replicates: BootstrapReplicate[] = [];
  for (let b = 0; b < config.nResamples; b++) {
    const seed = replicateSeed(config.seed, b);
    const simDataset = simulateReplicateDataset(dataset, fit, noise, seed);
    const refitConfig: FitConfig = {
      ...baseConfig,
      optimizer: { ...baseConfig.optimizer, seed },
    };
    const res = refit(simDataset, refitConfig);
    replicates.push(classifyReplicate(b, seed, res, freeIds, fit.boundsUsed, logScale));
    onProgress?.(b + 1, config.nResamples);
  }

  const successful = replicates.filter((r) => r.status === 'success');
  const nSuccessful = successful.length;
  const nFailed = replicates.length - nSuccessful;
  const successRate = replicates.length > 0 ? nSuccessful / replicates.length : 0;
  const failureCounts = countFailures(replicates);
  const parameters = freeIds.map((id) =>
    parameterStats(id, fit, successful, confidence, minSuccessful),
  );
  const correlation = buildCorrelation(freeIds, successful);
  const intervalsReliable = nSuccessful >= minSuccessful && successRate >= warnSuccessRate;
  const warnings = buildWarnings({
    nSuccessful,
    nFailed,
    successRate,
    minSuccessful,
    warnSuccessRate,
    boundHitWarnRate,
    parameters,
    failureCounts,
  });

  return ok({
    status: 'completed',
    method: 'parametric',
    confidence,
    seed: config.seed,
    nResamples: config.nResamples,
    nAttempted: replicates.length,
    nSuccessful,
    nFailed,
    successRate,
    failureCounts,
    replicates,
    parameters,
    correlation,
    intervalsReliable,
    assumptions: ASSUMPTIONS,
    warnings,
    elapsedMs: Date.now() - start,
  });
}

function resolveConfig(config: BootstrapConfig): EngineResult<ResolvedConfig> {
  if (
    !Number.isInteger(config.nResamples) ||
    config.nResamples < 1 ||
    config.nResamples > MAX_RESAMPLES
  ) {
    return err('FIT_CONFIG_INVALID', `nResamples must be an integer in [1, ${MAX_RESAMPLES}]`, {
      nResamples: config.nResamples,
    });
  }
  if (!Number.isInteger(config.seed)) {
    return err('FIT_CONFIG_INVALID', 'seed must be an integer', { seed: config.seed });
  }
  const confidence = config.confidence ?? DEFAULT_CONFIDENCE;
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    return err('FIT_CONFIG_INVALID', 'confidence must be in (0, 1)', { confidence });
  }
  const minSuccessful = config.minSuccessful ?? DEFAULT_MIN_SUCCESSFUL;
  if (!Number.isInteger(minSuccessful) || minSuccessful < 2) {
    return err('FIT_CONFIG_INVALID', 'minSuccessful must be an integer >= 2', { minSuccessful });
  }
  const warnSuccessRate = config.warnSuccessRate ?? DEFAULT_WARN_SUCCESS_RATE;
  if (!Number.isFinite(warnSuccessRate) || warnSuccessRate <= 0 || warnSuccessRate > 1) {
    return err('FIT_CONFIG_INVALID', 'warnSuccessRate must be in (0, 1]', { warnSuccessRate });
  }
  const boundHitWarnRate = config.boundHitWarnRate ?? DEFAULT_BOUND_HIT_WARN_RATE;
  if (!Number.isFinite(boundHitWarnRate) || boundHitWarnRate < 0 || boundHitWarnRate > 1) {
    return err('FIT_CONFIG_INVALID', 'boundHitWarnRate must be in [0, 1]', { boundHitWarnRate });
  }
  const multiStart = config.refit?.multiStart ?? 1;
  if (!Number.isInteger(multiStart) || multiStart < 1 || multiStart > 20) {
    return err('FIT_CONFIG_INVALID', 'refit.multiStart must be an integer in [1, 20]', {
      multiStart,
    });
  }
  const ri = config.refit?.maxIterations;
  if (ri !== undefined && (!Number.isInteger(ri) || ri < 1)) {
    return err('FIT_CONFIG_INVALID', 'refit.maxIterations must be an integer >= 1', {
      maxIterations: ri,
    });
  }
  const re = config.refit?.maxEvaluations;
  if (re !== undefined && (!Number.isInteger(re) || re < 10)) {
    return err('FIT_CONFIG_INVALID', 'refit.maxEvaluations must be an integer >= 10', {
      maxEvaluations: re,
    });
  }
  const rt = config.refit?.tolerance;
  if (rt !== undefined && (!Number.isFinite(rt) || rt <= 0)) {
    return err('FIT_CONFIG_INVALID', 'refit.tolerance must be finite and > 0', { tolerance: rt });
  }
  return ok({ confidence, minSuccessful, warnSuccessRate, boundHitWarnRate, multiStart });
}

/**
 * Preserve the original weighting exactly. OLS stays unit-weight; WLS replays
 * the per-observation weights actually used (which encode the user-declared
 * sigma), so every refit minimizes the same weighted objective as the original.
 */
function reconstructWeights(fit: FitResult): WeightConfig | undefined {
  if (fit.weightMode !== 'wls') return undefined;
  return {
    mode: 'wls',
    byObservation: fit.residuals.map((r, i) => ({
      t: r.t,
      species: r.species,
      weight: fit.weightsUsed[i],
    })),
  };
}

function classifyReplicate(
  index: number,
  seed: number,
  res: EngineResult<FitResult>,
  freeIds: readonly string[],
  boundsUsed: Record<string, [number, number]>,
  logScale: Map<string, boolean>,
): BootstrapReplicate {
  if (!res.ok) {
    return {
      index,
      seed,
      status: 'failed',
      params: null,
      converged: false,
      termination: null,
      boundHit: false,
      boundHitParams: [],
      qualityStatus: null,
      objectiveValue: null,
      failureReason: 'fit-error',
      failureCode: res.error.code,
    };
  }
  const f = res.value;
  const params: Record<string, number> = {};
  const boundHitParams: string[] = [];
  for (const id of freeIds) {
    const value = f.params[id];
    params[id] = value;
    const [lo, hi] = boundsUsed[id];
    const isLog = logScale.get(id) === true;
    const z = isLog ? Math.log(value) : value;
    const zLo = isLog ? Math.log(lo) : lo;
    const zHi = isLog ? Math.log(hi) : hi;
    if (z <= zLo + BOUND_TOL || z >= zHi - BOUND_TOL) boundHitParams.push(id);
  }
  const converged = f.converged;
  const qualityStatus = f.quality.status;
  const success = converged && qualityStatus !== 'invalid';
  const failureReason: BootstrapFailureReason | null = success
    ? null
    : !converged
      ? 'not-converged'
      : 'invalid-quality';
  return {
    index,
    seed,
    status: success ? 'success' : 'failed',
    params,
    converged,
    termination: f.optimization.termination,
    boundHit: boundHitParams.length > 0,
    boundHitParams,
    qualityStatus,
    objectiveValue: f.objectiveValue,
    failureReason,
    failureCode: null,
  };
}

function countFailures(replicates: readonly BootstrapReplicate[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of replicates) {
    if (r.status !== 'failed') continue;
    const key =
      r.failureReason === 'fit-error'
        ? (r.failureCode ?? 'fit-error')
        : (r.failureReason ?? 'unknown');
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function parameterStats(
  id: string,
  fit: FitResult,
  successful: readonly BootstrapReplicate[],
  confidence: number,
  minSuccessful: number,
): BootstrapParameterStats {
  const estimate = fit.params[id];
  const unit = fit.paramUnits[id];
  const values: number[] = [];
  let boundHits = 0;
  for (const r of successful) {
    if (r.params) values.push(r.params[id]);
    if (r.boundHitParams.includes(id)) boundHits++;
  }
  values.sort((a, b) => a - b);
  const n = values.length;
  const boundHitRate = n > 0 ? boundHits / n : 0;
  if (n === 0) {
    return {
      id,
      unit,
      estimate,
      n: 0,
      mean: null,
      standardError: null,
      ci: null,
      bias: null,
      min: null,
      max: null,
      boundHitRate: 0,
    };
  }
  const m = mean(values);
  const sd = sampleSd(values);
  const alpha = 1 - confidence;
  const ci: [number, number] | null =
    n >= minSuccessful
      ? [quantileSorted(values, alpha / 2), quantileSorted(values, 1 - alpha / 2)]
      : null;
  return {
    id,
    unit,
    estimate,
    n,
    mean: m,
    standardError: sd,
    ci,
    bias: m - estimate,
    min: values[0],
    max: values[n - 1],
    boundHitRate,
  };
}

function buildCorrelation(
  freeIds: readonly string[],
  successful: readonly BootstrapReplicate[],
): Record<string, Record<string, number | null>> {
  const corr: Record<string, Record<string, number | null>> = {};
  if (successful.length < 2) return corr;
  const cols = new Map<string, number[]>();
  for (const id of freeIds) {
    const arr: number[] = [];
    for (const r of successful) if (r.params) arr.push(r.params[id]);
    cols.set(id, arr);
  }
  for (const idU of freeIds) {
    const xu = cols.get(idU) ?? [];
    const row: Record<string, number | null> = {};
    for (const idV of freeIds) {
      const xv = cols.get(idV) ?? [];
      if (idU === idV) {
        const sd = sampleSd(xu);
        row[idV] = sd !== null && sd > 0 ? 1 : null;
      } else {
        row[idV] = pearsonCorrelation(xu, xv);
      }
    }
    corr[idU] = row;
  }
  return corr;
}

function buildWarnings(opts: {
  nSuccessful: number;
  nFailed: number;
  successRate: number;
  minSuccessful: number;
  warnSuccessRate: number;
  boundHitWarnRate: number;
  parameters: readonly BootstrapParameterStats[];
  failureCounts: Record<string, number>;
}): string[] {
  const warnings: string[] = [];
  const {
    nSuccessful,
    nFailed,
    successRate,
    minSuccessful,
    warnSuccessRate,
    boundHitWarnRate,
    parameters,
    failureCounts,
  } = opts;
  if (nFailed > 0) {
    const breakdown = Object.entries(failureCounts)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    warnings.push(
      `${nFailed} 次抽样失败（${breakdown}），已全部记录、未静默丢弃；失败样本不参与区间估计。`,
    );
  }
  if (nSuccessful < minSuccessful) {
    warnings.push(
      `成功抽样数 ${nSuccessful} < 最低要求 ${minSuccessful}：不输出百分位置信区间（样本不足以稳定估计分位数）。`,
    );
  } else if (successRate < warnSuccessRate) {
    warnings.push(
      `抽样成功率 ${(successRate * 100).toFixed(1)}% < 阈值 ${(warnSuccessRate * 100).toFixed(1)}%：失败可能非随机，置信区间可能有偏，请谨慎解读。`,
    );
  }
  for (const p of parameters) {
    if (p.boundHitRate > boundHitWarnRate) {
      warnings.push(
        `参数 ${p.id} 在 ${(p.boundHitRate * 100).toFixed(1)}% 的成功抽样中触界：其置信区间可能被边界截断，不能视为无约束区间。`,
      );
    }
  }
  return warnings;
}

function notExecuted(
  config: BootstrapConfig,
  confidence: number,
  reason: 'unidentifiable' | 'noise-scale-unavailable',
  fit: FitResult,
  start: number,
): BootstrapResult {
  const warnings: string[] = [];
  if (reason === 'unidentifiable') {
    warnings.push(
      `原始拟合不可辨识（秩 ${fit.uncertainty.rank}/${fit.uncertainty.nFree}，条件数 ${fit.uncertainty.conditionNumber}）：` +
        'Bootstrap 预检拒绝执行，不输出任何参数置信区间。此为“未执行”，区别于抽样“失败”。',
    );
  } else {
    warnings.push(
      'OLS 噪声尺度不可估计（n−p≤0）：Bootstrap 预检拒绝执行，不输出任何参数置信区间。此为“未执行”，区别于抽样“失败”。',
    );
  }
  return {
    status: 'not-executed',
    notExecutedReason: reason,
    method: 'parametric',
    confidence,
    seed: config.seed,
    nResamples: config.nResamples,
    nAttempted: 0,
    nSuccessful: 0,
    nFailed: 0,
    successRate: 0,
    failureCounts: {},
    replicates: [],
    parameters: [],
    correlation: {},
    intervalsReliable: false,
    assumptions: ASSUMPTIONS,
    warnings,
    elapsedMs: Date.now() - start,
  };
}