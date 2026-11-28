import { compareModels } from '@/engine';
import { handleComparisonRequest } from './comparisonWorkerCore';
import type { ComparisonWorkerResponse } from './comparisonProtocol';

// Dedicated worker global, typed structurally to avoid pulling the webworker
// lib into the app-wide DOM compilation.
const workerScope = self as unknown as {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage: (message: ComparisonWorkerResponse) => void;
};

workerScope.onmessage = (e: MessageEvent) => {
  handleComparisonRequest(
    e.data,
    (response) => workerScope.postMessage(response),
    compareModels,
  );
};
