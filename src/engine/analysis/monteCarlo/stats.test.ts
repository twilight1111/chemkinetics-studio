import { describe, expect, it } from 'vitest';
import {
  betaQuantile,
  betai,
  clopperPearson,
  lnGamma,
  mcse,
  mean,
  median,
  quantileSorted,
} from './stats';

describe('MC-S1 descriptive statistics', () => {
  it('mean/median handle empty and odd/even lengths', () => {
    expect(mean([])).toBeNull();
    expect(median([])).toBeNull();
    expect(mean([1, 2, 3])).toBeCloseTo(2, 15);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBeCloseTo(2.5, 15);
  });

  it('quantileSorted interpolates and clamps at the tails', () => {
    const sorted = [1, 2, 3, 4, 5];
    expect(quantileSorted(sorted, 0)).toBe(1);
    expect(quantileSorted(sorted, 1)).toBe(5);
    expect(quantileSorted(sorted, 0.5)).toBeCloseTo(3, 15);
    expect(quantileSorted(sorted, 0.25)).toBeCloseTo(2, 15);
    expect(quantileSorted([], 0.5)).toBeNull();
  });

  it('MCSE matches sqrt(p(1-p)/n)', () => {
    expect(mcse(0.95, 2000)).toBeCloseTo(Math.sqrt((0.95 * 0.05) / 2000), 15);
    expect(mcse(0.5, 100)).toBeCloseTo(0.05, 15);
    expect(mcse(0, 100)).toBe(0);
    expect(mcse(1, 100)).toBe(0);
    expect(mcse(Number.NaN, 100)).toBeNull();
    expect(mcse(0.5, 0)).toBeNull();
  });
});

describe('MC-S2 incomplete beta and gamma', () => {
  it('lnGamma matches factorials', () => {
    for (let n = 1; n <= 8; n++) {
      let fact = 1;
      for (let i = 2; i <= n - 1; i++) fact *= i;
      // Gamma(n) = (n-1)!
      expect(Math.exp(lnGamma(n))).toBeCloseTo(fact, 9);
    }
    expect(lnGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 12);
  });

  it('betai is the identity for a=b=1 and respects the boundaries', () => {
    expect(betai(1, 1, 0.37)).toBeCloseTo(0.37, 12);
    expect(betai(2, 3, 0)).toBe(0);
    expect(betai(2, 3, 1)).toBe(1);
  });

  it('betaQuantile inverts betai', () => {
    for (const [a, b, p] of [
      [1, 1, 0.4],
      [2, 3, 0.25],
      [5, 7, 0.9],
      [95, 6, 0.5],
    ]) {
      const x = betaQuantile(p, a, b);
      expect(betai(a, b, x)).toBeCloseTo(p, 10);
      expect(betaQuantile(0, a, b)).toBe(0);
      expect(betaQuantile(1, a, b)).toBe(1);
    }
  });
});

describe('MC-S3 Clopper–Pearson exact intervals', () => {
  it('95/100 matches the published interval', () => {
    const ci = clopperPearson(95, 100, 0.05);
    expect(ci).not.toBeNull();
    // Exact binomial values: qbeta(0.025;95,6) and qbeta(0.975;96,5).
    expect(ci!.lo).toBeCloseTo(0.8871651, 5);
    expect(ci!.hi).toBeCloseTo(0.9835681, 5);
  });

  it('handles the x=0 and x=n special cases', () => {
    const zero = clopperPearson(0, 10, 0.05)!;
    expect(zero.lo).toBe(0);
    expect(zero.hi).toBeCloseTo(1 - Math.pow(0.025, 0.1), 12);
    const full = clopperPearson(10, 10, 0.05)!;
    expect(full.hi).toBe(1);
    expect(full.lo).toBeCloseTo(Math.pow(0.025, 0.1), 12);
  });

  it('is antisymmetric under success/failure swap', () => {
    for (const [x, n] of [
      [17, 40],
      [0, 25],
      [25, 25],
      [1, 3],
    ]) {
      const a = clopperPearson(x, n)!;
      const b = clopperPearson(n - x, n)!;
      expect(a.lo).toBeCloseTo(1 - b.hi, 10);
      expect(a.hi).toBeCloseTo(1 - b.lo, 10);
    }
  });

  it('straddles the point estimate and narrows with n', () => {
    const wide = clopperPearson(9, 10)!;
    const narrow = clopperPearson(900, 1000)!;
    expect(wide.lo).toBeLessThan(0.9);
    expect(wide.hi).toBeGreaterThan(0.9);
    expect(narrow.hi - narrow.lo).toBeLessThan(wide.hi - wide.lo);
  });

  it('rejects invalid inputs', () => {
    expect(clopperPearson(-1, 10)).toBeNull();
    expect(clopperPearson(11, 10)).toBeNull();
    expect(clopperPearson(1.5, 10)).toBeNull();
    expect(clopperPearson(0, 0)).toBeNull();
  });
});
