import { describe, expect, it } from 'vitest';
import { choleskyLogDet, symmetricEigenvaluesNormalized } from './fisherDiagnostics';

function expectClose(actual: number, expected: number, relTol: number): void {
  const scale = Math.max(Math.abs(expected), 1e-300);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * scale);
}

describe('symmetricEigenvaluesNormalized — independent 3×3 verification', () => {
  it('matches closed-form eigenvalues of the tridiagonal [2,1;1,2,1;0,1,2] matrix', () => {
    // Normalized by alpha=2: eigenvalues of the raw matrix are 2-sqrt(2), 2, 2+sqrt(2).
    const a = [
      [1, 0.5, 0],
      [0.5, 1, 0.5],
      [0, 0.5, 1],
    ];
    const ev = symmetricEigenvaluesNormalized(a);
    const expected = [(2 - Math.SQRT2) / 2, 1, (2 + Math.SQRT2) / 2];
    expect(ev.length).toBe(3);
    for (let i = 0; i < 3; i++) expectClose(ev[i], expected[i], 1e-12);
    // Spectral condition number from the closed form.
    expectClose(ev[2] / ev[0], (2 + Math.SQRT2) / (2 - Math.SQRT2), 1e-12);
  });

  it('satisfies spectral invariants (trace / minor sum / determinant) on a full 3×3', () => {
    const raw = [
      [4, 2, 1],
      [2, 5, 2],
      [1, 2, 6],
    ];
    const alpha = 6;
    const a = raw.map((row) => row.map((x) => x / alpha));
    const ev = symmetricEigenvaluesNormalized(a);
    // Invariants of the raw matrix: trace=15, sum of principal 2x2 minors=65, det=83.
    const sum = ev[0] + ev[1] + ev[2];
    const pairSum = ev[0] * ev[1] + ev[0] * ev[2] + ev[1] * ev[2];
    const prod = ev[0] * ev[1] * ev[2];
    expectClose(sum * alpha, 15, 1e-12);
    expectClose(pairSum * alpha * alpha, 65, 1e-12);
    expectClose(prod * alpha ** 3, 83, 1e-12);
    expect(ev[0]).toBeGreaterThan(0);
  });

  it('returns exact power-of-two eigenvalues for a diagonal matrix (kappa boundary basis)', () => {
    const a = [
      [2 ** -26, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const ev = symmetricEigenvaluesNormalized(a);
    expect(ev[0]).toBe(2 ** -26);
    expect(ev[1]).toBe(1);
    expect(ev[2]).toBe(1);
    expect(ev[2] / ev[0]).toBe(2 ** 26);
  });

  it('resolves a zero eigenvalue for a singular 3×3 (rank-deficient basis)', () => {
    const a = [
      [1, 0, 0],
      [0, 0.5, 0],
      [0, 0, 0],
    ];
    const ev = symmetricEigenvaluesNormalized(a);
    expect(ev[0]).toBe(0);
    expectClose(ev[1], 0.5, 1e-14);
    expectClose(ev[2], 1, 1e-14);
  });
});

describe('choleskyLogDet — positive definite, singular and indefinite inputs', () => {
  it('matches ln(det) for the tridiagonal 3×3 (det = 4)', () => {
    const a = [
      [2, 1, 0],
      [1, 2, 1],
      [0, 1, 2],
    ];
    const ld = choleskyLogDet(a);
    expect(ld).not.toBeNull();
    if (ld !== null) expectClose(ld, Math.log(4), 1e-12);
  });

  it('matches ln(det) for a full coupled 3×3 (det = 83, Sarrus)', () => {
    const a = [
      [4, 2, 1],
      [2, 5, 2],
      [1, 2, 6],
    ];
    const det =
      a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
      a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
      a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    expect(det).toBe(83);
    const ld = choleskyLogDet(a);
    expect(ld).not.toBeNull();
    if (ld !== null) expectClose(ld, Math.log(83), 1e-12);
  });

  it('returns null (never a fake finite value) for singular matrices', () => {
    expect(choleskyLogDet([[1, 1], [1, 1]])).toBeNull();
    expect(
      choleskyLogDet([
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 0],
      ]),
    ).toBeNull();
    expect(choleskyLogDet([[0]])).toBeNull();
  });

  it('returns null for indefinite matrices (negative pivot, no ridge added)', () => {
    expect(choleskyLogDet([[1, 2], [2, 1]])).toBeNull();
  });

  it('handles extreme positive-definite scales without overflow (log-domain accumulation)', () => {
    const tiny = choleskyLogDet([[1e-300]]);
    const huge = choleskyLogDet([[1e300]]);
    expect(tiny).not.toBeNull();
    expect(huge).not.toBeNull();
    if (tiny !== null) expectClose(tiny, Math.log(1e-300), 1e-12);
    if (huge !== null) expectClose(huge, Math.log(1e300), 1e-12);
  });
});