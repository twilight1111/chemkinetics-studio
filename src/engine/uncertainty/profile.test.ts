import { expect, it } from 'vitest';
import { profileLikelihood } from './profile';

it('profile likelihood is an explicit NOT_IMPLEMENTED stub (phase 3)', () => {
  const res = profileLikelihood({
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    parameter: 'k',
    grid: [0.05, 0.1, 0.2],
  });
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
});