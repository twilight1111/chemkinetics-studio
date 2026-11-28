import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitResult } from '../types/fitting';
import type { KineticModel } from '../types/model';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { err, ok, type EngineResult } from '../types/errors';
import type { ObservationSetFingerprint } from '../types/comparison';

/** One usable observation, exactly as the fitter enumerates it. */
export interface ObservationRecord {
  t: number;
  species: string;
  observed: number;
}

export interface ObservationSet {
  n: number;
  /** Species that actually produced at least one observation, sorted. */
  species: string[];
  /** Cells present in the dataset grid but missing a value (never silently used). */
  excludedMissing: number;
  observations: ObservationRecord[];
  /** Stable, order-independent key/value fingerprint. */
  fingerprint: string;
}

/**
 * Dataset-derived reference observation set: every defined (t, species) cell of
 * the dataset grid. Model independent, so two admissible candidates (both of
 * which must contain every dataset species) enumerate exactly this set.
 */
export function collectCanonicalObservationSet(
  dataset: ExperimentDataset,
): EngineResult<ObservationSet> {
  const observations: ObservationRecord[] = [];
  let excludedMissing = 0;
  for (const pt of dataset.points) {
    for (const sp of dataset.species) {
      const v = pt.concentrations[sp];
      if (v === undefined) excludedMissing++;
      else observations.push({ t: pt.t, species: sp, observed: v });
    }
  }
  if (observations.length === 0) {
    return err('FIT_NO_VALID_OBSERVATIONS', '没有可用于比较的有效观测点', { excludedMissing });
  }
  return ok(buildObservationSet(observations, excludedMissing));
}

/**
 * The observation set a MODEL would use, mirroring fitting/firstOrderFit.ts and
 * fitting/levenbergMarquardt.ts exactly: dataset points × model species,
 * restricted to dataset species, omitting undefined cells.
 */
export function collectModelObservationSet(
  dataset: ExperimentDataset,
  model: KineticModel,
  ic: InitialState,
): EngineResult<ObservationSet> {
  const icRes = validateInitialState(model, ic);
  if (!icRes.ok) return icRes;
  const obsRes = checkObservationsForModel(dataset, model, ic);
  if (!obsRes.ok) return obsRes;
  const observations: ObservationRecord[] = [];
  let excludedMissing = 0;
  for (const pt of dataset.points) {
    for (const sp of model.species) {
      if (!dataset.species.includes(sp)) continue;
      const v = pt.concentrations[sp];
      if (v === undefined) excludedMissing++;
      else observations.push({ t: pt.t, species: sp, observed: v });
    }
  }
  if (observations.length === 0) {
    return err('FIT_NO_VALID_OBSERVATIONS', '没有可用于比较的有效观测点', { excludedMissing });
  }
  return ok(buildObservationSet(observations, excludedMissing));
}

function buildObservationSet(
  observations: ObservationRecord[],
  excludedMissing: number,
): ObservationSet {
  const species = [...new Set(observations.map((o) => o.species))].sort();
  const sorted = [...observations].sort((a, b) =>
    `${a.t}|${a.species}`.localeCompare(`${b.t}|${b.species}`),
  );
  const fingerprint = sorted.map((o) => `${o.t}|${o.species}=${o.observed}`).join(';');
  return { n: observations.length, species, excludedMissing, observations, fingerprint };
}

export function fingerprintOf(set: ObservationSet): ObservationSetFingerprint {
  return { n: set.n, species: [...set.species], fingerprint: set.fingerprint };
}

/**
 * The observation set a fit actually used, taken from its authoritative
 * residuals (each carries the exact observed value). Used to prove a fit did
 * not silently use a different set than the shared canonical one.
 */
export function buildSetFromResiduals(fit: FitResult): ObservationSet {
  const observations: ObservationRecord[] = fit.residuals.map((r) => ({
    t: r.t,
    species: r.species,
    observed: r.observed,
  }));
  return buildObservationSet(observations, fit.observations.excludedMissing);
}

export interface ObservationSetMismatch {
  nA: number;
  nB: number;
  missingKeys: string[];
  extraKeys: string[];
  valueMismatches: string[];
  speciesA: string[];
  speciesB: string[];
}

export type ObservationSetComparison =
  | { identical: true }
  | { identical: false; mismatch: ObservationSetMismatch };

/**
 * Exact equality of two observation sets: same n, same species set, same
 * `(t, species)` keys, same observed values. Used both to gate candidates
 * against the canonical set and (in tests) to prove two sets that differ in
 * times, mask or values are rejected rather than silently compared.
 */
export function compareObservationSets(a: ObservationSet, b: ObservationSet): ObservationSetComparison {
  if (a.fingerprint === b.fingerprint) return { identical: true };

  const mapA = new Map<string, number>();
  for (const o of a.observations) mapA.set(`${o.t}|${o.species}`, o.observed);
  const mapB = new Map<string, number>();
  for (const o of b.observations) mapB.set(`${o.t}|${o.species}`, o.observed);

  const missingKeys: string[] = [];
  const valueMismatches: string[] = [];
  for (const [key, vA] of mapA) {
    const vB = mapB.get(key);
    if (vB === undefined) missingKeys.push(key);
    else if (vA !== vB) valueMismatches.push(key);
  }
  const extraKeys: string[] = [];
  for (const key of mapB.keys()) {
    if (!mapA.has(key)) extraKeys.push(key);
  }
  return {
    identical: false,
    mismatch: {
      nA: a.n,
      nB: b.n,
      missingKeys,
      extraKeys,
      valueMismatches,
      speciesA: [...a.species],
      speciesB: [...b.species],
    },
  };
}

export function initialFingerprint(ic: InitialState): string {
  const values = Object.keys(ic.values)
    .sort()
    .map((sp) => `${sp}=${ic.values[sp]}`)
    .join(',');
  return `t0=${ic.t0};${values}`;
}

export type InitialStateComparison =
  | { identical: true }
  | { identical: false; reason: string };

/**
 * Exact equality of two confirmed initial states (t0 + every species value).
 * The comparison flow uses ONE shared initialState for all candidates; this
 * helper exists so a mismatched state can be proven rejected, never silently
 * compared across different initial conditions.
 */
export function compareInitialStates(a: InitialState, b: InitialState): InitialStateComparison {
  if (a.t0 !== b.t0) {
    return { identical: false, reason: `初始时刻不同：${a.t0} ≠ ${b.t0}` };
  }
  const keys = new Set([...Object.keys(a.values), ...Object.keys(b.values)]);
  for (const sp of keys) {
    if (a.values[sp] !== b.values[sp]) {
      return {
        identical: false,
        reason: `物种 ${sp} 的初始浓度不同：${a.values[sp]} ≠ ${b.values[sp]}`,
      };
    }
  }
  return { identical: true };
}
