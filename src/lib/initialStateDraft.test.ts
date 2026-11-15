import { describe, expect, it } from 'vitest';
import { getModel } from '@/engine';
import { validateInitialStateDraft, type InitialStateDraftInput } from './initialStateDraft';

const modelRes = getModel('first-order-decay');
if (!modelRes.ok) throw new Error('first-order-decay model must exist for these tests');
const model = modelRes.value; // species: ['A', 'B']

function draft(t0: number | null, A: number | null, B: number | null): InitialStateDraftInput {
  return { t0, values: { A, B } };
}

describe('P1-1.2 validateInitialStateDraft: unified finite/non-negative rules', () => {
  it('accepts a valid draft and returns a numeric InitialState', () => {
    const v = validateInitialStateDraft(model, draft(0, 1, 0));
    expect(v.valid).toBe(true);
    expect(v.ic).toEqual({ t0: 0, values: { A: 1, B: 0 } });
    expect(v.errors.t0).toBeNull();
    expect(v.errors.values.A).toBeNull();
    expect(v.errors.values.B).toBeNull();
  });

  it('treats an explicit zero as a real value, not as missing', () => {
    const v = validateInitialStateDraft(model, draft(0, 0, 0));
    expect(v.valid).toBe(true);
    expect(v.ic?.values).toEqual({ A: 0, B: 0 });
  });

  it('rejects a negative species value with a clear error (no auto-zero)', () => {
    const v = validateInitialStateDraft(model, draft(0, -1, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.values.A).toContain('不能为负');
  });

  it('rejects an empty (null) species value (no auto-zero)', () => {
    const v = validateInitialStateDraft(model, draft(0, null, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.values.A).toContain('不能为空');
  });

  it('rejects a missing (undefined) species value', () => {
    const v = validateInitialStateDraft(model, { t0: 0, values: { A: 1 } });
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.values.B).toContain('不能为空');
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite species value %p', (bad) => {
    const v = validateInitialStateDraft(model, draft(0, bad, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.values.A).toContain('有限');
  });

  it('rejects a negative t0', () => {
    const v = validateInitialStateDraft(model, draft(-5, 1, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.t0).toContain('不能为负');
  });

  it('rejects an empty t0', () => {
    const v = validateInitialStateDraft(model, draft(null, 1, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.t0).toContain('不能为空');
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite t0 %p', (bad) => {
    const v = validateInitialStateDraft(model, draft(bad, 1, 0));
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.t0).toContain('有限');
  });

  it('applies identical rules to every model species (dataset-independent)', () => {
    // The validator depends only on model.species, never on a dataset's columns.
    // A negative B is rejected exactly like a negative A.
    const a = validateInitialStateDraft(model, draft(0, -1, 0));
    const b = validateInitialStateDraft(model, draft(0, 1, -1));
    expect(a.valid).toBe(false);
    expect(b.valid).toBe(false);
    expect(a.errors.values.A).toContain('不能为负');
    expect(b.errors.values.B).toContain('不能为负');
  });
});

describe('P2 M04-B: A-only data must not block IC confirmation for A -> B -> C', () => {
  const consecRes = getModel('consecutive-first-order');
  if (!consecRes.ok) throw new Error('consecutive-first-order model must exist for these tests');
  const consec = consecRes.value; // species: ['A', 'B', 'C']

  it('confirms A0/B0/C0 when the user supplies B0=C0=0 (validator never consults dataset columns)', () => {
    // validateInitialStateDraft takes only (model, draft): whether B/C have an
    // observation column is irrelevant. Supplying explicit zeros confirms fine.
    const v = validateInitialStateDraft(consec, { t0: 0, values: { A: 1, B: 0, C: 0 } });
    expect(v.valid).toBe(true);
    expect(v.ic).toEqual({ t0: 0, values: { A: 1, B: 0, C: 0 } });
  });

  it('still requires every model species: an empty C0 is rejected, not auto-zeroed', () => {
    const v = validateInitialStateDraft(consec, { t0: 0, values: { A: 1, B: 0, C: null } });
    expect(v.valid).toBe(false);
    expect(v.ic).toBeNull();
    expect(v.errors.values.C).toContain('不能为空');
  });
});