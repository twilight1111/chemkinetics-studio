import type { ComparisonRequest, EngineError, ModelComparisonResult } from '@/engine';

/**
 * Typed protocol for the multi-model comparison worker, mirroring the sampling
 * stack. Every message carries its taskId; the client rejects any message whose
 * taskId is not the active task, so a superseded worker can never overwrite a
 * newer result. Only a real 'started' event precedes the single terminal
 * done/error message — there is no fabricated progress percentage.
 */
export interface ComparisonRunRequest {
  type: 'run';
  taskId: number;
  request: ComparisonRequest;
}

export interface ComparisonStartedMessage {
  type: 'started';
  taskId: number;
}

export interface ComparisonDoneMessage {
  type: 'done';
  taskId: number;
  result: ModelComparisonResult;
}

export interface ComparisonErrorMessage {
  type: 'error';
  taskId: number;
  error: EngineError;
}

export type ComparisonWorkerResponse =
  | ComparisonStartedMessage
  | ComparisonDoneMessage
  | ComparisonErrorMessage;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function isCandidateShape(v: unknown): boolean {
  return isObject(v) && typeof v.modelId === 'string';
}

export function isComparisonRunRequest(msg: unknown): msg is ComparisonRunRequest {
  if (!isObject(msg)) return false;
  if (msg.type !== 'run' || typeof msg.taskId !== 'number' || !Number.isInteger(msg.taskId)) {
    return false;
  }
  const req = msg.request;
  if (!isObject(req)) return false;
  if (!isObject(req.dataset) || !isObject(req.initialState)) return false;
  if (typeof req.initialState.t0 !== 'number' || !isObject(req.initialState.values)) return false;
  if (!Array.isArray(req.candidates) || !req.candidates.every(isCandidateShape)) return false;
  // Shape guard only; scientific validation stays in the engine.
  return true;
}

function isNullableNumber(v: unknown): v is number | null {
  return v === null || typeof v === 'number';
}

function isCriteriaShape(v: unknown): boolean {
  if (v === null) return true;
  if (!isObject(v)) return false;
  return (
    typeof v.n === 'number' &&
    typeof v.p === 'number' &&
    typeof v.k === 'number' &&
    typeof v.sse === 'number' &&
    typeof v.rmse === 'number' &&
    isNullableNumber(v.aic) &&
    isNullableNumber(v.aicc) &&
    isNullableNumber(v.bic)
  );
}

function isDeltasShape(v: unknown): boolean {
  if (v === null) return true;
  return isObject(v) && isNullableNumber(v.aic) && isNullableNumber(v.aicc) && isNullableNumber(v.bic);
}

function isExclusionShape(v: unknown): boolean {
  return isObject(v) && typeof v.code === 'string' && typeof v.message === 'string';
}

function isEntryShape(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (typeof v.modelId !== 'string' || typeof v.modelName !== 'string') return false;
  if (v.rank !== 'trusted' && v.rank !== 'warned' && v.rank !== 'excluded') return false;
  if (!(v.rankIndex === null || typeof v.rankIndex === 'number')) return false;
  if (!Array.isArray(v.exclusions) || !v.exclusions.every(isExclusionShape)) return false;
  if (!isStringArray(v.warnings)) return false;
  if (!isCriteriaShape(v.criteria)) return false;
  if (!isDeltasShape(v.deltas)) return false;
  if (!isNullableNumber(v.weight)) return false;
  return v.fit === null || isObject(v.fit);
}

function isComparisonResultShape(v: unknown): boolean {
  if (!isObject(v)) return false;
  return (
    typeof v.assumption === 'string' &&
    typeof v.n === 'number' &&
    isStringArray(v.species) &&
    typeof v.observationFingerprint === 'string' &&
    typeof v.initialStateFingerprint === 'string' &&
    Array.isArray(v.entries) &&
    v.entries.every(isEntryShape) &&
    (v.metric === null || v.metric === 'aicc' || v.metric === 'aic') &&
    (v.metricFallbackReason === null || typeof v.metricFallbackReason === 'string') &&
    (v.weightLabel === null || typeof v.weightLabel === 'string') &&
    isNullableNumber(v.weightSum) &&
    isStringArray(v.notes)
  );
}

export function isComparisonWorkerResponse(msg: unknown): msg is ComparisonWorkerResponse {
  if (!isObject(msg)) return false;
  if (typeof msg.taskId !== 'number' || !Number.isInteger(msg.taskId)) return false;
  switch (msg.type) {
    case 'started':
      return true;
    case 'done':
      return isComparisonResultShape(msg.result);
    case 'error': {
      const e = msg.error;
      return isObject(e) && typeof e.code === 'string' && typeof e.message === 'string';
    }
    default:
      return false;
  }
}
