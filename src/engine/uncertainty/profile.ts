import { getModel } from '../models/registry';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { solveOde } from '../solver';
import { fitMultiParameterLM } from '../fitting/levenbergMarquardt';
import { buildObservationWeights, resolveWeights } from '../fitting/weights';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset, SpeciesId } from '../types/data';
import type { FitConfig, FitResult, WeightConfig } from '../types/fitting';
import type {
  ProfileIntervalStatus,
  ProfileLikelihoodConfig,
  ProfileLikelihoodPoint,
  ProfileLikelihoodResult,
} from '../types/uncertainty';

interface Observation {
  t: number;
  species: SpeciesId;
  observed: number;
  row: number;
  col: number;
}

interface ProfileEvaluation {
  point: ProfileLikelihoodPoint;
  params: Record<string, number> | null;
}

const MAX_GRID_POINTS = 401;
const DEFAULT_MAX_ITERATIONS = 200;
const DEFAULT_MAX_EVALUATIONS = 2000;
const DEFAULT_TOLERANCE = 1e-10;
const PROFILE_REFINEMENT_STEPS = 24;

function inverseNormal(p: number): number {
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.383577518672690e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const low = 0.02425;
  const high = 1 - low;
  if (p <= 0 || p >= 1) return Number.NaN;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > high) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function observationRows(
  dataset: ExperimentDataset,
  species: readonly SpeciesId[],
): { observations: Observation[]; excludedMissing: number } {
  const observations: Observation[] = [];
  let excludedMissing = 0;
  dataset.points.forEach((point, row) => {
    species.forEach((sp, col) => {
      if (!dataset.species.includes(sp)) return;
      const observed = point.concentrations[sp];
      if (observed === undefined) {
        excludedMissing++;
      } else {
        observations.push({ t: point.t, species: sp, observed, row, col });
      }
    });
  });
  return { observations, excludedMissing };
}

function verifyFitSource(
  fit: FitResult,
  observations: readonly Observation[],
  excludedMissing: number,
): EngineResult<true> {
  if (
    fit.observations.used !== observations.length ||
    fit.observations.excludedMissing !== excludedMissing ||
    fit.residuals.length !== observations.length ||
    fit.weightsUsed.length !== observations.length
  ) {
    return err(
      'PROFILE_INPUT_MISMATCH',
      'Dataset observation count or missing-value mask differs from the fit provenance',
      {
        datasetObservations: observations.length,
        fitObservations: fit.observations.used,
        datasetExcludedMissing: excludedMissing,
        fitExcludedMissing: fit.observations.excludedMissing,
      },
    );
  }
  let reconstructedObjective = 0;
  for (let i = 0; i < observations.length; i++) {
    const ob = observations[i];
    const residual = fit.residuals[i];
    const weight = fit.weightsUsed[i];
    if (
      residual.t !== ob.t ||
      residual.species !== ob.species ||
      residual.observed !== ob.observed ||
      !Number.isFinite(weight) ||
      weight <= 0
    ) {
      return err(
        'PROFILE_INPUT_MISMATCH',
        'Dataset observations or per-observation weights differ from the original fit',
        { observationIndex: i, t: ob.t, species: ob.species },
      );
    }
    if (fit.weightMode === 'ols' && weight !== 1) {
      return err('PROFILE_INPUT_MISMATCH', 'OLS fit provenance contains a non-unit observation weight', {
        observationIndex: i,
        weight,
      });
    }
    reconstructedObjective += weight * residual.residual * residual.residual;
  }
  const scale = Math.max(Math.abs(reconstructedObjective), Math.abs(fit.objectiveValue), 1e-300);
  if (
    !Number.isFinite(fit.objectiveValue) ||
    fit.objectiveValue < 0 ||
    Math.abs(reconstructedObjective - fit.objectiveValue) > 1e-8 * scale
  ) {
    return err(
      'PROFILE_INPUT_MISMATCH',
      'The stored objective does not match the residuals and weights in the supplied fit',
      { reconstructedObjective, fitObjective: fit.objectiveValue },
    );
  }
  return ok(true);
}

function weightsFromFit(fit: FitResult): WeightConfig | undefined {
  if (fit.weightMode === 'ols') return undefined;
  return {
    mode: 'wls',
    byObservation: fit.residuals.map((residual, index) => ({
      t: residual.t,
      species: residual.species,
      weight: fit.weightsUsed[index],
    })),
  };
}

function atBound(value: number, bound: number): boolean {
  return Math.abs(value - bound) <= 1e-12 * Math.max(Math.abs(value), Math.abs(bound), 1e-300);
}

function interpolateCrossing(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cutoff: number,
  logScale: boolean,
): number {
  const tx0 = logScale ? Math.log(x0) : x0;
  const tx1 = logScale ? Math.log(x1) : x1;
  const fraction = (cutoff - y0) / (y1 - y0);
  const value = tx0 + fraction * (tx1 - tx0);
  return logScale ? Math.exp(value) : value;
}

function likelihoodRatioValue(method: 'ols' | 'wls', n: number, objective: number, baseline: number): number {
  const delta = method === 'ols'
    ? n * Math.log(Math.max(objective, baseline) / baseline)
    : objective - baseline;
  return Math.max(0, delta);
}

function midpoint(a: number, b: number, logScale: boolean): number {
  return logScale ? Math.exp((Math.log(a) + Math.log(b)) / 2) : (a + b) / 2;
}

// Pure segmentation helper, exported for deterministic numerical verification
// of bound truncation / disconnected / unbracketed interval classification.
export function extractIntervals(
  grid: readonly number[],
  points: readonly ProfileLikelihoodPoint[],
  cutoff: number,
  lowerBound: number,
  upperBound: number,
  logScale: boolean,
): {
  intervals: [number, number][];
  status: ProfileIntervalStatus;
  boundaryLimited: { lower: boolean; upper: boolean };
} {
  const intervals: [number, number][] = [];
  let lowerLimited = false;
  let upperLimited = false;
  let unbracketed = false;
  let i = 0;
  while (i < points.length) {
    if (points[i].likelihoodRatio === null || points[i].likelihoodRatio! > cutoff) {
      i++;
      continue;
    }
    const start = i;
    while (
      i + 1 < points.length &&
      points[i + 1].likelihoodRatio !== null &&
      points[i + 1].likelihoodRatio! <= cutoff
    ) {
      i++;
    }
    const end = i;
    let lo: number | null = null;
    let hi: number | null = null;
    if (start === 0) {
      if (atBound(grid[0], lowerBound)) {
        lo = lowerBound;
        lowerLimited = true;
      } else {
        unbracketed = true;
      }
    } else {
      const outside = points[start - 1];
      const inside = points[start];
      if (outside.likelihoodRatio !== null && outside.likelihoodRatio! > cutoff) {
        lo = interpolateCrossing(
          grid[start - 1],
          outside.likelihoodRatio!,
          grid[start],
          inside.likelihoodRatio!,
          cutoff,
          logScale,
        );
      } else {
        unbracketed = true;
      }
    }
    if (end === points.length - 1) {
      if (atBound(grid[end], upperBound)) {
        hi = upperBound;
        upperLimited = true;
      } else {
        unbracketed = true;
      }
    } else {
      const outside = points[end + 1];
      const inside = points[end];
      if (outside.likelihoodRatio !== null && outside.likelihoodRatio! > cutoff) {
        hi = interpolateCrossing(
          grid[end],
          inside.likelihoodRatio!,
          grid[end + 1],
          outside.likelihoodRatio!,
          cutoff,
          logScale,
        );
      } else {
        unbracketed = true;
      }
    }
    if (lo !== null && hi !== null && lo <= hi) intervals.push([lo, hi]);
    i++;
  }
  const boundaryLimited = { lower: lowerLimited, upper: upperLimited };
  let status: ProfileIntervalStatus;
  if (intervals.length > 1) status = 'disconnected';
  else if (intervals.length === 1 && (lowerLimited || upperLimited)) status = 'bound-limited';
  else if (intervals.length === 1) status = 'closed';
  else if (unbracketed) status = 'unbracketed';
  else if (points.every((point) => point.likelihoodRatio === null)) status = 'unavailable';
  else status = 'incomplete';
  return { intervals, status, boundaryLimited };
}

/**
 * Profile likelihood: fix one fitted free parameter and re-optimize all
 * nuisance parameters at each grid point. OLS profiles the common Gaussian
 * variance out; WLS uses the declared per-observation variances represented by
 * the original fit's weights. The LM flatness bypass is private to this path.
 */
export function profileLikelihood(
  config: ProfileLikelihoodConfig,
  onProgress?: (completed: number, total: number) => void,
): EngineResult<ProfileLikelihoodResult> {
  const startedAt = Date.now();
  const { dataset, fit, parameter } = config;
  const confidence = config.confidence ?? 0.95;
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    return err('FIT_CONFIG_INVALID', 'Profile confidence must be finite and in (0, 1)', {
      confidence,
    });
  }
  if (!fit.converged) {
    return err('FIT_NOT_CONVERGED', 'Profile likelihood requires a converged reference fit');
  }
  if (fit.quality.status === 'invalid') {
    return err('FIT_CONFIG_INVALID', 'Profile likelihood refuses a reference fit with invalid scientific quality', {
      reasons: fit.quality.reasons,
    });
  }
  if (!Number.isFinite(fit.objectiveValue) || fit.objectiveValue < 0) {
    return err('FIT_CONFIG_INVALID', 'Reference fit objective must be finite and non-negative');
  }

  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) return modelRes;
  const model = modelRes.value;
  const parameterSpec = model.parameters.find((spec) => spec.id === parameter);
  const originalFreeIds = Object.keys(fit.uncertainty.params);
  if (!parameterSpec || !originalFreeIds.includes(parameter)) {
    return err('FIT_CONFIG_INVALID', 'Profile parameter must be a free parameter in the reference fit', {
      parameter,
    });
  }
  const bounds = fit.boundsUsed[parameter];
  if (
    !bounds ||
    !Number.isFinite(bounds[0]) ||
    !Number.isFinite(bounds[1]) ||
    bounds[0] >= bounds[1] ||
    (parameterSpec.logScale && bounds[0] <= 0)
  ) {
    return err('FIT_BOUNDS_INVALID', 'Reference fit has invalid bounds for the profile parameter', {
      parameter,
      bounds,
    });
  }

  const icRes = validateInitialState(model, fit.initialState);
  if (!icRes.ok) return icRes;
  const observationCheck = checkObservationsForModel(dataset, model, fit.initialState);
  if (!observationCheck.ok) return observationCheck;
  const { observations, excludedMissing } = observationRows(dataset, model.species);
  if (observations.length === 0) {
    return err('FIT_NO_VALID_OBSERVATIONS', 'No non-missing observations are available for profile likelihood');
  }
  const sourceCheck = verifyFitSource(fit, observations, excludedMissing);
  if (!sourceCheck.ok) return sourceCheck;

  const rawGrid = config.grid;
  if (
    !Array.isArray(rawGrid) ||
    rawGrid.length < 2 ||
    rawGrid.some((value) => !Number.isFinite(value))
  ) {
    return err('FIT_CONFIG_INVALID', 'Profile grid must contain at least two finite parameter values');
  }
  if (new Set(rawGrid).size !== rawGrid.length) {
    return err('FIT_CONFIG_INVALID', 'Profile grid values must be unique');
  }
  if (rawGrid.some((value) => value < bounds[0] || value > bounds[1])) {
    return err('FIT_BOUNDS_INVALID', 'Every profile grid value must lie within the fitted parameter bounds', {
      parameter,
      bounds,
    });
  }
  const estimate = fit.params[parameter];
  if (!Number.isFinite(estimate) || estimate < bounds[0] || estimate > bounds[1]) {
    return err('PROFILE_INPUT_MISMATCH', 'Reference estimate is missing or outside its recorded parameter bounds', {
      parameter,
      estimate,
      bounds,
    });
  }
  const grid = [...new Set([...rawGrid, estimate])].sort((a, b) => a - b);
  if (grid.length < 3 || grid.length > MAX_GRID_POINTS) {
    return err('FIT_CONFIG_INVALID', `Profile grid must contain 3 to ${MAX_GRID_POINTS} points including the fitted estimate`, {
      points: grid.length,
      maximum: MAX_GRID_POINTS,
    });
  }

  const weightsConfig = weightsFromFit(fit);
  const resolvedWeights = resolveWeights(weightsConfig, model.species);
  if (!resolvedWeights.ok) return resolvedWeights;
  const obsWeights = buildObservationWeights(resolvedWeights.value, observations);
  if (!obsWeights.ok) return obsWeights;

  const nuisanceIds = originalFreeIds.filter((id) => id !== parameter);
  const nuisanceParameterCount = nuisanceIds.length;
  const fixedParams = model.parameters
    .filter((spec) => !nuisanceIds.includes(spec.id))
    .map((spec) => spec.id);
  const times = dataset.points.map((point) => point.t);
  const y0 = model.species.map((sp) => fit.initialState.values[sp]);
  const solver = fit.solverUsed ?? { method: 'dopri5' as const, rtol: 1e-10, atol: 1e-12, maxSteps: 100000 };
  const parameterValues = (params: Record<string, number>): number[] =>
    model.parameters.map((spec) => params[spec.id]);
  const maxIterations = config.refit?.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const maxEvaluations = config.refit?.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
  const tolerance = config.refit?.tolerance ?? DEFAULT_TOLERANCE;
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    return err('FIT_CONFIG_INVALID', 'refit.maxIterations must be an integer >= 1', { maxIterations });
  }
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 10) {
    return err('FIT_CONFIG_INVALID', 'refit.maxEvaluations must be an integer >= 10', { maxEvaluations });
  }
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return err('FIT_CONFIG_INVALID', 'refit.tolerance must be finite and > 0', { tolerance });
  }

  const evaluate = (value: number, startParams: Record<string, number>): ProfileEvaluation => {
    const initialParams = { ...startParams, [parameter]: value };
    if (nuisanceParameterCount === 0) {
      const solved = solveOde(
        { rhs: model.rhs, t0: fit.initialState.t0, y0, params: parameterValues(initialParams) },
        { method: solver.method, tEval: times, rtol: solver.rtol, atol: solver.atol, maxSteps: solver.maxSteps },
      );
      if (!solved.ok) {
        return {
          params: null,
          point: {
            value,
            objectiveValue: null,
            likelihoodRatio: null,
            status: 'failed',
            converged: false,
            iterations: 0,
            termination: null,
            failureCode: solved.error.code,
          },
        };
      }
      let objectiveValue = 0;
      for (let i = 0; i < observations.length; i++) {
        const ob = observations[i];
        const residual = ob.observed - solved.value.y[ob.row][ob.col];
        objectiveValue += obsWeights.value[i].weight * residual * residual;
      }
      if (!Number.isFinite(objectiveValue)) {
        return {
          params: null,
          point: {
            value,
            objectiveValue: null,
            likelihoodRatio: null,
            status: 'failed',
            converged: false,
            iterations: 0,
            termination: null,
            failureCode: 'SOLVER_DIVERGED',
          },
        };
      }
      return {
        params: initialParams,
        point: {
          value,
          objectiveValue,
          likelihoodRatio: null,
          status: 'success',
          converged: true,
          iterations: 0,
          termination: 'converged',
          failureCode: null,
        },
      };
    }

    const fitConfig: FitConfig = {
      modelId: fit.modelId,
      initialState: fit.initialState,
      bounds: fit.boundsUsed,
      weights: weightsConfig,
      solver,
      optimizer: {
        method: 'lm',
        initialParams,
        fixedParams,
        multiStart: 1,
        seed: 42,
        maxIterations,
        maxEvaluations,
        tolerance,
      },
    };
    const refit = fitMultiParameterLM(dataset, fitConfig, { allowProfileFlatness: true });
    if (!refit.ok) {
      return {
        params: null,
        point: {
          value,
          objectiveValue: null,
          likelihoodRatio: null,
          status: 'failed',
          converged: false,
          iterations: null,
          termination: null,
          failureCode: refit.error.code,
        },
      };
    }
    const valueFit = refit.value;
    const converged = valueFit.converged && Number.isFinite(valueFit.objectiveValue);
    return {
      params: converged ? valueFit.params : null,
      point: {
        value,
        objectiveValue: Number.isFinite(valueFit.objectiveValue) ? valueFit.objectiveValue : null,
        likelihoodRatio: null,
        status: converged ? 'success' : 'failed',
        converged,
        iterations: valueFit.optimization.iterations,
        termination: valueFit.optimization.termination,
        failureCode: converged ? null : 'FIT_NOT_CONVERGED',
      },
    };
  };

  const points: ProfileLikelihoodPoint[] = new Array(grid.length);
  const paramsAtGrid: (Record<string, number> | null)[] = new Array(grid.length).fill(null);
  const estimateIndex = grid.indexOf(estimate);
  let completed = 0;
  const anchor = evaluate(estimate, fit.params);
  points[estimateIndex] = anchor.point;
  paramsAtGrid[estimateIndex] = anchor.params;
  onProgress?.(++completed, grid.length);

  let leftStart = anchor.params ?? fit.params;
  for (let i = estimateIndex - 1; i >= 0; i--) {
    const current = evaluate(grid[i], leftStart);
    points[i] = current.point;
    paramsAtGrid[i] = current.params;
    if (current.params) leftStart = current.params;
    onProgress?.(++completed, grid.length);
  }
  let rightStart = anchor.params ?? fit.params;
  for (let i = estimateIndex + 1; i < grid.length; i++) {
    const current = evaluate(grid[i], rightStart);
    points[i] = current.point;
    paramsAtGrid[i] = current.params;
    if (current.params) rightStart = current.params;
    onProgress?.(++completed, grid.length);
  }

  const coarseObjectives = points
    .filter((point) => point.status === 'success' && point.objectiveValue !== null)
    .map((point) => point.objectiveValue as number);
  if (coarseObjectives.length === 0) {
    return err('FIT_NOT_CONVERGED', 'No profile grid point produced a converged objective');
  }
  const coarseBaseline = Math.min(fit.objectiveValue, ...coarseObjectives);
  if (fit.weightMode === 'ols' && coarseBaseline <= 0) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      'OLS profile likelihood cannot estimate the unknown noise variance from a zero-residual reference fit',
      { objectiveValue: coarseBaseline },
    );
  }
  const cutoff = inverseNormal((1 + confidence) / 2) ** 2;
  if (!Number.isFinite(cutoff)) {
    return err('FIT_CONFIG_INVALID', 'Unable to compute likelihood-ratio cutoff for this confidence level');
  }
  const coarseLikelihood = points.map((point) =>
    point.status === 'success' && point.objectiveValue !== null
      ? likelihoodRatioValue(fit.weightMode, observations.length, point.objectiveValue, coarseBaseline)
      : null,
  );
  const crossings: number[] = [];
  for (let i = 0; i < coarseLikelihood.length - 1; i++) {
    const left = coarseLikelihood[i];
    const right = coarseLikelihood[i + 1];
    if (left === null || right === null) continue;
    if ((left <= cutoff && right > cutoff) || (left > cutoff && right <= cutoff)) {
      crossings.push(i);
    }
  }

  const refined: { value: number; point: ProfileLikelihoodPoint }[] = [];
  const progressTotal = grid.length + crossings.length * PROFILE_REFINEMENT_STEPS;
  onProgress?.(completed, progressTotal);
  for (const crossing of crossings) {
    const leftInside = (coarseLikelihood[crossing] as number) <= cutoff;
    let insideValue = leftInside ? grid[crossing] : grid[crossing + 1];
    let outsideValue = leftInside ? grid[crossing + 1] : grid[crossing];
    let insideParams = (leftInside ? paramsAtGrid[crossing] : paramsAtGrid[crossing + 1]) ?? fit.params;
    for (let step = 0; step < PROFILE_REFINEMENT_STEPS; step++) {
      const mid = midpoint(insideValue, outsideValue, parameterSpec.logScale === true);
      if (mid === insideValue || mid === outsideValue) break;
      const current = evaluate(mid, insideParams);
      completed++;
      if (current.point.status !== 'success' || current.point.objectiveValue === null) {
        refined.push({ value: mid, point: current.point });
        onProgress?.(completed, progressTotal);
        break;
      }
      const currentLr = likelihoodRatioValue(
        fit.weightMode,
        observations.length,
        current.point.objectiveValue,
        coarseBaseline,
      );
      refined.push({
        value: mid,
        point: { ...current.point, likelihoodRatio: currentLr },
      });
      if (currentLr <= cutoff) {
        insideValue = mid;
        if (current.params) insideParams = current.params;
      } else {
        outsideValue = mid;
      }
      onProgress?.(completed, progressTotal);
      const txInside = parameterSpec.logScale ? Math.log(insideValue) : insideValue;
      const txOutside = parameterSpec.logScale ? Math.log(outsideValue) : outsideValue;
      if (Math.abs(txOutside - txInside) <= 1e-6 * Math.max(1, Math.abs(txInside))) break;
    }
  }

  const combined = [
    ...grid.map((value, index) => ({ value, point: points[index] })),
    ...refined,
  ].sort((a, b) => a.value - b.value);
  const evaluatedGrid = combined.map((entry) => entry.value);
  const rawPoints = combined.map((entry) => entry.point);
  const successfulObjectives = rawPoints
    .filter((point) => point.status === 'success' && point.objectiveValue !== null)
    .map((point) => point.objectiveValue as number);
  if (successfulObjectives.length === 0) {
    return err('FIT_NOT_CONVERGED', 'No profile grid point produced a converged objective');
  }
  const baselineObjectiveValue = Math.min(fit.objectiveValue, ...successfulObjectives);
  if (fit.weightMode === 'ols' && baselineObjectiveValue <= 0) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      'OLS profile likelihood cannot estimate the unknown noise variance from a zero-residual reference fit',
      { objectiveValue: baselineObjectiveValue },
    );
  }
  const likelihoodRatio = rawPoints.map((point) =>
    point.status === 'success' && point.objectiveValue !== null
      ? likelihoodRatioValue(fit.weightMode, observations.length, point.objectiveValue, baselineObjectiveValue)
      : null,
  );
  const completedPoints = rawPoints.map((point, index) => ({
    ...point,
    likelihoodRatio: likelihoodRatio[index],
  }));
  const intervals = extractIntervals(
    evaluatedGrid,
    completedPoints,
    cutoff,
    bounds[0],
    bounds[1],
    parameterSpec.logScale === true,
  );
  const warnings: string[] = [];
  const failedCount = completedPoints.filter((point) => point.status === 'failed').length;
  if (failedCount > 0) {
    warnings.push(`${failedCount} 个网格点未能收敛或积分失败；这些点未参与置信区间插值。`);
  }
  if (fit.quality.status === 'suspect') {
    warnings.push(
      `原始拟合质量为 suspect：剖面结果继承其科学疑虑（${fit.quality.reasons.join('；') || '见原拟合警告'}）。`,
    );
  }
  if (baselineObjectiveValue < fit.objectiveValue * (1 - 1e-8)) {
    warnings.push('剖面扫描发现低于原始拟合的目标函数值；已使用扫描得到的较低值计算 LR，请重新检查原始拟合的全局最优性。');
  }
  if (intervals.status === 'bound-limited') {
    warnings.push('置信区间至少一侧触及参数边界，区间可能受到人为拟合边界截断。');
  } else if (intervals.status === 'unbracketed') {
    warnings.push('当前网格没有在两侧完整包围似然比阈值；未报告未经括定的置信区间，请扩大扫描范围或加密网格。');
  } else if (intervals.status === 'disconnected') {
    warnings.push('似然剖面产生多个不连通区间；请检查多峰性，不能用单一 Wald 区间概括。');
  } else if (intervals.status === 'incomplete' || intervals.status === 'unavailable') {
    warnings.push('未能从当前剖面网格提取完整置信区间；请检查失败点并调整扫描网格。');
  }

  onProgress?.(completed, completed);
  const assumptions = fit.weightMode === 'ols'
    ? 'OLS：假设观测误差独立、同方差且近似高斯；对公共未知方差进行剖面化，LR = n·ln(SSE_profile/SSE_min)。'
    : 'WLS：假设观测误差独立、近似高斯且每个观测的方差由原拟合声明的权重确定；LR = Q_profile − Q_min，其中 Q = Σwᵢrᵢ²。';
  return ok({
    parameter,
    unit: parameterSpec.unit,
    estimate,
    method: fit.weightMode,
    confidence,
    likelihoodRatioCutoff: cutoff,
    nObservations: observations.length,
    nuisanceParameterCount,
    grid: evaluatedGrid,
    points: completedPoints,
    profileSse: completedPoints.map((point) => point.objectiveValue),
    likelihoodRatio,
    interval: intervals.intervals.length === 1 ? intervals.intervals[0] : null,
    intervals: intervals.intervals,
    intervalStatus: intervals.status,
    boundaryLimited: intervals.boundaryLimited,
    baselineObjectiveValue,
    assumptions,
    warnings,
    elapsedMs: Math.max(0, Date.now() - startedAt),
  });
}
