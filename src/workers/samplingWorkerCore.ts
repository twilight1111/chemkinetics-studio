import type { EngineResult, SamplingDesignConfig, SamplingDesignResult } from '@/engine';
import { isSamplingRunRequest, type SamplingWorkerResponse } from './samplingProtocol';

/** Injectable engine runner so the handler is testable in a node environment. */
export type SamplingRunFn = (input: SamplingDesignConfig) => EngineResult<SamplingDesignResult>;

/**
 * Pure worker-side message handler. Runs the EXISTING P4-2 engine (injected,
 * never reimplemented) for a validated 'run' request. Emits the real 'started'
 * event before the synchronous search, then exactly ONE terminal message
 * (done or error). The settled flag guarantees the task ends exactly once even
 * if posting the terminal message itself throws: a failed done post falls
 * through to a single WORKER_INTERNAL_ERROR instead of a duplicate or a
 * fabricated result. Malformed messages are ignored.
 */
export function handleSamplingRequest(
  msg: unknown,
  post: (response: SamplingWorkerResponse) => void,
  run: SamplingRunFn,
): void {
  if (!isSamplingRunRequest(msg)) return;
  const { taskId, input } = msg;
  let settled = false;
  const finish = (response: SamplingWorkerResponse): void => {
    if (settled) return;
    post(response);
    settled = true;
  };
  try {
    post({ type: 'started', taskId });
    const result = run(input);
    if (result.ok) {
      finish({ type: 'done', taskId, result: result.value });
    } else {
      finish({ type: 'error', taskId, error: result.error });
    }
  } catch (e) {
    finish({
      type: 'error',
      taskId,
      error: {
        code: 'WORKER_INTERNAL_ERROR',
        message: e instanceof Error ? e.message : String(e),
      },
    });
  }
}