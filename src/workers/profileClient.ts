import type { EngineError, ProfileLikelihoodConfig, ProfileLikelihoodResult } from '@/engine';
import {
  isProfileWorkerResponse,
  type ProfileRunRequest,
  type ProfileWorkerResponse,
} from './profileProtocol';

export interface ProfileWorkerLike {
  postMessage(message: ProfileRunRequest): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror: ((event: { message?: string }) => void) | null;
}
export type ProfileWorkerFactory = () => ProfileWorkerLike;

export interface ProfileClientCallbacks {
  onProgress: (taskId: number, completed: number, total: number) => void;
  onDone: (taskId: number, result: ProfileLikelihoodResult) => void;
  onError: (taskId: number, error: EngineError) => void;
}

const MAX_PROGRESS_UPDATES = 200;
const defaultWorkerFactory: ProfileWorkerFactory = () =>
  new Worker(new URL('./profile.worker.ts', import.meta.url), { type: 'module' }) as unknown as ProfileWorkerLike;

/** Each task owns a fresh worker; cancellation/supersession terminates it immediately. */
export class ProfileClient {
  private worker: ProfileWorkerLike | null = null;
  private activeTaskId: number | null = null;
  private lastForwardedCompleted = 0;
  private progressStep = 1;
  private disposed = false;

  constructor(
    private readonly callbacks: ProfileClientCallbacks,
    private readonly createWorker: ProfileWorkerFactory = defaultWorkerFactory,
  ) {}

  get runningTaskId(): number | null {
    return this.activeTaskId;
  }

  start(taskId: number, input: ProfileLikelihoodConfig): void {
    if (this.disposed) return;
    this.terminateWorker();
    this.activeTaskId = taskId;
    this.lastForwardedCompleted = 0;
    this.progressStep = Math.max(1, Math.floor((input.grid.length * 25) / MAX_PROGRESS_UPDATES));
    try {
      const worker = this.createWorker();
      this.worker = worker;
      worker.onmessage = (event) => this.handleMessage(worker, event.data);
      worker.onerror = (event) =>
        this.handleWorkerFailure(worker, taskId, event.message ?? 'Profile Likelihood worker crashed');
      worker.onmessageerror = (event) =>
        this.handleWorkerFailure(
          worker,
          taskId,
          event.message ?? 'Profile Likelihood worker message deserialization failed',
        );
      worker.postMessage({ type: 'run', taskId, input });
    } catch (error) {
      this.activeTaskId = null;
      this.terminateWorker();
      this.callbacks.onError(taskId, {
        code: 'WORKER_INTERNAL_ERROR',
        message: error instanceof Error ? error.message : String(error),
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
    if (!this.worker) return;
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.onmessageerror = null;
    this.worker.terminate();
    this.worker = null;
  }

  private handleWorkerFailure(worker: ProfileWorkerLike, taskId: number, message: string): void {
    if (this.worker !== worker || this.activeTaskId !== taskId) return;
    this.activeTaskId = null;
    this.terminateWorker();
    this.callbacks.onError(taskId, { code: 'WORKER_INTERNAL_ERROR', message });
  }

  private handleMessage(worker: ProfileWorkerLike, data: unknown): void {
    if (this.worker !== worker || !isProfileWorkerResponse(data)) return;
    const message: ProfileWorkerResponse = data;
    if (this.activeTaskId === null || message.taskId !== this.activeTaskId) return;
    switch (message.type) {
      case 'progress': {
        const final = message.completed >= message.total;
        if (final || message.completed - this.lastForwardedCompleted >= this.progressStep) {
          this.lastForwardedCompleted = message.completed;
          this.callbacks.onProgress(message.taskId, message.completed, message.total);
        }
        break;
      }
      case 'done':
        this.activeTaskId = null;
        this.terminateWorker();
        this.callbacks.onDone(message.taskId, message.result);
        break;
      case 'error':
        this.activeTaskId = null;
        this.terminateWorker();
        this.callbacks.onError(message.taskId, message.error);
        break;
    }
  }
}
