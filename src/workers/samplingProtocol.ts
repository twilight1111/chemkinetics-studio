import type { EngineError, SamplingDesignConfig, SamplingDesignResult } from '@/engine';

/**
 * Typed message protocol between the main thread and the sampling worker.
 * Every message carries its taskId; the client rejects messages whose taskId
 * is not the active one, so a terminated worker's queued results can never
 * overwrite a newer task. There is NO progress message: the P4-2 search has
 * no honest percentage denominator (its evaluation cap is a safety limit, not
 * a planned total), so only the real 'started' event and the terminal
 * done/error are reported (plan D1).
 */
export interface SamplingRunRequest {
  type: 'run';
  taskId: number;
  input: SamplingDesignConfig;
}

export interface SamplingStartedMessage {
  type: 'started';
  taskId: number;
}

export interface SamplingDoneMessage {
  type: 'done';
  taskId: number;
  result: SamplingDesignResult;
}

export interface SamplingErrorMessage {
  type: 'error';
  taskId: number;
  error: EngineError;
}

export type SamplingWorkerResponse =
  | SamplingStartedMessage
  | SamplingDoneMessage
  | SamplingErrorMessage;

export function isSamplingRunRequest(msg: unknown): msg is SamplingRunRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m.type !== 'run' || typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) {
    return false;
  }
  const input = m.input;
  if (typeof input !== 'object' || input === null) return false;
  const i = input as Record<string, unknown>;
  // Shape guard only; scientific validation stays in the engine (unchanged).
  return (
    typeof i.modelId === 'string' &&
    typeof i.initialState === 'object' &&
    i.initialState !== null &&
    typeof i.params === 'object' &&
    i.params !== null &&
    Array.isArray(i.observedSpecies) &&
    typeof i.sigma === 'object' &&
    i.sigma !== null &&
    Array.isArray(i.tRange) &&
    i.tRange.length === 2 &&
    i.tRange.every((t) => typeof t === 'number') &&
    typeof i.budget === 'number'
  );
}

function isNumberArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'number');
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/**
 * Structural shape check for SamplingDesignResult: field presence and types
 * only. Scientific validity (rank, identifiability, score consistency) is NOT
 * re-validated here — that belongs to the engine. Non-finite numbers are
 * legitimate (criterion/logDeterminant = -Infinity and conditionNumber =
 * Infinity when rank-deficient) and must pass; improvementOverBaseline may be
 * null. baseline intentionally has NO rank/nParameters fields to check.
 */
function isSamplingResultShape(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (!isNumberArray(r.times)) return false;
  if (typeof r.criterion !== 'number') return false;
  if (typeof r.assumptions !== 'string') return false;
  if (!isStringArray(r.warnings)) return false;
  if (r.improvementOverBaseline !== null && typeof r.improvementOverBaseline !== 'number') {
    return false;
  }

  const f = r.fisher;
  if (typeof f !== 'object' || f === null) return false;
  const fisher = f as Record<string, unknown>;
  if (
    !isStringArray(fisher.parameterIds) ||
    !Array.isArray(fisher.matrix) ||
    !fisher.matrix.every((row) => isNumberArray(row)) ||
    typeof fisher.logDeterminant !== 'number' ||
    typeof fisher.conditionNumber !== 'number' ||
    typeof fisher.rank !== 'number' ||
    typeof fisher.nParameters !== 'number' ||
    typeof fisher.nMeasurements !== 'number' ||
    typeof fisher.identifiable !== 'boolean' ||
    typeof fisher.logDeterminantValid !== 'boolean' ||
    typeof fisher.assumptions !== 'string' ||
    !isStringArray(fisher.warnings)
  ) {
    return false;
  }

  const b = r.baseline;
  if (typeof b !== 'object' || b === null) return false;
  const baseline = b as Record<string, unknown>;
  if (
    !isNumberArray(baseline.times) ||
    typeof baseline.logDeterminant !== 'number' ||
    typeof baseline.logDeterminantValid !== 'boolean'
  ) {
    return false;
  }

  const d = r.diagnostics;
  if (typeof d !== 'object' || d === null) return false;
  const diag = d as Record<string, unknown>;
  return (
    typeof diag.iterations === 'number' &&
    typeof diag.evaluations === 'number' &&
    typeof diag.termination === 'string' &&
    typeof diag.candidateCount === 'number' &&
    typeof diag.budget === 'number' &&
    typeof diag.minTimeSeparation === 'number' &&
    Array.isArray(diag.tRange) &&
    diag.tRange.length === 2 &&
    diag.tRange.every((t) => typeof t === 'number') &&
    isStringArray(diag.parameterIds) &&
    isStringArray(diag.observedSpecies) &&
    typeof diag.startsTried === 'number'
  );
}

export function isSamplingWorkerResponse(msg: unknown): msg is SamplingWorkerResponse {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) return false;
  switch (m.type) {
    case 'started':
      return true;
    case 'done':
      return isSamplingResultShape(m.result);
    case 'error': {
      const e = m.error;
      if (typeof e !== 'object' || e === null) return false;
      const err = e as Record<string, unknown>;
      return typeof err.code === 'string' && typeof err.message === 'string';
    }
    default:
      return false;
  }
}