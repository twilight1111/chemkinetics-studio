import { getModel } from '../models/registry';
import { modelJacobian } from '../fitting/jacobian';
import { validateInitialState } from '../data/validate';
import { choleskyLogDet, symmetricEigenvaluesNormalized } from './fisherDiagnostics';
import type { KineticModel } from '../types/model';
import type { FisherInformationConfig, FisherInformationResult } from '../types/uncertainty';
import { err, ok, type EngineResult } from '../types/errors';

/** Relative eigenvalue cutoff for the numerical rank of the normalized F. */
const RANK_TOL = 1e-12;
/** Condition number above which the design is flagged as ill-conditioned. */
const CONDITION_LIMIT = 1e8;

const ASSUMPTIONS_BASE =
  'Fisher 信息矩阵 F=Σ_i Σ_s (1/σ_s²)·g_is·g_isᵀ 在名义参数 θ̂ 处局部线性化：' +
  '初始状态视为精确已知（不含初始条件不确定性）；测量误差独立、高斯，各物种 σ 由用户声明（mol/L），' +
  '不使用残差方差代替测量误差；logScale 参数在工作空间 η=ln θ 中计算灵敏度（∂y/∂η=θ·∂y/∂θ）；' +
  '仅计入指定观测物种与自由参数，固定参数不参与；模型为自治 ODE，灵敏度按经过时间 t−t0 计算。' +
  '本结果不包含参数估计本身的不确定性，是局部设计诊断，不构成全局可辨识性保证。';

const ASSUMPTIONS_UNIT_WEIGHTS =
  '未提供各物种测量 σ：使用单位权重（等权）。仅当用户明确接受等权假设时才有物理意义，' +
  '否则不同量纲/量级的物种会被不当加权。';

interface ResolvedDesign {
  model: KineticModel;
  /** Full parameter vector in model.parameters order. */
  fullParams: number[];
  y0: number[];
  /** Indices into model.parameters, in result matrix order. */
  freeIdx: number[];
  parameterIds: string[];
  /** Row indices into model.species. */
  speciesRows: number[];
  /** Weight 1/σ_s² per observed species, aligned with speciesRows. */
  weights: number[];
  times: number[];
  unitWeights: boolean;
}

function resolveDesign(config: FisherInformationConfig): EngineResult<ResolvedDesign> {
  const modelRes = getModel(config.modelId);
  if (!modelRes.ok) return modelRes;
  const model = modelRes.value;

  const icRes = validateInitialState(model, config.initialState);
  if (!icRes.ok) return icRes;

  const fullParams: number[] = [];
  for (const spec of model.parameters) {
    const v = config.params[spec.id];
    if (v === undefined) {
      return err('PARAM_COUNT_MISMATCH', `Missing value for model parameter ${spec.id}`, {
        parameter: spec.id,
      });
    }
    const positive = spec.logScale === true;
    if (
      !Number.isFinite(v) ||
      v < spec.lower ||
      v > spec.upper ||
      (positive && v <= 0)
    ) {
      return err(
        'PARAM_OUT_OF_BOUNDS',
        `Value for ${spec.id} must be finite and within [${spec.lower}, ${spec.upper}]${positive ? ' and > 0 (logScale)' : ''}`,
        { parameter: spec.id, value: v },
      );
    }
    fullParams.push(v);
  }
  for (const id of Object.keys(config.params)) {
    if (!model.parameters.some((p) => p.id === id)) {
      return err('FIT_CONFIG_INVALID', `Unknown parameter id ${id} for model ${model.id}`, {
        parameter: id,
      });
    }
  }

  let parameterIds: string[];
  if (config.parameterIds === undefined) {
    parameterIds = model.parameters.filter((p) => p.fixed !== true).map((p) => p.id);
  } else {
    parameterIds = config.parameterIds;
    if (parameterIds.length === 0) {
      return err('FIT_CONFIG_INVALID', 'parameterIds must not be empty');
    }
    if (new Set(parameterIds).size !== parameterIds.length) {
      return err('FIT_CONFIG_INVALID', 'parameterIds must be unique', { parameterIds });
    }
    for (const id of parameterIds) {
      const spec = model.parameters.find((p) => p.id === id);
      if (!spec) {
        return err('FIT_CONFIG_INVALID', `Unknown parameter id ${id} for model ${model.id}`, {
          parameter: id,
        });
      }
      if (spec.fixed === true) {
        return err('FIT_CONFIG_INVALID', `Parameter ${id} is fixed and cannot be a design parameter`, {
          parameter: id,
        });
      }
    }
  }
  const freeIdx = parameterIds.map((id) => model.parameters.findIndex((p) => p.id === id));
  if (freeIdx.length === 0) {
    return err('FIT_CONFIG_INVALID', 'Model has no free parameters to design for');
  }

  const observed = config.observedSpecies ?? model.species;
  if (observed.length === 0) {
    return err('FIT_CONFIG_INVALID', 'observedSpecies must not be empty');
  }
  if (new Set(observed).size !== observed.length) {
    return err('FIT_CONFIG_INVALID', 'observedSpecies must be unique', { observedSpecies: observed });
  }
  const speciesRows: number[] = [];
  for (const sp of observed) {
    const row = model.species.indexOf(sp);
    if (row < 0) {
      return err('FIT_CONFIG_INVALID', `Species ${sp} does not belong to model ${model.id}`, {
        species: sp,
      });
    }
    speciesRows.push(row);
  }

  const { times } = config;
  if (times.length === 0 || !times.every((t) => Number.isFinite(t))) {
    return err('FIT_CONFIG_INVALID', 'times must be a non-empty array of finite numbers');
  }
  for (let i = 0; i < times.length; i++) {
    if (times[i] < config.initialState.t0) {
      return err('DATA_TIME_BEFORE_T0', `Sampling time ${times[i]} precedes t0=${config.initialState.t0}`, {
        index: i,
      });
    }
    if (i > 0 && times[i] <= times[i - 1]) {
      return err('FIT_CONFIG_INVALID', 'times must be strictly increasing (no duplicates)', {
        index: i,
      });
    }
  }

  const unitWeights = config.sigma === undefined;
  const weights: number[] = [];
  if (config.sigma !== undefined) {
    for (const sp of Object.keys(config.sigma)) {
      if (!model.species.includes(sp)) {
        return err('FIT_CONFIG_INVALID', `sigma declared for unknown species ${sp}`, { species: sp });
      }
    }
  }
  for (const sp of observed) {
    const s = unitWeights ? 1 : config.sigma?.[sp];
    if (s === undefined || !Number.isFinite(s) || s <= 0) {
      return err(
        'FIT_WEIGHTS_INVALID',
        `Measurement sigma for species ${sp} must be finite and > 0`,
        { species: sp, sigma: s },
      );
    }
    // Reciprocal first, then square: 1/(s*s) would overflow s² for huge σ and
    // silently yield weight 0 even when 1/σ² is a representable subnormal.
    const invSigma = 1 / s;
    const w = invSigma * invSigma;
    // Extreme sigma: 1/s may overflow (tiny σ), and (1/s)² may overflow or
    // underflow to zero (huge σ). Neither may pass as a usable weight.
    if (!Number.isFinite(w) || w <= 0) {
      return err(
        'FIT_WEIGHTS_INVALID',
        `Measurement sigma for species ${sp} is too extreme: 1/σ² overflows or underflows to a non-finite or zero weight`,
        { species: sp, sigma: s, weight: w },
      );
    }
    weights.push(w);
  }

  const y0 = model.species.map((sp) => config.initialState.values[sp]);
  return ok({
    model,
    fullParams,
    y0,
    freeIdx,
    parameterIds,
    speciesRows,
    weights,
    times,
    unitWeights,
  });
}

/**
 * Fisher information matrix at a candidate design (P4-1). Reuses the shared
 * modelJacobian (analytical when declared, central differences otherwise);
 * sensitivities are evaluated at elapsed time t−t0 and transformed to the
 * working space (logScale: ∂y/∂η = θ·∂y/∂θ). Diagnostics (rank, condition
 * number, Cholesky log-det) run on the scale-normalized matrix with relative
 * thresholds; singular designs yield valid diagnostic results, never a
 * regularized fake finite log-det.
 */
export function fisherInformation(
  config: FisherInformationConfig,
): EngineResult<FisherInformationResult> {
  const resolved = resolveDesign(config);
  if (!resolved.ok) return resolved;
  const { model, fullParams, y0, freeIdx, parameterIds, speciesRows, weights, times, unitWeights } =
    resolved.value;
  const n = freeIdx.length;
  const t0 = config.initialState.t0;
  const jacFn = modelJacobian(model);

  const chain = freeIdx.map((j) => (model.parameters[j].logScale ? fullParams[j] : 1));
  const f = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (const t of times) {
    const jac = jacFn(t - t0, y0, fullParams);
    for (let s = 0; s < speciesRows.length; s++) {
      const row = jac[speciesRows[s]];
      const g = freeIdx.map((j, u) => row[j] * chain[u]);
      if (!g.every((v) => Number.isFinite(v))) {
        return err(
          'SOLVER_DIVERGED',
          'Non-finite parameter sensitivity (NaN/Infinity): perturbed ODE solve failed or analytical Jacobian overflowed',
          { time: t, species: model.species[speciesRows[s]] },
        );
      }
      const w = weights[s];
      for (let u = 0; u < n; u++) {
        for (let v = u; v < n; v++) {
          const term = w * g[u] * g[v];
          const next = f[u][v] + term;
          if (!Number.isFinite(term) || !Number.isFinite(next)) {
            return err(
              'SOLVER_DIVERGED',
              'Fisher information accumulation overflowed to a non-finite value',
              { time: t, species: model.species[speciesRows[s]], u: parameterIds[u], v: parameterIds[v] },
            );
          }
          f[u][v] = next;
          if (u !== v) f[v][u] = next;
        }
      }
    }
  }

  const warnings: string[] = [];
  if (unitWeights) {
    warnings.push('未声明各物种测量 σ，使用单位权重（等权）；请确认等权假设成立，否则设计比较可能失真。');
  }

  let alpha = 0;
  for (let u = 0; u < n; u++) {
    for (let v = 0; v < n; v++) alpha = Math.max(alpha, Math.abs(f[u][v]));
  }

  let rank = 0;
  let conditionNumber = Number.POSITIVE_INFINITY;
  let logDeterminant = Number.NEGATIVE_INFINITY;
  let choleskyFailed = false;

  if (alpha > 0) {
    const normalized = f.map((row) => row.map((x) => x / alpha));
    const eigenvalues = symmetricEigenvaluesNormalized(normalized);
    const lambdaMax = eigenvalues[n - 1];
    const lambdaMin = eigenvalues[0];
    rank = eigenvalues.filter((l) => l > RANK_TOL * lambdaMax).length;
    if (rank === n) {
      conditionNumber = lambdaMax / lambdaMin;
      const logDetNormalized = choleskyLogDet(normalized);
      if (logDetNormalized === null) {
        choleskyFailed = true;
        warnings.push(
          '特征值判定满秩但 Cholesky 分解失败（数值边界情形）：logDeterminant 记为 −Infinity，' +
            'D-最优评分不可用（logDeterminantValid=false）；局部可辨识性诊断（rank/conditionNumber/identifiable）仍然有效。',
        );
      } else {
        logDeterminant = logDetNormalized + n * Math.log(alpha);
      }
    }
  }

  const identifiable = rank === n && conditionNumber < CONDITION_LIMIT;
  if (rank < n) {
    warnings.push(
      `Fisher 信息矩阵秩亏（rank=${rank} < n=${n}）：该设计无法联合辨识所有自由参数；` +
        'logDeterminant=−Infinity，conditionNumber=Infinity（未做任何正则化掩饰），D-最优评分不可用。',
    );
    if (rank === 0) {
      warnings.push('所有采样时刻的灵敏度为零（例如全部时刻等于 t0）：设计不含任何参数信息。');
    }
  } else if (conditionNumber >= CONDITION_LIMIT) {
    warnings.push(
      `条件数 κ=${conditionNumber.toExponential(2)} ≥ 1e8：设计病态，参数灵敏度高度相关，D-最优比较可能不可靠。`,
    );
  }

  const assumptions = unitWeights ? `${ASSUMPTIONS_BASE}${ASSUMPTIONS_UNIT_WEIGHTS}` : ASSUMPTIONS_BASE;

  return ok({
    parameterIds,
    matrix: f,
    logDeterminant,
    conditionNumber,
    rank,
    nParameters: n,
    nMeasurements: times.length * speciesRows.length,
    identifiable,
    // A design optimizer must only use logDeterminant as a D-optimality score
    // when this flag is true; -Infinity is never a valid score.
    logDeterminantValid: !choleskyFailed && Number.isFinite(logDeterminant),
    assumptions,
    warnings,
  });
}