import { expect, it } from 'vitest';
import { bootstrapUncertainty } from './bootstrap';

it('bootstrap uncertainty is an explicit NOT_IMPLEMENTED stub (phase 3)', () => {
  const res = bootstrapUncertainty({ method: 'residual', nResamples: 100, seed: 1 });
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.code).toBe('NOT_IMPLEMENTED');
});