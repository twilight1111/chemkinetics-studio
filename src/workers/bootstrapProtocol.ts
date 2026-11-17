import type { BootstrapInput, BootstrapResult } from '@/engine';
import type { EngineError } from '@/engine';

/**
 * Typed message protocol between the main thread and the bootstrap worker.
 * Every message carries the taskId it belongs to; the client and the store
 * both reject messages whose taskId is not the active one, so a terminated
 * worker's queued results can never overwrite a newer task's results.
 */
export interface BootstrapRunRequest {
  type: 'run';
  taskId: number;
  input: BootstrapInput;
}

export interface BootstrapProgressMessage {
  type: 'progress';
  taskId: number;
  completed: number;
  total: number;
}

export interface BootstrapDoneMessage {
  type: 'done';
  taskId: number;
  result: BootstrapResult;
}

export interface BootstrapErrorMessage {
  type: 'error';
  taskId: number;
  error: EngineError;
}

export type BootstrapWorkerResponse =
  | BootstrapProgressMessage
  | BootstrapDoneMessage
  | BootstrapErrorMessage;

export function isBootstrapRunRequest(msg: unknown): msg is BootstrapRunRequest {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m.type !== 'run' || typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) {
    return false;
  }
  const input = m.input;
  if (typeof input !== 'object' || input === null) return false;
  const i = input as Record<string, unknown>;
  return (
    typeof i.dataset === 'object' &&
    i.dataset !== null &&
    typeof i.fit === 'object' &&
    i.fit !== null &&
    typeof i.config === 'object' &&
    i.config !== null
  );
}

export function isBootstrapWorkerResponse(msg: unknown): msg is BootstrapWorkerResponse {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (typeof m.taskId !== 'number' || !Number.isInteger(m.taskId)) return false;
  switch (m.type) {
    case 'progress':
      return typeof m.completed === 'number' && typeof m.total === 'number';
    case 'done':
      return typeof m.result === 'object' && m.result !== null;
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