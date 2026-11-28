import { initialFingerprint, type ComparisonCandidate, type ComparisonRequest } from '@/engine';
import type { ExperimentDataset, InitialState } from '@/engine';

/**
 * Frozen source identity of a comparison run. The dataset is compared by
 * reference (stores replace it immutably on every change); the confirmed
 * initial state is compared STRUCTURALLY (getConfirmedInitialState rebuilds a
 * fresh object each call, so reference equality would always fail); the
 * candidate set is compared by a stable, order-independent key.
 */
export interface ComparisonSource {
  dataset: ExperimentDataset;
  /** The exact initial state used for the run (frozen snapshot). */
  initialState: InitialState;
  candidates: ComparisonCandidate[];
  /** Full engine request posted to the worker (frozen snapshot). */
  request: ComparisonRequest;
  initialStateKey: string;
  candidatesKey: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Stable key of the candidate set; reordering the same models does not invalidate. */
export function comparisonCandidatesKey(candidates: ComparisonCandidate[]): string {
  return candidates.map((c) => stableStringify(c)).sort().join(';');
}

export interface ComparisonSourceCheck {
  dataset: ExperimentDataset | null;
  initialState: InitialState | null;
  candidates: ComparisonCandidate[];
}

/**
 * A comparison source is current only when the dataset is the same reference,
 * the confirmed initial state is structurally identical, and the candidate set
 * is unchanged. Any change means old results can no longer be attributed to the
 * current inputs.
 */
export function isComparisonSourceCurrent(
  source: ComparisonSource | null,
  current: ComparisonSourceCheck,
): boolean {
  if (!source || !current.dataset || !current.initialState) return false;
  return (
    source.dataset === current.dataset &&
    source.initialStateKey === initialFingerprint(current.initialState) &&
    source.candidatesKey === comparisonCandidatesKey(current.candidates)
  );
}
