import type { ExperimentDataset, FitResult, InitialState } from '@/engine';

export interface FitConfigKeyInput {
  modelId: string;
  bounds: Record<string, [number, number]>;
  weightMode: 'ols' | 'wls';
  speciesSigma: Record<string, number>;
  fitInitialParams: Record<string, number>;
  /** Confirmed initial state actually used by the fit (fit.initialState). */
  ic: InitialState | null;
}

function sortedEntries<V>(rec: Record<string, V>): [string, V][] {
  return Object.keys(rec)
    .sort()
    .map((k) => [k, rec[k]] as [string, V]);
}

/**
 * Stable key of everything that determines a fit: model, bounds, weighting,
 * optimizer starting guesses and the confirmed initial state. Key order in the
 * source records must not matter, so entries are sorted before serialization.
 */
export function fitConfigKey(input: FitConfigKeyInput): string {
  return JSON.stringify([
    input.modelId,
    sortedEntries(input.bounds),
    input.weightMode,
    sortedEntries(input.speciesSigma),
    sortedEntries(input.fitInitialParams),
    input.ic === null
      ? null
      : [input.ic.t0, sortedEntries(input.ic.values)],
  ]);
}

export interface BootstrapSource {
  dataset: ExperimentDataset;
  fit: FitResult;
  configKey: string;
}

/**
 * A stored bootstrap result is only valid for the exact dataset/fit objects it
 * was computed from (reference equality — stores replace objects immutably on
 * every change) AND an unchanged fit configuration key. Any dataset re-import,
 * refit, model/bounds/weight/IC change invalidates it.
 */
export function isBootstrapSourceCurrent(
  source: BootstrapSource | null,
  current: { dataset: ExperimentDataset | null; fit: FitResult | null; configKey: string },
): boolean {
  if (!source || !current.dataset || !current.fit) return false;
  return (
    source.dataset === current.dataset &&
    source.fit === current.fit &&
    source.configKey === current.configKey
  );
}