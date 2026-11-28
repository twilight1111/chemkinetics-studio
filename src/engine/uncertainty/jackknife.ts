import { getModel } from '../models/registry';
import { err, ok, type EngineErrorCode, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitQualityStatus, FitResult, WeightConfig } from '../types/fitting';
import type { SolverOptions } from '../types/solver';

/**
 * Leave-one-observation-out jackknife for the BCa acceleration.
 *
 * D4 decision: the deletion unit is ONE scalar (t, species) observation. The
 * full ODE time grid is preserved (the time point remains in dataset.points
 * even when its last concentration is removed, so the solver still lands on
 * it); only the target scalar is excluded from the objective. All other
 * species, times and the missing mask are untouched. Every refit reuses the
 * original bounds, initial state, weighting mode and solver settings and is
 * warm-started from the original optimum (multiStart = 1).
 *
 * D6 decision: WLS weights are reconstructed STRICTLY BY OBSERVATION INDEX —
 * fit.residuals[i] <-> fit.weightsUsed[i] — and the i-th entry is dropped, with
 * no string-key lookup and no re-estimation. The deletion is also addressed by
 * index (point position + species), never by rebuilding keys from strings.
 *
 * No RNG is involved: the jackknife is deterministic, so adding it cannot
 * change any bootstrap replicate or percentile endpoint for the same seed.
 */

export type JackknifeFailureReason =
  | 'fit-error'
  | 'not-converged'
  | 'invalid-quality'
  | 'bound-hit';

export interface JackknifeRecord {
  /** Index into fit.residuals (the observation enumeration order). */
  index: number;
  t: number;
  species: string;
  status: 'success' | 'failed';
  converged: boolean;
  /** Any free parameter landed on a bound (working/log space, BOUND_TOL). */
  boundHit: boolean;
  boundHitParams: string[];
  qualityStatus: FitQualityStatus | null;
  /** Free-parameter estimates from the deletion refit; null on fit error. */
  params: Record<string, number> | null;
  failureReason: JackknifeFailureReason | null;
  failureCode: EngineErrorCode | null;
}

export interface JackknifeSummary {
  deletionUnit: 'observation';
  nObservations: number;
  nSuccessful: number;
  nFailed: number;
  /** Deletions whose refit converged onto a parameter bound. */
  boundHitObservations: number;
  failureCounts: Record<string, number>;
  /** Every deletion in observation-index order; failures never dropped. */
  records: JackknifeRecord[];
  /**
   * True only when every deletion refit succeeded (converged, quality not
   * 'invalid', no bound hit) and at least 2 observations exist. BCa must be
   * rejected when this is false (D8); the percentile interval is unaffected.
   */
  valid: boolean;
}

export type JackknifeRefitFn = (
  dataset: ExperimentDataset,
  config: FitConfig,
) => EngineResult<FitResult>;

export interface JackknifeOptions {
  /** LM iteration cap per deletion refit; integer >= 1. */
  maxIterations?: number;
  /** Total objective-evaluation budget per deletion refit; integer >= 10. */
  maxEvaluations?: number;
  /** Relative objective-change tolerance; finite > 0. */
  tolerance?: number;
  onProgress?: (completed: number, total: number) => void;
}

/** Working-space absolute tolerance for declaring a parameter on its bound. */
const BOUND_TOL = 1e-9;

export function runJackknife(
  dataset: ExperimentDataset,
  fit: FitResult,
  refit: JackknifeRefitFn,
  options?: JackknifeOptions,
): EngineResult<JackknifeSummary> {
  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) return modelRes;
  const logScale = new Map<string, boolean>();
  for (const spec of modelRes.value.parameters) logScale.set(spec.id, spec.logScale === true);
  const freeIds = Object.keys(fit.uncertainty.params);

  if (options?.maxIterations !== undefined) {
    const v = options.maxIterations;
    if (!Number.isInteger(v) || v < 1) {
      return err('FIT_CONFIG_INVALID', 'jackknife.maxIterations must be an integer >= 1', {
        maxIterations: v,
      });
    }
  }
  if (options?.maxEvaluations !== undefined) {
    const v = options.maxEvaluations;
    if (!Number.isInteger(v) || v < 10) {
      return err('FIT_CONFIG_INVALID', 'jackknife.maxEvaluations must be an integer >= 10', {
        maxEvaluations: v,
      });
    }
  }
  if (options?.tolerance !== undefined) {
    const v = options.tolerance;
    if (!Number.isFinite(v) || v <= 0) {
      return err('FIT_CONFIG_INVALID', 'jackknife.tolerance must be finite and > 0', {
        tolerance: v,
      });
    }
  }

  const alignment = alignObservations(dataset, fit, modelRes.value.species);
  if (!alignment.ok) return alignment;
  const { pointIndexByResidual } = alignment.value;

  const n = fit.residuals.length;
  const solver = solverOptionsOf(fit);
  const baseConfig: FitConfig = {
    modelId: fit.modelId,
    initialState: fit.initialState,
    bounds: fit.boundsUsed,
    ...(fit.weightMode === 'wls' ? { weights: weightsWithout(fit, -1) } : {}),
    ...(solver ? { solver } : {}),
    optimizer: {
      method: 'lm',
      initialParams: fit.params,
      multiStart: 1,
      ...(options?.maxIterations !== undefined
        ? { maxIterations: options.maxIterations }
        : {}),
      ...(options?.maxEvaluations !== undefined
        ? { maxEvaluations: options.maxEvaluations }
        : {}),
      ...(options?.tolerance !== undefined ? { tolerance: options.tolerance } : {}),
    },
  };

  const records: JackknifeRecord[] = [];
  for (let i = 0; i < n; i++) {
    const r = fit.residuals[i];
    const deletedDataset = deleteScalarObservation(
      dataset,
      pointIndexByResidual[i],
      r.species,
      i,
      r.t,
    );
    const config: FitConfig =
      fit.weightMode === 'wls'
        ? { ...baseConfig, weights: weightsWithout(fit, i) }
        : baseConfig;
    const res = refit(deletedDataset, config);
    records.push(classify(i, r.t, r.species, res, freeIds, fit.boundsUsed, logScale));
    options?.onProgress?.(i + 1, n);
  }

  const nSuccessful = records.filter((r) => r.status === 'success').length;
  const nFailed = records.length - nSuccessful;
  const boundHitObservations = records.filter((r) => r.boundHit).length;
  const failureCounts: Record<string, number> = {};
  for (const r of records) {
    if (r.status !== 'failed') continue;
    const key =
      r.failureReason === 'fit-error' ? (r.failureCode ?? 'fit-error') : (r.failureReason ?? 'unknown');
    failureCounts[key] = (failureCounts[key] ?? 0) + 1;
  }

  return ok({
    deletionUnit: 'observation',
    nObservations: n,
    nSuccessful,
    nFailed,
    boundHitObservations,
    failureCounts,
    records,
    valid: nFailed === 0 && n >= 2,
  });
}

/**
 * Leave-one-out estimates for one parameter, or null when ANY deletion failed
 * (D8: the caller then rejects BCa and keeps the percentile interval).
 */
export function jackknifeLooValues(
  summary: JackknifeSummary,
  parameterId: string,
): number[] | null {
  if (!summary.valid || summary.records.length < 2) return null;
  const values: number[] = [];
  for (const r of summary.records) {
    const v = r.params?.[parameterId];
    if (v === undefined || !Number.isFinite(v)) return null;
    values.push(v);
  }
  return values;
}

interface Alignment {
  /** Dataset point index for each fit residual, by observation index. */
  pointIndexByResidual: number[];
}

/**
 * Verify that fit.residuals[i] corresponds to a unique present observation in
 * the dataset, and record the dataset point index for each. The present
 * observations of model species must match the residual set exactly (a stale
 * or reordered observation set is an input error, never a silently mis-deleted
 * observation), and WLS weights must be aligned one-to-one with residuals.
 */
function alignObservations(
  dataset: ExperimentDataset,
  fit: FitResult,
  modelSpecies: readonly string[],
): EngineResult<Alignment> {
  const bad = (kind: string, message: string, details?: Record<string, unknown>) =>
    err('BOOTSTRAP_INPUT_MISMATCH', `Jackknife dataset/fit mismatch (${kind}): ${message}`, {
      kind,
      ...details,
    });

  if (fit.observations.used !== fit.residuals.length) {
    return bad('observation-count', 'fit.observations.used disagrees with fit.residuals', {
      used: fit.observations.used,
      residuals: fit.residuals.length,
    });
  }
  if (fit.weightMode === 'wls' && fit.weightsUsed.length !== fit.residuals.length) {
    return bad('weights-length', 'fit.weightsUsed is not aligned with fit.residuals', {
      weights: fit.weightsUsed.length,
      residuals: fit.residuals.length,
    });
  }

  const pointByTime = new Map<number, number>();
  let duplicateTime = false;
  dataset.points.forEach((pt, idx) => {
    if (pointByTime.has(pt.t)) duplicateTime = true;
    else pointByTime.set(pt.t, idx);
  });
  if (duplicateTime) {
    // Duplicate times are rejected at import; reaching here means a synthetic
    // or hand-built dataset — refuse rather than pick an arbitrary point.
    return bad('duplicate-time', 'dataset contains duplicate observation times');
  }

  const present = new Set<string>();
  for (const pt of dataset.points) {
    for (const sp of modelSpecies) {
      if (!dataset.species.includes(sp)) continue;
      if (pt.concentrations[sp] === undefined) continue;
      present.add(`${pt.t}|${sp}`);
    }
  }

  const seen = new Set<string>();
  const pointIndexByResidual: number[] = [];
  for (let i = 0; i < fit.residuals.length; i++) {
    const r = fit.residuals[i];
    const key = `${r.t}|${r.species}`;
    if (seen.has(key)) return bad('duplicate-residual', `fit.residuals contains ${key} twice`);
    seen.add(key);
    const pi = pointByTime.get(r.t);
    if (pi === undefined) {
      return bad('observation-missing', `dataset has no time point t=${r.t}`, { t: r.t });
    }
    const observed = dataset.points[pi].concentrations[r.species];
    if (observed === undefined) {
      return bad('observation-missing', `dataset has no ${r.species} observation at t=${r.t}`, {
        t: r.t,
        species: r.species,
      });
    }
    if (observed !== r.observed) {
      return bad('observation-changed', `observed value at (${r.t}, ${r.species}) changed`, {
        t: r.t,
        species: r.species,
        datasetValue: observed,
        fitObserved: r.observed,
      });
    }
    pointIndexByResidual.push(pi);
  }
  if (present.size !== seen.size) {
    return bad('mask-changed', 'dataset observations do not match the fitted observation set', {
      present: present.size,
      residuals: seen.size,
    });
  }
  return ok({ pointIndexByResidual });
}

/**
 * Copy the dataset with exactly one scalar concentration removed. The point
 * itself is kept (full time grid), and every other point object is reused by
 * reference so the original dataset is never mutated.
 */
function deleteScalarObservation(
  dataset: ExperimentDataset,
  pointIndex: number,
  species: string,
  residualIndex: number,
  t: number,
): ExperimentDataset {
  const points = dataset.points.map((pt, idx) => {
    if (idx !== pointIndex) return pt;
    const concentrations = { ...pt.concentrations };
    delete concentrations[species];
    return { t: pt.t, concentrations };
  });
  return {
    ...dataset,
    id: `${dataset.id}-jackknife-${residualIndex}`,
    points,
    meta: {
      ...dataset.meta,
      jackknifeIndex: residualIndex,
      jackknifeT: t,
      jackknifeSpecies: species,
    },
  };
}

/**
 * WLS weights for a deletion refit, built strictly by observation index:
 * residuals[j] <-> weightsUsed[j], skipping index `skip` (negative = none).
 * No string-key lookup, no re-estimation of any weight (D6).
 */
function weightsWithout(fit: FitResult, skip: number): WeightConfig {
  const byObservation = fit.residuals
    .map((r, j) => ({ t: r.t, species: r.species, weight: fit.weightsUsed[j] }))
    .filter((_, j) => j !== skip);
  return { mode: 'wls', byObservation };
}

function solverOptionsOf(fit: FitResult): Partial<SolverOptions> | undefined {
  const used = fit.solverUsed;
  if (!used) return undefined;
  return { rtol: used.rtol, atol: used.atol, maxSteps: used.maxSteps };
}

function classify(
  index: number,
  t: number,
  species: string,
  res: EngineResult<FitResult>,
  freeIds: readonly string[],
  boundsUsed: Record<string, [number, number]>,
  logScale: Map<string, boolean>,
): JackknifeRecord {
  if (!res.ok) {
    return {
      index,
      t,
      species,
      status: 'failed',
      converged: false,
      boundHit: false,
      boundHitParams: [],
      qualityStatus: null,
      params: null,
      failureReason: 'fit-error',
      failureCode: res.error.code,
    };
  }
  const f = res.value;
  const params: Record<string, number> = {};
  const boundHitParams: string[] = [];
  for (const id of freeIds) {
    const value = f.params[id];
    params[id] = value;
    const [lo, hi] = boundsUsed[id];
    const isLog = logScale.get(id) === true;
    const z = isLog ? Math.log(value) : value;
    const zLo = isLog ? Math.log(lo) : lo;
    const zHi = isLog ? Math.log(hi) : hi;
    if (z <= zLo + BOUND_TOL || z >= zHi - BOUND_TOL) boundHitParams.push(id);
  }
  const boundHit = boundHitParams.length > 0;
  const failureReason: JackknifeFailureReason | null = !f.converged
    ? 'not-converged'
    : f.quality.status === 'invalid'
      ? 'invalid-quality'
      : boundHit
        ? 'bound-hit'
        : null;
  return {
    index,
    t,
    species,
    status: failureReason === null ? 'success' : 'failed',
    converged: f.converged,
    boundHit,
    boundHitParams,
    qualityStatus: f.quality.status,
    params,
    failureReason,
    failureCode: null,
  };
}
