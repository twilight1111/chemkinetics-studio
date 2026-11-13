import { err, type EngineResult } from '../types/errors';
import type { ExperimentDataset } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';

/** Phase 2 placeholder: multi-parameter LM with identifiability diagnostics. */
export function fitMultiParameterLM(
  _dataset: ExperimentDataset,
  _config: FitConfig,
): EngineResult<FitResult> {
  return err(
    'NOT_IMPLEMENTED',
    'Multi-parameter Levenberg-Marquardt fitting is planned for phase 2',
  );
}