import type { InitialState, SpeciesId } from './data';
import type { SolverOptions } from './solver';

export interface FitConfig {
  modelId: string;
  /** Required, user-confirmed initial state. */
  initialState: InitialState;
  /** Defaults to the model ParameterSpec bounds. */
  bounds?: Record<string, [number, number]>;
  solver?: Partial<SolverOptions>;
  maxEvaluations?: number;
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
  evaluations: number;
  converged: boolean;
}