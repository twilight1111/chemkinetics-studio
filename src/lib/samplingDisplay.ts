/**
 * P4-3 Stage C (plan §6.3): single-exit display classifiers for sampling-design
 * scores. The optimized side distinguishes valid / rank-deficient /
 * invalid-at-full-rank; the baseline side only valid / invalid — the engine's
 * baseline carries NO rank or nParameters, and none is invented here.
 * Invalid scores are never rendered as -Infinity numbers; a null improvement
 * yields no ratios; the three improvement ratios are labeled separately with
 * their distinct physical/mathematical meanings and must never be conflated.
 */
import type { FisherInformationResult, SamplingDesignResult } from '@/engine';

/** Mirrors CONDITION_LIMIT in uncertainty/fisher.ts (frozen P4-1 code). */
export const CONDITION_LIMIT = 1e8;

export type OptimizedScoreClassification =
  | { kind: 'valid'; logDeterminant: number }
  | { kind: 'rank-deficient'; rank: number; nParameters: number }
  | { kind: 'invalid-full-rank'; rank: number; nParameters: number };

export function classifyOptimizedScore(
  fisher: FisherInformationResult,
): OptimizedScoreClassification {
  if (fisher.rank < fisher.nParameters) {
    return { kind: 'rank-deficient', rank: fisher.rank, nParameters: fisher.nParameters };
  }
  if (!fisher.logDeterminantValid || !Number.isFinite(fisher.logDeterminant)) {
    return { kind: 'invalid-full-rank', rank: fisher.rank, nParameters: fisher.nParameters };
  }
  return { kind: 'valid', logDeterminant: fisher.logDeterminant };
}

/** Baseline has no rank information in the engine result; the classification never adds any. */
export type BaselineScoreClassification =
  | { kind: 'valid'; logDeterminant: number }
  | { kind: 'invalid' };

export function classifyBaselineScore(
  baseline: SamplingDesignResult['baseline'],
): BaselineScoreClassification {
  if (baseline.logDeterminantValid && Number.isFinite(baseline.logDeterminant)) {
    return { kind: 'valid', logDeterminant: baseline.logDeterminant };
  }
  return { kind: 'invalid' };
}

/** Single display exit for any score classification: invalid never shows -Infinity. */
export function formatScore(
  classification: OptimizedScoreClassification | BaselineScoreClassification,
): string {
  switch (classification.kind) {
    case 'valid':
      return classification.logDeterminant.toPrecision(6);
    case 'rank-deficient':
      return `无效（秩亏：rank ${classification.rank} < ${classification.nParameters}，无有效 D-最优评分）`;
    case 'invalid-full-rank':
      return '无效（满秩但 Cholesky/评分计算失败，无有效 D-最优评分）';
    case 'invalid':
      return '无效（无有效 D-最优评分）';
  }
}

export interface ImprovementRatios {
  deltaLogDet: number;
  /** exp(ΔlogDet): Fisher information determinant ratio (optimized / baseline). */
  fisherDeterminantRatio: number;
  /** exp(−ΔlogDet): parameter covariance determinant ratio (optimized / baseline). */
  covarianceDeterminantRatio: number;
  /** exp(−ΔlogDet/2): joint confidence ellipsoid volume ratio (optimized / baseline). */
  confidenceEllipsoidVolumeRatio: number;
}

/** null improvement (either score invalid) means NO valid ratio exists. */
export function improvementRatios(improvement: number | null): ImprovementRatios | null {
  if (improvement === null || !Number.isFinite(improvement)) return null;
  return {
    deltaLogDet: improvement,
    fisherDeterminantRatio: Math.exp(improvement),
    covarianceDeterminantRatio: Math.exp(-improvement),
    confidenceEllipsoidVolumeRatio: Math.exp(-improvement / 2),
  };
}

export const RATIO_DESCRIPTIONS: Record<
  keyof Omit<ImprovementRatios, 'deltaLogDet'>,
  { formula: string; label: string; meaning: string }
> = {
  fisherDeterminantRatio: {
    formula: 'exp(ΔlogDet)',
    label: 'Fisher 行列式之比',
    meaning: '优化方案相对基准的 Fisher 信息行列式之比（信息量广义体积的倒数度量）',
  },
  covarianceDeterminantRatio: {
    formula: 'exp(−ΔlogDet)',
    label: '协方差行列式之比',
    meaning: '局部正态近似下参数协方差矩阵行列式之比（越小表示联合不确定性越小）',
  },
  confidenceEllipsoidVolumeRatio: {
    formula: 'exp(−ΔlogDet/2)',
    label: '联合置信椭球体积之比',
    meaning: '局部正态近似下参数联合置信椭球体积之比（D-最优性的几何解读；不是边际标准误之比）',
  },
};

/** Ratio display: overflow is disclosed, never shown as a normal number. */
export function formatRatio(value: number): string {
  if (Number.isFinite(value)) return value.toPrecision(6);
  if (value === Number.POSITIVE_INFINITY) return '溢出（exp 超出浮点范围，ΔlogDet 过大，比值无法数值表示）';
  if (value === Number.NEGATIVE_INFINITY) return '无效（−Infinity 不是有效比值）';
  return '无效（非有限比值）';
}

export interface ConditionNumberDisplay {
  text: string;
  infinite: boolean;
  /** cond >= 1e8 (Infinity included): ill-conditioned / locally unidentifiable design. */
  illConditioned: boolean;
  meaning: string | null;
}

export function formatConditionNumber(cond: number): ConditionNumberDisplay {
  if (cond === Number.POSITIVE_INFINITY) {
    return {
      text: '∞（秩亏，谱条件数发散）',
      infinite: true,
      illConditioned: true,
      meaning: 'Fisher 矩阵数值秩亏：存在无信息的参数方向，谱条件数发散，设计局部不可辨识',
    };
  }
  if (!Number.isFinite(cond)) {
    return {
      text: '无效（非有限条件数）',
      infinite: false,
      illConditioned: true,
      meaning: '条件数非有限，不能作为可辨识性依据',
    };
  }
  if (cond >= CONDITION_LIMIT) {
    return {
      text: cond.toPrecision(6),
      infinite: false,
      illConditioned: true,
      meaning: `条件数 ≥ ${CONDITION_LIMIT.toExponential(0)}：参数方向近线性相关，局部可辨识性弱，设计病态`,
    };
  }
  return { text: cond.toPrecision(6), infinite: false, illConditioned: false, meaning: null };
}

export interface SamplingTimeRow {
  index: number;
  /** Canonical seconds. */
  t: number;
  text: string;
  /** Outside the observed data domain: the design proposes extrapolated sampling. */
  outOfDomain: boolean;
}

/** Time-table rows (toPrecision(6)); domain null = no data domain to compare against. */
export function samplingTimeRows(
  times: number[],
  domain: [number, number] | null,
): SamplingTimeRow[] {
  return times.map((t, index) => ({
    index,
    t,
    text: t.toPrecision(6),
    outOfDomain: domain !== null && (t < domain[0] || t > domain[1]),
  }));
}