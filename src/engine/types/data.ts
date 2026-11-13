export type SpeciesId = string;
export type TimeUnit = 's' | 'min' | 'h';
export type ConcentrationUnit = 'mol/L' | 'mmol/L';
export type DataSource = 'preset' | 'csv-import';

export interface DataPoint {
  /** Canonical unit: seconds. */
  t: number;
  /** Canonical unit: mol/L. Missing species are omitted, never filled with 0. */
  concentrations: Partial<Record<SpeciesId, number>>;
}

export interface ExperimentDataset {
  id: string;
  name: string;
  source: DataSource;
  /** true = simulated demo data; UI must label it prominently. */
  synthetic: boolean;
  species: SpeciesId[];
  /** Sorted ascending by t. */
  points: DataPoint[];
  /** Originally declared units, kept for display; engine internals are always s / mol/L. */
  units: { time: TimeUnit; concentration: ConcentrationUnit };
  meta?: Record<string, string | number>;
}

/**
 * Initial state is strictly separate from observations.
 * It must be explicitly provided/confirmed by the user; the engine never
 * infers it from the first data row.
 */
export interface InitialState {
  /** seconds */
  t0: number;
  /** mol/L; must cover every model species and be >= 0 */
  values: Record<SpeciesId, number>;
}