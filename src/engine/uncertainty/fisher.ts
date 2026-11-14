import { err, type EngineResult } from '../types/errors';
import type { FisherInformationConfig, FisherInformationResult } from '../types/uncertainty';

/** Phase 4 placeholder: Fisher information for D-optimal design. */
export function fisherInformation(
  _config: FisherInformationConfig,
): EngineResult<FisherInformationResult> {
  return err('NOT_IMPLEMENTED', 'Fisher information analysis is planned for phase 4');
}