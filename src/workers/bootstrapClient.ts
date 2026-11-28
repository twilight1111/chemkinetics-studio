import type { BootstrapInput, BootstrapResult, EngineError } from '@/engine';
import {
  isBootstrapWorkerResponse,
  type BootstrapRunRequest,
  type BootstrapWorkerResponse,
} from './bootstrapProtocol';

/** Minimal worker surface used by the client; FakeWorker implements it in tests. */
export interface WorkerLike {
  postMessage(message: BootstrapRunRequest): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
  onmessageerror: ((e: { message?: string }) => void) | null;
}

export type WorkerFactory = () => WorkerLike;

export interface BootstrapClientCallbacks {
  onProgress: (taskId: number, completed: number, total: number) => void;
  onDone: (taskId: number, result: BootstrapResult) => void;
  onError: (taskId: number, error: EngineError) => void;
}

/** Progress messages forwarded per task; keeps React re-renders bounded. */
const MAX_PROGRESS_UPDATES = 200;

// Structural narrowing of the DOM Worker (its MessageEvent handlers are wider).
const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL('./bootstrap.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;

/**
 * Owns the worker lifecycle for bootstrap tasks. The engine loop is synchronous
 * and cannot observe a cancel message queued behind it, so cancellation is
 * implemented by terminate(): each task gets a FRESH worker, and cancel /
 * supersede / dispose all terminate the current worker immediately. A stale
 * worker can therefore never deliver results: its thread is gone, and any
 * already-queued message is additionally rejected by the taskId guard.
 * Cancel produces no result and is not counted as a sampling failure.
 */
export class BootstrapClient {
  private worker: WorkerLike | null = null;
  private activeTaskId: number | null = null;
  private lastForwardedCompleted = 0;
  private progressStep = 1;
  private disposed = false;

  constructor(
    private readonly callbacks: BootstrapClientCallbacks,
    private readonly createWorker: WorkerFactory = defaultWorkerFactory,
  ) {}

  get runningTaskId(): number | null {
    return this.activeTaskId;
  }

  /** Starts a task, terminating any previous worker first (no stale results). */
  start(taskId: number, input: BootstrapInput): void {
    if (this.disposed) return;
    this.terminateWorker();
    this.activeTaskId = taskId;
    this.lastForwardedCompleted = 0;
    this.progressStep = Math.max(1, Math.floor(input.config.nResamples / MAX_PROGRESS_UPDATES));
    try {
      const worker = this.createWorker();
      this.worker = worker;
      worker.onmessage = (e) => this.handleMessage(e.data);
      worker.onerror = (e) =>
        this.handleWorkerFailure(worker, taskId, e.message ?? 'Bootstrap worker crashed');
      worker.onmessageerror = (e) =>
        this.handleWorkerFailure(
          worker,
          taskId,
          e.message ?? 'Bootstrap worker message deserialization failed',
        );
      worker.postMessage({ type: 'run', taskId, input });
    } catch (e) {
      // A synchronous failure while constructing the worker, wiring handlers or
      // cloning the input must end the task exactly once; otherwise the store
      // (already 'running') would hang forever with no result and no error.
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
  private handleWorkerFailure(worker: WorkerLike, taskId: number, message: string): void {
    if (this.worker !== worker || this.activeTaskId !== taskId) return;
    this.activeTaskId = null;
    this.terminateWorker();
    this.callbacks.onError(taskId, { code: 'WORKER_INTERNAL_ERROR', message });
  }

  private handleMessage(data: unknown): void {
    if (!isBootstrapWorkerResponse(data)) return;
    const msg: BootstrapWorkerResponse = data;
    if (this.activeTaskId === null || msg.taskId !== this.activeTaskId) return;
    switch (msg.type) {
      case 'progress': {
        const final = msg.completed >= msg.total;
        if (final || msg.completed - this.lastForwardedCompleted >= this.progressStep) {
          this.lastForwardedCompleted = msg.completed;
          this.callbacks.onProgress(msg.taskId, msg.completed, msg.total);
        }
        break;
      }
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