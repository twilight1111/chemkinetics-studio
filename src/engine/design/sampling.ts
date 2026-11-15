import { err, type EngineResult } from '../types/errors';

export interface SamplingDesignConfig {
  modelId: string;
  /** seconds */
  tRange: [number, number];
  /** Number of sampling times to allocate. */
  budget: number;
  /** Reserved optimality criterion; only 'D-optimal' is planned (phase 4). */
  criterion?: 'D-optimal';
}

export interface SamplingDesignResult {
  times: number[];
  criterion: number;
}

/** Phase 4 placeholder: Fisher-information / D-optimal sampling design. */
export function optimizeSampling(
  _config: SamplingDesignConfig,
): EngineResult<SamplingDesignResult> {
  return err('NOT_IMPLEMENTED', 'D-optimal sampling design is planned for phase 4');
}