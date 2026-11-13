import type { ExperimentDataset, InitialState } from '../types/data';
import type { KineticModel } from '../types/model';
import { err, ok, type EngineResult } from '../types/errors';

/** Structural validation. Row numbers in details are 1-based display rows (header = row 1). */
export function validateDataset(ds: ExperimentDataset): EngineResult<ExperimentDataset> {
  if (ds.species.length === 0) {
    return err('DATA_NO_SPECIES', 'Dataset has no species columns');
  }
  if (ds.points.length < 2) {
    return err('DATA_EMPTY', 'Dataset needs at least 2 observations', { points: ds.points.length });
  }
  const invalidRows: number[] = [];
  const negTimeRows: number[] = [];
  const dupRows: number[] = [];
  const negConcRows: number[] = [];
  let prev = Number.NEGATIVE_INFINITY;

  ds.points.forEach((p, i) => {
    const row = i + 2;
    if (!Number.isFinite(p.t) || p.t < prev) {
      invalidRows.push(row);
    } else {
      if (p.t < 0) negTimeRows.push(row);
      if (p.t === prev) dupRows.push(row);
    }
    for (const sp of ds.species) {
      const v = p.concentrations[sp];
      if (v === undefined) continue;
      if (!Number.isFinite(v)) invalidRows.push(row);
      else if (v < 0) negConcRows.push(row);
    }
    prev = p.t;
  });

  if (invalidRows.length > 0) {
    return err('DATA_INVALID', 'Invalid or unsorted time/concentration values', {
      rows: [...new Set(invalidRows)],
    });
  }
  if (negTimeRows.length > 0) {
    return err('DATA_NEGATIVE_TIME', 'Negative time values are not allowed', { rows: negTimeRows });
  }
  if (dupRows.length > 0) {
    return err('DATA_DUPLICATE_TIME', 'Duplicate time values are not allowed', { rows: dupRows });
  }
  if (negConcRows.length > 0) {
    return err('DATA_NEGATIVE_CONCENTRATION', 'Negative concentrations are outside the model scope', {
      rows: negConcRows,
    });
  }
  return ok(ds);
}

export function validateInitialState(
  model: KineticModel,
  ic: InitialState,
): EngineResult<InitialState> {
  if (!Number.isFinite(ic.t0) || ic.t0 < 0) {
    return err('INITIAL_STATE_INVALID', 't0 must be a finite number >= 0', { t0: ic.t0 });
  }
  for (const sp of model.species) {
    const v = ic.values[sp];
    if (v === undefined || !Number.isFinite(v) || v < 0) {
      return err(
        'INITIAL_STATE_INVALID',
        `Initial concentration for species ${sp} must be a finite number >= 0`,
        { species: sp },
      );
    }
  }
  return ok(ic);
}

/** Checks dataset/model compatibility and that no observation precedes t0. */
export function checkObservationsForModel(
  ds: ExperimentDataset,
  model: KineticModel,
  ic: InitialState,
): EngineResult<true> {
  const unknown = ds.species.filter((s) => !model.species.includes(s));
  if (unknown.length > 0) {
    return err('DATA_SPECIES_MISMATCH', `Dataset species not present in model ${model.id}`, {
      species: unknown,
      modelSpecies: model.species,
    });
  }
  const earlyRows: number[] = [];
  ds.points.forEach((p, i) => {
    if (p.t < ic.t0) earlyRows.push(i + 2);
  });
  if (earlyRows.length > 0) {
    return err('DATA_TIME_BEFORE_T0', 'Some observations are earlier than the initial time t0', {
      rows: earlyRows,
      t0: ic.t0,
    });
  }
  return ok(true);
}