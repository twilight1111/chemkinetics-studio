import { describe, expect, it } from 'vitest';
import { getModel, listModels } from './registry';

describe('model registry', () => {
  it('lists exactly the two preset models', () => {
    const ids = listModels().map((m) => m.id);
    expect(ids).toEqual(['first-order-decay', 'consecutive-first-order']);
  });

  it('returns models by id', () => {
    for (const id of ['first-order-decay', 'consecutive-first-order']) {
      const res = getModel(id);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.value.id).toBe(id);
    }
  });

  it('returns MODEL_UNKNOWN for unknown ids', () => {
    const res = getModel('no-such-model');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('MODEL_UNKNOWN');
  });
});