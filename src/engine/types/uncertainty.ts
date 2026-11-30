import type { ExperimentDataset, InitialState, SpeciesId } from './data';
import type { FitQualityStatus, FitResult, OptimizationInfo } from './fitting';
import type { EngineErrorCode } from './errors';
import type { BcaResult } from '../uncertainty/bca';
import type { JackknifeSummary } from '../uncertainty/jackknife';

/**
 * Bootstrap configuration. Both the PARAMETRIC bootstrap (Gaussian noise added
 * to the fitted mean using an estimated/declared sigma) and the RESIDUAL
 * bootstrap (per-species centered residuals resampled with replacement) are
 * implemented; the interval method (percentile vs BCa) is orthogonal to the
 * replication method. The master seed plus the replicate index determine every
 * replicate's random draws, so splitting the work into parallel chunks cannot
 * change the sampled results.
 */
export interface BootstrapConfig {
  /** 'parametric' adds Gaussian noise; 'residual' resamples centered residuals (OLS only). */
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
  /**
   * Compute Parametric BCa intervals in addition to the percentile intervals.
   * Engine default is false: existing callers get the same result shape and
   * cost (no jackknife). Enabling it adds n observation-deletion refits
   * (n = fit.residuals.length) and never changes the percentile intervals or
   * the bootstrap random stream. The UI enables it explicitly.
   */
  includeBca?: boolean;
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
 * is preserved across replicates. The entry point verifies that the fit was
 * actually produced from THIS dataset (model species, times, observed values
 * and the used-observation mask must match fit.residuals exactly); dataset id
 * or name alone is never trusted.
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
 * Why the pre-check refused to run (status 'not-executed'). This is distinct
 * from per-replicate sampling failure: nothing was attempted, no CI is emitted.
 */
export type BootstrapNotExecutedReason =
  /** Original fit is not locally identifiable (rank/condition of JᵀWJ). */
  | 'unidentifiable'
  /** OLS noise scale not estimable (n - p <= 0). */
  | 'noise-scale-unavailable'
  /** Original optimizer did not converge; its optimum is not a valid center. */
  | 'fit-not-converged'
  /** Original fit quality.status === 'invalid' (scientifically unusable). */
  | 'fit-invalid-quality'
  /** Noise scale is exactly zero everywhere: resampling would be a point mass. */
  | 'noise-scale-degenerate'
  /** Some noise scale is non-finite or negative (e.g. zero/invalid WLS weight). */
  | 'noise-scale-invalid'
  /** Residual bootstrap is OLS-only; a WLS fit is refused rather than silently degraded. */
  | 'wls-not-supported'
  /** Some species has fewer than the minimum number of finite residuals. */
  | 'insufficient-residual-pool'
  /** At least one fitted residual is non-finite, so the residual pool is not usable. */
  | 'residual-nonfinite';

/**
 * Independent reliability assessment of the emitted intervals. Sampling
 * adequacy (success count/rate) and statistical validity (bound truncation,
 * suspect original fit) are deliberately reported as separate facets instead
 * of being conflated into a single boolean.
 * - 'reliable': sampling adequate, no bound-hit risk, original fit quality ok,
 *   and the OLS noise scale is clearly above numerical precision.
 * - 'caution': intervals emitted and sampling adequate, but the ORIGINAL fit
 *   quality is 'suspect' (the bootstrap inherits its scientific doubts) OR the
 *   OLS noise scale is near numerical precision (provenance 'residual-ambiguous').
 * - 'unreliable': CIs suppressed (too few successes) or emitted with a low
 *   success rate, severe bound-hit risk, and/or an OLS noise scale dominated by
 *   numerical precision ('residual-numerical' — interval width is a numerical
 *   artifact, not measurement uncertainty).
 * - 'not-executed': the pre-check refused; nothing was sampled.
 */
export type BootstrapReliabilityStatus = 'reliable' | 'caution' | 'unreliable' | 'not-executed';

export type BootstrapReliabilityReason =
  | 'insufficient-successful'
  | 'low-success-rate'
  | 'bound-hit-risk'
  | 'suspect-original-fit'
  | 'noise-scale-numerical'
  | 'noise-scale-ambiguous'
  /**
   * Residual method only: at least one species' centered residual pool has
   * fewer than RESIDUAL_POOL_CAUTION_THRESHOLD (10) finite residuals (but is
   * still >= the hard floor MIN_RESIDUAL_POOL = 5). Results are kept; only the
   * reliability status is downgraded to 'caution' (never 'unreliable' on this
   * basis alone), because tail-quantile stability is limited. Does not change
   * SE/percentile/BCa endpoints or any rejection rule.
   */
  | 'residual-pool-small'
  | 'not-executed';

/**
 * Provenance of the noise scale used for resampling. OLS estimates sigma from
 * residuals, which at very low levels are dominated by floating-point roundoff
 * and solver/optimizer tolerance rather than measurement noise; the assessment
 * is RELATIVE to the concentration scale (no absolute concentration threshold,
 * so legitimate dilute data such as 1e-9 mol/L with real noise is unaffected).
 * - 'residual-measurement': relative noise clearly above numerical precision.
 * - 'residual-ambiguous': relative noise in (1e-8, 1e-6]; measurement noise and
 *   numerical error cannot be reliably distinguished — results are kept but
 *   reliability is downgraded to 'caution' with an explicit explanation.
 * - 'residual-numerical': relative noise <= 1e-8 (the integrator's own relative
 *   accuracy); the interval width reflects numerical error, not measurement
 *   uncertainty — reliability is 'unreliable'.
 * - 'declared': WLS sigma declared by the user (instrument spec / prior); not
 *   residual-estimated and not subject to this assessment.
 * - 'residual-empirical': RESIDUAL bootstrap; widths come from the empirical
 *   residual distribution, so this noise-scale assessment does not apply.
 * - 'not-assessed': pre-check refused before a noise scale was available.
 */
export type NoiseScaleProvenance =
  | 'residual-measurement'
  | 'residual-ambiguous'
  | 'residual-numerical'
  | 'declared'
  | 'residual-empirical'
  | 'not-assessed';

export interface BootstrapReliability {
  status: BootstrapReliabilityStatus;
  /** nSuccessful >= minSuccessful AND successRate >= warnSuccessRate. */
  samplingAdequate: boolean;
  /** Some free parameter's boundHitRate exceeds boundHitWarnRate (CI truncation risk). */
  boundHitRisk: boolean;
  /** Original fit quality.status === 'suspect'. */
  suspectOriginalFit: boolean;
  /** Provenance of the resampling noise scale (see NoiseScaleProvenance). */
  noiseScaleProvenance: NoiseScaleProvenance;
  /** Machine-readable reasons behind a non-'reliable' status; empty when reliable. */
  reasons: BootstrapReliabilityReason[];
}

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
  /**
   * Parametric BCa interval; present only when the run set includeBca. It is an
   * ADDITIONAL interval and never replaces the percentile `ci` above. A rejected
   * BCa has ci=null and machine-readable reasons (percentile ci is unaffected).
   */
  bca?: BcaResult;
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
  notExecutedReason?: BootstrapNotExecutedReason;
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
  /**
   * True only when CIs are emitted, the success-count/rate rules are satisfied,
   * no free parameter exceeds the bound-hit-rate threshold, AND the OLS noise
   * scale is not dominated by numerical precision. A 'suspect' original fit or
   * an ambiguous near-numerical noise scale does not flip this boolean but
   * downgrades `reliability.status` to 'caution' with an explicit warning.
   */
  intervalsReliable: boolean;
  /**
   * Independent reliability state separating sampling adequacy from statistical
   * validity (bound truncation, suspect original fit). Always present.
   */
  reliability: BootstrapReliability;
  /** Explicit statistical assumptions and caveats. */
  assumptions: string;
  warnings: string[];
  /**
   * Leave-one-observation-out jackknife behind the BCa acceleration; present
   * only when includeBca ran. Every deletion is recorded (never dropped).
   */
  jackknife?: JackknifeSummary;
  /** Method label for UI/export; present only when BCa was attempted. */
  bcaMethod?: 'parametric-bca' | 'residual-bca';
  /**
   * Residual bootstrap only: number of finite centered residuals per species,
   * i.e. the size of the empirical residual pool each species was resampled
   * from. Species pools are never mixed. Absent for the parametric method.
   */
  residualPoolSizes?: Record<string, number>;
  /** Wall-clock milliseconds; metadata only, excluded from reproducibility. */
  elapsedMs: number;
}

/**
 * Profile likelihood is tied to the exact dataset and successful fit being
 * analysed. The fit supplies the MLE, parameter bounds, initial state and
 * per-observation weights; dataset/fit consistency is verified before work.
 */
export interface ProfileLikelihoodRefitOptions {
  /** LM iteration cap for each nuisance-parameter refit; integer >= 1. */
  maxIterations?: number;
  /** Objective-evaluation budget for each nuisance-parameter refit; integer >= 10. */
  maxEvaluations?: number;
  /** Relative objective-change tolerance; finite > 0. */
  tolerance?: number;
}

export interface ProfileLikelihoodConfig {
  dataset: ExperimentDataset;
  fit: FitResult;
  /** Free parameter id to profile. */
  parameter: string;
  /** Grid of fixed values (parameter units); the fitted estimate is inserted automatically. */
  grid: number[];
  /** Confidence level for the likelihood-ratio interval; default 0.95. */
  confidence?: number;
  /** Optional nuisance-parameter refit budget overrides. */
  refit?: ProfileLikelihoodRefitOptions;
}

export interface ProfileLikelihoodPoint {
  value: number;
  /** Weighted SSE (OLS SSE when method is OLS); retained for diagnostics. */
  objectiveValue: number | null;
  /** Likelihood-ratio statistic; null if this profile point did not converge. */
  likelihoodRatio: number | null;
  status: 'success' | 'failed';
  converged: boolean;
  iterations: number | null;
  termination: OptimizationInfo['termination'] | null;
  failureCode: EngineErrorCode | null;
}

export type ProfileIntervalStatus =
  | 'closed'
  | 'bound-limited'
  | 'unbracketed'
  | 'disconnected'
  | 'incomplete'
  | 'unavailable';

export interface ProfileLikelihoodResult {
  parameter: string;
  unit: string;
  estimate: number;
  method: 'ols' | 'wls';
  confidence: number;
  /** chi-square(1) likelihood-ratio cutoff. */
  likelihoodRatioCutoff: number;
  nObservations: number;
  nuisanceParameterCount: number;
  /** Evaluated grid, including the original fitted estimate. */
  grid: number[];
  points: ProfileLikelihoodPoint[];
  /** Compatibility arrays; failed/non-converged points are null. */
  profileSse: (number | null)[];
  likelihoodRatio: (number | null)[];
  /** Single interval only when exactly one connected interval is identified. */
  interval: [number, number] | null;
  intervals: [number, number][];
  intervalStatus: ProfileIntervalStatus;
  boundaryLimited: { lower: boolean; upper: boolean };
  baselineObjectiveValue: number;
  assumptions: string;
  warnings: string[];
  elapsedMs: number;
}

/**
 * Phase-4 Fisher information at a design (candidate sampling times) for
 * D-optimal experimental design. Local diagnostic at nominal parameters;
 * the design search itself (optimizeSampling) remains NOT_IMPLEMENTED.
 */
export interface FisherInformationConfig {
  modelId: string;
  initialState: InitialState;
  /** Full parameter vector (every model parameter id) at which to linearize. */
  params: Record<string, number>;
  /** Candidate sampling times (absolute seconds, strictly increasing, >= t0). */
  times: number[];
  /**
   * User-declared measurement sigma per observed species (mol/L), finite > 0.
   * Legacy: when omitted, unit weights are used and disclosed in assumptions.
   */
  sigma?: Record<SpeciesId, number>;
  /**
   * Free parameter ids whose information is evaluated, in matrix order.
   * Default: all non-fixed model parameters in model declaration order.
   * Fixed parameters cannot be listed.
   */
  parameterIds?: string[];
  /** Species assumed measurable at every time. Default: all model species. */
  observedSpecies?: SpeciesId[];
}

export interface FisherInformationResult {
  parameterIds: string[];
  /** Fisher information matrix, rows/cols in parameterIds order (working space). */
  matrix: number[][];
  /** Natural log det(matrix); -Infinity when rank-deficient. Never regularized. */
  logDeterminant: number;
  /** Spectral condition number; Infinity when rank-deficient. */
  conditionNumber: number;
  /** Numerical rank via relative eigenvalue threshold (1e-12 of lambda_max). */
  rank: number;
  nParameters: number;
  /** times.length × observedSpecies.length. */
  nMeasurements: number;
  /** Full rank and condition number < 1e8; local design diagnostic only. */
  identifiable: boolean;
  /**
   * Whether logDeterminant is a finite, usable D-optimality score.
   * false when rank-deficient or when Cholesky fails despite full rank
   * (identifiable may still be true in that numerical edge case).
   * Design optimizers must never score a design with this flag false.
   */
  logDeterminantValid: boolean;
  assumptions: string;
  warnings: string[];
}