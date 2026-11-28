/**
 * Test-only FakeWorker implementing the comparison client's worker surface.
 * Records posted requests and terminate() calls; emit() simulates a worker
 * message. throwOnPost simulates a synchronous construction-era failure.
 */
import type { ComparisonWorkerLike } from './comparisonClient';
import type { ComparisonRunRequest } from './comparisonProtocol';

export class ComparisonFakeWorker implements ComparisonWorkerLike {
  posted: ComparisonRunRequest[] = [];
  terminateCalls = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  onmessageerror: ((e: { message?: string }) => void) | null = null;
  throwOnPost: Error | null = null;

  postMessage(message: ComparisonRunRequest): void {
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

  emitError(message?: string): void {
    this.onerror?.({ message });
  }
}
