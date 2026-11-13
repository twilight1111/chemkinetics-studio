import { expect, it } from 'vitest';
import { optimizeSampling } from './sampling';

it('sampling design is an explicit NOT_IMPLEMENTED stub (phase 4)', () => {
  const res = optimizeSampling({ modelId: 'first-order-decay', tRange: [0, 60], budget: 10 });
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
});