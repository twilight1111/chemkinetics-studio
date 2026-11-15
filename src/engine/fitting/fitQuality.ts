import type { FitMetrics, FitQuality, FitQualityStatus } from '../types/fitting';

export interface FitQualityInput {
  metrics: FitMetrics;
  /** Optimizer convergence only; never sufficient for a trustworthy verdict. */
  converged: boolean;
  warnings: string[];
  /**
   * Local Jacobian identifiability (rank / condition of JᵀWJ). When false the
   * fitted parameters are not trustworthy estimates even if the optimizer
   * converged. Omit for paths without a multi-parameter rank check.
   */
  identifiable?: boolean;
}

/**
 * Scientific validity of a fit, strictly separate from optimizer convergence.
 * Every criterion is RELATIVE (R², finite metrics, identifiability, IC-vs-data
 * scale cautions): there is no absolute concentration cap, so legitimate dilute
 * or high-concentration experiments are never penalised for their scale alone.
 * Shared by the Brent (A→B) and Levenberg–Marquardt (multi-parameter) paths so
 * the convergence ≠ quality ≠ identifiability invariant stays uniform.
 */
export function assessFitQuality(input: FitQualityInput): FitQuality {
  const { metrics, converged, warnings, identifiable } = input;
  const reasons: string[] = [];
  let status: FitQualityStatus = 'ok';

  if (!Number.isFinite(metrics.sse) || !Number.isFinite(metrics.rmse)) {
    status = 'invalid';
    reasons.push('误差指标非有限（SSE/RMSE 为 NaN 或 Infinity），结果不可信。');
  }
  if (metrics.r2 !== null && metrics.r2 < 0) {
    status = 'invalid';
    reasons.push(
      `R²=${metrics.r2.toExponential(3)} < 0：预测比观测均值还差，未通过科学有效性检查（即使优化器收敛）。`,
    );
  }
  if (identifiable === false) {
    status = 'invalid';
    reasons.push(
      '参数局部不可辨识（JᵀWJ 秩亏或严重病态）：存在无法由数据确定的参数方向，拟合值不可作为可信估计（即使优化器收敛）。',
    );
  }
  // Serious cautions that do not outright invalidate (e.g. a confirmed IC far
  // off the data scale). A large IC/data ratio can be legitimate for late-time
  // data, so it is a caution rather than an automatic failure.
  if (status !== 'invalid' && warnings.length > 0) {
    status = 'suspect';
    reasons.push(...warnings);
  }

  return { status, trustworthy: converged && status === 'ok', reasons };
}