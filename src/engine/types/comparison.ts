import type { ExperimentDataset, InitialState, SpeciesId } from './data';
import type { FitResult, OptimizerConfig, WeightConfig } from './fitting';

/**
 * P6-1 multi-model comparison under OLS. Every candidate is refit from scratch
 * on the SAME dataset with the SAME confirmed initial state; the comparison is
 * only meaningful when all ranked candidates share one identical valid
 * observation set (same (t, species) keys, same observed values, same n).
 *
 * Information criteria use the full Gaussian likelihood with a profiled
 * residual-variance parameter:
 *   AIC  = n[ln(2π) + 1 + ln(SSE/n)] + 2K
 *   AICc = AIC + 2K(K+1)/(n−K−1)          (null when n−K−1 ≤ 0)
 *   BIC  = n[ln(2π) + 1 + ln(SSE/n)] + K·ln n
 * where K = p + 1 and p = FitMetrics.p is the free KINETIC parameter count
 * (σ² is profiled out and adds the +1). This is deliberately NOT the
 * computeMetrics AIC (that path uses p and omits the constant term).
 *
 * The relative ranking of information criteria is a description of which model
 * is most parsimonious for THIS data under i.i.d. Gaussian assumptions. It is
 * NEVER the probability that a model is scientifically correct.
 */
export const COMPARISON_ASSUMPTION =
  '信息准则比较假设：残差独立同分布、同方差、高斯噪声（OLS），σ² 由剖面极大似然估计；所有参与排名的模型共享完全一致的有效观测集（相同时间点、物种、观测值与 n）。' +
  '信息准则的相对排名只表示在当前数据与上述假设下哪个模型更简约，绝不等于模型为真的概率。' +
  '被排除模型不参与排名与权重；有警告的模型可参与排名，但其警告必须单独展示，不得视为科学上已验证有效。';

/** One candidate model, always refit under OLS. */
export interface ComparisonCandidate {
  modelId: string;
  /** Optional optimizer overrides; default model behavior (Brent for A→B, LM otherwise). */
  optimizer?: OptimizerConfig;
  /**
   * Weighting is NOT part of an OLS comparison. If present and mode === 'wls'
   * the candidate is excluded with code 'wls-not-comparable'; 'ols' (or absent)
   * proceeds with unit weights.
   */
  weights?: WeightConfig;
}

export interface ComparisonRequest {
  dataset: ExperimentDataset;
  /** One confirmed initial state shared by every candidate (validated per model). */
  initialState: InitialState;
  candidates: ComparisonCandidate[];
}

/** Trust classification; only 'trusted' and 'warned' entries are ranked. */
export type ComparisonRank = 'trusted' | 'warned' | 'excluded';

export type ComparisonExclusionCode =
  | 'fit-error'
  | 'not-converged'
  | 'quality-invalid'
  | 'not-identifiable'
  | 'dataset-inconsistent'
  | 'initial-state-inconsistent'
  | 'observation-set-inconsistent'
  | 'wls-not-comparable'
  | 'degenerate-sse';

export interface ComparisonExclusion {
  code: ComparisonExclusionCode;
  message: string;
}

/** Gaussian information criteria for one fitted model. */
export interface ModelCriteria {
  /** Observations actually used (== the shared comparison n). */
  n: number;
  /** Free KINETIC parameters (FitMetrics.p). */
  p: number;
  /** p + 1: the profiled residual-variance parameter is counted. */
  k: number;
  sse: number;
  rmse: number;
  /** null when SSE ≤ 0 or non-finite (IC diverges; see exclusion 'degenerate-sse'). */
  aic: number | null;
  /** null when n − K − 1 ≤ 0, SSE ≤ 0, or non-finite. */
  aicc: number | null;
  /** null when SSE ≤ 0 or non-finite. */
  bic: number | null;
}

/** Deltas relative to the best (minimum) value of each criterion among ranked models. */
export interface ModelDeltas {
  aic: number | null;
  aicc: number | null;
  bic: number | null;
}

export interface ModelComparisonEntry {
  modelId: string;
  modelName: string;
  rank: ComparisonRank;
  /** 1-based order under the chosen metric among ranked models; null when excluded. */
  rankIndex: number | null;
  exclusions: ComparisonExclusion[];
  /**
   * Non-fatal scientific cautions for a ranked-but-warned model (quality
   * 'suspect'). Never conflated with exclusion or with scientific validity.
   */
  warnings: string[];
  /** Full fit when fitting succeeded (even if excluded afterwards); null on fit failure. */
  fit: FitResult | null;
  /** null on fit failure. */
  criteria: ModelCriteria | null;
  /** null for excluded models. */
  deltas: ModelDeltas | null;
  /** Akaike weight under the chosen metric; null for excluded models. */
  weight: number | null;
}

export type ComparisonMetric = 'aicc' | 'aic';

export interface ModelComparisonResult {
  /** Explicit statistical assumptions (COMPARISON_ASSUMPTION). */
  assumption: string;
  /** Shared observation count across all ranked candidates. */
  n: number;
  /** Observed species set (the dataset species that produced observations). */
  species: SpeciesId[];
  /** Stable fingerprint of the shared valid observation set. */
  observationFingerprint: string;
  /** Stable fingerprint of the shared confirmed initial state. */
  initialStateFingerprint: string;
  entries: ModelComparisonEntry[];
  /** Chosen ranking metric; null when no model is rankable. */
  metric: ComparisonMetric | null;
  /** Explicit reason when metric === 'aic' (AICc could not be used uniformly). */
  metricFallbackReason: string | null;
  /** Weight label, e.g. 'AICc 权重（ΔAICc 越小权重越大）'; null when none. */
  weightLabel: string | null;
  /** Sum of ranked weights (≈1); null when no model is rankable. */
  weightSum: number | null;
  /** Transparency notes (BIC kept separate from AIC/AICc weights, etc.). */
  notes: string[];
}

/** Stable, order-independent fingerprint of an observation set. */
export interface ObservationSetFingerprint {
  n: number;
  species: SpeciesId[];
  /** Sorted `t|species` keys with their observed value, for exact equality. */
  fingerprint: string;
}
