import type { InitialState, SpeciesId } from './data';
import type { SolverOptions } from './solver';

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

export interface FitResult {
  modelId: string;
  params: Record<string, number>;
  paramUnits: Record<string, string>;
  initialState: InitialState;
  boundsUsed: Record<string, [number, number]>;
  residuals: ResidualPoint[];
  fittedCurve: { t: number[]; y: number[][] };
  metrics: FitMetrics;
  /** Explicit counts; missing observations are never silently dropped. */
  observations: { used: number; excludedMissing: number };
  /** Objective evaluations actually used (coarse scan + Brent + final). */
  evaluations: number;
  /** Optimizer convergence only — NOT a statement of scientific validity. */
  converged: boolean;
  /** Scientific validity, strictly separate from `converged` (convergence ≠ quality). */
  quality: FitQuality;
  /**
   * Non-fatal scientific cautions (e.g. confirmed initial state grossly
   * inconsistent with the data scale, or R² < 0). A converged fit can still
   * carry warnings; empty when nothing is questionable.
   */
  warnings: string[];
}