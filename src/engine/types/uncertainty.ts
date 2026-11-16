import type { ExperimentDataset, InitialState, SpeciesId } from './data';
import type { FitQualityStatus, FitResult, OptimizationInfo } from './fitting';
import type { EngineErrorCode } from './errors';

/**
 * Phase-3 bootstrap configuration. Version 1 implements the PARAMETRIC
 * bootstrap; 'residual' is reserved and returns NOT_IMPLEMENTED. The master
 * seed plus the replicate index determine every replicate's random draws, so
 * splitting the work into parallel chunks cannot change the sampled results.
 */
export interface BootstrapConfig {
  /** 'parametric' is implemented in phase 3 v1; 'residual' is reserved. */
  method: 'residual' | 'parametric';
  /** Number of bootstrap replicates; integer >= 1. */
  nResamples: number;
  /** Master seed (integer). Required for reproducibility. */
  seed: number;
  /** Confidence level for percentile CIs, in (0, 1); default 0.95. */
  confidence?: number;
  /**
   * Minimum successful replicates required to emit percentile CIs; integer
   * >= 2, default 30. Below this the CI is suppressed (null), never fabricated.
   */
  minSuccessful?: number;
  /**
   * Success-rate below which emitted CIs are flagged unreliable, in (0, 1];
   * default 0.9. Non-random failures can bias the interval.
   */
  warnSuccessRate?: number;
  /**
   * Per-parameter bound-hit rate above which the CI is flagged as possibly
   * truncated by the bounds, in [0, 1]; default 0.05.
   */
  boundHitWarnRate?: number;
  /** Optional refit optimizer overrides; warm-start multiStart defaults to 1. */
  refit?: BootstrapRefitOptions;
}

export interface BootstrapRefitOptions {
  /** Seeded starts per refit; integer 1..20, default 1 (warm-start from the optimum). */
  multiStart?: number;
  /** LM iteration cap per start; integer >= 1. */
  maxIterations?: number;
  /** Total objective-evaluation budget per refit; integer >= 10. */
  maxEvaluations?: number;
  /** Relative objective-change convergence tolerance; finite > 0. */
  tolerance?: number;
}

/**
 * Inputs for a bootstrap run. The original dataset supplies the time points,
 * the observation missing mask and the display units; the original successful
 * fit supplies the optimum, residuals, declared weights, bounds, initial state
 * and identifiability diagnostics. Everything except the optimizer warm-start
 * is preserved across replicates.
 */
export interface BootstrapInput {
  dataset: ExperimentDataset;
  fit: FitResult;
  config: BootstrapConfig;
}

/** Why a replicate failed; null on success. */
export type BootstrapFailureReason =
  /** fitModel returned ok but the optimizer did not converge. */
  | 'not-converged'
  /** Converged but quality.status === 'invalid' (scientifically unusable). */
  | 'invalid-quality'
  /** fitModel returned an EngineError; the code is recorded in failureCode. */
  | 'fit-error';

/**
 * One bootstrap replicate. Every replicate is recorded — failures are never
 * silently dropped. A parameter landing on a bound is flagged (boundHit) but
 * is NOT automatically a failure.
 */
export interface BootstrapReplicate {
  index: number;
  seed: number;
  status: 'success' | 'failed';
  /**
   * Free-parameter estimates (parameter units) when the refit returned ok, even
   * if not converged; null when the refit errored. Only status === 'success'
   * replicates enter the distribution statistics.
   */
  params: Record<string, number> | null;
  converged: boolean;
  termination: OptimizationInfo['termination'] | null;
  boundHit: boolean;
  boundHitParams: string[];
  qualityStatus: FitQualityStatus | null;
  objectiveValue: number | null;
  failureReason: BootstrapFailureReason | null;
  failureCode: EngineErrorCode | null;
}

/** Bootstrap distribution summary for one free parameter. */
export interface BootstrapParameterStats {
  id: string;
  unit: string;
  /** Original point estimate, for reference only (not a bootstrap output). */
  estimate: number;
  /** Successful replicates contributing to this distribution. */
  n: number;
  mean: number | null;
  /** Bootstrap standard error = sample SD of the replicate distribution. */
  standardError: number | null;
  /** Percentile CI at the configured confidence; null when n < minSuccessful. */
  ci: [number, number] | null;
  /** Bootstrap bias = mean - estimate (diagnostic; not auto-corrected in v1). */
  bias: number | null;
  min: number | null;
  max: number | null;
  /** Fraction of successful replicates where this parameter hit a bound. */
  boundHitRate: number;
}

/**
 * Result of a parametric bootstrap. This is a GLOBAL resampling diagnostic and
 * is deliberately distinct from the P2 local normal-approximation uncertainty
 * (FitUncertainty from the JᵀWJ information matrix); the two must not be
 * conflated. Percentile CIs are not unconditionally reliable true-parameter
 * intervals.
 */
export interface BootstrapResult {
  /** 'not-executed' = pre-check refused; 'completed' = resampling ran. */
  status: 'not-executed' | 'completed';
  /** Machine-readable reason when status === 'not-executed'. */
  notExecutedReason?: 'unidentifiable' | 'noise-scale-unavailable';
  method: 'parametric' | 'residual';
  confidence: number;
  seed: number;
  /** Requested replicate count. */
  nResamples: number;
  /** Replicates actually run (0 when not-executed). */
  nAttempted: number;
  nSuccessful: number;
  nFailed: number;
  /** nSuccessful / nAttempted; 0 when not-executed. */
  successRate: number;
  /** Failure counts keyed by reason, or by engine code for 'fit-error'. */
  failureCounts: Record<string, number>;
  /** Every replicate in index order; failures recorded, never dropped. */
  replicates: BootstrapReplicate[];
  /** Per-free-parameter stats; empty when not-executed. */
  parameters: BootstrapParameterStats[];
  /**
   * Empirical bootstrap correlation of the free-parameter estimates across
   * successful replicates (global). Null entries when a variance is zero.
   * Empty when not-executed or fewer than 2 successful replicates.
   */
  correlation: Record<string, Record<string, number | null>>;
  /** True only when CIs are emitted and the success-rate rules are satisfied. */
  intervalsReliable: boolean;
  /** Explicit statistical assumptions and caveats. */
  assumptions: string;
  warnings: string[];
  /** Wall-clock milliseconds; metadata only, excluded from reproducibility. */
  elapsedMs: number;
}

/**
 * Phase-3 reserved interface: profile likelihood re-optimizes all other free
 * parameters at each fixed value of the profiled parameter, yielding CIs that
 * do not rely on the local normal approximation. NOT_IMPLEMENTED for now.
 */
export interface ProfileLikelihoodConfig {
  modelId: string;
  initialState: InitialState;
  /** Parameter id to profile. */
  parameter: string;
  /** Grid of fixed values (parameter units) at which to re-optimize. */
  grid: number[];
  /** Confidence level for the likelihood-ratio interval; default 0.95. */
  confidence?: number;
}

export interface ProfileLikelihoodResult {
  parameter: string;
  grid: number[];
  /** Weighted SSE at each grid point after re-optimizing the other parameters. */
  profileSse: number[];
  /** Likelihood-ratio confidence interval; null when the grid does not bracket it. */
  interval: [number, number] | null;
}

/**
 * Phase-4 reserved interface: Fisher information at a design (candidate
 * sampling times) for D-optimal experimental design. NOT_IMPLEMENTED for now.
 */
export interface FisherInformationConfig {
  modelId: string;
  initialState: InitialState;
  /** Parameter values at which to evaluate the information matrix. */
  params: Record<string, number>;
  /** Candidate sampling times (seconds). */
  times: number[];
  /** User-declared measurement sigma per species (mol/L); default unit weights. */
  sigma?: Record<SpeciesId, number>;
}

export interface FisherInformationResult {
  parameterIds: string[];
  /** Fisher information matrix, rows/cols in parameterIds order. */
  matrix: number[][];
  /** log det(matrix); -Infinity when singular. */
  logDeterminant: number;
  conditionNumber: number;
}