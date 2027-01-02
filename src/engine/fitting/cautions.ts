import type { ExperimentDataset, InitialState } from '../types/data';
import type { KineticModel } from '../types/model';
import { modelJacobian } from './jacobian';

/** Confirmed IC vs observed concentration scale ratio that warrants a caution. */
export const IC_SCALE_MISMATCH_FACTOR = 1e3;

/**
 * Non-fatal scientific cautions shared by all fitters. A converged fit can
 * still be scientifically wrong: predictions honour the user-confirmed IC
 * (independent of the data by design), so an IC orders of magnitude off the
 * data scale, or a fit worse than the observation mean, must be surfaced
 * rather than hidden behind a green "converged" badge.
 */
export function buildFitCautions(
  model: KineticModel,
  dataset: ExperimentDataset,
  ic: InitialState,
  observations: readonly { species: string; observed: number }[],
  r2: number | null,
): string[] {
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
  if (r2 !== null && r2 < 0) {
    warnings.push(
      `R²=${r2.toFixed(4)} < 0：拟合预测比观测均值还差，通常意味着初始状态或模型与数据不匹配。`,
    );
  }
  return warnings;
}

/** Distance (log or linear working space) within which an estimate is on its bound. */
const AT_BOUND_TOL = 1e-6;
/**
 * Chi-square(1) 95% quantile. The score statistic g²/(h·s²) estimates how much
 * the objective, in units of the noise variance, would drop if the bound were
 * released; below this value the data are compatible with the bound (e.g. a
 * reverse rate that is really zero) and no caution is raised.
 */
const BOUND_SCORE_LIMIT = 3.841;
/** Residuals below this fraction of the data scale are solver roundoff, not a pull. */
const NUMERICAL_RESIDUAL_REL = 1e-8;

export interface BoundCautionInput {
  model: KineticModel;
  t0: number;
  y0: readonly number[];
  params: readonly number[];
  freeIdx: readonly number[];
  bounds: readonly (readonly [number, number])[];
  observations: readonly {
    t: number;
    col: number;
    weight: number;
    observed: number;
    residual: number;
  }[];
}

/**
 * Cautions for estimates held by a fitting bound while the data still pull
 * beyond it. Such a fit is not a least-squares optimum, so neither the estimate
 * nor its local SE/CI means what it normally does, even with a good R².
 */
export function boundCautions(input: BoundCautionInput): string[] {
  const { model, t0, y0, params, freeIdx, bounds, observations } = input;
  const jac = modelJacobian(model);
  const rows = observations.map((ob) => jac(ob.t - t0, y0, params)[ob.col]);
  const dof = observations.length - freeIdx.length;
  const sse = observations.reduce((s, ob) => s + ob.weight * ob.residual * ob.residual, 0);
  const scale = observations.reduce((m, ob) => Math.max(m, ob.weight * ob.observed ** 2), 0);
  if (dof <= 0 || !(sse > dof * NUMERICAL_RESIDUAL_REL ** 2 * scale)) return [];

  const warnings: string[] = [];
  for (const j of freeIdx) {
    const spec = model.parameters[j];
    const work = (v: number): number => (spec.logScale ? Math.log(v) : v);
    const [lo, hi] = bounds[j];
    const atLower = work(params[j]) - work(lo) <= AT_BOUND_TOL;
    const atUpper = work(hi) - work(params[j]) <= AT_BOUND_TOL;
    if (!atLower && !atUpper) continue;
    const chain = spec.logScale ? params[j] : 1;
    let g = 0;
    let h = 0;
    observations.forEach((ob, i) => {
      const s = rows[i][j] * chain;
      g += ob.weight * s * ob.residual;
      h += ob.weight * s * s;
    });
    // g > 0: a larger parameter lowers the objective.
    const outward = atUpper ? g > 0 : g < 0;
    if (!outward || !(h > 0) || (g * g * dof) / (h * sse) <= BOUND_SCORE_LIMIT) continue;
    warnings.push(
      `参数 ${spec.id} 停在拟合${atUpper ? '上界' : '下界'} ${atUpper ? hi : lo}，而数据仍指向界外：真实最优值很可能不在当前范围内，这里的估计值、标准误和置信区间都不可信。请放宽边界后重新拟合。`,
    );
  }
  return warnings;
}
