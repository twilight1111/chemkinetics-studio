import { optimizeSampling } from '@/engine';
import { handleSamplingRequest } from './samplingWorkerCore';
import type { SamplingWorkerResponse } from './samplingProtocol';

// Dedicated worker global. Typed structurally to avoid pulling the webworker
// lib into the app-wide DOM compilation.
const workerScope = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage: (message: SamplingWorkerResponse) => void;
};

workerScope.onmessage = (e: MessageEvent) => {
  handleSamplingRequest(
    e.data,
    (response) => workerScope.postMessage(response),
    optimizeSampling,
  );
};