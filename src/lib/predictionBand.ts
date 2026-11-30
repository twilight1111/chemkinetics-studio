import {
  getModel,
  modelJacobian,
  tQuantile975,
  type FitResult,
  type KineticModel,
  type SpeciesId,
} from '@/engine';

/** A pointwise 95% prediction band sample at one fitted-curve time. */
export interface PredictionBandPoint {
  t: number;
  /** Fitted mean ŷ_s(t) = f_s(t; θ̂). */
  mean: number;
  lower: number;
  upper: number;
}

export type PredictionBandRefusalReason =
  | 'unknown-model'
  | 'species-not-in-model'
  | 'not-converged'
  | 'invalid-quality'
  | 'unidentifiable'
  | 'covariance-mismatch'
  | 'no-covariance'
  | 'no-noise-scale'
  | 'nonfinite-prediction'
  | 'nonfinite-variance'
  | 'negative-variance'
  | 'insufficient-points';

export interface PredictionBandSuccess {
  ok: true;
  species: SpeciesId;
  /** Fixed at 0.95: the band uses the same Student-t 0.975 quantile as every CI. */
  confidence: 0.95;
  criticalValue: number;
  degreesOfFreedom: number;
  noiseVariance: number;
  /**
   * 'ols-residual': σ² is the residual variance s²=SSE/(n−p).
   * 'wls-declared': σ² is the species' declared absolute measurement σ²
   * recovered from the fit's weights (w = 1/σ²), never residual-estimated.
   */
  noiseSource: 'ols-residual' | 'wls-declared';
  /** Only fitted-curve points inside the observed time range (no extrapolation). */
  points: PredictionBandPoint[];
  assumptions: string;
}

export interface PredictionBandRefusal {
  ok: false;
  reason: PredictionBandRefusalReason;
  message: string;
}

export type PredictionBandResult = PredictionBandSuccess | PredictionBandRefusal;

function refuse(reason: PredictionBandRefusalReason, message: string): PredictionBandRefusal {
  return { ok: false, reason, message };
}

/**
 * Recover the declared absolute measurement σ for one species from the fit's
 * per-observation weights (w = 1/σ²). The engine app only ever declares an
 * absolute per-species error model, so every observation of a species must
 * share one weight; a non-uniform weight set has no single species σ and is
 * refused rather than averaged into a fabricated value.
 */
function declaredSigma(fit: FitResult, species: SpeciesId): number | null {
  if (fit.residuals.length !== fit.weightsUsed.length) return null;
  const sigmas: number[] = [];
  for (let i = 0; i < fit.residuals.length; i++) {
    if (fit.residuals[i].species !== species) continue;
    const w = fit.weightsUsed[i];
    if (!Number.isFinite(w) || w <= 0) return null;
    sigmas.push(1 / Math.sqrt(w));
  }
  if (sigmas.length === 0) return null;
  if (sigmas.some((s) => !Number.isFinite(s) || s <= 0)) return null;
  const first = sigmas[0];
  const tol = 1e-9 * Math.max(...sigmas);
  if (sigmas.some((s) => Math.abs(s - first) > tol)) return null;
  return first;
}

const OLS_ASSUMPTIONS =
  '95% 逐点预测区间（Pointwise Prediction Interval）：V_pred(t)=g(t)ᵀΣg(t)+σ²，' +
  'g=∂f/∂θ 为拟合点的模型雅可比，Σ 由局部正态近似协方差重建（Σ_uv=ρ_uv·SE_u·SE_v，' +
  '与 Wald CI 同源），σ²=s²=SSE/(n−p) 为残差方差。区间 ŷ±t₀.₉₇₅,ν√V_pred，ν=n−p，' +
  '临界值与 Wald CI 使用同一 Student-t 分位数。该区间是单点预测区间，不是同时置信带；' +
  '它覆盖参数不确定性与测量噪声，但不覆盖模型失配等系统误差。仅绘制在观测时间范围内，不外推。';

const WLS_ASSUMPTIONS =
  '95% 逐点预测区间（Pointwise Prediction Interval）：V_pred(t)=g(t)ᵀΣg(t)+σ_s²，' +
  'g=∂f/∂θ 为拟合点的模型雅可比，Σ 由局部正态近似协方差重建（与 Wald CI 同源），' +
  'σ_s² 为该物种用户声明的绝对测量误差平方（由拟合权重 w=1/σ² 还原，绝不由残差估计）。' +
  '区间 ŷ±t₀.₉₇₅,ν√V_pred，ν=n−p，临界值与 Wald CI 使用同一 Student-t 分位数。' +
  '已知方差说明：WLS 的测量 σ 由用户声明，语义上属已知方差；但本实现仍沿用与 Wald CI 相同的 Student-t 临界值 t₀.₉₇₅,ν，' +
  '而非严格已知-方差（Gaussian）推断所用的标准正态 z₁₋α/₂=1.96。对有限自由度 ν，t₀.₉₇₅,ν 略大于 1.96，' +
  '故就临界值而言本区间较严格已知-σ 推断略偏宽（保守），这是为与其余区间统一的刻意选择。' +
  '因此本区间不得被表述为严格已知-σ 的精确（exact）推断，只能作为该统一 t 临界值下的逐点预测区间解读。' +
  '该区间是单点预测区间，不是同时置信带；σ 声明偏小/偏大时区间宽度随之失真。仅绘制在观测时间范围内，不外推。';

/**
 * Pointwise 95% prediction band for one species via the Delta method, using the
 * SAME local normal-approximation covariance and Student-t critical value as the
 * existing Wald intervals. Refuses (never fabricates) whenever the covariance or
 * the measurement-noise scale is not reliable enough to define a band.
 */
export function computePredictionBand(
  fit: FitResult,
  species: SpeciesId,
): PredictionBandResult {
  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) {
    return refuse('unknown-model', `无法解析拟合模型 ${fit.modelId}，不能计算预测带。`);
  }
  const model: KineticModel = modelRes.value;
  const speciesRow = model.species.indexOf(species);
  if (speciesRow < 0) {
    return refuse('species-not-in-model', `物种 ${species} 不属于模型 ${fit.modelId}。`);
  }
  if (!fit.converged) {
    return refuse('not-converged', '拟合未收敛：拟合参数不是可信的中心，不能构造预测带。');
  }
  if (fit.quality.status === 'invalid') {
    return refuse(
      'invalid-quality',
      `拟合质量无效（${fit.quality.reasons.join('；') || '科学检查未通过'}）：不能构造预测带。`,
    );
  }

  const u = fit.uncertainty;
  if (u.nFree === 0) {
    return refuse('unidentifiable', '没有自由参数：无法定义参数协方差，不能构造预测带。');
  }
  if (u.rank !== u.nFree || !Number.isFinite(u.conditionNumber) || !u.identifiable) {
    return refuse(
      'unidentifiable',
      `参数不可辨识或加权信息矩阵病态（秩 ${u.rank}/${u.nFree}，条件数 ${
        Number.isFinite(u.conditionNumber) ? u.conditionNumber.toExponential(2) : '∞'
      }）：协方差不可靠，拒绝构造预测带。`,
    );
  }

  // Free parameters in model declaration order; the covariance keys must match
  // this exact set, otherwise the parameter-order mapping is unverified.
  const paramIds = model.parameters.map((p) => p.id);
  const freeIds = paramIds.filter((id) => id in u.params);
  if (freeIds.length !== u.nFree) {
    return refuse(
      'covariance-mismatch',
      `不确定度自由参数（${u.nFree}）与模型自由参数（${freeIds.length}）不一致：无法验证参数顺序，拒绝构造预测带。`,
    );
  }

  const dof = fit.observations.used - u.nFree;
  if (dof <= 0) {
    return refuse(
      'no-covariance',
      `有效观测数不超过自由参数数（n−p=${dof}≤0）：残差方差不可估计，拒绝构造预测带。`,
    );
  }
  const criticalValue = tQuantile975(dof);
  if (!Number.isFinite(criticalValue)) {
    return refuse('no-covariance', `自由度 ${dof} 下 t 临界值不可用，拒绝构造预测带。`);
  }

  const se: number[] = [];
  for (const id of freeIds) {
    const pu = u.params[id];
    if (!pu || pu.standardError === null || !Number.isFinite(pu.standardError) || pu.standardError < 0) {
      return refuse('no-covariance', `参数 ${id} 的标准误不可用：协方差不可靠，拒绝构造预测带。`);
    }
    se.push(pu.standardError);
  }
  // Correlation in working space; invariant under the positive diagonal scaling
  // between working and natural parameter space, so it reconstructs the natural
  // covariance as Σ_uv = ρ_uv·SE_u·SE_v.
  const corr: number[][] = freeIds.map((idU) =>
    freeIds.map((idV) => {
      const c = u.correlation[idU]?.[idV];
      return c === null || c === undefined ? Number.NaN : c;
    }),
  );
  if (corr.some((row) => row.some((c) => !Number.isFinite(c)))) {
    return refuse('no-covariance', '参数相关系数不完整或非有限：协方差不可靠，拒绝构造预测带。');
  }

  let noiseVariance: number;
  let noiseSource: PredictionBandSuccess['noiseSource'];
  if (fit.weightMode === 'ols') {
    const rv = u.residualVariance;
    if (rv === null || !Number.isFinite(rv) || rv < 0) {
      return refuse('no-noise-scale', 'OLS 残差方差不可用：无法定义测量噪声尺度，拒绝构造预测带。');
    }
    noiseVariance = rv;
    noiseSource = 'ols-residual';
  } else {
    const sigma = declaredSigma(fit, species);
    if (sigma === null) {
      return refuse(
        'no-noise-scale',
        `WLS 下物种 ${species} 的声明测量 σ 不可用或不唯一：无法定义测量噪声尺度，拒绝构造预测带。`,
      );
    }
    noiseVariance = sigma * sigma;
    noiseSource = 'wls-declared';
  }

  const obsTimes = fit.residuals.map((r) => r.t);
  if (obsTimes.length === 0) {
    return refuse('insufficient-points', '没有可用观测时间点，不能构造预测带。');
  }
  const tMin = Math.min(...obsTimes);
  const tMax = Math.max(...obsTimes);
  if (!(tMax > tMin)) {
    return refuse('insufficient-points', '观测时间范围为空或仅含单点，不能构造预测带。');
  }

  const curveT = fit.fittedCurve.t;
  const curveY = fit.fittedCurve.y;
  if (curveT.length !== curveY.length || curveT.length < 2) {
    return refuse('insufficient-points', '拟合曲线点数不足，不能构造预测带。');
  }

  const params = model.parameters.map((p) => fit.params[p.id]);
  const y0 = model.species.map((sp) => fit.initialState.values[sp]);
  const freeCols = freeIds.map((id) => paramIds.indexOf(id));
  const jacFn = modelJacobian(model);
  const t0 = fit.initialState.t0;

  const points: PredictionBandPoint[] = [];
  for (let i = 0; i < curveT.length; i++) {
    const t = curveT[i];
    if (t < tMin || t > tMax) continue;
    const mean = curveY[i][speciesRow];
    if (!Number.isFinite(mean)) {
      return refuse('nonfinite-prediction', `时间 t=${t} 处拟合预测值非有限，拒绝构造预测带。`);
    }
    const jac = jacFn(t - t0, y0, params);
    const row = jac[speciesRow];
    if (!row || row.length !== paramIds.length) {
      return refuse('nonfinite-variance', `时间 t=${t} 处模型雅可比不可用，拒绝构造预测带。`);
    }
    let vParam = 0;
    let termScale = 0;
    for (let a = 0; a < freeIds.length; a++) {
      const ga = row[freeCols[a]];
      if (!Number.isFinite(ga)) {
        return refuse('nonfinite-variance', `时间 t=${t} 处雅可比分量非有限，拒绝构造预测带。`);
      }
      for (let b = 0; b < freeIds.length; b++) {
        const gb = row[freeCols[b]];
        const term = ga * gb * corr[a][b] * se[a] * se[b];
        vParam += term;
        termScale += Math.abs(term);
      }
    }
    if (!Number.isFinite(vParam)) {
      return refuse('nonfinite-variance', `时间 t=${t} 处参数方差非有限，拒绝构造预测带。`);
    }
    if (vParam < 0) {
      // A covariance quadratic form is non-negative in exact arithmetic; a
      // negative value is roundoff only when negligible relative to the terms.
      if (Math.abs(vParam) > 1e-9 * Math.max(termScale, 1e-300)) {
        return refuse('negative-variance', `时间 t=${t} 处出现显著负的参数方差，拒绝构造预测带。`);
      }
      vParam = 0;
    }
    const vPred = vParam + noiseVariance;
    if (!Number.isFinite(vPred) || vPred < 0) {
      return refuse('negative-variance', `时间 t=${t} 处预测方差无效，拒绝构造预测带。`);
    }
    const half = criticalValue * Math.sqrt(vPred);
    if (!Number.isFinite(half)) {
      return refuse('nonfinite-variance', `时间 t=${t} 处预测区间半宽非有限，拒绝构造预测带。`);
    }
    points.push({ t, mean, lower: mean - half, upper: mean + half });
  }

  if (points.length < 2) {
    return refuse('insufficient-points', '观测时间范围内的拟合曲线点不足，不能构造预测带。');
  }

  return {
    ok: true,
    species,
    confidence: 0.95,
    criticalValue,
    degreesOfFreedom: dof,
    noiseVariance,
    noiseSource,
    points,
    assumptions: fit.weightMode === 'ols' ? OLS_ASSUMPTIONS : WLS_ASSUMPTIONS,
  };
}
