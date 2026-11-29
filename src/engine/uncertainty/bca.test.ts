/**
 * BCa statistics core. Reference values are computed independently inside this
 * file: Phi by Simpson quadrature of the standard normal density, Phi^-1 by
 * bisection on that quadrature, and the type-7 quantile re-implemented here.
 * The production normal.ts / bca.ts are never used as their own oracle.
 */
import { describe, expect, it } from 'vitest';
import { bcaAdjustedQuantiles, computeBcaInterval } from './bca';

function pdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function phiRef(x: number): number {
  const a = -10;
  const n = 20000; // even
  const h = (x - a) / n;
  let sum = pdf(a) + pdf(x);
  for (let i = 1; i < n; i++) sum += (i % 2 === 1 ? 4 : 2) * pdf(a + i * h);
  return (h / 3) * sum;
}

function invRef(p: number): number {
  let lo = -10;
  let hi = 10;
  for (let i = 0; i < 120; i++) {
    const mid = 0.5 * (lo + hi);
    if (phiRef(mid) < p) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function quantile7(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function accelerationRef(loo: readonly number[]): number {
  const m = loo.reduce((s, v) => s + v, 0) / loo.length;
  let s3 = 0;
  let s2 = 0;
  for (const v of loo) {
    const d = m - v;
    s3 += d ** 3;
    s2 += d ** 2;
  }
  return s3 / (6 * s2 ** 1.5);
}

/** 40 values below 2, 60 above: p0 = 0.4 exactly. */
function p04Bootstrap(): number[] {
  const values: number[] = [];
  for (let i = 0; i < 40; i++) values.push(1 + i * 0.005);
  for (let i = 0; i < 60; i++) values.push(2.5 + i * 0.01);
  return values;
}

describe('B1: exact percentile reduction when z0 = a = 0', () => {
  const values = [1, 2, 3, 4];
  const loo = [-1, 1, 0];
  const confidence = 0.95;

  it('returns the same type-7 percentile endpoints bit for bit', () => {
    const res = computeBcaInterval({
      estimate: 2.5,
      bootstrapValues: values,
      jackknifeValues: loo,
      confidence,
      minSuccessful: 2,
    });
    expect(res.status).toBe('ok');
    expect(res.z0).toBe(0);
    expect(res.acceleration).toBe(0);
    expect(res.rejectionReasons).toEqual([]);
    const sorted = [...values].sort((a, b) => a - b);
    const alpha = 1 - confidence;
    expect(res.ci).toEqual([
      quantile7(sorted, alpha / 2),
      quantile7(sorted, 1 - alpha / 2),
    ]);
    expect(res.adjustedAlpha).toEqual([alpha / 2, 1 - alpha / 2]);
  });
});

describe('B2: bias correction from the replicate proportion', () => {
  it('gives z0 = Phi^-1(0.4) for p0 = 0.4', () => {
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: p04Bootstrap(),
      jackknifeValues: [2, 3, 5, 8],
      confidence: 0.95,
    });
    expect(res.status).toBe('ok');
    expect(res.z0).toBeCloseTo(-0.2533471031357997, 12);
  });
});

describe('B3: acceleration from leave-one-out estimates', () => {
  it('matches the independent formula for a skewed LOO vector', () => {
    const loo = [2, 3, 5, 8];
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: p04Bootstrap(),
      jackknifeValues: loo,
      confidence: 0.95,
    });
    expect(res.acceleration).toBeCloseTo(accelerationRef(loo), 12);
  });

  it('is antisymmetric in sign under mirrored LOO vectors', () => {
    const resA = computeBcaInterval({
      estimate: 2,
      bootstrapValues: p04Bootstrap(),
      jackknifeValues: [2, 3, 5, 8],
      confidence: 0.95,
    });
    const resB = computeBcaInterval({
      estimate: 2,
      bootstrapValues: p04Bootstrap(),
      jackknifeValues: [-2, -3, -5, -8],
      confidence: 0.95,
    });
    expect(resB.acceleration).toBeCloseTo(-(resA.acceleration as number), 12);
  });
});

describe('B4: adjusted quantiles and interval endpoints', () => {
  it('matches an independent Phi / Phi^-1 / type-7 reference', () => {
    const values = p04Bootstrap();
    const loo = [2, 3, 5, 8];
    const confidence = 0.95;
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: values,
      jackknifeValues: loo,
      confidence,
    });
    const z0 = invRef(0.4);
    const a = accelerationRef(loo);
    const alpha = 1 - confidence;
    const raw = (z: number): number => z0 + (z0 + z) / (1 - a * (z0 + z));
    const a1 = phiRef(raw(invRef(alpha / 2)));
    const a2 = phiRef(raw(invRef(1 - alpha / 2)));
    const sorted = [...values].sort((x, y) => x - y);
    expect(res.status).toBe('ok');
    expect(res.z0).toBeCloseTo(z0, 10);
    expect(res.acceleration).toBeCloseTo(a, 10);
    expect(res.adjustedAlpha?.[0]).toBeCloseTo(a1, 9);
    expect(res.adjustedAlpha?.[1]).toBeCloseTo(a2, 9);
    expect(res.ci?.[0]).toBeCloseTo(quantile7(sorted, a1), 9);
    expect(res.ci?.[1]).toBeCloseTo(quantile7(sorted, a2), 9);
  });

  it('shifts the interval in the direction of the bias correction', () => {
    const values = p04Bootstrap();
    const higher = computeBcaInterval({
      estimate: 2,
      bootstrapValues: values,
      jackknifeValues: [2, 3, 5, 8],
      confidence: 0.95,
    });
    // p0 = 0.4 pulls both adjusted quantiles below the percentile levels.
    expect(higher.adjustedAlpha?.[0]).toBeLessThan(0.025);
    expect(higher.adjustedAlpha?.[1]).toBeLessThan(0.975);
  });
});

describe('B5: rejection matrix with single, machine-readable causes', () => {
  const validValues = Array.from({ length: 40 }, (_, i) => 2 + 0.01 * i);
  const validLoo = [1, 2, 4];

  it('rejects too few successful replicates', () => {
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: validValues.slice(0, 10),
      jackknifeValues: validLoo,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.rejectionReasons).toContain('insufficient-successful');
    expect(res.ci).toBeNull();
    expect(res.adjustedAlpha).toBeNull();
  });

  it('rejects p0 = 0 (no replicate below the estimate)', () => {
    const res = computeBcaInterval({
      estimate: 0,
      bootstrapValues: validValues,
      jackknifeValues: validLoo,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.z0).toBeNull();
    expect(res.rejectionReasons).toContain('zero-proportion');
  });

  it('rejects p0 = 1 (every replicate below the estimate)', () => {
    const res = computeBcaInterval({
      estimate: 5,
      bootstrapValues: validValues,
      jackknifeValues: validLoo,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.z0).toBeNull();
    expect(res.rejectionReasons).toContain('zero-proportion');
  });

  it('rejects a missing jackknife (D8: BCa only, percentile handled by caller)', () => {
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: validValues,
      jackknifeValues: null,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.acceleration).toBeNull();
    expect(res.rejectionReasons).toContain('jackknife-failure');
  });

  it('rejects a degenerate acceleration (zero LOO spread)', () => {
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: validValues,
      jackknifeValues: [2, 2, 2],
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.rejectionReasons).toContain('degenerate-acceleration');
  });

  it('rejects non-finite bootstrap values', () => {
    const values = [...validValues];
    values[3] = Number.NaN;
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: values,
      jackknifeValues: validLoo,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.rejectionReasons).toContain('non-finite-bootstrap');
    expect(res.ci).toBeNull();
  });

  it('rejects a non-finite acceleration input', () => {
    const res = computeBcaInterval({
      estimate: 2,
      bootstrapValues: validValues,
      jackknifeValues: [1, 2, Number.POSITIVE_INFINITY],
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.rejectionReasons).toContain('non-finite-acceleration');
  });

  it('rejects an adjusted alpha that leaves (0, 1)', () => {
    // Extreme z0 and near-maximal acceleration push alpha2 to 1 in doubles.
    const bootstrapValues: number[] = [];
    for (let i = 0; i < 977; i++) bootstrapValues.push(-1);
    for (let i = 0; i < 23; i++) bootstrapValues.push(1);
    const loo: number[] = [-999];
    for (let i = 0; i < 999; i++) loo.push(1);
    const res = computeBcaInterval({
      estimate: 0,
      bootstrapValues,
      jackknifeValues: loo,
      confidence: 0.95,
    });
    expect(res.status).toBe('rejected');
    expect(res.rejectionReasons).toContain('adjusted-alpha-invalid');
    expect(res.ci).toBeNull();
  });

  it('reports an inverted interval when adjusted quantiles cross', () => {
    const adj = bcaAdjustedQuantiles(2, 2, 0.95);
    expect(adj.ok).toBe(false);
    if (!adj.ok) {
      expect(adj.reason).toBe('inverted-interval');
      expect(adj.alpha1 as number).toBeGreaterThan(adj.alpha2 as number);
    }
  });

  it('reports an invalid adjusted alpha when the denominator vanishes', () => {
    const adj = bcaAdjustedQuantiles(0, 1 / 1.96, 0.95);
    expect(adj.ok).toBe(false);
    if (!adj.ok) expect(adj.reason).toBe('adjusted-alpha-invalid');
  });
});
