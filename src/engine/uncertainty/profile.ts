import { err, type EngineResult } from '../types/errors';
import type { ProfileLikelihoodConfig, ProfileLikelihoodResult } from '../types/uncertainty';

/** Phase 3 placeholder: profile-likelihood confidence intervals. */
export function profileLikelihood(
  _config: ProfileLikelihoodConfig,
): EngineResult<ProfileLikelihoodResult> {
  return err('NOT_IMPLEMENTED', 'Profile likelihood analysis is planned for phase 3');
}