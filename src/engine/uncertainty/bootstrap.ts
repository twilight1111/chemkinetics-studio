import { err, type EngineResult } from '../types/errors';
import type { BootstrapConfig, UncertaintyResult } from '../types/uncertainty';

/** Phase 3 placeholder: seeded residual/parametric bootstrap. */
export function bootstrapUncertainty(_config: BootstrapConfig): EngineResult<UncertaintyResult> {
  return err('NOT_IMPLEMENTED', 'Bootstrap uncertainty analysis is planned for phase 3');
}