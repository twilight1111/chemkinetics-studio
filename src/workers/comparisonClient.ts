import type { ComparisonRequest, EngineError, ModelComparisonResult } from '@/engine';
import {
  isComparisonWorkerResponse,
  type ComparisonRunRequest,
  type ComparisonWorkerResponse,
} from './comparisonProtocol';

/** Minimal worker surface; ComparisonFakeWorker implements it in tests. */
export interface ComparisonWorkerLike {
  postMessage(message: ComparisonRunRequest): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
  onmessageerror: ((e: { message?: string }) => void) | null;
}

export type ComparisonWorkerFactory = () => ComparisonWorkerLike;

export interface ComparisonClientCallbacks {
  onStarted: (taskId: number) => void;
  onDone: (taskId: number, result: ModelComparisonResult) => void;
  onError: (taskId: number, error: EngineError) => void;
}

const defaultWorkerFactory: ComparisonWorkerFactory = () =>
  new Worker(new URL('./comparison.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as ComparisonWorkerLike;

/**
 * Owns the comparison worker lifecycle. A refit sweep has no granular progress
 * and cannot observe a cancel message queued behind the synchronous work, so
 * cancellation is terminate(): each task gets a FRESH worker and cancel /
 * supersede / dispose terminate it immediately. A stale worker can never
 * deliver results: its thread is gone, handlers detached, and every callback
 * checks BOTH worker instance identity and taskId. Cancel is not a failure.
 * Construction/postMessage throws map to WORKER_INTERNAL_ERROR; onerror and
 * onmessageerror end the task exactly once.
 */
export class ComparisonClient {
  private worker: ComparisonWorkerLike | null = null;
  private activeTaskId: number | null = null;
  private disposed = false;

  constructor(
    private readonly callbacks: ComparisonClientCallbacks,
    private readonly createWorker: ComparisonWorkerFactory = defaultWorkerFactory,
  ) {}

  get runningTaskId(): number | null {
    return this.activeTaskId;
  }

  start(taskId: number, request: ComparisonRequest): void {
    if (this.disposed) return;
    this.terminateWorker();
    this.activeTaskId = taskId;
    try {
      const worker = this.createWorker();
      this.worker = worker;
      worker.onmessage = (e) => this.handleMessage(worker, e.data);
      worker.onerror = (e) =>
        this.handleWorkerFailure(worker, taskId, e.message ?? 'Comparison worker crashed');
      worker.onmessageerror = (e) =>
        this.handleWorkerFailure(
          worker,
          taskId,
          e.message ?? 'Comparison worker message deserialization failed',
        );
      worker.postMessage({ type: 'run', taskId, request });
    } catch (e) {
      this.activeTaskId = null;
      this.terminateWorker();
      this.callbacks.onError(taskId, {
        code: 'WORKER_INTERNAL_ERROR',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  cancel(): void {
    this.activeTaskId = null;
    this.terminateWorker();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private terminateWorker(): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  private handleWorkerFailure(worker: ComparisonWorkerLike, taskId: number, message: string): void {
    if (this.worker !== worker || this.activeTaskId !== taskId) return;
    this.activeTaskId = null;
    this.terminateWorker();
    this.callbacks.onError(taskId, { code: 'WORKER_INTERNAL_ERROR', message });
  }

  private handleMessage(worker: ComparisonWorkerLike, data: unknown): void {
    if (this.worker !== worker) return;
    if (!isComparisonWorkerResponse(data)) return;
    const msg: ComparisonWorkerResponse = data;
    if (this.activeTaskId === null || msg.taskId !== this.activeTaskId) return;
    switch (msg.type) {
      case 'started':
        this.callbacks.onStarted(msg.taskId);
        break;
      case 'done':
        this.activeTaskId = null;
        this.terminateWorker();
        this.callbacks.onDone(msg.taskId, msg.result);
        break;
      case 'error':
        this.activeTaskId = null;
        this.terminateWorker();
        this.callbacks.onError(msg.taskId, msg.error);
        break;
    }
  }
}
