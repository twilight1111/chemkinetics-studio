import type { EngineError, SamplingDesignConfig, SamplingDesignResult } from '@/engine';
import {
  isSamplingWorkerResponse,
  type SamplingRunRequest,
  type SamplingWorkerResponse,
} from './samplingProtocol';

/** Minimal worker surface used by the client; SamplingFakeWorker implements it in tests. */
export interface SamplingWorkerLike {
  postMessage(message: SamplingRunRequest): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
  onmessageerror: ((e: { message?: string }) => void) | null;
}

export type SamplingWorkerFactory = () => SamplingWorkerLike;

export interface SamplingClientCallbacks {
  /** Real event: the worker is about to enter the synchronous search. */
  onStarted: (taskId: number) => void;
  onDone: (taskId: number, result: SamplingDesignResult) => void;
  onError: (taskId: number, error: EngineError) => void;
}

// Structural narrowing of the DOM Worker (its MessageEvent handlers are wider).
const defaultWorkerFactory: SamplingWorkerFactory = () =>
  new Worker(new URL('./sampling.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as SamplingWorkerLike;

/**
 * Owns the worker lifecycle for sampling-design tasks. The P4-2 search is
 * synchronous and cannot observe a cancel message queued behind it, so
 * cancellation is implemented by terminate(): each task gets a FRESH worker,
 * and cancel / supersede / dispose all terminate the current worker
 * immediately. A stale worker can therefore never deliver results: its thread
 * is gone, its handlers are detached, and every callback additionally checks
 * BOTH the worker instance identity and the taskId — so even a same-taskId
 * restart isolates the old worker's late messages from the new one. Cancel
 * produces no result and is not counted as a failure.
 * Worker construction, handler assignment and postMessage are wrapped in
 * try/catch: a synchronous throw (e.g. DataCloneError) terminates the worker
 * and reports WORKER_INTERNAL_ERROR instead of leaving a zombie task.
 * onerror and onmessageerror both map to WORKER_INTERNAL_ERROR and end the
 * task exactly once.
 */
export class SamplingClient {
  private worker: SamplingWorkerLike | null = null;
  private activeTaskId: number | null = null;
  private disposed = false;

  constructor(
    private readonly callbacks: SamplingClientCallbacks,
    private readonly createWorker: SamplingWorkerFactory = defaultWorkerFactory,
  ) {}

  get runningTaskId(): number | null {
    return this.activeTaskId;
  }

  /** Starts a task, terminating any previous worker first (no stale results). */
  start(taskId: number, input: SamplingDesignConfig): void {
    if (this.disposed) return;
    this.terminateWorker();
    this.activeTaskId = taskId;
    try {
      const worker = this.createWorker();
      this.worker = worker;
      worker.onmessage = (e) => this.handleMessage(worker, e.data);
      worker.onerror = (e) =>
        this.handleWorkerFailure(worker, taskId, e.message ?? 'Sampling worker crashed');
      worker.onmessageerror = (e) =>
        this.handleWorkerFailure(
          worker,
          taskId,
          e.message ?? 'Sampling worker message deserialization failed',
        );
      worker.postMessage({ type: 'run', taskId, input });
    } catch (e) {
      this.activeTaskId = null;
      this.terminateWorker();
      this.callbacks.onError(taskId, {
        code: 'WORKER_INTERNAL_ERROR',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  /** True cancellation: the worker thread is terminated, no result is emitted. */
  cancel(): void {
    this.activeTaskId = null;
    this.terminateWorker();
  }

  /** Component-unmount cleanup; idle-safe (StrictMode double effects). */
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

  /** Shared terminal path for onerror / onmessageerror; guarded by instance AND taskId. */
  private handleWorkerFailure(worker: SamplingWorkerLike, taskId: number, message: string): void {
    if (this.worker !== worker || this.activeTaskId !== taskId) return;
    this.activeTaskId = null;
    this.terminateWorker();
    this.callbacks.onError(taskId, { code: 'WORKER_INTERNAL_ERROR', message });
  }

  private handleMessage(worker: SamplingWorkerLike, data: unknown): void {
    if (this.worker !== worker) return;
    if (!isSamplingWorkerResponse(data)) return;
    const msg: SamplingWorkerResponse = data;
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