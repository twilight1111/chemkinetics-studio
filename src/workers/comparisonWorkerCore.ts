import type { ComparisonRequest, EngineResult, ModelComparisonResult } from '@/engine';
import { toInternalError } from '../engine/types/errors';
import { isComparisonRunRequest, type ComparisonWorkerResponse } from './comparisonProtocol';

/** Injectable engine runner so the handler is testable in a node environment. */
export type ComparisonRunFn = (request: ComparisonRequest) => EngineResult<ModelComparisonResult>;

/**
 * Pure worker-side handler. Runs the EXISTING compareModels engine (injected,
 * never reimplemented) for a validated 'run' request: one real 'started' event,
 * then exactly ONE terminal message. The settled flag guarantees a single
 * terminal message even if posting it throws (falls through to a single
 * WORKER_INTERNAL_ERROR). Malformed messages are ignored.
 */
export function handleComparisonRequest(
  msg: unknown,
  post: (response: ComparisonWorkerResponse) => void,
  run: ComparisonRunFn,
): void {
  if (!isComparisonRunRequest(msg)) return;
  const { taskId, request } = msg;
  let settled = false;
  const finish = (response: ComparisonWorkerResponse): void => {
    if (settled) return;
    post(response);
    settled = true;
  };
  try {
    post({ type: 'started', taskId });
    const result = run(request);
    if (result.ok) {
      finish({ type: 'done', taskId, result: result.value });
    } else {
      finish({ type: 'error', taskId, error: result.error });
    }
  } catch (e) {
    finish({ type: 'error', taskId, error: toInternalError(e) });
  }
}
