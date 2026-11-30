import { getModel } from '../models/registry';
import { err, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';
import { fitFirstOrderDecay } from './firstOrderFit';
import { fitMultiParameterLM } from './levenbergMarquardt';

export function fitModel(
  dataset: ExperimentDataset,
  config: FitConfig,
): EngineResult<FitResult> {
  const modelRes = getModel(config.modelId);
  if (!modelRes.ok) return modelRes;
  const method = config.optimizer?.method;
  if (method === 'trr') {
    return err(
      'NOT_IMPLEMENTED',
      'Trust-region-reflective optimization is a reserved interface (phase 2 follow-up); use method "lm"',
    );
  }
  // A -> B keeps the bounded scalar Brent default (globally bracketed, no
  // local-minimum risk); explicit method 'lm' routes it through the general
  // optimizer instead. Multi-parameter models always use LM.
  if (config.modelId === 'first-order-decay' && method !== 'lm') {
    return fitFirstOrderDecay(dataset, config);
  }
  return fitMultiParameterLM(dataset, config);
}

export { minimizeBrent, type BrentOptions, type BrentResult } from './brent';
export { computeMetrics } from './metrics';
export { computeDiagnostics } from './diagnostics';
export { assessFitQuality, type FitQualityInput } from './fitQuality';
export { fitFirstOrderDecay } from './firstOrderFit';
export { fitMultiParameterLM } from './levenbergMarquardt';
export { modelJacobian, numericalJacobian, type JacobianFn } from './jacobian';
export {
  computeFitUncertainty,
  uncertaintyWarnings,
  tQuantile975,
  type UncertaintyInput,
  type UncertaintyObservation,
} from './uncertainty';
export {
  resolveWeights,
  buildObservationWeights,
  DEFAULT_RELATIVE_FLOOR,
  type ResolvedWeights,
  type ObservationWeight,
} from './weights';