import { getModel } from '../models/registry';
import { err, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';
import { fitFirstOrderDecay } from './firstOrderFit';

export function fitModel(
  dataset: ExperimentDataset,
  config: FitConfig,
): EngineResult<FitResult> {
  const modelRes = getModel(config.modelId);
  if (!modelRes.ok) return modelRes;
  if (config.modelId === 'first-order-decay') {
    return fitFirstOrderDecay(dataset, config);
  }
  return err(
    'NOT_IMPLEMENTED',
    `Fitting for model "${config.modelId}" requires multi-parameter inversion (phase 2)`,
  );
}

export { minimizeBrent, type BrentOptions, type BrentResult } from './brent';
export { computeMetrics } from './metrics';
export { fitFirstOrderDecay } from './firstOrderFit';
export { fitMultiParameterLM } from './levenbergMarquardt';