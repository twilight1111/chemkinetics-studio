import { describe, expect, it } from 'vitest';
import { modelJacobian, numericalJacobian } from './jacobian';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import type { KineticModel } from '../types/model';

/** Mixed absolute/relative tolerance for sensitivity entries near zero. */
function expectClose(a: number, b: number, rel = 1e-5, abs = 1e-12) {
  expect(Math.abs(a - b)).toBeLessThanOrEqual(rel * Math.max(Math.abs(a), Math.abs(b)) + abs);
}

/** Independent reference: central differences with a much smaller step. */
function referenceJacobian(
  model: KineticModel,
  t: number,
  y0: readonly number[],
  params: readonly number[],
): number[][] {
  const analytical = model.analytical;
  if (!analytical) throw new Error('reference needs analytical');
  const nS = model.species.length;
  const nP = model.parameters.length;
  const out = Array.from({ length: nS }, () => new Array<number>(nP).fill(0));
  for (let j = 0; j < nP; j++) {
    const h = Math.max(Math.abs(params[j]) * 1e-7, 1e-9);
    const pp = [...params];
    const pm = [...params];
    pp[j] += h;
    pm[j] -= h;
    const yp = analytical(t, y0, pp);
    const ym = analytical(t, y0, pm);
    for (let i = 0; i < nS; i++) out[i][j] = (yp[i] - ym[i]) / (2 * h);
  }
  return out;
}

/**
 * Numerical-vs-numerical comparison: central differences carry an absolute
 * roundoff floor ~eps*|y|/h (≈1e-8 for |y|~1, h~1e-8), so entries whose true
 * sensitivity is below ~1e-6 cannot be resolved to 1e-12 absolute. The 1e-7
 * absolute floor encodes that error model; resolved entries still must agree
 * to 1e-4 relative. Analytical-vs-numerical tests keep the strict 1e-12 floor.
 */
function expectNumericClose(a: number, b: number) {
  expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-4 * Math.max(Math.abs(a), Math.abs(b)) + 1e-7);
}

describe('firstOrderDecay analytical Jacobian', () => {
  const analytical = firstOrderDecay.jacobian;
  if (!analytical) throw new Error('missing jacobian');

  it('matches central differences across orders of magnitude of k', () => {
    const y0 = [1, 0];
    for (const k of [1e-6, 1e-3, 0.1, 1, 100]) {
      for (const t of [0.5, 5, 60]) {
        const exact = analytical(t, y0, [k]);
        const numeric = numericalJacobian(firstOrderDecay, t, y0, [k]);
        for (let i = 0; i < 2; i++) {
          expectClose(exact[i][0], numeric[i][0]);
        }
      }
    }
  });

  it('matches central differences with non-zero B0', () => {
    const y0 = [0.8, 0.2];
    for (const k of [0.05, 0.3]) {
      const exact = analytical(7, y0, [k]);
      const numeric = numericalJacobian(firstOrderDecay, 7, y0, [k]);
      for (let i = 0; i < 2; i++) expectClose(exact[i][0], numeric[i][0]);
    }
  });

  it('is exactly zero at t = 0 (solution equals y0 for every k)', () => {
    const exact = analytical(0, [1, 0], [0.1]);
    const numeric = numericalJacobian(firstOrderDecay, 0, [1, 0], [0.1]);
    for (const j of [exact, numeric]) {
      for (let i = 0; i < 2; i++) expect(j[i][0] === 0).toBe(true);
    }
  });

  it('conserves mass: dA/dk + dB/dk = 0', () => {
    for (const t of [0.1, 3, 50]) {
      const j = analytical(t, [1, 0], [0.2]);
      expect(Math.abs(j[0][0] + j[1][0])).toBeLessThanOrEqual(1e-15);
    }
  });

  it('has the closed form dA/dk = -t*A(t)', () => {
    const t = 4;
    const k = 0.3;
    const a = Math.exp(-k * t);
    const j = analytical(t, [1, 0], [k]);
    expect(j[0][0]).toBeCloseTo(-t * a, 14);
    expect(j[1][0]).toBeCloseTo(t * a, 14);
  });
});

describe('consecutiveFirstOrder numerical Jacobian (fallback)', () => {
  it('has no analytical Jacobian declared and uses the numerical fallback', () => {
    expect(consecutiveFirstOrder.jacobian).toBeUndefined();
    const fn = modelJacobian(consecutiveFirstOrder);
    const j = fn(5, [1, 0, 0], [0.1, 0.05]);
    const ref = referenceJacobian(consecutiveFirstOrder, 5, [1, 0, 0], [0.1, 0.05]);
    for (let i = 0; i < 3; i++) {
      for (let p = 0; p < 2; p++) expectNumericClose(j[i][p], ref[i][p]);
    }
  });

  it('matches a finer-step reference for separated scales k1=100, k2=0.01', () => {
    const y0 = [1, 0, 0];
    const params = [100, 0.01];
    for (const t of [0.01, 0.5, 20]) {
      const j = numericalJacobian(consecutiveFirstOrder, t, y0, params);
      const ref = referenceJacobian(consecutiveFirstOrder, t, y0, params);
      for (let i = 0; i < 3; i++) {
        for (let p = 0; p < 2; p++) expectNumericClose(j[i][p], ref[i][p]);
      }
    }
  });

  it('matches a finer-step reference for reversed scales k1=0.01, k2=100', () => {
    const y0 = [1, 0, 0];
    const params = [0.01, 100];
    for (const t of [0.5, 10, 200]) {
      const j = numericalJacobian(consecutiveFirstOrder, t, y0, params);
      const ref = referenceJacobian(consecutiveFirstOrder, t, y0, params);
      for (let i = 0; i < 3; i++) {
        for (let p = 0; p < 2; p++) expectNumericClose(j[i][p], ref[i][p]);
      }
    }
  });

  it('is stable near the degenerate point k1 = k2 and near-zero k2', () => {
    const y0 = [1, 0, 0];
    const cases: [number, number][] = [
      [0.1, 0.1],
      [0.1, 0.1 * (1 + 1e-10)],
      [0.1, 1e-9],
      [1e-9, 0.1],
    ];
    for (const params of cases) {
      const t = 10;
      const j = numericalJacobian(consecutiveFirstOrder, t, y0, params);
      const ref = referenceJacobian(consecutiveFirstOrder, t, y0, params);
      for (let i = 0; i < 3; i++) {
        for (let p = 0; p < 2; p++) {
          expect(Number.isFinite(j[i][p])).toBe(true);
          expectNumericClose(j[i][p], ref[i][p]);
        }
      }
    }
  });

  it('conserves mass: sum of species sensitivities is zero for each parameter', () => {
    const j = numericalJacobian(consecutiveFirstOrder, 6, [1, 0, 0], [0.2, 0.05]);
    for (let p = 0; p < 2; p++) {
      // Roundoff floor of central differences: ~eps*|y|/h per entry.
      expect(Math.abs(j[0][p] + j[1][p] + j[2][p])).toBeLessThanOrEqual(1e-7);
    }
  });
});

describe('solver-based fallback for models without analytical solution', () => {
  const rhsOnly: KineticModel = {
    id: 'rhs-only-decay',
    name: 'rhs only',
    description: 'test model without analytical solution',
    species: ['A', 'B'],
    parameters: [{ id: 'k', label: 'k', unit: 's⁻¹', initial: 0.1, lower: 1e-6, upper: 1e3 }],
    rhs: (_t, y, p) => [-p[0] * y[0], p[0] * y[0]],
  };

  it('integrates the ODE and matches the known sensitivity -t*A, t*A', () => {
    const t = 5;
    const k = 0.2;
    const a = Math.exp(-k * t);
    const j = numericalJacobian(rhsOnly, t, [1, 0], [k]);
    // Accuracy limited by the ODE solve (rtol 1e-12) inside the difference.
    expectClose(j[0][0], -t * a, 1e-5);
    expectClose(j[1][0], t * a, 1e-5);
  });

  it('modelJacobian returns the declared analytical function when present', () => {
    expect(modelJacobian(firstOrderDecay)).toBe(firstOrderDecay.jacobian);
  });
});