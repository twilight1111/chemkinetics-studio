import type { BootstrapInput, BootstrapResult, EngineResult } from '@/engine';
import {
  isBootstrapRunRequest,
  type BootstrapWorkerResponse,
} from './bootstrapProtocol';

/** Injectable engine runner so the handler is testable in a node environment. */
export type BootstrapRunFn = (
  input: BootstrapInput,
  onProgress: (completed: number, total: number) => void,
) => EngineResult<BootstrapResult>;

/**
 * Pure worker-side message handler. Runs the EXISTING engine (injected, never
 * reimplemented) for a validated 'run' request and forwards real per-replicate
 * progress. Any unexpected throw becomes a WORKER_INTERNAL_ERROR response —
 * never a fabricated result. Malformed messages are ignored.
 */
export function handleBootstrapRequest(
  msg: unknown,
  post: (response: BootstrapWorkerResponse) => void,
  run: BootstrapRunFn,
): void {
  if (!isBootstrapRunRequest(msg)) return;
  const { taskId, input } = msg;
  try {
    const result = run(input, (completed, total) => {
      post({ type: 'progress', taskId, completed, total });
    });
    if (result.ok) {
      post({ type: 'done', taskId, result: result.value });
    } else {
      post({ type: 'error', taskId, error: result.error });
    }
  } catch (e) {
    post({
      type: 'error',
      taskId,
      error: {
        code: 'WORKER_INTERNAL_ERROR',
        message: e instanceof Error ? e.message : String(e),
      },
    });
  }
}