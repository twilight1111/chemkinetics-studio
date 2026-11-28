export type EngineErrorCode =
  | 'DATA_EMPTY'
  | 'DATA_INVALID'
  | 'DATA_MISSING_TIME_COLUMN'
  | 'DATA_DUPLICATE_TIME'
  | 'DATA_NEGATIVE_TIME'
  | 'DATA_NO_SPECIES'
  | 'DATA_NEGATIVE_CONCENTRATION'
  | 'DATA_SPECIES_MISMATCH'
  | 'DATA_TIME_BEFORE_T0'
  | 'DATA_UNIT_CONFLICT'
  | 'INITIAL_STATE_INVALID'
  | 'MODEL_UNKNOWN'
  | 'PARAM_COUNT_MISMATCH'
  | 'PARAM_OUT_OF_BOUNDS'
  | 'SOLVER_INVALID_OPTIONS'
  | 'SOLVER_MAX_STEPS'
  | 'SOLVER_DIVERGED'
  | 'FIT_BOUNDS_INVALID'
  | 'FIT_NO_VALID_OBSERVATIONS'
  | 'FIT_NOT_CONVERGED'
  | 'FIT_SINGULAR_JACOBIAN'
  | 'FIT_NOT_IDENTIFIABLE'
  | 'FIT_CONFIG_INVALID'
  | 'FIT_WEIGHTS_INVALID'
  | 'BOOTSTRAP_INPUT_MISMATCH'
  | 'PROFILE_INPUT_MISMATCH'
  | 'WORKER_INTERNAL_ERROR'
  | 'NOT_IMPLEMENTED';

export interface EngineError {
  code: EngineErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type EngineResult<T> = { ok: true; value: T } | { ok: false; error: EngineError };

export function ok<T>(value: T): EngineResult<T> {
  return { ok: true, value };
}

export function err<T = never>(
  code: EngineErrorCode,
  message: string,
  details?: Record<string, unknown>,
): EngineResult<T> {
  return { ok: false, error: { code, message, details } };
}

/**
 * Normalize an unexpected thrown exception into the engine's single internal-
 * error result. Numeric non-convergence and illegal inputs never reach here:
 * they are returned as EngineResult failures with their own codes
 * (FIT_NOT_CONVERGED / SOLVER_DIVERGED / DATA_* / PARAM_* / INITIAL_STATE_INVALID),
 * so they are never misreported as a crash. Only a genuine unhandled throw — e.g.
 * the model's H_MAX_TERMS numerical-stability guard — is mapped here. The
 * synchronous fit path and the worker handlers share this helper so both report
 * identical semantics: an internal failure, never a fabricated result.
 */
export function toInternalError(e: unknown): EngineError {
  return {
    code: 'WORKER_INTERNAL_ERROR',
    message: e instanceof Error ? e.message : String(e),
  };
}