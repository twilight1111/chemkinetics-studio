import type { ExperimentDataset, InitialState } from '../types/data';
import type { KineticModel } from '../types/model';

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