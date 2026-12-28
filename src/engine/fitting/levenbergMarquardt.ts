import { getModel } from '../models/registry';
import { solveOde } from '../solver';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult, OptimizationInfo, ResidualPoint } from '../types/fitting';
import { computeMetrics } from './metrics';
import { buildObservationWeights, resolveWeights } from './weights';
import { boundCautions, buildFitCautions } from './cautions';
import { computeDiagnostics } from './diagnostics';
import { computeFitUncertainty, uncertaintyWarnings } from './uncertainty';
import { modelJacobian } from './jacobian';
import { assessFitQuality } from './fitQuality';
import { mulberry32 } from '../random/mulberry32';

const DEFAULT_MAX_ITERATIONS = 200;
const DEFAULT_MAX_EVALUATIONS = 2000;
const DEFAULT_MULTI_START = 3;
const DEFAULT_SEED = 42;
const DEFAULT_TOLERANCE = 1e-12;
const LAMBDA_INIT = 1e-3;
const LAMBDA_MAX = 1e12;
const MAX_REJECTIONS = 30;
/** Scaled-gradient limit for accepting a point that no step can improve. */
const GRADIENT_TOL = 1e-8;

interface Observation {
  t: number;
  species: string;
  observed: number;
  row: number;
  col: number;
}

interface LmStartResult {
  z: number[];
  params: number[];
  objective: number;
  iterations: number;
  termination: OptimizationInfo['termination'];
}

/** Gaussian elimination with partial pivoting; null when singular. */
function solveLinearSystem(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (Math.abs(m[pivot][col]) < 1e-30) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let c = r + 1; c < n; c++) s -= m[r][c] * x[c];
    x[r] = s / m[r][r];
  }
  return x.every((v) => Number.isFinite(v)) ? x : null;
}

/**
 * General bounded Levenberg-Marquardt for any registered kinetic model.
 * Positive logScale parameters are optimized in log space (natural scaling
 * across orders of magnitude); fixed parameters are held at their configured
 * value; bounds are enforced by projection of every trial step. The objective
 * is the weighted SSE with user-declared measurement error (default OLS).
 * Multi-start uses a seeded RNG so results are reproducible bit-for-bit.
 * Convergence is reported honestly: termination reason, iterations and starts
 * are part of the result; a converged fit can still carry warnings.
 */
export interface LmInternalOptions {
  /** Only the profile-likelihood engine may bypass pre-fit flatness gates. */
  allowProfileFlatness?: boolean;
}

export function fitMultiParameterLM(
  dataset: ExperimentDataset,
  config: FitConfig,
  internal: LmInternalOptions = {},
): EngineResult<FitResult> {
  const modelRes = getModel(config.modelId);
  if (!modelRes.ok) return modelRes;
  const model = modelRes.value;
  const opt = config.optimizer ?? {};

  if (opt.method === 'trr') {
    return err(
      'NOT_IMPLEMENTED',
      'Trust-region-reflective optimization is a reserved interface (phase 2 follow-up); use method "lm"',
    );
  }
  if (opt.method === 'brent') {
    return err(
      'FIT_CONFIG_INVALID',
      'Brent is a scalar minimizer; it is the default for first-order-decay via fitModel, not a multi-parameter method',
    );
  }

  const ic = config.initialState;
  const icRes = validateInitialState(model, ic);
  if (!icRes.ok) return icRes;
  const obsRes = checkObservationsForModel(dataset, model, ic);
  if (!obsRes.ok) return obsRes;

  const maxIterations = opt.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    return err('FIT_CONFIG_INVALID', 'optimizer.maxIterations must be an integer >= 1', {
      maxIterations,
    });
  }
  const maxEvaluations = opt.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 10) {
    return err('FIT_CONFIG_INVALID', 'optimizer.maxEvaluations must be an integer >= 10', {
      maxEvaluations,
    });
  }
  const multiStart = opt.multiStart ?? DEFAULT_MULTI_START;
  if (!Number.isInteger(multiStart) || multiStart < 1 || multiStart > 20) {
    return err('FIT_CONFIG_INVALID', 'optimizer.multiStart must be an integer in [1, 20]', {
      multiStart,
    });
  }
  const seed = opt.seed ?? DEFAULT_SEED;
  if (!Number.isInteger(seed)) {
    return err('FIT_CONFIG_INVALID', 'optimizer.seed must be an integer', { seed });
  }
  const tolerance = opt.tolerance ?? DEFAULT_TOLERANCE;
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return err('FIT_CONFIG_INVALID', 'optimizer.tolerance must be finite and > 0', { tolerance });
  }

  // Bounds and starting values, validated per parameter.
  const fixedIds = new Set(opt.fixedParams ?? []);
  for (const id of fixedIds) {
    if (!model.parameters.some((p) => p.id === id)) {
      return err('FIT_CONFIG_INVALID', `optimizer.fixedParams references unknown parameter "${id}"`, {
        parameter: id,
      });
    }
  }
  const bounds: [number, number][] = [];
  const startParams: number[] = [];
  const freeIdx: number[] = [];
  for (let j = 0; j < model.parameters.length; j++) {
    const spec = model.parameters[j];
    const [lo, hi] = config.bounds?.[spec.id] ?? [spec.lower, spec.upper];
    const positive = spec.logScale === true;
    if (
      !Number.isFinite(lo) ||
      !Number.isFinite(hi) ||
      lo >= hi ||
      (positive && lo <= 0)
    ) {
      return err(
        'FIT_BOUNDS_INVALID',
        `Bounds for ${spec.id} must satisfy lower < upper${positive ? ' and lower > 0 (logScale)' : ''}`,
        { parameter: spec.id, lower: lo, upper: hi },
      );
    }
    bounds.push([lo, hi]);
    const v = opt.initialParams?.[spec.id] ?? spec.initial;
    if (!Number.isFinite(v) || v < lo || v > hi || (positive && v <= 0)) {
      return err(
        'PARAM_OUT_OF_BOUNDS',
        `Initial value for ${spec.id} must be finite and within [${lo}, ${hi}]${positive ? ' and > 0' : ''}`,
        { parameter: spec.id, value: v },
      );
    }
    startParams.push(v);
    if (!spec.fixed && !fixedIds.has(spec.id)) freeIdx.push(j);
  }
  const nFree = freeIdx.length;
  if (nFree === 0) {
    return err('FIT_CONFIG_INVALID', 'All parameters are fixed; nothing to fit');
  }

  const weightsRes = resolveWeights(config.weights, model.species);
  if (!weightsRes.ok) return weightsRes;
  const resolvedWeights = weightsRes.value;

  const times = dataset.points.map((pt) => pt.t);
  // Observations carry the verified column index into model.species (same order
  // as y0 and solver output). Species matched by name, never by position.
  const observations: Observation[] = [];
  let excludedMissing = 0;
  dataset.points.forEach((pt, i) => {
    model.species.forEach((sp, j) => {
      if (!dataset.species.includes(sp)) return;
      const v = pt.concentrations[sp];
      if (v === undefined) excludedMissing++;
      else observations.push({ t: pt.t, species: sp, observed: v, row: i, col: j });
    });
  });
  if (observations.length === 0) {
    return err('FIT_NO_VALID_OBSERVATIONS', 'No non-missing observations for model species', {
      excludedMissing,
    });
  }
  if (observations.length < nFree) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      `Fewer valid observations (${observations.length}) than free parameters (${nFree}): parameters cannot be uniquely estimated`,
      { observations: observations.length, freeParameters: nFree },
    );
  }

  const obsWeightsRes = buildObservationWeights(resolvedWeights, observations);
  if (!obsWeightsRes.ok) return obsWeightsRes;
  const obsWeights = obsWeightsRes.value;

  const rtol = config.solver?.rtol ?? 1e-10;
  const atol = config.solver?.atol ?? 1e-12;
  const maxSteps = config.solver?.maxSteps ?? 100000;
  const y0 = model.species.map((sp) => ic.values[sp]);
  const jacFn = modelJacobian(model);

  let evaluations = 0;
  const predict = (params: number[]): number[][] | null => {
    const res = solveOde(
      { rhs: model.rhs, t0: ic.t0, y0, params },
      { method: 'dopri5', tEval: times, rtol, atol, maxSteps },
    );
    evaluations++;
    return res.ok ? res.value.y : null;
  };

  // Transformed working space: z = log(p) for logScale parameters, p otherwise.
  const toZ = (params: number[]): number[] =>
    freeIdx.map((j) => (model.parameters[j].logScale ? Math.log(params[j]) : params[j]));
  const fromZ = (z: number[]): number[] => {
    const params = [...startParams];
    freeIdx.forEach((j, k) => {
      params[j] = model.parameters[j].logScale ? Math.exp(z[k]) : z[k];
    });
    return params;
  };
  const zLo = freeIdx.map((j) => (model.parameters[j].logScale ? Math.log(bounds[j][0]) : bounds[j][0]));
  const zHi = freeIdx.map((j) => (model.parameters[j].logScale ? Math.log(bounds[j][1]) : bounds[j][1]));
  const clampZ = (z: number[]): number[] => z.map((v, k) => Math.min(zHi[k], Math.max(zLo[k], v)));

  const objectiveAt = (z: number[]): { f: number; y: number[][] | null } => {
    const params = fromZ(z);
    if (params.some((v) => !Number.isFinite(v))) {
      return { f: Number.POSITIVE_INFINITY, y: null };
    }
    const y = predict(params);
    if (!y) return { f: Number.POSITIVE_INFINITY, y: null };
    let f = 0;
    for (let i = 0; i < observations.length; i++) {
      const ob = observations[i];
      f += obsWeights[i].weight * (ob.observed - y[ob.row][ob.col]) ** 2;
    }
    return { f, y };
  };

  /** Weighted sensitivity of predictions w.r.t. z, rows = observations. */
  const sensitivityAt = (z: number[]): number[][] | null => {
    const params = fromZ(z);
    const rows: number[][] = [];
    for (const ob of observations) {
      const elapsed = ob.t - ic.t0;
      const jac = jacFn(elapsed, y0, params);
      const row = freeIdx.map((j) => {
        const chain = model.parameters[j].logScale ? params[j] : 1;
        return jac[ob.col][j] * chain;
      });
      rows.push(row);
    }
    return rows.every((r) => r.every((v) => Number.isFinite(v))) ? rows : null;
  };

  // Structural identifiability: a parameter whose prediction sensitivity is
  // zero for every observation cannot be estimated from this data (e.g. k1
  // when A0 = 0). Weak-but-nonzero sensitivity is a statistical question and
  // is NOT rejected here (see uncertainty diagnostics).
  const startZ = toZ(startParams);
  const startSens = sensitivityAt(startZ);
  if (startSens === null) {
    return err('FIT_NOT_CONVERGED', 'Sensitivity evaluation failed at the initial parameters');
  }
  // Objective scale (weighted squared concentration) for the flatness backstop,
  // mirroring the scalar Brent path. It is never floored at an absolute constant:
  // a dilute but identifiable experiment has a tiny objective that an absolute
  // threshold would wrongly call flat.
  const obsScale = observations.reduce(
    (m, ob, i) => Math.max(m, obsWeights[i].weight * ob.observed * ob.observed),
    0,
  );
  // Sensitivity floor on the concentration scale. For logScale parameters the
  // prediction sensitivity dC/dlog(k) is O(C), so it must be compared against the
  // data's concentration magnitude — not against weighted squared concentration
  // (different units) and not against an absolute 1 (breaks dilute data).
  const concScale = observations.reduce((m, ob) => Math.max(m, Math.abs(ob.observed)), 0);
  const sensFloor = 1e-12 * concScale;
  if (!internal.allowProfileFlatness) {
    for (let k = 0; k < nFree; k++) {
      let colMax = 0;
      for (const row of startSens) colMax = Math.max(colMax, Math.abs(row[k]));
      if (colMax <= sensFloor) {
        const spec = model.parameters[freeIdx[k]];
        return err(
          'FIT_NOT_IDENTIFIABLE',
          `Parameter ${spec.id} has no prediction sensitivity for any observation: the data carry no information about it`,
          { parameter: spec.id, sensitivityMax: colMax },
        );
      }
    }
    // Flat-objective backstop (all observations at t0, degenerate data).
    const fStart = objectiveAt(startZ).f;
    const probe = objectiveAt(clampZ(startZ.map((v, k) => v + 0.1 * (zHi[k] - zLo[k])))).f;
    if (Number.isFinite(fStart) && Number.isFinite(probe) && Math.abs(probe - fStart) <= 1e-12 * obsScale) {
      return err(
        'FIT_NOT_IDENTIFIABLE',
        'Objective is flat near the initial parameters relative to the observation scale: the data carry no information about the free parameters',
        { objectiveStart: fStart, objectiveProbe: probe, observationScale: obsScale },
      );
    }
  }

  const runStart = (z0: number[], budget: number): LmStartResult => {
    let z = clampZ(z0);
    let { f } = objectiveAt(z);
    let lambda = LAMBDA_INIT;
    let iterations = 0;
    let termination: OptimizationInfo['termination'] = 'max-iterations';
    const evalsAtStart = evaluations;

    while (iterations < maxIterations) {
      if (evaluations - evalsAtStart >= budget || !Number.isFinite(f)) {
        termination = Number.isFinite(f) ? 'max-evaluations' : 'stalled';
        break;
      }
      const sens = sensitivityAt(z);
      if (sens === null) {
        termination = 'stalled';
        break;
      }
      const params = fromZ(z);
      const y = predict(params);
      if (!y) {
        termination = 'stalled';
        break;
      }
      // Weighted normal equations: (S^T W S + lambda D) delta = S^T W r.
      const a: number[][] = Array.from({ length: nFree }, () => new Array<number>(nFree).fill(0));
      const g = new Array<number>(nFree).fill(0);
      for (let i = 0; i < observations.length; i++) {
        const ob = observations[i];
        const wi = obsWeights[i].weight;
        const r = ob.observed - y[ob.row][ob.col];
        for (let u = 0; u < nFree; u++) {
          g[u] += wi * sens[i][u] * r;
          for (let v = 0; v < nFree; v++) {
            a[u][v] += wi * sens[i][u] * sens[i][v];
          }
        }
      }
      const diagScale = Math.max(...a.map((row, u) => row[u]), 1e-30);

      let accepted = false;
      for (let attempt = 0; attempt < MAX_REJECTIONS; attempt++) {
        const m = a.map((row, u) =>
          row.map((v, w) => (u === w ? v + lambda * Math.max(a[u][u], 1e-12 * diagScale) : v)),
        );
        const delta = solveLinearSystem(m, g);
        if (delta === null) {
          lambda *= 10;
          if (lambda > LAMBDA_MAX) break;
          continue;
        }
        const zTrial = clampZ(z.map((v, k) => v + delta[k]));
        const trial = objectiveAt(zTrial);
        if (!Number.isFinite(trial.f)) {
          lambda *= 10;
          if (lambda > LAMBDA_MAX) break;
          continue;
        }
        if (trial.f < f) {
          // Scale-normalized relative objective change: normalize by the data's
          // objective scale (obsScale), not an absolute 1, so the convergence
          // test means the same thing at every concentration. f > 0 here (the
          // branch requires trial.f < f and trial.f >= 0), so no division by zero;
          // obsScale floors the denominator to avoid over-iterating at f -> 0.
          const relChange = (f - trial.f) / Math.max(obsScale, f);
          const stepNorm = Math.max(...delta.map((d, k) => Math.abs(d) / (1 + Math.abs(z[k]))));
          z = zTrial;
          f = trial.f;
          iterations++;
          lambda = Math.max(lambda / 3, 1e-12);
          accepted = true;
          if (relChange <= tolerance || stepNorm <= 1e-12) {
            termination = 'converged';
          }
          break;
        }
        lambda *= 10;
        if (lambda > LAMBDA_MAX) break;
      }
      if (termination === 'converged') break;
      if (!accepted) {
        // No step lowers the objective. That is also what a start AT the optimum
        // looks like (warm-started bootstrap/jackknife refits, or a last step
        // whose gain is below solver noise), so first-order optimality decides:
        // each term is the projection of the residual vector on one normalized
        // sensitivity column. A fit held by a bound keeps a large gradient and
        // stays 'stalled'.
        const scaledGradient = Math.max(
          ...g.map((value, u) =>
            Math.abs(value) /
            Math.max(Math.sqrt(Math.max(a[u][u], 0) * Math.max(f, obsScale)), 1e-30),
          ),
        );
        termination = scaledGradient <= GRADIENT_TOL ? 'converged' : 'stalled';
        break;
      }
    }
    return { z, params: fromZ(z), objective: f, iterations, termination };
  };

  // Seeded multi-start: start 0 is the user initial; further starts are drawn
  // log-uniformly (logScale) or uniformly within bounds.
  const rng = mulberry32(seed);
  const starts: number[][] = [startZ];
  for (let s = 1; s < multiStart; s++) {
    starts.push(
      freeIdx.map((j) => {
        const u = rng();
        return model.parameters[j].logScale
          ? Math.log(bounds[j][0]) + u * (Math.log(bounds[j][1]) - Math.log(bounds[j][0]))
          : bounds[j][0] + u * (bounds[j][1] - bounds[j][0]);
      }),
    );
  }
  const perStartBudget = Math.max(10, Math.floor(maxEvaluations / multiStart));
  let best: LmStartResult | null = null;
  let totalIterations = 0;
  let startsRun = 0;
  for (const z0 of starts) {
    if (evaluations >= maxEvaluations) break;
    const res = runStart(z0, Math.min(perStartBudget, maxEvaluations - evaluations));
    startsRun++;
    totalIterations += res.iterations;
    if (Number.isFinite(res.objective) && (best === null || res.objective < best.objective)) {
      best = res;
    }
  }
  if (best === null) {
    return err('FIT_NOT_CONVERGED', 'All LM starts failed to evaluate the objective', {
      evaluations,
      startsRun,
    });
  }
  const fitted = best;

  const yObs = predict(fitted.params);
  if (!yObs) {
    return err('FIT_NOT_CONVERGED', 'Final solve at the fitted parameters failed', {
      params: best.params,
    });
  }
  const residuals: ResidualPoint[] = observations.map((ob) => {
    const predicted = yObs[ob.row][ob.col];
    return {
      t: ob.t,
      species: ob.species,
      observed: ob.observed,
      predicted,
      residual: ob.observed - predicted,
    };
  });

  const tEnd = times[times.length - 1];
  const nCurve = 201;
  const tCurve = Array.from(
    { length: nCurve },
    (_, i) => ic.t0 + ((tEnd - ic.t0) * i) / (nCurve - 1),
  );
  const curveRes = solveOde(
    { rhs: model.rhs, t0: ic.t0, y0, params: best.params },
    { method: 'dopri5', tEval: tCurve, rtol, atol, maxSteps },
  );
  if (!curveRes.ok) return curveRes;

  const metrics = computeMetrics(
    residuals.map((r) => r.residual),
    residuals.map((r) => r.observed),
    nFree,
  );
  const warnings = buildFitCautions(model, dataset, ic, observations, metrics.r2);
  if (best.termination !== 'converged') {
    warnings.push(
      `优化器未确认收敛（终止原因：${best.termination}，迭代 ${best.iterations}）：当前参数未必是最优解，请检查初值、界与数据信息量。`,
    );
  }

  const uncertainty = computeFitUncertainty({
    model,
    t0: ic.t0,
    y0,
    params: fitted.params,
    freeIdx,
    observations: observations.map((ob, i) => ({
      t: ob.t,
      col: ob.col,
      weight: obsWeights[i].weight,
    })),
    weightedSse: best.objective,
  });
  const params: Record<string, number> = {};
  const paramUnits: Record<string, string> = {};
  const boundsUsed: Record<string, [number, number]> = {};
  model.parameters.forEach((spec, j) => {
    params[spec.id] = fitted.params[j];
    paramUnits[spec.id] = spec.unit;
    boundsUsed[spec.id] = bounds[j];
  });
  warnings.push(...uncertaintyWarnings(uncertainty, params));
  warnings.push(
    ...boundCautions({
      model,
      t0: ic.t0,
      y0,
      params: fitted.params,
      freeIdx,
      bounds,
      observations: observations.map((ob, i) => ({
        t: ob.t,
        col: ob.col,
        weight: obsWeights[i].weight,
        observed: ob.observed,
        residual: residuals[i].residual,
      })),
    }),
  );

  return ok({
    modelId: model.id,
    params,
    paramUnits,
    initialState: ic,
    boundsUsed,
    residuals,
    fittedCurve: { t: curveRes.value.t, y: curveRes.value.y },
    solverUsed: { method: 'dopri5', rtol, atol, maxSteps },
    metrics,
    diagnostics: computeDiagnostics(residuals),
    uncertainty,
    observations: { used: observations.length, excludedMissing },
    evaluations,
    converged: best.termination === 'converged',
    quality: assessFitQuality({
      metrics,
      converged: best.termination === 'converged',
      warnings,
      identifiable: uncertainty.identifiable,
    }),
    weightMode: resolvedWeights.mode,
    weightsUsed: obsWeights.map((w) => w.weight),
    objectiveValue: best.objective,
    optimization: {
      method: 'lm',
      iterations: totalIterations,
      starts: startsRun,
      termination: best.termination,
    },
    warnings,
  });
}