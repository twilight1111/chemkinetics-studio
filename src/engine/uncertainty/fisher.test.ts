import { expect, it } from 'vitest';
import { fisherInformation } from './fisher';

it('Fisher information is an explicit NOT_IMPLEMENTED stub (phase 4)', () => {
  const res = fisherInformation({
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    params: { k: 0.1 },
    times: [0, 5, 10],
  });
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
});