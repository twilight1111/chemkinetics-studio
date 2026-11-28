import { describe, expect, it } from 'vitest';
import { getModel, listModels } from './registry';

const PRESET_IDS = [
  'first-order-decay',
  'consecutive-first-order',
  'reversible-first-order',
  'parallel-first-order',
  'second-order-decay',
  'bimolecular-second-order',
  'reversible-bimolecular',
];

describe('model registry', () => {
  it('lists exactly the seven preset models in the frozen order', () => {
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

describe('model parameter unit metadata (M1–M6)', () => {
  const EXPECTED_UNITS: Record<string, [id: string, unit: string][]> = {
    'first-order-decay': [['k', 's⁻¹']],
    'consecutive-first-order': [
      ['k1', 's⁻¹'],
      ['k2', 's⁻¹'],
    ],
    'reversible-first-order': [
      ['kf', 's⁻¹'],
      ['kr', 's⁻¹'],
    ],
    'parallel-first-order': [
      ['k1', 's⁻¹'],
      ['k2', 's⁻¹'],
    ],
    'second-order-decay': [['k', 'L·mol⁻¹·s⁻¹']],
    'bimolecular-second-order': [['k', 'L·mol⁻¹·s⁻¹']],
    'reversible-bimolecular': [
      ['kf', 'L·mol⁻¹·s⁻¹'],
      ['kr', 's⁻¹'],
    ],
  };

  it('exposes the correct rate-constant units for every preset model', () => {
    for (const [modelId, expected] of Object.entries(EXPECTED_UNITS)) {
      const res = getModel(modelId);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const actual = res.value.parameters.map((p) => [p.id, p.unit]);
      expect(actual).toEqual(expected);
    }
  });
});