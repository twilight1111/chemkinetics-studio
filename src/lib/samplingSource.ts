import type { ExperimentDataset, FitResult, SpeciesId } from '@/engine';

/**
 * Frozen-at-start snapshot of the procedural confirmation state and source
 * identity (plan §5.2). Confirmation flags are NOT math inputs: they never
 * enter designConfigKey; they are enforced by start gates ④/⑤ and recorded
 * here so export/provenance display reads the run-time values, not live UI.
 */
export interface SamplingRunProvenance {
  suspectAcknowledged: boolean;
  sigmaConfirmed: Record<SpeciesId, boolean>;
  fitQualityStatus: 'ok' | 'suspect';
  fitConverged: boolean;
  datasetId: string;
  datasetName: string;
  datasetSynthetic: boolean;
  /** === datasetId, guaranteed by start gate ⑥. */
  fitDatasetId: string;
}

export interface SamplingSource {
  dataset: ExperimentDataset;
  fit: FitResult;
  configKey: string;
  provenance: SamplingRunProvenance;
}

/** Math inputs only — sigmaConfirmed / suspectAcknowledged are excluded by design. */
export interface DesignConfigKeyInput {
  modelId: string;
  observedSpecies: SpeciesId[];
  sigma: Record<SpeciesId, number>;
  tRange: [number, number];
  budget: number;
  candidateCount: number;
  minTimeSeparation: number;
  maxIterations: number;
}

function sortedEntries<V>(rec: Record<string, V>): [string, V][] {
  return Object.keys(rec)
    .sort()
    .map((k) => [k, rec[k]] as [string, V]);
}

/**
 * Stable key of every math input of a sampling design (plan §5.2, D2).
 * Record key order and species order must not matter, so both are sorted
 * before serialization. Fit-derived math inputs (nominal params, initialState)
 * are carried by fit REFERENCE equality, not by this key.
 */
export function designConfigKey(input: DesignConfigKeyInput): string {
  return JSON.stringify([
    input.modelId,
    [...input.observedSpecies].sort(),
    sortedEntries(input.sigma),
    input.tRange,
    input.budget,
    input.candidateCount,
    input.minTimeSeparation,
    input.maxIterations,
  ]);
}

/**
 * A sampling source is current only under full REFERENCE identity: the exact
 * dataset and fit objects it was computed from, plus fitDataset proving the
 * fit originated from the current dataset (gate ⑥ dimension), plus an
 * unchanged math-input key. Deep equality or dataset.id comparison is never
 * sufficient — stores replace objects immutably on every change.
 */
export function isSamplingSourceCurrent(
  source: SamplingSource | null,
  current: {
    dataset: ExperimentDataset | null;
    fit: FitResult | null;
    fitDataset: ExperimentDataset | null;
    configKey: string;
  },
): boolean {
  if (!source || !current.dataset || !current.fit || !current.fitDataset) return false;
  return (
    source.dataset === current.dataset &&
    source.fit === current.fit &&
    current.fitDataset === current.dataset &&
    source.configKey === current.configKey
  );
}