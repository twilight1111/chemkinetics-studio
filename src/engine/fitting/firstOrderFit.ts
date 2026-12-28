import { firstOrderDecay } from '../models/firstOrderDecay';
import { solveOde } from '../solver';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult, ResidualPoint } from '../types/fitting';
import { minimizeBrent } from './brent';
import { computeMetrics } from './metrics';
import { buildObservationWeights, resolveWeights } from './weights';
import { boundCautions, buildFitCautions } from './cautions';
import { computeDiagnostics } from './diagnostics';
import { computeFitUncertainty, uncertaintyWarnings } from './uncertainty';
import { assessFitQuality } from './fitQuality';

const COARSE_POINTS = 64;
/** 64 coarse scans + 1 Brent seed evaluation + 1 final evaluation + >= 1 iteration. */
const MIN_EVALUATIONS = COARSE_POINTS + 3;
const DEFAULT_MAX_EVALUATIONS = 266;

/**
 * Single free parameter k of A -> B, bounded least squares on all non-missing
 * observations of model species. Default OLS (unit weights); optional WLS with
 * user-declared per-species measurement error (sigma never estimated from
 * residuals). Predictions come from DOPRI5 with the user-confirmed initial
 * state; missing values are excluded and counted. Numerical convergence is not
 * identifiability: data that cannot inform k (A0 = 0, observations only at t0,
 * flat objective) are explicitly rejected.
 */
export function fitFirstOrderDecay(
  dataset: ExperimentDataset,
  config: FitConfig,
): EngineResult<FitResult> {
  const model = firstOrderDecay;
  const ic = config.initialState;
  const icRes = validateInitialState(model, ic);
  if (!icRes.ok) return icRes;
  const obsRes = checkObservationsForModel(dataset, model, ic);
  if (!obsRes.ok) return obsRes;

  const spec = model.parameters[0];
  const [lo, hi] = config.bounds?.[spec.id] ?? [spec.lower, spec.upper];
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || lo >= hi) {
    return err('FIT_BOUNDS_INVALID', `Bounds for ${spec.id} must satisfy 0 < lower < upper`, {
      lower: lo,
      upper: hi,
    });
  }

  const weightsRes = resolveWeights(config.weights, model.species);
  if (!weightsRes.ok) return weightsRes;
  const resolvedWeights = weightsRes.value;

  const times = dataset.points.map((pt) => pt.t);
  // Each observation carries the verified column index into model.species (the
  // same order as y0 and the solver output). Species are matched by name, never
  // by an unverified array position or a positional fallback.
  const observations: { t: number; species: string; observed: number; row: number; col: number }[] = [];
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

  const obsWeightsRes = buildObservationWeights(resolvedWeights, observations);
  if (!obsWeightsRes.ok) return obsWeightsRes;
  const obsWeights = obsWeightsRes.value;

  if (ic.values.A === 0) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      'A0 = 0: predictions are A(t) = 0 and B(t) = B0 for every k, so the data cannot inform k',
      { A0: ic.values.A },
    );
  }
  const uniqueObsTimes = new Set(observations.map((ob) => ob.t));
  if (uniqueObsTimes.size === 1 && observations[0].t === ic.t0) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      'All valid observations are at t0, where predictions equal the initial state for every k',
      { t0: ic.t0, observations: observations.length },
    );
  }
  // Concentration scale for the flatness backstop below: the objective lives on
  // the scale of weighted squared concentrations, so an absolute threshold would
  // misjudge dilute (but perfectly identifiable) experiments as unidentifiable.
  // Under OLS (weight = 1) this reduces to max observed^2.
  const obsScale = observations.reduce(
    (m, ob, i) => Math.max(m, obsWeights[i].weight * ob.observed * ob.observed),
    0,
  );

  const maxEvaluations = config.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < MIN_EVALUATIONS) {
    return err(
      'FIT_CONFIG_INVALID',
      `maxEvaluations must be an integer >= ${MIN_EVALUATIONS} (64 coarse + Brent seed + final + >= 1 iteration)`,
      { maxEvaluations, minimum: MIN_EVALUATIONS },
    );
  }
  const tolerance = config.tolerance ?? 1e-12;
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    return err('FIT_CONFIG_INVALID', 'tolerance must be finite and > 0', { tolerance });
  }

  const rtol = config.solver?.rtol ?? 1e-10;
  const atol = config.solver?.atol ?? 1e-12;
  const maxSteps = config.solver?.maxSteps ?? 100000;
  const y0 = model.species.map((sp) => ic.values[sp]);

  let evaluations = 0;
  const predict = (k: number): number[][] | null => {
    const res = solveOde(
      { rhs: model.rhs, t0: ic.t0, y0, params: [k] },
      { method: 'dopri5', tEval: times, rtol, atol, maxSteps },
    );
    evaluations++;
    return res.ok ? res.value.y : null;
  };
  const sseAt = (k: number): number => {
    const y = predict(k);
    if (!y) return Number.POSITIVE_INFINITY;
    let sse = 0;
    for (let i = 0; i < observations.length; i++) {
      const ob = observations[i];
      const pred = y[ob.row][ob.col];
      sse += obsWeights[i].weight * (ob.observed - pred) ** 2;
    }
    return sse;
  };

  const logLo = Math.log(lo);
  const logSpan = Math.log(hi) - logLo;
  const coarse: number[] = [];
  let bestI = 0;
  let bestSse = Number.POSITIVE_INFINITY;
  let worstSse = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < COARSE_POINTS; i++) {
    const k = Math.exp(logLo + (logSpan * i) / (COARSE_POINTS - 1));
    coarse.push(k);
    const s = sseAt(k);
    if (s < bestSse) {
      bestSse = s;
      bestI = i;
    }
    if (s > worstSse) worstSse = s;
  }
  if (!Number.isFinite(bestSse)) {
    return err('FIT_NOT_CONVERGED', 'All trial solves failed; cannot evaluate the objective', {
      evaluations,
    });
  }
  // Structural unidentifiability is rejected above (A0 = 0, t0-only data).
  // This backstop only catches numerically zero sensitivity: variation below
  // 1e-12 of the observation scale cannot be resolved in double precision.
  // Weak-but-nonzero sensitivity (statistical precision) is NOT rejected here.
  if (worstSse - bestSse <= 1e-12 * obsScale) {
    return err(
      'FIT_NOT_IDENTIFIABLE',
      'Objective is flat across the whole bound range relative to the observation scale: the data carry no information about k',
      { sseMin: bestSse, sseMax: worstSse, observationScale: obsScale, evaluations },
    );
  }

  const bracketLo = coarse[Math.max(0, bestI - 1)];
  const bracketHi = coarse[Math.min(COARSE_POINTS - 1, bestI + 1)];
  const brent = minimizeBrent(sseAt, bracketLo, bracketHi, {
    tolerance,
    maxIterations: maxEvaluations - COARSE_POINTS - 2,
  });
  const kBest = brent.x;

  const yObs = predict(kBest);
  if (!yObs) {
    return err('FIT_NOT_CONVERGED', 'Final solve at the fitted parameter failed', { k: kBest });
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

  // Weighted objective at the optimum, from the same solve that produced the
  // residuals (no extra evaluation). Metrics below stay unweighted (mol/L).
  let objectiveValue = 0;
  for (let i = 0; i < observations.length; i++) {
    const ob = observations[i];
    objectiveValue += obsWeights[i].weight * (ob.observed - yObs[ob.row][ob.col]) ** 2;
  }

  const tEnd = times[times.length - 1];
  const nCurve = 201;
  const tCurve = Array.from(
    { length: nCurve },
    (_, i) => ic.t0 + ((tEnd - ic.t0) * i) / (nCurve - 1),
  );
  const curveRes = solveOde(
    { rhs: model.rhs, t0: ic.t0, y0, params: [kBest] },
    { method: 'dopri5', tEval: tCurve, rtol, atol, maxSteps },
  );
  if (!curveRes.ok) return curveRes;

  const metrics = computeMetrics(
    residuals.map((r) => r.residual),
    residuals.map((r) => r.observed),
    1,
  );

  // A converged fit can still be scientifically wrong (see cautions.ts).
  const warnings = buildFitCautions(model, dataset, ic, observations, metrics.r2);
  const uncertainty = computeFitUncertainty({
    model,
    t0: ic.t0,
    y0,
    params: [kBest],
    freeIdx: [0],
    observations: observations.map((ob, i) => ({
      t: ob.t,
      col: ob.col,
      weight: obsWeights[i].weight,
    })),
    weightedSse: objectiveValue,
  });
  warnings.push(...uncertaintyWarnings(uncertainty, { [spec.id]: kBest }));
  warnings.push(
    ...boundCautions({
      model,
      t0: ic.t0,
      y0,
      params: [kBest],
      freeIdx: [0],
      bounds: [[lo, hi]],
      observations: observations.map((ob, i) => ({
        t: ob.t,
        col: ob.col,
        weight: obsWeights[i].weight,
        observed: ob.observed,
        residual: residuals[i].residual,
      })),
    }),
  );

  // Scientific quality is assessed independently of optimizer convergence,
  // sharing the relative criteria with the LM path (see fitQuality.ts).
  const quality = assessFitQuality({ metrics, converged: brent.converged, warnings });

  return ok({
    modelId: model.id,
    params: { [spec.id]: kBest },
    paramUnits: { [spec.id]: spec.unit },
    initialState: ic,
    boundsUsed: { [spec.id]: [lo, hi] },
    residuals,
    fittedCurve: { t: curveRes.value.t, y: curveRes.value.y },
    solverUsed: { method: 'dopri5', rtol, atol, maxSteps },
    metrics,
    diagnostics: computeDiagnostics(residuals),
    uncertainty,
    observations: { used: observations.length, excludedMissing },
    evaluations,
    converged: brent.converged,
    quality,
    weightMode: resolvedWeights.mode,
    weightsUsed: obsWeights.map((w) => w.weight),
    objectiveValue,
    optimization: {
      method: 'brent',
      iterations: brent.iterations,
      starts: 1,
      termination: brent.converged ? 'converged' : 'max-iterations',
    },
    warnings,
  });
}