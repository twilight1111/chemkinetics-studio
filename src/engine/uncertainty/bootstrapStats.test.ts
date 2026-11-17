import { describe, expect, it } from 'vitest';
import { mean, pearsonCorrelation, quantileSorted, sampleSd } from './bootstrapStats';

describe('bootstrapStats.mean', () => {
  it('computes the arithmetic mean', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(mean([5])).toBe(5);
  });
  it('returns NaN for an empty array', () => {
    expect(Number.isNaN(mean([]))).toBe(true);
  });
});

describe('bootstrapStats.sampleSd', () => {
  it('uses the n-1 sample standard deviation', () => {
    // values 2,4,4,4,5,5,7,9 -> mean 5, sample sd = sqrt(32/7)
    expect(sampleSd([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7), 12);
  });
  it('returns null for fewer than 2 values', () => {
    expect(sampleSd([])).toBeNull();
    expect(sampleSd([3])).toBeNull();
  });
  it('returns 0 for identical values', () => {
    expect(sampleSd([4, 4, 4])).toBe(0);
  });
});

describe('bootstrapStats.quantileSorted (type-7 linear interpolation)', () => {
  const sorted = [1, 2, 3, 4];
  it('matches known interpolated quantiles', () => {
    expect(quantileSorted(sorted, 0)).toBe(1);
    expect(quantileSorted(sorted, 0.25)).toBeCloseTo(1.75, 12);
    expect(quantileSorted(sorted, 0.5)).toBeCloseTo(2.5, 12);
    expect(quantileSorted(sorted, 0.75)).toBeCloseTo(3.25, 12);
    expect(quantileSorted(sorted, 1)).toBe(4);
  });
  it('handles a single element and an empty array', () => {
    expect(quantileSorted([7], 0.5)).toBe(7);
    expect(Number.isNaN(quantileSorted([], 0.5))).toBe(true);
  });
  it('returns the exact rank when pos is an integer', () => {
    expect(quantileSorted([10, 20, 30], 0.5)).toBe(20);
  });
});

describe('bootstrapStats.pearsonCorrelation', () => {
  it('is +1 for a perfect positive linear relation', () => {
    expect(pearsonCorrelation([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 12);
  });
  it('is -1 for a perfect negative linear relation', () => {
    expect(pearsonCorrelation([1, 2, 3], [6, 4, 2])).toBeCloseTo(-1, 12);
  });
  it('is null when either variance is zero', () => {
    expect(pearsonCorrelation([1, 2, 3], [1, 1, 1])).toBeNull();
    expect(pearsonCorrelation([2, 2, 2], [1, 2, 3])).toBeNull();
  });
  it('is null for fewer than 2 pairs or mismatched lengths', () => {
    expect(pearsonCorrelation([1], [2])).toBeNull();
    expect(pearsonCorrelation([1, 2], [1, 2, 3])).toBeNull();
  });
  it('computes a known intermediate correlation', () => {
    // x=[1,2,3,4], y=[1,3,2,4]: rho = 0.8
    expect(pearsonCorrelation([1, 2, 3, 4], [1, 3, 2, 4])).toBeCloseTo(0.8, 12);
  });
});