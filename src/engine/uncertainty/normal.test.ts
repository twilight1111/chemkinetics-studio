/**
 * Numerical foundation for the BCa interval. References are INDEPENDENT of the
 * production module: published high-precision constants, a Simpson quadrature
 * of the standard normal density written here, and a bisection inverse built on
 * that quadrature. The production normal.ts is never imported as its own oracle.
 */
import { describe, expect, it } from 'vitest';
import { normalCdf, normalQuantile } from './normal';

/** Standard normal density, independent of production code. */
function pdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Simpson quadrature of the density on [-12, x] (tail below -12 is ~1e-33). */
function phiByQuadrature(x: number): number {
  const a = -12;
  const n = 40000; // even
  const h = (x - a) / n;
  let sum = pdf(a) + pdf(x);
  for (let i = 1; i < n; i++) sum += (i % 2 === 1 ? 4 : 2) * pdf(a + i * h);
  return (h / 3) * sum;
}

/** Inverse of phiByQuadrature by bisection on a monotone bracket. */
function invByBisection(p: number): number {
  let lo = -12;
  let hi = 12;
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (phiByQuadrature(mid) < p) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

describe('normalCdf: published constants', () => {
  it('matches high-precision published values', () => {
    expect(normalCdf(0)).toBe(0.5);
    expect(normalCdf(1)).toBeCloseTo(0.8413447460685429, 14);
    expect(normalCdf(1.96)).toBeCloseTo(0.9750021048517795, 14);
    expect(normalCdf(2)).toBeCloseTo(0.9772498680518208, 14);
    expect(normalCdf(3)).toBeCloseTo(0.9986501019683699, 14);
    expect(normalCdf(-1)).toBeCloseTo(0.15865525393145707, 14);
    expect(normalCdf(-2)).toBeCloseTo(0.02275013194817921, 14);
    expect(normalCdf(-3)).toBeCloseTo(0.0013498980316300946, 14);
  });

  it('keeps relative accuracy in the far tail', () => {
    expect(normalCdf(-8) / 6.220960574271786e-16).toBeCloseTo(1, 9);
    expect(normalCdf(-10) / 7.619853024160527e-24).toBeCloseTo(1, 9);
  });
});

describe('normalCdf: independent quadrature', () => {
  it('agrees with Simpson integration of the density', () => {
    for (const x of [-3.5, -2, -1, -0.5, 0, 0.5, 1, 1.96, 2, 3, 4]) {
      expect(Math.abs(normalCdf(x) - phiByQuadrature(x))).toBeLessThan(1e-12);
    }
  });

  it('is antisymmetric: Phi(-x) = 1 - Phi(x)', () => {
    for (const x of [0.1, 0.5, 1, 1.96, 2, 3, 8]) {
      expect(Math.abs(normalCdf(-x) - (1 - normalCdf(x)))).toBeLessThan(1e-15);
    }
  });

  it('is strictly increasing on the central region', () => {
    const grid = [-4, -2, -1, 0, 1, 2, 4];
    for (let i = 1; i < grid.length; i++) {
      expect(normalCdf(grid[i])).toBeGreaterThan(normalCdf(grid[i - 1]));
    }
  });
});

describe('normalCdf: non-finite input', () => {
  it('saturates at the infinities and propagates NaN', () => {
    expect(normalCdf(Infinity)).toBe(1);
    expect(normalCdf(-Infinity)).toBe(0);
    expect(Number.isNaN(normalCdf(NaN))).toBe(true);
  });
});

describe('normalQuantile: published constants', () => {
  it('matches high-precision published values', () => {
    expect(normalQuantile(0.5)).toBe(0);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959963984540054, 13);
    expect(normalQuantile(0.995)).toBeCloseTo(2.5758293035489004, 13);
    expect(normalQuantile(0.4)).toBeCloseTo(-0.2533471031357997, 13);
    expect(normalQuantile(0.001)).toBeCloseTo(-3.090232306167813, 13);
  });

  it('agrees with an independent bisection inverse', () => {
    for (const p of [0.01, 0.1, 0.3, 0.7, 0.9, 0.99]) {
      expect(Math.abs(normalQuantile(p) - invByBisection(p))).toBeLessThan(2e-11);
    }
  });

  it('matches the upper half to working precision', () => {
    for (const p of [0.0001, 0.01, 0.2, 0.45]) {
      expect(normalQuantile(p)).toBeCloseTo(-normalQuantile(1 - p), 12);
    }
  });
});

describe('normalQuantile: round trip', () => {
  it('recovers p through the CDF in the central region and moderate tails', () => {
    for (const p of [1e-6, 1e-3, 0.01, 0.1, 0.25, 0.4, 0.49, 0.5]) {
      const q = normalQuantile(p);
      expect(Math.abs(normalCdf(q) - p) / p).toBeLessThan(1e-12);
    }
  });

  it('stays finite and relatively accurate near double underflow (p = 1e-300)', () => {
    const q = normalQuantile(1e-300);
    expect(Number.isFinite(q)).toBe(true);
    expect(q).toBeLessThan(-36);
    expect(q).toBeGreaterThan(-38);
    const logErr = Math.abs(Math.log(normalCdf(q)) - Math.log(1e-300));
    expect(logErr).toBeLessThan(1e-10);
  });

  it('returns a finite quantile for the smallest positive double', () => {
    const q = normalQuantile(Number.MIN_VALUE);
    expect(Number.isFinite(q)).toBe(true);
    expect(q).toBeLessThan(-37);
  });
});

describe('normalQuantile: input-domain rejection', () => {
  it('throws RangeError for p outside the open unit interval', () => {
    for (const p of [0, 1, -0.1, 1.1, NaN, Infinity, -Infinity]) {
      expect(() => normalQuantile(p)).toThrow(RangeError);
    }
  });
});
