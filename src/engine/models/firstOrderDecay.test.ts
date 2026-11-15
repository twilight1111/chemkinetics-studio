import { describe, expect, it } from 'vitest';
import { firstOrderDecay } from './firstOrderDecay';

describe('firstOrderDecay model', () => {
  const analytical = firstOrderDecay.analytical;
  if (!analytical) throw new Error('missing analytical');

  it('analytical derivative matches rhs (central difference)', () => {
    const t = 2;
    const y0 = [1, 0];
    const p = [0.3];
    const h = 1e-5;
    const plus = analytical(t + h, y0, p);
    const minus = analytical(t - h, y0, p);
    const deriv = plus.map((v, i) => (v - minus[i]) / (2 * h));
    const rhsValue = firstOrderDecay.rhs(t, analytical(t, y0, p), p);
    for (let i = 0; i < deriv.length; i++) {
      expect(Math.abs(deriv[i] - rhsValue[i])).toBeLessThanOrEqual(1e-6);
    }
  });

  it('conserves mass in analytical solution', () => {
    for (const t of [0, 0.5, 2, 10, 100]) {
      const y = analytical(t, [0.8, 0.2], [0.7]);
      expect(Math.abs(y[0] + y[1] - 1)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('k = 0 keeps concentrations constant', () => {
    const y = analytical(100, [0.5, 0.5], [0]);
    expect(y).toEqual([0.5, 0.5]);
  });

  it('is stable for tiny k*t (expm1, no cancellation)', () => {
    const k = 1e-9;
    const t = 1e-3;
    const y = analytical(t, [1, 0], [k]);
    expect(Math.abs(y[1] - k * t)).toBeLessThanOrEqual(1e-20);
  });

  it('declares k with unit s⁻¹ and positive bounds', () => {
    const spec = firstOrderDecay.parameters[0];
    expect(spec.id).toBe('k');
    expect(spec.unit).toBe('s⁻¹');
    expect(spec.lower).toBeGreaterThan(0);
    expect(spec.upper).toBeGreaterThan(spec.lower);
  });
});