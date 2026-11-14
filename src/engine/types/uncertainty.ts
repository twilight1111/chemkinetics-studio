import type { InitialState, SpeciesId } from './data';

export interface BootstrapConfig {
  method: 'residual' | 'parametric';
  nResamples: number;
  /** Required for reproducibility. */
  seed: number;
  confidence?: number;
}

export interface UncertaintyResult {
  paramIntervals: Record<string, [number, number]>;
  predictionBands?: {
    species: SpeciesId;
    t: number[];
    lower: number[];
    upper: number[];
  }[];
  nSuccessful: number;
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