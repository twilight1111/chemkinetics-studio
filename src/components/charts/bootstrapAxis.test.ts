/**
 * Axis precision guards: bootstrap distributions can be zero-variance,
 * extremely narrow or near the numerical noise floor. The explicit axis must
 * always be representable by ECharts' interval scale (no white screen).
 */
import { describe, expect, it } from 'vitest';
import { MIN_RENDERABLE_INTERVAL, paddedAxis } from './bootstrapAxis';

function expectRepresentable(
  axis: { min: number; max: number; interval: number },
  values: number[],
) {
  expect(Number.isFinite(axis.min)).toBe(true);
  expect(Number.isFinite(axis.max)).toBe(true);
  expect(axis.max).toBeGreaterThan(axis.min);
  expect(axis.interval).toBeGreaterThanOrEqual(MIN_RENDERABLE_INTERVAL);
  // interval must be 1/2/5 x 10^n
  const exp = Math.floor(Math.log10(axis.interval));
  const mantissa = axis.interval / 10 ** exp;
  expect([1, 2, 5, 10].some((m) => Math.abs(mantissa - m) < 1e-9)).toBe(true);
  // tick count is a sane integer
  const steps = (axis.max - axis.min) / axis.interval;
  expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
  expect(steps).toBeLessThan(1000);
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    expect(v).toBeGreaterThanOrEqual(axis.min);
    expect(v).toBeLessThanOrEqual(axis.max);
  }
}

describe('paddedAxis', () => {
  it('empty / all-non-finite input falls back to a safe default axis', () => {
    expect(paddedAxis([])).toEqual({ min: 0, max: 1, interval: 0.2 });
    expect(paddedAxis([NaN, Infinity, -Infinity])).toEqual({ min: 0, max: 1, interval: 0.2 });
  });

  it('normal spans cover the data with a nice interval', () => {
    const values = [0.02, 0.05, 0.08, 0.11, 0.14];
    expectRepresentable(paddedAxis(values), values);
  });

  it('single value (zero variance) still yields a visible slot', () => {
    const axis = paddedAxis([0.08]);
    expectRepresentable(axis, [0.08]);
    expect(axis.min).toBeLessThan(0.08);
    expect(axis.max).toBeGreaterThan(0.08);
  });

  it('zero variance at exactly zero', () => {
    expectRepresentable(paddedAxis([0, 0, 0]), [0]);
  });

  it('extremely narrow distribution around a nonzero center stays renderable', () => {
    const values = Array.from({ length: 50 }, (_, i) => 0.08 + (i - 25) * 1e-13);
    const axis = paddedAxis(values);
    expectRepresentable(axis, values);
    // padding must be magnitude-relative, not swallowed by an absolute epsilon
    expect(axis.max - axis.min).toBeLessThan(1e-6);
  });

  it('near-noise-floor magnitudes never produce a sub-precision interval', () => {
    const values = [1e-25, 2e-25, 3e-25];
    expectRepresentable(paddedAxis(values), values);
    const tiny = [1e-30, 1e-30];
    expectRepresentable(paddedAxis(tiny), tiny);
  });

  it('large-magnitude narrow spans (boundary pile-up at a big bound)', () => {
    const values = Array.from({ length: 30 }, (_, i) => 1e6 + i * 1e-4);
    expectRepresentable(paddedAxis(values), values);
  });

  it('negative values and mixed signs are covered', () => {
    const values = [-0.5, -0.1, 0.2];
    expectRepresentable(paddedAxis(values), values);
  });

  it('extras (estimate / CI reference points) are included in the range', () => {
    const values = [1, 2, 3];
    const axis = paddedAxis(values, [10, -5]);
    expectRepresentable(axis, [...values, 10, -5]);
  });

  it('non-finite entries are ignored, finite ones still covered', () => {
    const axis = paddedAxis([NaN, 3, Infinity, 4]);
    expectRepresentable(axis, [3, 4]);
  });

  it('handles 100k values without spread-argument overflow', () => {
    const values = Array.from({ length: 100000 }, (_, i) => i / 100000);
    const axis = paddedAxis(values);
    expect(axis.min).toBeLessThanOrEqual(0);
    expect(axis.max).toBeGreaterThanOrEqual(0.99999);
    expect(axis.interval).toBeGreaterThanOrEqual(MIN_RENDERABLE_INTERVAL);
  });
});