/**
 * P5-1 S2 scientific validation for parallelFirstOrder (M2).
 *
 * The model object is imported DIRECTLY (no registry — registration is S3).
 * Independent references (never the production formula re-spelled as the sole
 * evidence):
 *  - Group B: hand-derived closed forms from separate ODE derivations
 *    (channel symmetry for k1=k2, single-exponential mass balance for zero
 *    rates, exact constants for A0=0, hand-computed long-time branching
 *    limits with non-zero B0/C0).
 *  - Group C: DOPRI5 time integration of the hand-written mass-action rhs,
 *    two accuracy tiers + convergence consistency. Local rtol is NOT treated
 *    as a global error guarantee; actual solver settings/steps are recorded.
 *  - Group D: (1) scale-aware finite differences of `analytical` (central,
 *    step never crosses a negative rate; one-sided at zero rates) and
 *    (2) a 9-dimensional augmented sensitivity ODE dS/dt = f_y*S + f_theta,
 *    S(0)=0, constructed by hand from mass action — NOT from the production
 *    jacobian.
 *  - Group E: independent short-time Taylor expansion, hand-derived long-time
 *    limits with tiny-but-representable values (including the mandated
 *    k1 >> k2 tiny dB/dk1 case), exact zero-rate branches, subnormal
 *    correctly-rounded-zero evidence with an independent magnitude bound.
 *  - Group F: function-level identifiability invariants only (no fitModel /
 *    fitQuality / Bootstrap / FIM / samplingManager gating — those are S4/S5).
 *
 * PRE-REGISTERED tolerances (frozen before the first run; identical rationale
 * to the M1 suite, scale bound adapted to M2):
 *  - REL_STRICT = 1e-13 (analytic special cases / stress limits): short
 *    chains of correctly-rounded ops on both sides.
 *  - ATOL_T = 1e-14 * T: reference-side cancellation floor (symmetry form).
 *  - DOPRI tiers: T1 {rtol:1e-8, atol:1e-11}, T2 {rtol:1e-10, atol:1e-13},
 *    maxSteps 20000, non-stiff cases only (lam <= 2.5, t <= 20).
 *    Global gates: T1 |err| <= 1e-5*|ref| + 1e-8; T2 <= 1e-7*|ref| + 1e-10.
 *    Consistency: err_T2 <= err_T1 + 1e-12.
 *  - Augmented ODE: {rtol:1e-10, atol:1e-13}, maxSteps 50000; gate
 *    |J - S| <= 1e-6*|S| + 1e-9*S_scale with S_scale = A0*t*(1+lam*t).
 *    Every M2 sensitivity carries the factor A0, and |dB/dk1| <=
 *    A0*(t + k2*t^2/2) <= S_scale, so this is a proven per-point bound —
 *    never one blanket absolute tolerance.
 *  - Finite differences: h = 6e-6 * max(|p_j|, 1e-2); central h capped at
 *    p_j/2 (rates stay > 0); forward one-sided at p_j = 0. Gates: central
 *    1e-7*|J| + 1e-8*S_scale; one-sided 1e-5*|J| + 1e-5*S_scale (O(h)
 *    truncation). Tiny long-time entries are checked in group E at 1e-13
 *    relative against hand-derived limits, not against these atol floors.
 *  - Conservation (3-term sums cannot cancel exactly in floating point):
 *    rhs |sum| <= 4*eps*lam*A; analytical |A+B+C-T| <= 8*eps*T; jacobian
 *    column sums <= 8*eps*S_scale. M1's two-term flux form is exactly
 *    conservative; M2's three-term form is conservative to rounding, and
 *    that distinction is asserted honestly rather than forced to exactness.
 *  - Subnormal evidence (E6): one subnormal spacing (Number.MIN_VALUE) or a
 *    proven correctly-rounded zero (true magnitude < half a spacing).
 *
 * Every comparison asserts finiteness AND its bound AT THE POINT (record);
 * the final statistics test only reports coverage/maxima and is not a
 * precision gate. Negative controls prove the recorder rejects NaN and
 * rejects a 1e-12 relative deviation under the 1e-13 gate.
 *
 * Domain categories (S2 §5): ordinary scientific domain; extreme stress
 * domain (tiny representable concentrations, extreme ratios, zero-rate
 * guards); honest overflow when the TRUE value is unrepresentable (E5); and
 * the documented shared-function limit: when |phiPrime| itself overflows
 * (lam <~ 1e-154 with large t), k*phiPrime products can be non-finite even
 * if the true product is representable — E4 exercises only the exact zero
 * branches there and the limitation is reported, not masked.
 */
import { describe, expect, it } from 'vitest';

import { integrateDopri5, type Dopri5Settings } from '../solver/dopri5';
import type { RhsFunction } from '../types/model';
import type { SolverResult } from '../types/solver';
import { parallelFirstOrder as model } from './parallelFirstOrder';

const EPS = Number.EPSILON;
const MIN_NORMAL = 2.2250738585072014e-308;
const REL_STRICT = 1e-13;
const ATOL_T = 1e-14;
const ODE_T1: Dopri5Settings = { rtol: 1e-8, atol: 1e-11, maxSteps: 20000 };
const ODE_T2: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 20000 };
const AUG_SETTINGS: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 50000 };
const FD_STEP_REL = 6e-6;
const FD_PARAM_FLOOR = 1e-2;

const analytical = model.analytical;
const jacobian = model.jacobian;
if (!analytical || !jacobian) throw new Error('M2 must expose analytical and jacobian');

interface Bucket {
  n: number;
  maxAbs: number;
  maxAbsLabel: string;
  maxRel: number;
  maxRelLabel: string;
}
const buckets = new Map<string, Bucket>();
const solverRuns: string[] = [];

function record(
  group: string,
  actual: number,
  ref: number,
  rel: number,
  atol: number,
  label: string,
): void {
  expect(Number.isFinite(actual), `${label}: actual finite`).toBe(true);
  expect(Number.isFinite(ref), `${label}: reference finite`).toBe(true);
  const diff = Math.abs(actual - ref);
  expect(Number.isFinite(diff), `${label}: error finite`).toBe(true);
  expect(diff, `${label}: |err| <= ${rel}*|ref| + ${atol}`).toBeLessThanOrEqual(
    rel * Math.abs(ref) + atol,
  );
  const b = buckets.get(group) ?? { n: 0, maxAbs: 0, maxAbsLabel: '', maxRel: 0, maxRelLabel: '' };
  b.n++;
  if (diff > b.maxAbs) {
    b.maxAbs = diff;
    b.maxAbsLabel = label;
  }
  if (Math.abs(ref) > 0) {
    const relErr = diff / Math.abs(ref);
    if (relErr > b.maxRel) {
      b.maxRel = relErr;
      b.maxRelLabel = label;
    }
  }
  buckets.set(group, b);
}

function integrate(
  rhs: RhsFunction,
  y0: readonly number[],
  p: readonly number[],
  times: number[],
  settings: Dopri5Settings,
  tag: string,
): SolverResult {
  const res = integrateDopri5({ rhs, t0: 0, y0: [...y0], params: [...p] }, times, settings);
  expect(res.ok, `${tag}: DOPRI5 succeeded`).toBe(true);
  if (!res.ok) throw new Error(`${tag}: ${res.error.code} ${res.error.message}`);
  expect(res.value.y.length, `${tag}: all output times hit`).toBe(times.length);
  expect(res.value.steps, `${tag}: steps within budget`).toBeLessThan(settings.maxSteps);
  solverRuns.push(
    `${tag}: rtol=${settings.rtol} atol=${settings.atol} maxSteps=${settings.maxSteps} steps=${res.value.steps}`,
  );
  return res.value;
}

/** Proven bound on |dy_i/dk_j| for M2: A0*t*(1 + lam*t). */
function sensScale(t: number, y0: readonly number[], p: readonly number[]): number {
  return y0[0] * t * (1 + (p[0] + p[1]) * t);
}

const fdColumn = (t: number, y0: readonly number[], p: readonly number[], j: number): number[] => {
  const pj = p[j];
  const h0 = FD_STEP_REL * Math.max(Math.abs(pj), FD_PARAM_FLOOR);
  if (pj > 0) {
    const h = Math.min(h0, pj / 2);
    const pp = [...p];
    const pm = [...p];
    pp[j] = pj + h;
    pm[j] = pj - h;
    const yp = analytical(t, y0, pp);
    const ym = analytical(t, y0, pm);
    return yp.map((v, i) => (v - ym[i]) / (2 * h));
  }
  const pp = [...p];
  pp[j] = h0;
  const yp = analytical(t, y0, pp);
  const yb = analytical(t, y0, p);
  return yp.map((v, i) => (v - yb[i]) / h0);
}

/**
 * Augmented sensitivity system, derived by hand from mass action:
 * f = (-(k1+k2)*A, k1*A, k2*A);
 * f_y rows: [-lam, 0, 0], [k1, 0, 0], [k2, 0, 0];
 * f_k1 = (-A, +A, 0); f_k2 = (-A, 0, +A).
 * z = [A, B, C, dA/dk1, dB/dk1, dC/dk1, dA/dk2, dB/dk2, dC/dk2].
 * No production jacobian is used anywhere in this reference.
 */
const augRhs: RhsFunction = (_t, z, p) => {
  const k1 = p[0];
  const k2 = p[1];
  const lam = k1 + k2;
  const a = z[0];
  const s1a = z[3];
  const s2a = z[6];
  return [
    -lam * a,
    k1 * a,
    k2 * a,
    -lam * s1a - a,
    k1 * s1a + a,
    k2 * s1a,
    -lam * s2a - a,
    k1 * s2a,
    k2 * s2a + a,
  ];
};

describe('parallelFirstOrder (P5-1 S2 M2)', () => {
  describe('A: interface and physical structure', () => {
    it('A1: metadata, species row order, parameter column order', () => {
      expect(model.id).toBe('parallel-first-order');
      expect(model.name).toContain('平行一级反应');
      expect(model.species).toEqual(['A', 'B', 'C']);
      expect(model.parameters.map((s) => s.id)).toEqual(['k1', 'k2']);
      for (const spec of model.parameters) {
        expect(spec.unit).toBe('s⁻¹');
        expect(spec.lower).toBe(1e-6);
        expect(spec.upper).toBe(1e3);
        expect(spec.logScale).toBe(true);
      }
      expect(model.parameters[0].initial).toBe(0.1);
      expect(model.parameters[1].initial).toBe(0.05);
      expect(model.description).toContain('守恒');
      expect(model.description).toContain('k₁+k₂');
      expect(model.description).toContain('固定');
    });

    it('A2: rhs matches independent hand calculation (exact binary literals)', () => {
      // lam*A = 0.375*0.5 = 0.1875; k1*A = 0.125; k2*A = 0.0625.
      expect(model.rhs(0, [0.5, 0.25, 0.125], [0.25, 0.125])).toEqual([-0.1875, 0.125, 0.0625]);
      expect(model.rhs(7, [0.5, 0.25, 0.125], [0.25, 0.125])).toEqual([-0.1875, 0.125, 0.0625]);
    });

    it('A3: t = 0 returns the initial state exactly', () => {
      const ics = [
        [1, 0, 0],
        [0.4, 0.3, 0.3],
        [0, 0, 0],
        [0, 0.5, 0.5],
        [1e-290, 0, 0],
      ];
      const ps = [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ];
      for (const y0 of ics) {
        for (const p of ps) {
          const y = analytical(0, y0, p);
          for (let i = 0; i < 3; i++) {
            expect(y[i] === y0[i], `A3 species ${i}: y0=${y0} p=${p}`).toBe(true);
          }
        }
      }
    });

    it('A4: t = 0 jacobian is exactly zero (signed zeros allowed)', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ]) {
        for (const y0 of [
          [0.4, 0.3, 0.3],
          [0, 0.5, 0.5],
        ]) {
          for (const row of jacobian(0, y0, p)) {
            for (const v of row) expect(v === 0, `A4: p=${p}`).toBe(true);
          }
        }
      }
    });

    it('A5: concentrations stay finite and non-negative on a stress grid', () => {
      const rates = [0, 1e-6, 0.05, 0.3, 1e3];
      const ics = [
        [1, 0, 0],
        [0.4, 0.3, 0.3],
        [0, 0, 0],
        [0, 0.5, 0.5],
        [1e-290, 0, 0],
      ];
      const times = [0, 1e-8, 0.1, 1, 10, 1e3];
      for (const k1 of rates) {
        for (const k2 of rates) {
          for (const y0 of ics) {
            for (const t of times) {
              const y = analytical(t, y0, [k1, k2]);
              for (let i = 0; i < 3; i++) {
                expect(Number.isFinite(y[i]), `A5 finite: k1=${k1} k2=${k2} t=${t}`).toBe(true);
                expect(y[i] >= 0, `A5 non-negative: k1=${k1} k2=${k2} t=${t}`).toBe(true);
              }
            }
          }
        }
      }
    });

    it('A6: rhs and analytical conserve A+B+C to rounding (3-term sums)', () => {
      const cases: Array<[number[], number[]]> = [
        [[1, 0, 0], [0.3, 0.1]],
        [[0.4, 0.3, 0.3], [1e-6, 1e3]],
        [[0.2, 0.8, 0], [0, 0.2]],
        [[1e-290, 1e-290, 1e-290], [1e3, 1e-6]],
      ];
      for (const [y0, p] of cases) {
        const total = y0[0] + y0[1] + y0[2];
        const lam = p[0] + p[1];
        for (const t of [0, 0.1, 1, 10, 1e3]) {
          const y = analytical(t, y0, p);
          const f = model.rhs(t, y, p);
          expect(Math.abs(f[0] + f[1] + f[2]), `A6 rhs: t=${t} p=${p}`).toBeLessThanOrEqual(
            4 * EPS * lam * y[0],
          );
          expect(Math.abs(y[0] + y[1] + y[2] - total), `A6 analytical: t=${t}`).toBeLessThanOrEqual(
            8 * EPS * total,
          );
        }
      }
    });

    it('A7: jacobian column sums are zero to rounding (conservation)', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0.2],
        [1e3, 1e-6],
        [0, 0],
      ]) {
        for (const t of [0, 0.5, 2, 50]) {
          const y0 = [0.4, 0.3, 0.3];
          const j = jacobian(t, y0, p);
          const bound = 8 * EPS * sensScale(t, y0, p);
          expect(Math.abs(j[0][0] + j[1][0] + j[2][0]), `A7 col k1: t=${t} p=${p}`).toBeLessThanOrEqual(bound);
          expect(Math.abs(j[0][1] + j[1][1] + j[2][1]), `A7 col k2: t=${t} p=${p}`).toBeLessThanOrEqual(bound);
        }
      }
    });

    it('A8: time derivative of analytical matches rhs (central difference)', () => {
      const t = 2;
      const h = 1e-5;
      const y0 = [0.8, 0.1, 0.1];
      const p = [0.7, 0.2];
      const plus = analytical(t + h, y0, p);
      const minus = analytical(t - h, y0, p);
      const f = model.rhs(t, analytical(t, y0, p), p);
      for (let i = 0; i < 3; i++) {
        record('A8-dfdt', (plus[i] - minus[i]) / (2 * h), f[i], 1e-6, 1e-8, `A8 species ${i}`);
      }
    });
  });

  describe('B: independent analytic special cases', () => {
    it('B1: k1 = k2 — channel symmetry, B = B0 + (A0 - A)/2, B - C constant', () => {
      for (const k of [0.05, 0.3, 2]) {
        for (const y0 of [
          [1, 0, 0],
          [0.4, 0.3, 0.3],
        ]) {
          const total = y0[0] + y0[1] + y0[2];
          for (const t of [0.1, 1, 5, 20]) {
            const y = analytical(t, y0, [k, k]);
            const aRef = y0[0] * Math.exp(-2 * k * t);
            const half = (y0[0] - aRef) / 2;
            record('B-special', y[0], aRef, REL_STRICT, ATOL_T * total, `B1 A k=${k} t=${t} y0=${y0}`);
            record('B-special', y[1], y0[1] + half, REL_STRICT, ATOL_T * total, `B1 B k=${k} t=${t} y0=${y0}`);
            record('B-special', y[2], y0[2] + half, REL_STRICT, ATOL_T * total, `B1 C k=${k} t=${t} y0=${y0}`);
            expect(Math.abs(y[1] - y[2] - (y0[1] - y0[2])), `B1 B-C drift t=${t}`).toBeLessThanOrEqual(
              4 * EPS * total,
            );
          }
        }
      }
    });

    it('B2: k1 = 0 — B exactly constant, C = C0 + A0(1 - e^(-k2 t))', () => {
      for (const k2 of [1e-6, 0.05, 0.3, 10]) {
        for (const y0 of [
          [1, 0, 0],
          [0.4, 0.3, 0.3],
          [0, 0.5, 0.5],
        ]) {
          const total = y0[0] + y0[1] + y0[2];
          for (const t of [1e-3, 1, 20, 1e3]) {
            const y = analytical(t, y0, [0, k2]);
            expect(y[1] === y0[1], `B2 B constant k2=${k2} t=${t}`).toBe(true);
            const aRef = y0[0] * Math.exp(-k2 * t);
            const cRef = y0[2] + y0[0] * -Math.expm1(-k2 * t);
            record('B-special', y[0], aRef, REL_STRICT, ATOL_T * total, `B2 A k2=${k2} t=${t}`);
            record('B-special', y[2], cRef, REL_STRICT, ATOL_T * total, `B2 C k2=${k2} t=${t}`);
          }
        }
      }
    });

    it('B3: k2 = 0 — C exactly constant, B = B0 + A0(1 - e^(-k1 t))', () => {
      for (const k1 of [1e-6, 0.05, 0.3, 10]) {
        for (const y0 of [
          [1, 0, 0],
          [0.4, 0.3, 0.3],
        ]) {
          const total = y0[0] + y0[1] + y0[2];
          for (const t of [1e-3, 1, 20, 1e3]) {
            const y = analytical(t, y0, [k1, 0]);
            expect(y[2] === y0[2], `B3 C constant k1=${k1} t=${t}`).toBe(true);
            const aRef = y0[0] * Math.exp(-k1 * t);
            const bRef = y0[1] + y0[0] * -Math.expm1(-k1 * t);
            record('B-special', y[0], aRef, REL_STRICT, ATOL_T * total, `B3 A k1=${k1} t=${t}`);
            record('B-special', y[1], bRef, REL_STRICT, ATOL_T * total, `B3 B k1=${k1} t=${t}`);
          }
        }
      }
    });

    it('B4: k1 = k2 = 0 keeps concentrations exactly constant', () => {
      expect(analytical(1e6, [0.5, 0.25, 0.25], [0, 0])).toEqual([0.5, 0.25, 0.25]);
    });

    it('B5: A0 = 0 keeps every species exactly constant', () => {
      for (const t of [0, 1, 100, 1e6]) {
        for (const p of [
          [0.3, 0.1],
          [0, 0],
          [1e3, 1e-6],
        ]) {
          expect(analytical(t, [0, 0.5, 0.25], p), `B5 t=${t} p=${p}`).toEqual([0, 0.5, 0.25]);
        }
      }
    });

    it('B6: long-time limits with non-zero B0, C0 match hand-computed values', () => {
      // lam = 0.4, k1/lam = 0.75, k2/lam = 0.25 exactly.
      const y = analytical(500, [1, 0.2, 0.4], [0.3, 0.1]);
      record('B-special', y[0], 0, REL_STRICT, ATOL_T * 1.6, 'B6 A_inf');
      record('B-special', y[1], 0.95, REL_STRICT, ATOL_T * 1.6, 'B6 B_inf = 0.2 + 0.75');
      record('B-special', y[2], 0.65, REL_STRICT, ATOL_T * 1.6, 'B6 C_inf = 0.4 + 0.25');
      // Extreme ratio: nearly all mass ends in B.
      const y2 = analytical(50, [1, 0.2, 0.4], [1e3, 1e-6]);
      const lam = 1e3 + 1e-6;
      record('B-special', y2[1], 0.2 + (1e3 / lam) * 1, REL_STRICT, ATOL_T * 1.6, 'B6 B_inf ratio 1e9');
      record('B-special', y2[2], 0.4 + (1e-6 / lam) * 1, REL_STRICT, ATOL_T * 1.6, 'B6 C_inf ratio 1e9');
    });

    it('B7: long-time branching ratio (B_inf - B0)/(C_inf - C0) = k1/k2', () => {
      const cases: Array<[number, number]> = [
        [0.3, 0.1],
        [0.05, 0.2],
        [2, 0.5],
      ];
      for (const [k1, k2] of cases) {
        const y0 = [1, 0.2, 0.4];
        const y = analytical(500, y0, [k1, k2]);
        const ratio = (y[1] - y0[1]) / (y[2] - y0[2]);
        record('B-special', ratio, k1 / k2, REL_STRICT, 0, `B7 k1=${k1} k2=${k2}`);
      }
    });
  });

  describe('C: independent DOPRI5 integration (two tiers)', () => {
    it('C1: both tiers match analytical; tighter tier is consistently closer', () => {
      const times = [0.5, 1, 2, 5, 10, 20];
      const cases: Array<[number[], number[]]> = [
        [[0.3, 0.1], [1, 0, 0]],
        [[0.05, 0.05], [0.4, 0.3, 0.3]],
        [[2, 0.5], [1, 0.2, 0.1]],
        [[0, 0.2], [0.3, 0.7, 0]],
        [[0, 0], [0.3, 0.2, 0.5]],
      ];
      for (const [p, y0] of cases) {
        const tag = `p=${p} y0=${y0}`;
        const r1 = integrate(model.rhs, y0, p, times, ODE_T1, `C-T1 ${tag}`);
        const r2 = integrate(model.rhs, y0, p, times, ODE_T2, `C-T2 ${tag}`);
        for (let i = 0; i < times.length; i++) {
          const ref = analytical(times[i], y0, p);
          for (let k = 0; k < 3; k++) {
            const label = `C ${tag} t=${times[i]} species ${k}`;
            record('C-ode-t1', r1.y[i][k], ref[k], 1e-5, 1e-8, `${label} [T1]`);
            record('C-ode-t2', r2.y[i][k], ref[k], 1e-7, 1e-10, `${label} [T2]`);
            const e1 = Math.abs(r1.y[i][k] - ref[k]);
            const e2 = Math.abs(r2.y[i][k] - ref[k]);
            expect(e2, `${label}: tier-2 error <= tier-1 error + 1e-12`).toBeLessThanOrEqual(
              e1 + 1e-12,
            );
          }
        }
      }
    });
  });

  describe('D: jacobian independent references', () => {
    it('D1: scale-aware finite differences (no negative-rate crossing)', () => {
      const params = [
        [0.3, 0.1],
        [0.05, 0.05],
        [1e-6, 0.2],
        [0, 0.2],
        [0.3, 0],
        [0, 0],
        [2, 0.5],
      ];
      for (const p of params) {
        for (const y0 of [
          [1, 0, 0],
          [0.4, 0.3, 0.3],
        ]) {
          for (const t of [0.5, 2, 8]) {
            const j = jacobian(t, y0, p);
            const scale = sensScale(t, y0, p);
            for (let col = 0; col < 2; col++) {
              const fd = fdColumn(t, y0, p, col);
              const oneSided = p[col] === 0;
              const rel = oneSided ? 1e-5 : 1e-7;
              const atol = (oneSided ? 1e-5 : 1e-8) * scale;
              for (let row = 0; row < 3; row++) {
                record('D-fd', j[row][col], fd[row], rel, atol, `D1 t=${t} p=${p} y0=${y0} [${row},${col}]`);
              }
            }
          }
        }
      }
    });

    it('D2: augmented sensitivity ODE matches the physical-parameter jacobian', () => {
      const times = [0.5, 1, 2, 5, 8, 10];
      const cases: Array<[number[], number[]]> = [
        [[0.3, 0.1], [1, 0, 0]],
        [[0.05, 0.05], [0.4, 0.3, 0.3]],
        [[2, 0.5], [1, 0.2, 0.1]],
        [[0, 0.2], [0.3, 0.7, 0]],
        [[0.3, 0], [1, 0, 0]],
        [[0, 0], [0.4, 0.3, 0.3]],
      ];
      for (const [p, y0] of cases) {
        const z0 = [y0[0], y0[1], y0[2], 0, 0, 0, 0, 0, 0];
        const r = integrate(augRhs, z0, p, times, AUG_SETTINGS, `D-aug p=${p} y0=${y0}`);
        for (let i = 0; i < times.length; i++) {
          const t = times[i];
          const z = r.y[i];
          const j = jacobian(t, y0, p);
          const atol = 1e-9 * sensScale(t, y0, p);
          const label = `D2 t=${t} p=${p} y0=${y0}`;
          // Reference credibility: augmented concentrations must agree with
          // the (independently validated) analytical solution.
          const yRef = analytical(t, y0, p);
          for (let k = 0; k < 3; k++) {
            record('D-aug-y', z[k], yRef[k], 1e-7, 1e-10, `${label} species ${k}`);
          }
          for (let row = 0; row < 3; row++) {
            record('D-aug', j[row][0], z[3 + row], 1e-6, atol, `${label} row ${row} col k1`);
            record('D-aug', j[row][1], z[6 + row], 1e-6, atol, `${label} row ${row} col k2`);
          }
        }
      }
    });

    it('D3: negative controls — the recorder rejects NaN and gate violations', () => {
      expect(() => record('neg', NaN, 1, REL_STRICT, 0, 'neg NaN actual')).toThrow();
      expect(() => record('neg', 1, NaN, REL_STRICT, 0, 'neg NaN ref')).toThrow();
      expect(() => record('neg', 1 + 1e-12, 1, REL_STRICT, 0, 'neg 1e-12 vs 1e-13 gate')).toThrow();
      expect(buckets.has('neg')).toBe(false);
    });
  });

  describe('E: stability stress tests', () => {
    it('E1: small lam*t matches independent short-time Taylor expansion', () => {
      const k1 = 1e-8;
      const k2 = 2e-9;
      const lam = k1 + k2;
      const t = 1e-3;
      const y0 = [1, 0.5, 0.25];
      const a0 = y0[0];
      const y = analytical(t, y0, [k1, k2]);
      const a2 = a0 - lam * a0 * t + (lam * lam * a0 * t * t) / 2;
      const b2 = y0[1] + k1 * a0 * t - (k1 * lam * a0 * t * t) / 2;
      const c2 = y0[2] + k2 * a0 * t - (k2 * lam * a0 * t * t) / 2;
      const trunc = lam * lam * lam * a0 * t * t * t;
      record('E-stress', y[0], a2, 0, trunc + 8 * EPS * a0, 'E1 A');
      record('E-stress', y[1], b2, 0, trunc + 8 * EPS * y0[1], 'E1 B');
      record('E-stress', y[2], c2, 0, trunc + 8 * EPS * y0[2], 'E1 C');
    });

    it('E2: long time, k1 >> k2, tiny representable C_inf survives', () => {
      const k1 = 1e3;
      const k2 = 1e-6;
      const lam = k1 + k2;
      const y0 = [1e-290, 0, 0];
      const a0 = y0[0];
      const t = 50;
      const y = analytical(t, y0, [k1, k2]);
      record('E-stress', y[0], 0, REL_STRICT, 0, 'E2 A_inf = 0 (E underflows honestly)');
      record('E-stress', y[1], (k1 / lam) * a0, REL_STRICT, 0, 'E2 B_inf ~ 1e-290');
      record('E-stress', y[2], (k2 / lam) * a0, REL_STRICT, 0, 'E2 C_inf ~ 1e-299');
    });

    it('E3: tiny representable jacobian entries match long-time limits at 1e-13', () => {
      const k1 = 1e3;
      const k2 = 1e-6;
      const lam = k1 + k2;
      const t = 50;
      // Mandated case: k1 >> k2 makes dB/dk1 = A0*k2/lam^2 tiny (~1e-12 at A0=1).
      const j1 = jacobian(t, [1, 0, 0], [k1, k2]);
      const tinyB = (k2 / lam) * (1 / lam);
      expect(tinyB).toBeGreaterThanOrEqual(MIN_NORMAL);
      record('E-stress', j1[1][0], tinyB, REL_STRICT, 0, 'E3 dB/dk1 ~ 1e-12');
      record('E-stress', j1[1][1], -(k1 / lam) * (1 / lam), REL_STRICT, 0, 'E3 dB/dk2 ~ -1e-3');
      // Tiny-concentration variant: all entries stay normal doubles.
      const a0 = 1e-290;
      const j2 = jacobian(t, [a0, 0, 0], [k1, k2]);
      const tiny = (k2 / lam) * (a0 / lam);
      const big = (k1 / lam) * (a0 / lam);
      expect(tiny).toBeGreaterThanOrEqual(MIN_NORMAL);
      expect(big).toBeGreaterThanOrEqual(MIN_NORMAL);
      record('E-stress', j2[1][0], tiny, REL_STRICT, 0, 'E3 dB/dk1 ~ 1e-302');
      record('E-stress', j2[2][0], -tiny, REL_STRICT, 0, 'E3 dC/dk1 ~ -1e-302');
      record('E-stress', j2[1][1], -big, REL_STRICT, 0, 'E3 dB/dk2 ~ -1e-293');
      record('E-stress', j2[2][1], big, REL_STRICT, 0, 'E3 dC/dk2 ~ +1e-293');
    });

    it('E4: zero-rate exact branches survive an honestly-overflowed phiPrime', () => {
      // lam = 1e-200, t = 1e160: true phiPrime ~ -5e319 is unrepresentable
      // (honest -Infinity from the shared S1 function). Zero-factor terms
      // must NOT become 0*(-Inf) = NaN.
      const t = 1e160;
      const j = jacobian(t, [1, 0, 0], [1e-200, 0]);
      expect(j[0][0]).toBe(-1e160); // -A0*t*E, E = 1 exactly
      expect(j[0][1]).toBe(-1e160);
      expect(j[1][0]).toBe(1e160); // A0*(t*E - 0)
      expect(j[2][0] === 0).toBe(true); // A0*(k2 = 0 branch)
      const y = analytical(t, [1, 0, 0], [1e-200, 0]);
      expect(y[0]).toBe(1);
      expect(y[2] === 0).toBe(true);
      record('E-stress', y[1], 1e-200 * t, REL_STRICT, 0, 'E4 B ~ k1*A0*t');
      // A0 = 0 with the same overflowed phiPrime: exact zero jacobian.
      for (const row of jacobian(t, [0, 1, 1], [1e-200, 1e-200])) {
        for (const v of row) expect(v === 0).toBe(true);
      }
      // Known shared-function limit (reported, not masked): j[1][1] and
      // j[2][1] here are -/+Infinity although the true values ~ -/+5e119 are
      // representable, because phiPrime itself overflowed. Outside the
      // supported stress domain (lam >= ~1e-150); no finite claim is made.
    });

    it('E5: honest overflow when the true value is unrepresentable (category 3)', () => {
      const y = analytical(10, [1e308, 1.5e308, 0], [0.25, 0.125]);
      expect(Number.isFinite(y[0])).toBe(true);
      expect(y[1]).toBe(Number.POSITIVE_INFINITY); // true B ~ 2.15e308 > max
      expect(Number.isFinite(y[2])).toBe(true);
    });

    it('E6: smallest representable A0 — subnormal spacing / correctly-rounded zero', () => {
      const a0 = Number.MIN_VALUE; // 5e-324, one subnormal spacing
      const p = [0.25, 0.125];
      const t = 1;
      const y = analytical(t, [a0, 0, 0], p);
      const lam = 0.375;
      const phi = -Math.expm1(-lam * t) / lam;
      // A: true value a0*e^(-0.375) ~ 3.4e-324 lies between subnormal grid
      // points; allow one spacing of rounding.
      expect(Math.abs(y[0] - a0 * Math.exp(-lam * t))).toBeLessThanOrEqual(Number.MIN_VALUE);
      // B: true value a0*(k1*phi) ~ 1.0e-324 < half a spacing (2.47e-324),
      // so the correctly-rounded result is exactly +0. Independent magnitude
      // bound: k1*phi < 0.5 here, hence true B < a0/2 = half spacing.
      expect(p[0] * phi).toBeLessThan(0.5);
      expect(Object.is(y[1], 0)).toBe(true);
      expect(Object.is(y[2], 0)).toBe(true);
    });
  });

  describe('F: function-level identifiability invariants (not fit gating)', () => {
    it('F1: observing only A, the two physical-parameter columns are equal', () => {
      for (const p of [
        [0.3, 0.1],
        [1e-6, 1e3],
        [0, 0.2],
        [0, 0],
      ]) {
        for (const t of [0, 0.5, 2, 50]) {
          const j = jacobian(t, [1, 0, 0], p);
          expect(j[0][0] === j[0][1], `F1 t=${t} p=${p}`).toBe(true);
        }
      }
    });

    it('F2: A0 = 0 gives exactly zero sensitivities everywhere', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ]) {
        for (const t of [0, 1, 100]) {
          for (const row of jacobian(t, [0, 0.5, 0.25], p)) {
            for (const v of row) expect(v === 0, `F2 t=${t} p=${p}`).toBe(true);
          }
        }
      }
    });

    it('F3: B-only with k1 = 0 has zero k2 sensitivity; C-only with k2 = 0 zero k1', () => {
      for (const t of [0.5, 2, 50]) {
        const jb = jacobian(t, [1, 0, 0], [0, 0.2]);
        expect(jb[1][1] === 0, `F3 dB/dk2 t=${t}`).toBe(true);
        const jc = jacobian(t, [1, 0, 0], [0.3, 0]);
        expect(jc[2][0] === 0, `F3 dC/dk1 t=${t}`).toBe(true);
      }
    });

    it('F4: product observation at suitable times carries independent information', () => {
      const p = [0.3, 0.1];
      const y0 = [1, 0, 0];
      const jb = jacobian(2, y0, p);
      const jc = jacobian(8, y0, p);
      const det = jb[1][0] * jc[2][1] - jb[1][1] * jc[2][0];
      const n1 = Math.hypot(jb[1][0], jb[1][1]);
      const n2 = Math.hypot(jc[2][0], jc[2][1]);
      // Hand estimate for these inputs: |det|/(n1*n2) ~ 0.82; the 0.01 gate
      // only demands the rows be far from parallel. Entry values themselves
      // are independently verified by D2 at the same parameters.
      expect(Math.abs(det) / (n1 * n2)).toBeGreaterThan(0.01);
    });
  });

  it('report: per-group error statistics (coverage only; gates ran per point)', () => {
    const required = ['A8-dfdt', 'B-special', 'C-ode-t1', 'C-ode-t2', 'D-fd', 'D-aug', 'D-aug-y', 'E-stress'];
    for (const g of required) {
      const b = buckets.get(g);
      expect(b, `bucket ${g} exists`).toBeDefined();
      expect(b!.n, `bucket ${g} non-empty`).toBeGreaterThan(0);
    }
    for (const [g, b] of buckets) {
      console.info(
        `[M2 ${g}] n=${b.n} maxAbs=${b.maxAbs.toExponential(3)} @ ${b.maxAbsLabel} | maxRel=${b.maxRel.toExponential(3)} @ ${b.maxRelLabel}`,
      );
    }
    for (const line of solverRuns) console.info(`[M2 solver] ${line}`);
  });
});