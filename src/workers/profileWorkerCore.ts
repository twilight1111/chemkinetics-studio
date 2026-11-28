import { toInternalError, type EngineResult, type ProfileLikelihoodConfig, type ProfileLikelihoodResult } from '@/engine';
import { profileLikelihood } from '@/engine';
import { isProfileRunRequest, type ProfileWorkerResponse } from './profileProtocol';

export type ProfileRunFn = (
  input: ProfileLikelihoodConfig,
  onProgress: (completed: number, total: number) => void,
) => EngineResult<ProfileLikelihoodResult>;

/** Injectable synchronous worker handler; one terminal message per valid task. */
export function handleProfileRequest(
  msg: unknown,
  post: (response: ProfileWorkerResponse) => void,
  run: ProfileRunFn = profileLikelihood,
): void {
  if (!isProfileRunRequest(msg)) return;
  const { taskId, input } = msg;
  let settled = false;
  const finish = (response: ProfileWorkerResponse): void => {
    if (settled) return;
    post(response);
    settled = true;
  };
  try {
    const result = run(input, (completed, total) => {
      post({ type: 'progress', taskId, completed, total });
    });
    if (result.ok) finish({ type: 'done', taskId, result: result.value });
    else finish({ type: 'error', taskId, error: result.error });
  } catch (error) {
    finish({ type: 'error', taskId, error: toInternalError(error) });
  }
}
