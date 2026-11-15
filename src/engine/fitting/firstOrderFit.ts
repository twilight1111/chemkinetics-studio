import { firstOrderDecay } from '../models/firstOrderDecay';
import { solveOde } from '../solver';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { err, ok, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitQuality, FitQualityStatus, FitResult, ResidualPoint } from '../types/fitting';
import { minimizeBrent } from './brent';
import { computeMetrics } from './metrics';

const COARSE_POINTS = 64;
/** 64 coarse scans + 1 Brent seed evaluation + 1 final evaluation + >= 1 iteration. */
const MIN_EVALUATIONS = COARSE_POINTS + 3;
const DEFAULT_MAX_EVALUATIONS = 266;
/** Confirmed IC vs observed concentration scale ratio that warrants a caution. */
const IC_SCALE_MISMATCH_FACTOR = 1e3;

/**
 * Single free parameter k of A -> B, bounded, equal-weight least squares on all
 * non-missing observations of model species. Predictions come from DOPRI5 with
 * the user-confirmed initial state; missing values are excluded and counted.
 * Numerical convergence is not identifiability: data that cannot inform k
 * (A0 = 0, observations only at t0, flat objective) are explicitly rejected.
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
  // Concentration scale for the flatness backstop below: SSE lives on the scale
  // of squared concentrations, so an absolute threshold would misjudge dilute
  // (but perfectly identifiable) experiments as unidentifiable.
  const obsScale = observations.reduce((m, ob) => Math.max(m, ob.observed * ob.observed), 0);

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
    for (const ob of observations) {
      const pred = y[ob.row][ob.col];
      sse += (ob.observed - pred) ** 2;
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

  // A converged fit can still be scientifically wrong: the predictions honour
  // the user-confirmed IC (by design independent of the data), so an IC that is
  // orders of magnitude off the data, or a fit worse than the mean, is surfaced
  // as a caution rather than hidden behind a green "converged" badge.
  const warnings: string[] = [];
  for (const sp of model.species) {
    if (!dataset.species.includes(sp)) continue;
    const icVal = ic.values[sp];
    let obsMax = 0;
    for (const ob of observations) {
      if (ob.species === sp) obsMax = Math.max(obsMax, ob.observed);
    }
    if (icVal > 0 && obsMax > 0) {
      const ratio = Math.max(icVal / obsMax, obsMax / icVal);
      if (ratio >= IC_SCALE_MISMATCH_FACTOR) {
        warnings.push(
          `初始状态 ${sp}₀=${icVal} mol/L 与观测尺度（最大 ${obsMax} mol/L）相差约 ${ratio.toExponential(1)} 倍。预测在 t₀ 等于已确认初始状态而非数据首行，请核对初始状态是否与本数据一致。`,
        );
      }
    }
  }
  if (metrics.r2 !== null && metrics.r2 < 0) {
    warnings.push(
      `R²=${metrics.r2.toFixed(4)} < 0：拟合预测比观测均值还差，通常意味着初始状态或模型与数据不匹配。`,
    );
  }

  // Scientific quality is assessed independently of optimizer convergence.
  // Every criterion is RELATIVE (R², finite metrics, IC-vs-data scale cautions):
  // there is no absolute concentration cap, so legitimate dilute or
  // high-concentration experiments are never penalised for their scale alone.
  const qualityReasons: string[] = [];
  let qualityStatus: FitQualityStatus = 'ok';
  if (!Number.isFinite(metrics.sse) || !Number.isFinite(metrics.rmse)) {
    qualityStatus = 'invalid';
    qualityReasons.push('误差指标非有限（SSE/RMSE 为 NaN 或 Infinity），结果不可信。');
  }
  if (metrics.r2 !== null && metrics.r2 < 0) {
    qualityStatus = 'invalid';
    qualityReasons.push(
      `R²=${metrics.r2.toExponential(3)} < 0：预测比观测均值还差，未通过科学有效性检查（即使优化器收敛）。`,
    );
  }
  // Serious cautions that do not outright invalidate (e.g. a confirmed IC far
  // off the data scale). A large IC/data ratio can be legitimate for late-time
  // data, so it is a caution rather than an automatic failure.
  if (qualityStatus !== 'invalid' && warnings.length > 0) {
    qualityStatus = 'suspect';
    qualityReasons.push(...warnings);
  }
  const quality: FitQuality = {
    status: qualityStatus,
    trustworthy: brent.converged && qualityStatus === 'ok',
    reasons: qualityReasons,
  };

  return ok({
    modelId: model.id,
    params: { [spec.id]: kBest },
    paramUnits: { [spec.id]: spec.unit },
    initialState: ic,
    boundsUsed: { [spec.id]: [lo, hi] },
    residuals,
    fittedCurve: { t: curveRes.value.t, y: curveRes.value.y },
    metrics,
    observations: { used: observations.length, excludedMissing },
    evaluations,
    converged: brent.converged,
    quality,
    warnings,
  });
}