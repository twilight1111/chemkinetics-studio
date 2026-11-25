import { describe, expect, it } from 'vitest';
import { getModel, listModels } from './registry';

const PRESET_IDS = [
  'first-order-decay',
  'consecutive-first-order',
  'reversible-first-order',
  'parallel-first-order',
];

describe('model registry', () => {
  it('lists exactly the four preset models in the frozen order', () => {
    const ids = listModels().map((m) => m.id);
    expect(ids).toEqual(PRESET_IDS);
  });

  it('returns models by id', () => {
    for (const id of PRESET_IDS) {
      const res = getModel(id);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.value.id).toBe(id);
    }
  });

  it('getModel returns the same object that listModels exposes', () => {
    for (const model of listModels()) {
      const res = getModel(model.id);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.value).toBe(model);
    }
  });

  it('returns MODEL_UNKNOWN for unknown ids', () => {
    const res = getModel('no-such-model');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('MODEL_UNKNOWN');
  });
});