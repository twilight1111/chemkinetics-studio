/**
 * Test-only FakeWorker implementing the sampling client's worker surface.
 * Records posted requests and terminate() calls; emit() simulates a worker
 * message. Setting throwOnPost makes postMessage throw synchronously,
 * simulating construction-era failures such as DataCloneError.
 */
import type { SamplingWorkerLike } from './samplingClient';
import type { SamplingRunRequest } from './samplingProtocol';

export class SamplingFakeWorker implements SamplingWorkerLike {
  posted: SamplingRunRequest[] = [];
  terminateCalls = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  onmessageerror: ((e: { message?: string }) => void) | null = null;
  throwOnPost: Error | null = null;

  postMessage(message: SamplingRunRequest): void {
    if (this.throwOnPost) throw this.throwOnPost;
    this.posted.push(message);
  }

  terminate(): void {
    this.terminateCalls++;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data });
  }

  emitMessageError(message?: string): void {
    this.onmessageerror?.({ message });
  }
}