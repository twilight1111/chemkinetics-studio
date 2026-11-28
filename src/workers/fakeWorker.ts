/**
 * Test-only FakeWorker implementing the client's WorkerLike surface. Records
 * posted requests and terminate() calls; emit() simulates a worker message.
 */
import type { WorkerLike } from './bootstrapClient';
import type { BootstrapRunRequest } from './bootstrapProtocol';

export class FakeWorker implements WorkerLike {
  posted: BootstrapRunRequest[] = [];
  terminateCalls = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  onmessageerror: ((e: { message?: string }) => void) | null = null;

  postMessage(message: BootstrapRunRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminateCalls++;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data });
  }
}