import type { InitialState, SpeciesId } from './data';
import type { SolverOptions } from './solver';

/**
 * Per-species measurement error model. sigma is declared by the user from
 * instrument specifications or prior knowledge; it is never estimated from
 * fit residuals (residual spread conflates model error with measurement error).
 */
export type SpeciesErrorModel =
  | { kind: 'absolute'; sigma: number }
  | { kind: 'relative'; relSigma: number };

/** Explicit per-observation weight w = 1/sigma^2, matched by exact (t, species). */
export interface ObservationWeightSpec {
  t: number;
  species: SpeciesId;
  weight: number;
}

export interface WeightConfig {
  /** 'ols' (default): unit weights. 'wls': minimizes SSE_w = sum [(obs-pred)/sigma]^2. */
  mode: 'ols' | 'wls';
  /**
   * Error model per species. In 'wls' mode every observation must be covered
   * by a species error model or an explicit byObservation weight.
   */
  bySpecies?: Record<SpeciesId, SpeciesErrorModel>;
  /** Explicit weights override the species error model for matching observations. */
  byObservation?: ObservationWeightSpec[];
  /**
   * Floor (mol/L) for relative sigma: sigma_i = max(relSigma*|obs_i|, floor).
   * Prevents division by zero at zero concentration. Default 1e-12.
   */
  relativeFloor?: number;
}

export interface OptimizerConfig {
  /**
   * 'brent': bounded scalar minimization (default for first-order-decay).
   * 'lm': bounded Levenberg-Marquardt (default for multi-parameter models).
   * 'trr': trust-region-reflective — reserved interface, NOT_IMPLEMENTED.
   */
  method?: 'brent' | 'lm' | 'trr';
  /** Starting values per parameter id; defaults to ParameterSpec.initial. */
  initialParams?: Record<string, number>;
  /** Parameter ids held fixed at their starting value (in addition to spec.fixed). */
  fixedParams?: string[];
  /** LM iteration cap per start; integer >= 1, default 200. */
  maxIterations?: number;
  /** Total objective-evaluation budget across all starts; integer >= 10, default 2000. */
  maxEvaluations?: number;
  /** Number of seeded starts (1 = user initial only); integer 1..20, default 3. */
  multiStart?: number;
  /** Seed for multi-start sampling; default 42. Same seed => identical result. */
  seed?: number;
  /** Relative objective-change convergence tolerance; finite > 0, default 1e-12. */
  tolerance?: number;
}

export interface OptimizationInfo {
  method: 'brent' | 'lm';
  iterations: number;
  /** Starts actually run (1 for Brent). */
  starts: number;
  termination: 'converged' | 'max-iterations' | 'max-evaluations' | 'stalled';
}

export interface FitConfig {
  modelId: string;
  /** Required, user-confirmed initial state. */
  initialState: InitialState;
  /** Defaults to the model ParameterSpec bounds. */
  bounds?: Record<string, [number, number]>;
  solver?: Partial<SolverOptions>;
  /**
   * Total objective-evaluation budget: 64-point coarse scan + Brent + 1 final
   * evaluation. Integer >= 67; default 266. The fitted-curve solve is not counted.
   */
  maxEvaluations?: number;
  /** Absolute tolerance on k for Brent; finite and > 0, default 1e-12. */
  tolerance?: number;
  /** Observation weighting; absent means OLS (unit weights). */
  weights?: WeightConfig;
  /** Optimizer selection and LM settings; absent means model-specific default. */
  optimizer?: OptimizerConfig;
}

export interface ResidualPoint {
  t: number;
  species: SpeciesId;
  /** mol/L */
  observed: number;
  predicted: number;
  residual: number;
}

export interface FitMetrics {
  sse: number;
  rmse: number;
  /** Mean absolute error (mol/L); robust companion to RMSE. */
  mae: number;
  r2: number | null;
  aic: number;
  aicc: number | null;
  bic: number;
  n: number;
  p: number;
}

/**
 * Scientific validity of a fit, strictly separate from optimizer convergence.
 * - 'ok': no scientific concern; a converged 'ok' fit is a trustworthy estimate.
 * - 'suspect': carries serious cautions (e.g. confirmed IC far off the data
 *   scale); not automatically trustworthy even if the optimizer converged.
 * - 'invalid': scientific check failed (predictions worse than the observation
 *   mean, or non-finite error metrics); NOT a trustworthy estimate even if the
 *   optimizer converged.
 */
export type FitQualityStatus = 'ok' | 'suspect' | 'invalid';

export interface FitQuality {
  status: FitQualityStatus;
  /** True only when the optimizer converged AND status === 'ok'. */
  trustworthy: boolean;
  /** Concrete scientific reasons behind a non-'ok' status; empty when 'ok'. */
  reasons: string[];
}

/** Residual statistics for one species or the pooled observation set. */
export interface ResidualStats {
  n: number;
  sse: number;
  rmse: number;
  mae: number;
  r2: number | null;
  /** Residual mean (mol/L): nonzero indicates systematic bias. */
  mean: number;
  /** Sample standard deviation of residuals (mol/L); 0 when n < 2. */
  std: number;
  /**
   * Lag-1 autocorrelation of residuals ordered by time; null when n < 3 or
   * variance is zero. Positive values suggest model misspecification or
   * correlated measurement error (the i.i.d. assumption is violated).
   */
  autocorrelationLag1: number | null;
}

export interface FitDiagnostics {
  overall: ResidualStats;
  bySpecies: Record<SpeciesId, ResidualStats>;
}

/** Local normal-approximation uncertainty for one free parameter. */
export interface ParameterUncertainty {
  /**
   * Standard error in parameter units, from s²·(JᵀWJ)⁻¹ with s² the weighted
   * residual variance; null when degrees of freedom n−p ≤ 0 or the information
   * matrix is singular. For logScale parameters the delta method is used.
   */
  standardError: number | null;
  /**
   * 95% confidence interval using the Student-t quantile with n−p degrees of
   * freedom (small-sample aware). Log-scale parameters get an asymmetric
   * log-space interval. Null under the same conditions as standardError.
   *
   * A null *endpoint* inside a present interval means the endpoint is finite in
   * exact arithmetic but not representable as a double (lower endpoint underflow
   * toward 0, upper endpoint overflow beyond Number.MAX_VALUE). It is never
   * clipped to the parameter bounds and never replaced by an arbitrary finite
   * value; the uncertainty itself is real, only its double representation fails.
   */
  ci95: [number | null, number | null] | null;
}

export interface FitUncertainty {
  /** Per free parameter; fixed parameters are omitted. */
  params: Record<string, ParameterUncertainty>;
  /** Condition number of the weighted information matrix JᵀWJ; Infinity when singular. */
  conditionNumber: number;
  /** Numerical rank of JᵀWJ (relative eigenvalue tolerance 1e-12). */
  rank: number;
  nFree: number;
  /**
   * Preliminary pairwise correlation of the free-parameter estimates, from the
   * inverse information matrix C = s²·(JᵀWJ)⁻¹: ρ_uv = C_uv/√(C_uu·C_vv) (s²
   * cancels). Keys are parameter ids; the diagonal is 1. Computed in the working
   * space (log for logScale parameters), so it is a local linear-approximation
   * diagnostic, not a global identifiability proof. Entries are null when the
   * information matrix is singular or a variance is non-positive. |ρ| near 1
   * flags strongly correlated parameters even when the fit converges.
   */
  correlation: Record<string, Record<string, number | null>>;
  /** rank === nFree, conditionNumber < 1e8 and n > p (variance estimable). */
  identifiable: boolean;
  /** Weighted residual variance SSE_w/(n−p); null when n ≤ p. */
  residualVariance: number | null;
  /** Explicit statistical assumptions behind these numbers. */
  assumptions: string;
}

export interface FitResult {
  modelId: string;
  params: Record<string, number>;
  paramUnits: Record<string, string>;
  initialState: InitialState;
  boundsUsed: Record<string, [number, number]>;
  residuals: ResidualPoint[];
  fittedCurve: { t: number[]; y: number[][] };
  /** Numerical integration settings used for the fitted observations and curve. */
  solverUsed?: { method: 'dopri5'; rtol: number; atol: number; maxSteps: number };
  metrics: FitMetrics;
  /** Overall and per-species residual diagnostics (unweighted, mol/L). */
  diagnostics: FitDiagnostics;
  /** Lightweight parameter uncertainty and identifiability from the Jacobian. */
  uncertainty: FitUncertainty;
  /** Explicit counts; missing observations are never silently dropped. */
  observations: { used: number; excludedMissing: number };
  /** Objective evaluations actually used (coarse scan + Brent + final). */
  evaluations: number;
  /** Optimizer convergence only — NOT a statement of scientific validity. */
  converged: boolean;
  /** Scientific validity, strictly separate from `converged` (convergence ≠ quality). */
  quality: FitQuality;
  /** Weighting mode actually used ('ols' when config.weights is absent). */
  weightMode: 'ols' | 'wls';
  /** Per-observation weights w = 1/sigma^2 aligned with residuals; all 1 under OLS. */
  weightsUsed: number[];
  /** Objective at the fitted parameters: sum w*(obs-pred)^2 (weighted SSE). */
  objectiveValue: number;
  /** Optimizer provenance: method, iterations, starts, termination reason. */
  optimization: OptimizationInfo;
  /**
   * Non-fatal scientific cautions (e.g. confirmed initial state grossly
   * inconsistent with the data scale, or R² < 0). A converged fit can still
   * carry warnings; empty when nothing is questionable.
   */
  warnings: string[];
}