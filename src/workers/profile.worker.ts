import { handleProfileRequest } from './profileWorkerCore';
import type { ProfileWorkerResponse } from './profileProtocol';

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: ProfileWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent) => {
  handleProfileRequest(event.data, (response) => workerScope.postMessage(response));
};
