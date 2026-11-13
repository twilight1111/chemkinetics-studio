import { describe, expect, it } from 'vitest';
import { minimizeBrent } from './brent';

describe('minimizeBrent', () => {
  it('finds the interior minimum of a quadratic', () => {
    const res = minimizeBrent((x) => (x - 2) ** 2, 0, 5);
    expect(res.converged).toBe(true);
    expect(Math.abs(res.x - 2)).toBeLessThan(1e-6);
    expect(res.fx).toBeLessThan(1e-12);
    expect(res.evaluations).toBeGreaterThan(0);
  });

  it('handles a negative minimizer', () => {
    const res = minimizeBrent((x) => (x + 1) ** 2, -5, 5);
    expect(res.converged).toBe(true);
    expect(Math.abs(res.x + 1)).toBeLessThan(1e-6);
  });

  it('converges to a boundary minimum', () => {
    const res = minimizeBrent((x) => x, 1, 3);
    expect(res.converged).toBe(true);
    expect(res.x).toBeLessThan(1 + 1e-6);
    expect(res.x).toBeGreaterThanOrEqual(1);
  });

  it('minimizes a flat quartic within tolerance', () => {
    const res = minimizeBrent((x) => x ** 4, -1, 2);
    expect(Math.abs(res.x)).toBeLessThan(1e-3);
  });

  it('respects maxIterations and reports non-convergence', () => {
    const res = minimizeBrent((x) => (x - 2) ** 2, 0, 5, { maxIterations: 2 });
    expect(res.converged).toBe(false);
    expect(res.iterations).toBe(2);
  });

  it('returns converged=false without evaluating for invalid bounds', () => {
    const res = minimizeBrent((x) => x, 3, 1);
    expect(res.converged).toBe(false);
    expect(Number.isNaN(res.x)).toBe(true);
    expect(res.evaluations).toBe(0);
  });

  it('reaches a global minimum of a multimodal function', () => {
    const f = (x: number) => (x - 1) ** 2 * (x + 2) ** 2;
    const res = minimizeBrent(f, -3, 3);
    expect(res.fx).toBeLessThan(1e-8);
  });

  it('works across orders of magnitude (log-scale rate constant)', () => {
    const f = (k: number) => (Math.log(k) - Math.log(0.1)) ** 2;
    const res = minimizeBrent(f, 1e-6, 1e3);
    expect(Math.abs(res.x - 0.1) / 0.1).toBeLessThan(1e-6);
  });
});