import type { EngineError, ProfileLikelihoodConfig, ProfileLikelihoodResult } from '@/engine';

export interface ProfileRunRequest {
  type: 'run';
  taskId: number;
  input: ProfileLikelihoodConfig;
}
export interface ProfileProgressMessage {
  type: 'progress';
  taskId: number;
  completed: number;
  total: number;
}
export interface ProfileDoneMessage {
  type: 'done';
  taskId: number;
  result: ProfileLikelihoodResult;
}
export interface ProfileErrorMessage {
  type: 'error';
  taskId: number;
  error: EngineError;
}
export type ProfileWorkerResponse =
  | ProfileProgressMessage
  | ProfileDoneMessage
  | ProfileErrorMessage;

export function isProfileRunRequest(msg: unknown): msg is ProfileRunRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m.type !== 'run' || typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) return false;
  if (typeof m.input !== 'object' || m.input === null) return false;
  const input = m.input as Record<string, unknown>;
  return (
    typeof input.dataset === 'object' &&
    input.dataset !== null &&
    typeof input.fit === 'object' &&
    input.fit !== null &&
    typeof input.parameter === 'string' &&
    Array.isArray(input.grid)
  );
}

export function isProfileWorkerResponse(msg: unknown): msg is ProfileWorkerResponse {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) return false;
  switch (m.type) {
    case 'progress':
      return typeof m.completed === 'number' && typeof m.total === 'number';
    case 'done':
      return typeof m.result === 'object' && m.result !== null;
    case 'error': {
      const error = m.error;
      if (typeof error !== 'object' || error === null) return false;
      const e = error as Record<string, unknown>;
      return typeof e.code === 'string' && typeof e.message === 'string';
    }
    default:
      return false;
  }
}
