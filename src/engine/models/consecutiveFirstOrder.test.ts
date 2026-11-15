import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from './consecutiveFirstOrder';

const analytical = consecutiveFirstOrder.analytical;
if (!analytical) throw new Error('missing analytical');

describe('consecutiveFirstOrder analytical stability', () => {
  it('matches rhs derivative (central difference)', () => {
    const t = 3;
    const y0 = [1, 0.2, 0];
    const p = [0.3, 0.1];
    const h = 1e-5;
    const plus = analytical(t + h, y0, p);
    const minus = analytical(t - h, y0, p);
    const deriv = plus.map((v, i) => (v - minus[i]) / (2 * h));
    const rhsValue = consecutiveFirstOrder.rhs(t, analytical(t, y0, p), p);
    for (let i = 0; i < deriv.length; i++) {
      expect(Math.abs(deriv[i] - rhsValue[i])).toBeLessThanOrEqual(1e-6);
    }
  });

  it('is continuous as k2 -> k1 (relative diff < 1e-8 at delta=1e-10)', () => {
    const t = 5;
    const y0 = [1, 0, 0];
    const degenerate = analytical(t, y0, [0.1, 0.1]);
    const near = analytical(t, y0, [0.1, 0.1 + 1e-10]);
    for (let i = 0; i < 3; i++) {
      const scale = Math.max(Math.abs(degenerate[i]), 1e-12);
      expect(Math.abs(near[i] - degenerate[i]) / scale).toBeLessThan(1e-8);
    }
  });

  it('converges monotonically to the degenerate limit', () => {
    const t = 5;
    const y0 = [1, 0, 0];
    const base = analytical(t, y0, [0.1, 0.1])[1];
    const d1 = Math.abs(analytical(t, y0, [0.1, 0.1 + 1e-5])[1] - base);
    const d2 = Math.abs(analytical(t, y0, [0.1, 0.1 + 1e-7])[1] - base);
    const d3 = Math.abs(analytical(t, y0, [0.1, 0.1 + 1e-9])[1] - base);
    expect(d2).toBeLessThan(d1);
    expect(d3).toBeLessThan(d2);
  });

  it('handles k2 = 0 at long times without overflow (t=1000, k1=1)', () => {
    const y = analytical(1000, [1, 0, 0], [1, 0]);
    expect(y.every((v) => Number.isFinite(v))).toBe(true);
    expect(Math.abs(y[1] - 1)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(y[2])).toBeLessThanOrEqual(1e-12);
  });

  it('handles k1 = 0 (A inert, B decays)', () => {
    const y = analytical(10, [1, 0.5, 0], [0, 0.2]);
    expect(y[0]).toBe(1);
    expect(Math.abs(y[1] - 0.5 * Math.exp(-2))).toBeLessThanOrEqual(1e-12);
  });

  it('respects non-zero B0 at t=0 and conserves mass', () => {
    const y0 = [1, 0.3, 0.1];
    const atZero = analytical(0, y0, [0.1, 0.05]);
    for (let i = 0; i < y0.length; i++) {
      expect(Math.abs(atZero[i] - y0[i])).toBeLessThanOrEqual(1e-12);
    }
    for (const t of [0.5, 5, 50]) {
      const y = analytical(t, y0, [0.1, 0.05]);
      expect(Math.abs(y[0] + y[1] + y[2] - 1.4)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('stays finite and non-negative across the stability matrix', () => {
    const cases: [number, number][] = [
      [0.1, 0.1],
      [0.1, 0.1 * (1 + 1e-10)],
      [0.1, 0.1 + 1e-5],
      [100, 0.01],
      [0.01, 100],
      [1, 0],
    ];
    for (const [k1, k2] of cases) {
      for (const t of [0, 0.01, 1, 10, 500]) {
        const y = analytical(t, [1, 0.3, 0], [k1, k2]);
        expect(y.every((v) => Number.isFinite(v) && v >= -1e-12)).toBe(true);
      }
    }
  });
});