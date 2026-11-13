import { describe, expect, it } from 'vitest';
import { generateSyntheticDataset } from './synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import type { InitialState } from '../types/data';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const grid = Array.from({ length: 31 }, (_, i) => i * 2);
const opts = { name: 'demo', tGrid: grid, noiseSd: 0.01, seed: 42 };

describe('generateSyntheticDataset', () => {
  it('is deterministic for the same seed', () => {
    const a = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    const b = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.points).toEqual(b.value.points);
  });

  it('differs across seeds', () => {
    const a = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    const b = generateSyntheticDataset(firstOrderDecay, ic, [0.1], { ...opts, seed: 43 });
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.points).not.toEqual(b.value.points);
  });

  it('is flagged synthetic with preset source and seed metadata', () => {
    const res = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.synthetic).toBe(true);
    expect(res.value.source).toBe('preset');
    expect(res.value.meta?.seed).toBe(42);
  });

  it('has approximately zero-mean relative noise', () => {
    const noisy = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    const clean = generateSyntheticDataset(firstOrderDecay, ic, [0.1], { ...opts, noiseSd: 0 });
    expect(noisy.ok).toBe(true);
    expect(clean.ok).toBe(true);
    if (!noisy.ok || !clean.ok) return;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < grid.length; i++) {
      const c = clean.value.points[i].concentrations.A;
      const o = noisy.value.points[i].concentrations.A;
      if (c === undefined || o === undefined || c < 0.05) continue;
      sum += (o - c) / c;
      n++;
    }
    expect(n).toBeGreaterThan(10);
    expect(Math.abs(sum / n)).toBeLessThan(0.01);
  });

  it('keeps exact zeros at zero with relative noise', () => {
    const res = generateSyntheticDataset(firstOrderDecay, ic, [0.1], opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points[0].concentrations.B).toBe(0);
  });

  it('respects a non-zero t0', () => {
    const res = generateSyntheticDataset(
      firstOrderDecay,
      { t0: 5, values: { A: 1, B: 0 } },
      [0.1],
      { ...opts, tGrid: [0, 2, 4] },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points.map((p) => p.t)).toEqual([5, 7, 9]);
  });

  it('rejects an invalid initial state', () => {
    const res = generateSyntheticDataset(
      firstOrderDecay,
      { t0: 0, values: { A: -1, B: 0 } },
      [0.1],
      opts,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('INITIAL_STATE_INVALID');
  });
});