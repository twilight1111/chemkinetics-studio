import { getModel } from '../models/registry';
import { fitModel } from '../fitting';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult, WeightConfig } from '../types/fitting';
import type {
  BootstrapConfig,
  BootstrapFailureReason,
  BootstrapInput,
  BootstrapNotExecutedReason,
  BootstrapParameterStats,
  BootstrapReliability,
  BootstrapReliabilityReason,
  BootstrapReplicate,
  BootstrapResult,
} from '../types/uncertainty';
import {
  assessNoiseScale,
  buildResidualPools,
  estimateNoiseScale,
  replicateSeed,
  simulateReplicateDataset,
  simulateResidualReplicateDataset,
  MIN_RESIDUAL_POOL,
  RESIDUAL_POOL_CAUTION_THRESHOLD,
  type NoiseModel,
  type NoiseScaleAssessment,
} from './resample';
import { mean, pearsonCorrelation, quantileSorted, sampleSd } from './bootstrapStats';
import { computeBcaInterval, type BcaResult } from './bca';
import { jackknifeLooValues, runJackknife, type JackknifeSummary } from './jackknife';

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
  '预检拒绝执行的情形：dataset 与 fit 不一致、原拟合未收敛、科学质量 invalid、不可辨识、噪声尺度不可估计/退化/非有限；这些是“未执行”，区别于抽样“失败”。' +
  '原拟合质量为 suspect 时区间继承其科学疑虑，可靠性状态降级为 caution 并给出明确警告。' +
  'OLS 噪声尺度须与数值精度区分：按 s 相对浓度尺度的比值判定（不使用固定绝对浓度阈值，合法低浓度数据不受影响），' +
  '≤1e-8（求解器/优化器自身相对精度水平）视为数值精度主导，区间宽度是数值误差而非测量不确定度，降级为 unreliable；' +
  '1e-8–1e-6 为无法可靠区分的灰区，保留结果但降级为 caution 并说明噪声尺度来源与判断局限；WLS 的 σ 由用户声明，不做此判定。' +
  '可靠性状态（reliability）独立报告抽样充分性与统计有效性：任一参数触界率超过阈值即视为触界风险，区间不再标记为可靠。' +
  'Bootstrap 区间不是无条件可靠的真实参数区间。';

export const PARAMETRIC_BCA_ASSUMPTIONS =
  'Parametric BCa（附加区间，不替代百分位）：偏差校正 z₀ 由参数化 Bootstrap 成功复制中 θ*<θ̂ 的比例经 Φ⁻¹ 得到；' +
  '加速度 a 由原始数据逐标量观测删除 Jackknife（每条 (t,species) 观测删除一次，保留完整时间网格与其余观测）得到；' +
  '调整分位数按标准 BCa 公式计算，端点取排序成功复制的 type-7 分位数。' +
  '复制分布是参数化的（以拟合预测值为均值），加速度来自原始数据 Jackknife，属混合方法；' +
  '对模型/噪声误设敏感，不等同于经典非参数 BCa。Jackknife 任一次删除重拟合失败/未收敛/触界即拒绝 BCa（D8），' +
  '百分位区间不受影响、照常保留。';

/** Assumptions of the residual bootstrap (empirical residual resampling). */
const RESIDUAL_ASSUMPTIONS =
  '残差 Bootstrap（残差重采样，第一版）：以原始拟合为均值中心，按物种分组对拟合残差 e_ij 中心化得到 e_ij^c=e_ij−ē_j，' +
  '并以有放回方式逐观测从同一物种的残差池抽取 e*_i，构造 y*_i=f̂(t_i;θ̂)+e*_i 后重新拟合。' +
  '物种残差池绝不混合：每个模拟观测只使用其自身物种的残差分布。' +
  '跨物种独立性假设：不同物种的残差以相互独立方式抽样，本方法据此假定不同物种的测量误差相互独立。' +
  '若数据存在共同仪器漂移、共同稀释/进样误差或其他跨物种相关误差（如共享内标、同一批次系统偏差、同一检测器漂移），' +
  '本方法不保留该跨物种相关结构，重采样会破坏该相关性，所得区间宽度可能被失真（通常低估相关误差带来的真实不确定度）。' +
  '仅支持 OLS（同方差）：残差被假定为可交换（独立同分布）的测量误差经验样本；WLS 被明确拒绝（不静默降级为参数化方法），请改用 Parametric。' +
  '每个物种必须有至少 5 个有限残差，否则拒绝执行；任一残差非有限同样拒绝。' +
  '残差池小于软阈值 10（但不少于 5）时给出小样本警告并将可靠性降级为 caution，不改变区间计算或 completed 状态。' +
  '保留原始时间点、物种、缺失掩码、观测顺序与显示单位，模拟负浓度不截断（高斯/经验噪声下负值是合法抽样）。' +
  'Bootstrap 标准误为经验分布的样本标准差，置信区间取百分位数。' +
  '残差法不依赖参数化高斯噪声模型，但依赖残差可交换性与原拟合预测值作为真实均值；' +
  '若残差存在时间相关、异方差或模型系统性失配，经验残差分布可能低估/高估不确定度。' +
  '这是全局重采样诊断，与 P2 的局部正态近似（JᵀWJ）SE/CI 本质不同。参数触界会截断区间；失败抽样若非随机会使区间有偏。' +
  '预检拒绝执行的情形（dataset 与 fit 不一致、未收敛、质量 invalid、不可辨识、WLS、残差池不足/非有限）为“未执行”，区别于抽样“失败”。' +
  '原拟合质量为 suspect 时区间继承其科学疑虑，可靠性降级为 caution。残差法不对噪声尺度做数值精度归属判定（区间宽度直接来自经验残差）。' +
  'Bootstrap 区间不是无条件可靠的真实参数区间。';

export const RESIDUAL_BCA_ASSUMPTIONS =
  'Residual BCa（附加区间，不替代百分位）：偏差校正 z₀ 由残差 Bootstrap 成功复制中 θ*<θ̂ 的比例经 Φ⁻¹ 得到；' +
  '加速度 a 由原始数据逐标量观测删除 Jackknife 得到；调整分位数按标准 BCa 公式计算。' +
  '复制分布来自经验残差重采样（非参数化高斯），加速度来自原始数据 Jackknife，属混合方法；' +
  'Jackknife 任一次删除重拟合失败/未收敛/触界即拒绝 BCa（D8），百分位区间不受影响、照常保留。';

interface ResolvedConfig {
  confidence: number;
  minSuccessful: number;
  warnSuccessRate: number;
  boundHitWarnRate: number;
  multiStart: number;
  includeBca: boolean;
}

/** Parametric bootstrap (phase 3 v1). Calls fitModel; does not modify it. */
export function bootstrapUncertainty(
  input: BootstrapInput,
  onProgress?: (completed: number, total: number) => void,
): EngineResult<BootstrapResult> {
  return runBootstrap(input, fitModel, onProgress);
}

/**
 * Core bootstrap with an injectable refit function. Pre-checks (in order):
 * dataset↔fit consistency, original-fit convergence, identifiability and
 * scientific quality, and noise-scale availability/validity. Refusals return
 * 'not-executed' BEFORE any resampling — distinct from per-replicate 'failed';
 * no CI is fabricated. Then runs nResamples warm-start refits, records every
 * replicate (successes and failures), and summarizes the parameter
 * distribution, correlation, success-rate rules and an independent
 * reliability state (sampling adequacy vs statistical validity).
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
  const { confidence, minSuccessful, warnSuccessRate, boundHitWarnRate, multiStart, includeBca } =
    resolved.value;

  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) return modelRes;
  const logScale = new Map<string, boolean>();
  for (const spec of modelRes.value.parameters) logScale.set(spec.id, spec.logScale === true);
  const freeIds = Object.keys(fit.uncertainty.params);

  // Pre-check 1: the fit must have been produced from THIS dataset. Verified
  // against model species, times, observed values and the used-observation
  // mask — never against the dataset id/name, which can repeat or be missing.
  const consistency = checkDatasetFitConsistency(dataset, fit, modelRes.value.species);
  if (!consistency.ok) return consistency;

  // Pre-check 2: original-fit quality gates. A non-converged, unidentifiable
  // or scientifically invalid fit is not a valid resampling center; refuse
  // before sampling ("not-executed", never a replicate "failure").
  if (!fit.converged) {
    return ok(notExecuted(config, confidence, 'fit-not-converged', fit, start));
  }
  if (!fit.uncertainty.identifiable) {
    return ok(notExecuted(config, confidence, 'unidentifiable', fit, start));
  }
  if (fit.quality.status === 'invalid') {
    return ok(notExecuted(config, confidence, 'fit-invalid-quality', fit, start));
  }
  const suspectOriginalFit = fit.quality.status === 'suspect';

  // Pre-check 3/4: build the replicate generator. The residual method is
  // OLS-only and resamples per-species centered residuals; the parametric
  // method needs an estimable, finite, non-degenerate Gaussian noise scale.
  const isResidual = config.method === 'residual';
  let noise: NoiseModel | null = null;
  let noiseAssessment: NoiseScaleAssessment;
  let simulateReplicate: (seed: number) => ExperimentDataset;
  let residualPoolSizes: Record<string, number> | undefined;
  // Residual-only soft caveat: species whose pool is in [MIN, THRESHOLD) keep
  // running but are flagged via a 'caution' reliability downgrade + warning.
  let smallResidualPool = false;
  const smallPoolSpecies: string[] = [];

  if (isResidual) {
    if (fit.weightMode === 'wls') {
      return ok(notExecuted(config, confidence, 'wls-not-supported', fit, start));
    }
    const built = buildResidualPools(fit);
    if (!built.ok) {
      return ok(notExecuted(config, confidence, built.reason, fit, start, built.detail));
    }
    const residualPools = built.pools;
    residualPoolSizes = {};
    for (const [sp, pool] of residualPools.bySpecies) {
      residualPoolSizes[sp] = pool.length;
      // buildResidualPools accepted only pools >= MIN_RESIDUAL_POOL; flag the
      // ones below the soft advisory threshold for a caution downgrade.
      if (pool.length < RESIDUAL_POOL_CAUTION_THRESHOLD) {
        smallPoolSpecies.push(`${sp}(${pool.length})`);
      }
    }
    smallResidualPool = smallPoolSpecies.length > 0;
    let scale = 0;
    for (const r of fit.residuals) scale = Math.max(scale, Math.abs(r.predicted), Math.abs(r.observed));
    // Empirical residual widths are not a residual-estimated sigma, so the
    // numerical-precision provenance assessment does not apply.
    noiseAssessment = {
      provenance: 'residual-empirical',
      relativeNoise: null,
      concentrationScale: scale,
    };
    simulateReplicate = (seed) => simulateResidualReplicateDataset(dataset, fit, residualPools, seed);
  } else {
    noise = estimateNoiseScale(fit);
    if (noise === null) {
      return ok(notExecuted(config, confidence, 'noise-scale-unavailable', fit, start));
    }
    if (noise.sigma.some((s) => !Number.isFinite(s) || s < 0)) {
      return ok(notExecuted(config, confidence, 'noise-scale-invalid', fit, start));
    }
    if (noise.sigma.every((s) => s === 0)) {
      return ok(notExecuted(config, confidence, 'noise-scale-degenerate', fit, start));
    }
    // Noise-scale provenance. A tiny-but-nonzero OLS residual scale is not
    // automatically measurement noise: on pure/near-pure data it reflects
    // roundoff and solver/optimizer tolerance. Classify RELATIVE to the
    // concentration scale (no absolute concentration threshold). Numerical-
    // dominated scales downgrade intervals to unreliable; the ambiguous band
    // keeps results but downgrades to caution with explicit disclosure.
    noiseAssessment = assessNoiseScale(fit, noise);
    const parametricNoise = noise;
    simulateReplicate = (seed) =>
      simulateReplicateDataset(dataset, fit, parametricNoise, seed);
  }
  const numericalNoise = noiseAssessment.provenance === 'residual-numerical';
  const ambiguousNoise = noiseAssessment.provenance === 'residual-ambiguous';

  // Unified progress: the jackknife refits are part of the same task, so the
  // total is known up front. With includeBca=false this is exactly nResamples,
  // preserving the historical progress contract bit for bit.
  const nJackknife = includeBca ? fit.residuals.length : 0;
  const progressTotal = config.nResamples + nJackknife;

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
    const simDataset = simulateReplicate(seed);
    const refitConfig: FitConfig = {
      ...baseConfig,
      optimizer: { ...baseConfig.optimizer, seed },
    };
    const res = refit(simDataset, refitConfig);
    replicates.push(classifyReplicate(b, seed, res, freeIds, fit.boundsUsed, logScale));
    onProgress?.(b + 1, progressTotal);
  }

  // Jackknife runs AFTER the replicate loop and consumes no RNG, so the
  // bootstrap stream and every percentile endpoint are identical to an
  // includeBca=false run with the same seed (D3/D8). A structural jackknife
  // error (misaligned input) is a real engine error; per-deletion failures are
  // recorded in the summary and only reject BCa.
  let jackknife: JackknifeSummary | undefined;
  if (includeBca) {
    const jk = runJackknife(dataset, fit, refit, {
      ...(config.refit?.maxIterations !== undefined
        ? { maxIterations: config.refit.maxIterations }
        : {}),
      ...(config.refit?.maxEvaluations !== undefined
        ? { maxEvaluations: config.refit.maxEvaluations }
        : {}),
      ...(config.refit?.tolerance !== undefined ? { tolerance: config.refit.tolerance } : {}),
      onProgress: (completed) => onProgress?.(config.nResamples + completed, progressTotal),
    });
    if (!jk.ok) return jk;
    jackknife = jk.value;
  }

  const successful = replicates.filter((r) => r.status === 'success');
  const nSuccessful = successful.length;
  const nFailed = replicates.length - nSuccessful;
  const successRate = replicates.length > 0 ? nSuccessful / replicates.length : 0;
  const failureCounts = countFailures(replicates);
  const parameters = freeIds.map((id) => {
    const bca = includeBca
      ? computeBcaInterval({
          estimate: fit.params[id],
          bootstrapValues: successful.flatMap((r) => {
            const v = r.params?.[id];
            return v === undefined ? [] : [v];
          }),
          // null when ANY deletion failed -> the only BCa rejection (D8).
          jackknifeValues: jackknife ? jackknifeLooValues(jackknife, id) : null,
          confidence,
          minSuccessful,
        })
      : undefined;
    return parameterStats(id, fit, successful, confidence, minSuccessful, bca);
  });
  const correlation = buildCorrelation(freeIds, successful);
  const samplingAdequate = nSuccessful >= minSuccessful && successRate >= warnSuccessRate;
  const boundHitRisk = parameters.some((p) => p.boundHitRate > boundHitWarnRate);
  // Bound truncation is a statistical-validity problem, not a sampling-count
  // problem: severe bound hits downgrade reliability even at 100% success.
  // A numerical-precision-dominated noise scale is likewise a validity problem:
  // the interval width would be a numerical artifact, not measurement uncertainty.
  const intervalsReliable = samplingAdequate && !boundHitRisk && !numericalNoise;
  const reliability = buildReliability({
    executed: true,
    samplingAdequate,
    boundHitRisk,
    suspectOriginalFit,
    smallResidualPool,
    noiseScaleProvenance: noiseAssessment.provenance,
    nSuccessful,
    minSuccessful,
    successRate,
    warnSuccessRate,
  });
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
  if (smallResidualPool) {
    warnings.push(
      `残差池偏小：物种 ${smallPoolSpecies.join('、')} 的有限残差数少于软阈值 ` +
        `${RESIDUAL_POOL_CAUTION_THRESHOLD}（硬下限仍为 ${MIN_RESIDUAL_POOL}）。经验残差分布样本较小，` +
        '尾部（尤其高分位数端点）稳定性有限，Bootstrap 区间可能欠/过度反映真实不确定度。' +
        '该警告不改变区间计算、completed 状态或任何既有统计拒绝规则；样本量达到阈值也不保证统计可靠性，' +
        '仅提示此局限。可靠性状态据此降级为 caution。',
    );
  }
  if (suspectOriginalFit) {
    warnings.push(
      '原始拟合科学质量为 suspect：Bootstrap 以该拟合的预测值为真值均值，区间继承原拟合的科学疑虑' +
        `（${fit.quality.reasons.join('；') || '见原拟合警告'}）。可靠性状态降级为 caution，请结合原拟合警告解读。`,
    );
  }
  if (numericalNoise) {
    warnings.push(
      `OLS 噪声尺度 s=${noise?.olsSigma?.toPrecision(3)} mol/L 仅为浓度尺度 ${noiseAssessment.concentrationScale.toPrecision(3)} mol/L 的 ` +
        `${noiseAssessment.relativeNoise?.toPrecision(3)}（≤1e-8，处于求解器/优化器自身相对精度水平）：残差由浮点舍入与数值积分/优化容差主导，` +
        '不是有效测量噪声。Bootstrap SE/CI 宽度反映的是数值误差而非测量不确定度，不得作为可信参数区间。可靠性降级为 unreliable。',
    );
  } else if (ambiguousNoise) {
    warnings.push(
      `OLS 噪声尺度 s=${noise?.olsSigma?.toPrecision(3)} mol/L 相对浓度尺度为 ${noiseAssessment.relativeNoise?.toPrecision(3)}` +
        '（介于 1e-8 与 1e-6 之间）：无法可靠区分真实测量噪声与数值积分/舍入残差（求解器默认 rtol=1e-8）。' +
        '噪声尺度来源为拟合残差估计 s=√(SSE/(n−p))，其测量噪声解释在此水平不成立或无法验证；结果保留，但可靠性降级为 caution，区间解读须谨慎。',
    );
  }
  if (jackknife !== undefined) {
    if (jackknife.nFailed > 0) {
      const breakdown = Object.entries(jackknife.failureCounts)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      warnings.push(
        `${jackknife.nFailed}/${jackknife.nObservations} 次 Jackknife 删除重拟合失败（${breakdown}）：逐条记录见 jackknife.records。` +
          '按 D8 仅拒绝 BCa，百分位区间不受影响、照常保留。',
      );
    }
    for (const p of parameters) {
      const b = p.bca;
      if (!b) continue;
      if (b.status === 'rejected') {
        warnings.push(
          `参数 ${p.id} 的 Parametric BCa 区间被拒绝（${b.rejectionReasons.join(', ')}）；未输出 BCa 区间，百分位区间（若存在）仍然有效。`,
        );
      } else if (b.z0 !== null && Math.abs(b.z0) > 2) {
        warnings.push(
          `参数 ${p.id} 的 BCa 偏差校正 z₀=${b.z0.toPrecision(3)}（|z₀|>2）：Bootstrap 分布显著偏斜或其中位数远离原估计，` +
            'BCa 调整幅度大，请谨慎解读（仅警告，不作拒绝）。',
        );
      }
    }
  }

  const bcaMethod: BootstrapResult['bcaMethod'] = isResidual ? 'residual-bca' : 'parametric-bca';

  return ok({
    status: 'completed',
    method: config.method,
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
    reliability,
    assumptions: isResidual
      ? includeBca
        ? RESIDUAL_ASSUMPTIONS + RESIDUAL_BCA_ASSUMPTIONS
        : RESIDUAL_ASSUMPTIONS
      : includeBca
        ? ASSUMPTIONS + PARAMETRIC_BCA_ASSUMPTIONS
        : ASSUMPTIONS,
    warnings,
    ...(jackknife !== undefined ? { jackknife, bcaMethod } : {}),
    ...(residualPoolSizes !== undefined ? { residualPoolSizes } : {}),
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
  const includeBca = config.includeBca ?? false;
  if (typeof config.includeBca !== 'undefined' && typeof config.includeBca !== 'boolean') {
    return err('FIT_CONFIG_INVALID', 'includeBca must be a boolean', {
      includeBca: config.includeBca,
    });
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
  return ok({ confidence, minSuccessful, warnSuccessRate, boundHitWarnRate, multiStart, includeBca });
}

/**
 * Verify that `fit` was produced from exactly `dataset`. The authoritative
 * record of what the fit actually used is fit.residuals (one entry per used
 * observation, in order). We require a bijection between residual entries and
 * the dataset's present observations of model species, with identical times
 * and observed values. Dataset id/name are never used as evidence: they can
 * repeat across different datasets or be missing entirely.
 */
function checkDatasetFitConsistency(
  dataset: ExperimentDataset,
  fit: FitResult,
  modelSpecies: readonly string[],
): EngineResult<true> {
  const mismatch = (kind: string, message: string, details?: Record<string, unknown>) =>
    err('BOOTSTRAP_INPUT_MISMATCH', `Bootstrap dataset/fit mismatch (${kind}): ${message}`, {
      kind,
      ...details,
    });

  // When the dataset declares a source model (preset metadata), it must agree.
  const metaModel = dataset.meta?.model;
  if (metaModel !== undefined && metaModel !== fit.modelId) {
    return mismatch('model', `dataset meta.model "${metaModel}" != fit.modelId "${fit.modelId}"`, {
      datasetModel: metaModel,
      fitModel: fit.modelId,
    });
  }
  const unknown = dataset.species.filter((s) => !modelSpecies.includes(s));
  if (unknown.length > 0) {
    return mismatch('species', 'dataset species not present in the fitted model', {
      species: unknown,
      modelSpecies,
    });
  }
  if (fit.observations.used !== fit.residuals.length) {
    return mismatch('observation-count', 'fit.observations.used disagrees with fit.residuals', {
      used: fit.observations.used,
      residuals: fit.residuals.length,
    });
  }

  // Present observations, keyed exactly as the fitter enumerates them:
  // dataset.points x (model.species ∩ dataset.species), value !== undefined.
  const present = new Map<string, number>();
  for (const pt of dataset.points) {
    if (pt.t < fit.initialState.t0) {
      return mismatch('time-before-t0', `observation at t=${pt.t} precedes fit t0=${fit.initialState.t0}`, {
        t: pt.t,
        t0: fit.initialState.t0,
      });
    }
    for (const sp of modelSpecies) {
      if (!dataset.species.includes(sp)) continue;
      const v = pt.concentrations[sp];
      if (v === undefined) continue;
      const key = `${pt.t}|${sp}`;
      if (present.has(key)) {
        return mismatch('duplicate-time', `duplicate observation time t=${pt.t}`, { t: pt.t });
      }
      present.set(key, v);
    }
  }

  const residualKeys = new Set<string>();
  for (const r of fit.residuals) {
    const key = `${r.t}|${r.species}`;
    if (residualKeys.has(key)) {
      return mismatch('duplicate-residual', `fit.residuals contains ${key} twice`, { key });
    }
    residualKeys.add(key);
    const v = present.get(key);
    if (v === undefined) {
      return mismatch(
        'observation-missing',
        `fit used (${r.t}, ${r.species}) but the dataset has no such observation (time grid or missing mask changed)`,
        { t: r.t, species: r.species },
      );
    }
    if (!Number.isFinite(v) || v !== r.observed) {
      return mismatch(
        'observation-changed',
        `observed value at (${r.t}, ${r.species}) differs from the fit residual record`,
        { t: r.t, species: r.species, datasetValue: v, fitObserved: r.observed },
      );
    }
  }
  for (const key of present.keys()) {
    if (!residualKeys.has(key)) {
      return mismatch(
        'mask-changed',
        `dataset observation ${key} was not used by the supplied fit (missing mask or species columns changed)`,
        { key },
      );
    }
  }
  return ok(true);
}

/**
 * Independent reliability state. Sampling adequacy (count/rate) and statistical
 * validity (bound truncation, suspect original fit) are separate facets: a run
 * can have 100% success yet untrustworthy intervals because a parameter piles
 * up on its bound.
 */
function buildReliability(opts: {
  executed: boolean;
  samplingAdequate: boolean;
  boundHitRisk: boolean;
  suspectOriginalFit: boolean;
  /** Residual only: some species pool < RESIDUAL_POOL_CAUTION_THRESHOLD. */
  smallResidualPool?: boolean;
  noiseScaleProvenance: BootstrapReliability['noiseScaleProvenance'];
  nSuccessful: number;
  minSuccessful: number;
  successRate: number;
  warnSuccessRate: number;
}): BootstrapReliability {
  const {
    executed,
    samplingAdequate,
    boundHitRisk,
    suspectOriginalFit,
    smallResidualPool = false,
    noiseScaleProvenance,
  } = opts;
  const reasons: BootstrapReliabilityReason[] = [];
  if (!executed) {
    return {
      status: 'not-executed',
      samplingAdequate: false,
      boundHitRisk: false,
      suspectOriginalFit,
      noiseScaleProvenance: 'not-assessed',
      reasons: ['not-executed'],
    };
  }
  if (opts.nSuccessful < opts.minSuccessful) reasons.push('insufficient-successful');
  else if (opts.successRate < opts.warnSuccessRate) reasons.push('low-success-rate');
  if (boundHitRisk) reasons.push('bound-hit-risk');
  if (suspectOriginalFit) reasons.push('suspect-original-fit');
  if (smallResidualPool) reasons.push('residual-pool-small');
  const numericalNoise = noiseScaleProvenance === 'residual-numerical';
  const ambiguousNoise = noiseScaleProvenance === 'residual-ambiguous';
  if (numericalNoise) reasons.push('noise-scale-numerical');
  if (ambiguousNoise) reasons.push('noise-scale-ambiguous');
  // A small residual pool is a tail-stability caveat, not a rejection: it must
  // NOT flip intervalsReliable (which stays sampling/validity driven), only the
  // reported status, exactly like the ambiguous-noise band.
  const intervalsReliable = samplingAdequate && !boundHitRisk && !numericalNoise;
  const status: BootstrapReliability['status'] = !intervalsReliable
    ? 'unreliable'
    : suspectOriginalFit || ambiguousNoise || smallResidualPool
      ? 'caution'
      : 'reliable';
  return {
    status,
    samplingAdequate,
    boundHitRisk,
    suspectOriginalFit,
    noiseScaleProvenance,
    reasons,
  };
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
  bca?: BcaResult,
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
      ...(bca !== undefined ? { bca } : {}),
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
    ...(bca !== undefined ? { bca } : {}),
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
  reason: BootstrapNotExecutedReason,
  fit: FitResult,
  start: number,
  detail?: string,
): BootstrapResult {
  const refusal = 'Bootstrap 预检拒绝执行，不输出任何参数置信区间。此为“未执行”，区别于抽样“失败”。';
  const warnings: string[] = [];
  switch (reason) {
    case 'unidentifiable':
      warnings.push(
        `原始拟合不可辨识（秩 ${fit.uncertainty.rank}/${fit.uncertainty.nFree}，条件数 ${fit.uncertainty.conditionNumber}）：${refusal}`,
      );
      break;
    case 'fit-not-converged':
      warnings.push(
        `原始拟合未收敛（终止原因 ${fit.optimization.termination}）：当前参数未必是最优解，不能作为重采样中心。${refusal}`,
      );
      break;
    case 'fit-invalid-quality':
      warnings.push(
        `原始拟合科学质量 invalid（${fit.quality.reasons.join('；') || '见原拟合诊断'}）：即使优化器收敛也不可信。${refusal}`,
      );
      break;
    case 'noise-scale-unavailable':
      warnings.push(`OLS 噪声尺度不可估计（n−p≤0）：${refusal}`);
      break;
    case 'noise-scale-degenerate':
      warnings.push(
        `噪声尺度恒为 0（残差完全为零或所有声明 σ 为零）：重采样将退化为点质量，零宽度区间是虚假的确定性。${refusal}`,
      );
      break;
    case 'noise-scale-invalid':
      warnings.push(
        `存在非有限或负的噪声尺度（如 WLS 权重为 0/非法导致 σ=1/√w 非有限）：无法生成合法的高斯重采样。${refusal}`,
      );
      break;
    case 'wls-not-supported':
      warnings.push(
        `残差 Bootstrap 仅支持 OLS（同方差、残差可交换）；当前拟合为 WLS，残差按测量 σ 加权后不同方差，不可直接重采样。` +
          `本方法已被拒绝，不会静默降级为参数化方法：请改用 Parametric Bootstrap，或改以 OLS 重新拟合后再运行残差法。${refusal}`,
      );
      break;
    case 'insufficient-residual-pool':
      warnings.push(
        `至少一个物种的有限残差数不足最小要求（${detail ?? '见物种明细'}）：经验残差分布样本过小，无法稳定代表噪声。${refusal}`,
      );
      break;
    case 'residual-nonfinite':
      warnings.push(
        `拟合残差包含非有限值（${detail ?? '见物种明细'}）：残差池不可用，无法进行残差重采样。${refusal}`,
      );
      break;
  }
  return {
    status: 'not-executed',
    notExecutedReason: reason,
    method: config.method,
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
    reliability: buildReliability({
      executed: false,
      samplingAdequate: false,
      boundHitRisk: false,
      suspectOriginalFit: fit.quality.status === 'suspect',
      noiseScaleProvenance: 'not-assessed',
      nSuccessful: 0,
      minSuccessful: 0,
      successRate: 0,
      warnSuccessRate: 0,
    }),
    assumptions: config.method === 'residual' ? RESIDUAL_ASSUMPTIONS : ASSUMPTIONS,
    warnings,
    elapsedMs: Date.now() - start,
  };
}