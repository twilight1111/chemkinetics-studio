import type { SpeciesId } from './data';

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