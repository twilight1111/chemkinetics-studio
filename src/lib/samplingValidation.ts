/**
 * P4-3 Stage C (plan §6.1, gate ⑦): UI precheck for sampling-design inputs.
 * Mirrors the engine's validation ORDER and verdicts exactly — first the
 * optimizeSampling-level checks (criterion/budget/minSep/maxIterations/grid/
 * capacity), then the fisherInformation resolveDesign-level checks (model/IC/
 * params/species/sigma/t0). Error codes and messages are identical to the
 * engine's; details additionally carry a `field` hint for field-level UI text
 * (the engine verdict is code+message, never the details object).
 * The capacity check reuses the engine's buildCandidateGrid (actual
 * floating-point nodes) and mirrors its leftmost greedy separation packing —
 * never a closed-form estimate. This precheck gives fast feedback only; the
 * worker engine re-validates authoritatively and is never bypassed.
 */
import { getModel, validateInitialState, type EngineError, type SamplingDesignConfig } from '@/engine';
import { buildCandidateGrid } from '@/engine/design/sampling';

/** Mirrors the engine limits in design/sampling.ts (frozen P4-2 code). */
export const SAMPLING_LIMITS = {
  budget: { min: 1, max: 64 },
  candidateCount: { min: 2, max: 501, default: 101 },
  maxIterations: { min: 1, max: 500, default: 100 },
} as const;

/** UI field a validation error belongs to (details.field). */
export type SamplingField =
  | 'criterion'
  | 'budget'
  | 'minTimeSeparation'
  | 'maxIterations'
  | 'candidateCount'
  | 'tRange'
  | 'observedSpecies'
  | 'sigma'
  | 'modelId'
  | 'initialState'
  | 'params'
  | 'parameterIds';

function fail(
  code: EngineError['code'],
  message: string,
  field: SamplingField,
  details: Record<string, unknown> = {},
): EngineError {
  return { code, message, details: { ...details, field } };
}

/**
 * Maximum number of grid times placeable under minTimeSeparation, by leftmost
 * greedy packing on the ACTUAL floating-point grid. Exactly equivalent to the
 * engine's maxAdditional([], grid, minSep) (empty selected set: no blockers,
 * same `t - last >= minSep` acceptance), which is optimal for cardinality on a
 * line. Kept in sync by the boundary-family consistency tests against
 * optimizeSampling verdicts.
 */
export function countSeparationFeasible(grid: number[], minSep: number): number {
  let count = 0;
  let last = Number.NEGATIVE_INFINITY;
  for (const t of grid) {
    if (t - last >= minSep) {
      count++;
      last = t;
    }
  }
  return count;
}

/**
 * Gate ⑦ precheck: returns null when the input passes every UI-mirrored
 * engine check, otherwise the same EngineError (code+message) the engine
 * would produce. Cheap: at most a 501-node grid build plus a linear scan.
 */
export function validateSamplingDesign(input: SamplingDesignConfig): EngineError | null {
  // --- optimizeSampling-level checks, in engine order (sampling.ts:397–452) ---
  if (input.criterion !== undefined && input.criterion !== 'D-optimal') {
    return fail('FIT_CONFIG_INVALID', "Only criterion 'D-optimal' is supported", 'criterion', {
      criterion: input.criterion,
    });
  }
  const budget = input.budget;
  if (
    !Number.isInteger(budget) ||
    budget < SAMPLING_LIMITS.budget.min ||
    budget > SAMPLING_LIMITS.budget.max
  ) {
    return fail(
      'FIT_CONFIG_INVALID',
      `budget must be a positive integer in [1, ${SAMPLING_LIMITS.budget.max}]`,
      'budget',
      { budget },
    );
  }
  const minSep = input.minTimeSeparation ?? 0;
  if (!Number.isFinite(minSep) || minSep < 0) {
    return fail('FIT_CONFIG_INVALID', 'minTimeSeparation must be finite and >= 0', 'minTimeSeparation', {
      minTimeSeparation: minSep,
    });
  }
  const maxIterations = input.maxIterations ?? SAMPLING_LIMITS.maxIterations.default;
  if (
    !Number.isInteger(maxIterations) ||
    maxIterations < SAMPLING_LIMITS.maxIterations.min ||
    maxIterations > SAMPLING_LIMITS.maxIterations.max
  ) {
    return fail(
      'FIT_CONFIG_INVALID',
      `maxIterations must be an integer in [1, ${SAMPLING_LIMITS.maxIterations.max}]`,
      'maxIterations',
      { maxIterations },
    );
  }
  const candidateCount = input.candidateCount ?? SAMPLING_LIMITS.candidateCount.default;
  const gridRes = buildCandidateGrid(input.tRange, candidateCount);
  if (!gridRes.ok) {
    const field: SamplingField = gridRes.error.message.startsWith('candidateCount')
      ? 'candidateCount'
      : 'tRange';
    return { ...gridRes.error, details: { ...gridRes.error.details, field } };
  }
  const grid = gridRes.value;

  if (input.observedSpecies === undefined) {
    return fail(
      'FIT_CONFIG_INVALID',
      'observedSpecies must be explicitly provided for P4-2',
      'observedSpecies',
    );
  }
  if (input.sigma === undefined) {
    return fail(
      'FIT_WEIGHTS_INVALID',
      'P4-2 requires explicit per-species sigma; the P4-1 unit-weights default is not allowed for design optimization',
      'sigma',
    );
  }
  if (budget > grid.length) {
    return fail('FIT_CONFIG_INVALID', 'budget exceeds the number of candidate times', 'budget', {
      budget,
      candidateCount: grid.length,
    });
  }
  if (countSeparationFeasible(grid, minSep) < budget) {
    return fail(
      'FIT_CONFIG_INVALID',
      'Candidate grid cannot accommodate the budget under minTimeSeparation; no feasible design exists',
      'minTimeSeparation',
      { budget, minTimeSeparation: minSep, candidateCount: grid.length },
    );
  }

  // --- fisherInformation resolveDesign-level checks, in engine order ---
  const modelRes = getModel(input.modelId);
  if (!modelRes.ok) {
    return { ...modelRes.error, details: { ...modelRes.error.details, field: 'modelId' } };
  }
  const model = modelRes.value;

  const icRes = validateInitialState(model, input.initialState);
  if (!icRes.ok) {
    return { ...icRes.error, details: { ...icRes.error.details, field: 'initialState' } };
  }

  for (const spec of model.parameters) {
    const v = input.params[spec.id];
    if (v === undefined) {
      return fail('PARAM_COUNT_MISMATCH', `Missing value for model parameter ${spec.id}`, 'params', {
        parameter: spec.id,
      });
    }
    const positive = spec.logScale === true;
    if (!Number.isFinite(v) || v < spec.lower || v > spec.upper || (positive && v <= 0)) {
      return fail(
        'PARAM_OUT_OF_BOUNDS',
        `Value for ${spec.id} must be finite and within [${spec.lower}, ${spec.upper}]${positive ? ' and > 0 (logScale)' : ''}`,
        'params',
        { parameter: spec.id, value: v },
      );
    }
  }
  for (const id of Object.keys(input.params)) {
    if (!model.parameters.some((p) => p.id === id)) {
      return fail('FIT_CONFIG_INVALID', `Unknown parameter id ${id} for model ${model.id}`, 'params', {
        parameter: id,
      });
    }
  }

  if (input.parameterIds === undefined && model.parameters.every((p) => p.fixed === true)) {
    return fail('FIT_CONFIG_INVALID', 'Model has no free parameters to design for', 'parameterIds');
  }
  if (input.parameterIds !== undefined) {
    if (input.parameterIds.length === 0) {
      return fail('FIT_CONFIG_INVALID', 'parameterIds must not be empty', 'parameterIds');
    }
    if (new Set(input.parameterIds).size !== input.parameterIds.length) {
      return fail('FIT_CONFIG_INVALID', 'parameterIds must be unique', 'parameterIds', {
        parameterIds: input.parameterIds,
      });
    }
    for (const id of input.parameterIds) {
      const spec = model.parameters.find((p) => p.id === id);
      if (!spec) {
        return fail('FIT_CONFIG_INVALID', `Unknown parameter id ${id} for model ${model.id}`, 'parameterIds', {
          parameter: id,
        });
      }
      if (spec.fixed === true) {
        return fail(
          'FIT_CONFIG_INVALID',
          `Parameter ${id} is fixed and cannot be a design parameter`,
          'parameterIds',
          { parameter: id },
        );
      }
    }
  }

  const observed = input.observedSpecies;
  if (observed.length === 0) {
    return fail('FIT_CONFIG_INVALID', 'observedSpecies must not be empty', 'observedSpecies');
  }
  if (new Set(observed).size !== observed.length) {
    return fail('FIT_CONFIG_INVALID', 'observedSpecies must be unique', 'observedSpecies', {
      observedSpecies: observed,
    });
  }
  for (const sp of observed) {
    if (!model.species.includes(sp)) {
      return fail(
        'FIT_CONFIG_INVALID',
        `Species ${sp} does not belong to model ${model.id}`,
        'observedSpecies',
        { species: sp },
      );
    }
  }

  // Grid nodes are strictly increasing by construction, so only the first
  // node can precede t0 (the engine checks every time against t0).
  if (grid[0] < input.initialState.t0) {
    return fail(
      'DATA_TIME_BEFORE_T0',
      `Sampling time ${grid[0]} precedes t0=${input.initialState.t0}`,
      'tRange',
      { index: 0 },
    );
  }

  for (const sp of Object.keys(input.sigma)) {
    if (!model.species.includes(sp)) {
      return fail('FIT_CONFIG_INVALID', `sigma declared for unknown species ${sp}`, 'sigma', {
        species: sp,
      });
    }
  }
  for (const sp of observed) {
    const s = input.sigma[sp];
    if (s === undefined || !Number.isFinite(s) || s <= 0) {
      return fail(
        'FIT_WEIGHTS_INVALID',
        `Measurement sigma for species ${sp} must be finite and > 0`,
        'sigma',
        { species: sp, sigma: s },
      );
    }
  }

  return null;
}