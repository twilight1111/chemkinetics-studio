import { bootstrapUncertainty } from '@/engine';
import { handleBootstrapRequest } from './bootstrapWorkerCore';
import type { BootstrapWorkerResponse } from './bootstrapProtocol';

// Dedicated worker global. Typed structurally to avoid pulling the webworker
// lib into the app-wide DOM compilation.
const workerScope = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage: (message: BootstrapWorkerResponse) => void;
};

workerScope.onmessage = (e: MessageEvent) => {
  handleBootstrapRequest(
    e.data,
    (response) => workerScope.postMessage(response),
    bootstrapUncertainty,
  );
};