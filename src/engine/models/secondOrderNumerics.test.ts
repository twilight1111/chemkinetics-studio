/**
 * Unit tests for the shared second-order arithmetic helper (P5-2).
 *
 * The reference for each ordinary case is either an exact binary product or a
 * hand-picked extreme whose outcome is proven by IEEE range arguments; the
 * helper must never mask a truly unrepresentable product. No production model
 * is imported here.
 *
 * Pre-registered tolerance: REL = 2e-16 (one rounded multiply on either side
 * is at most 1 ulp), plus exact assertions where the product is binary-exact.
 */
import { describe, expect, it } from 'vitest';

import { stableTripleProduct } from './secondOrderNumerics';

const REL = 2e-16;

function expectRelative(actual: number, ref: number, label: string): void {
  expect(Number.isFinite(actual), `${label}: finite`).toBe(true);
  expect(Math.abs(actual - ref), `${label}: |err| <= ${REL}*|ref|`).toBeLessThanOrEqual(
    REL * Math.abs(ref),
  );
}

describe('stableTripleProduct (P5-2)', () => {
  it('returns exact zero when any factor is zero, without overflowing the pair', () => {
    expect(stableTripleProduct(0, 1e200, 1e200)).toBe(0);
    expect(stableTripleProduct(1e200, 0, 1e200)).toBe(0);
    expect(stableTripleProduct(1e200, 1e200, 0)).toBe(0);
    expect(stableTripleProduct(0, 0, 0)).toBe(0);
  });

  it('ordinary products are exact or within one ulp', () => {
    expect(stableTripleProduct(0.5, 0.25, 0.125)).toBe(0.015625);
    expect(stableTripleProduct(1, 2, 3)).toBe(6);
    expectRelative(stableTripleProduct(1.5, 2.25, 0.75), 1.5 * 2.25 * 0.75, '1.5*2.25*0.75');
    expectRelative(stableTripleProduct(2.5, 1e-3, 1e4), 25, '2.5*1e-3*1e4');
  });

  it('avoids a spurious overflow when the true triple product is representable', () => {
    // (1e200*1e200) overflows, (1e200*1e-200) = 1 does not.
    const v1 = stableTripleProduct(1e200, 1e200, 1e-200);
    expect(Number.isFinite(v1)).toBe(true);
    expectRelative(v1, 1e200, '1e200*1e200*1e-200');
    // (1e308*2) overflows, (1e308*0.5) = 5e307 does not.
    const v2 = stableTripleProduct(1e308, 2, 0.5);
    expect(Number.isFinite(v2)).toBe(true);
    expectRelative(v2, 1e308, '1e308*2*0.5');
    // Pair underflow would give 0 here; the true product is representable.
    const v3 = stableTripleProduct(1e-160, 1e-160, 1e160);
    expectRelative(v3, 1e-160, '1e-160*1e-160*1e160');
    const v4 = stableTripleProduct(1e-300, 1e-300, 1e300);
    expectRelative(v4, 1e-300, '1e-300*1e-300*1e300');
  });

  it('reports honest +Infinity only when the true product exceeds the double range', () => {
    expect(stableTripleProduct(1e200, 1e200, 1e200)).toBe(Number.POSITIVE_INFINITY);
    expect(stableTripleProduct(1e308, 1e308, 2)).toBe(Number.POSITIVE_INFINITY);
  });

  it('returns correctly rounded zero when the true product underflows', () => {
    expect(stableTripleProduct(1e-200, 1e-200, 1e-200)).toBe(0);
    expect(stableTripleProduct(1e-160, 1e-160, 1e-160)).toBe(0);
    // One subnormal spacing times a large factor stays representable.
    const v = stableTripleProduct(Number.MIN_VALUE, 1e308, 1);
    expectRelative(v, Number.MIN_VALUE * 1e308, 'MIN_VALUE*1e308*1');
    expect(v).toBeGreaterThan(0);
  });

  it('is stable under factor permutation (within one rounded multiply)', () => {
    const cases: Array<[number, number, number]> = [
      [1e200, 1e200, 1e-200],
      [1e-160, 1e-160, 1e160],
      [0.3, 2.5, 7],
      [1e308, 0.5, 2],
    ];
    for (const [a, b, c] of cases) {
      const ref = stableTripleProduct(a, b, c);
      expectRelative(stableTripleProduct(b, c, a), ref, `permutation ${b},${c},${a}`);
      expectRelative(stableTripleProduct(c, a, b), ref, `permutation ${c},${a},${b}`);
    }
  });
});