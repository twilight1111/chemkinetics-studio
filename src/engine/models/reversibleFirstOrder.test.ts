/**
 * P5-1 S2 scientific validation for reversibleFirstOrder (M1).
 *
 * The model object is imported DIRECTLY (no registry — registration is S3).
 * Independent references (never the production formula re-spelled as the sole
 * evidence):
 *  - Group B: hand-derived closed forms from separate ODE derivations
 *    (deviation decay for kf=kr, single-exponential mass balance for zero
 *    rates, exact binary literals at equilibrium, rational long-time limits).
 *  - Group C: DOPRI5 time integration of the hand-written mass-action rhs,
 *    two accuracy tiers + convergence consistency. Local rtol is NOT treated
 *    as a global error guarantee; gates below are deliberately looser than
 *    the local tolerances and the actual solver settings/steps are recorded.
 *  - Group D: (1) scale-aware finite differences of `analytical` (central,
 *    step never crosses a negative rate; one-sided at zero rates) and
 *    (2) an augmented sensitivity ODE dS/dt = f_y*S + f_theta, S(0)=0,
 *    constructed by hand from mass action — NOT from the production jacobian.
 *  - Group E: independent short-time Taylor expansion, hand-derived long-time
 *    limits with tiny-but-representable values, exact zero-rate limit branches,
 *    and S2-Closeout intermediate-overflow regressions (R-S2-01/02): large
 *    totals at x = lam*t = 200 where the old total*phi / total*phiPrime
 *    intermediates overflow but the true terms are representable. References
 *    are the independent equilibrium / long-time limits at REL_STRICT with
 *    atol 0; the exponential-tail deviation at x = 200 is e^-200 ~ 1.4e-87
 *    relative, far below the frozen 1e-13 gate (verified by read-only
 *    measurement before the first run: worst relative error 1.22e-16).
 *  - Group F: function-level identifiability invariants only (no fitModel /
 *    fitQuality / Bootstrap / FIM / samplingManager gating — those are S4/S5).
 *
 * PRE-REGISTERED tolerances (frozen before the first run; justified, not
 * fitted to observed failures):
 *  - REL_STRICT = 1e-13 (analytic special cases / stress limits): both sides
 *    are short arithmetic chains of correctly-rounded ops; a few ulp each.
 *  - ATOL_T = 1e-14 * T: reference-side cancellation floor near equilibrium
 *    (the deviation form itself loses ~eps*T absolutely there).
 *  - DOPRI tiers: T1 {rtol:1e-8, atol:1e-11}, T2 {rtol:1e-10, atol:1e-13},
 *    maxSteps 20000, non-stiff cases only (lam <= 2.5, t <= 20).
 *    Global gates: T1 |err| <= 1e-5*|ref| + 1e-8; T2 <= 1e-7*|ref| + 1e-10
 *    (~1000x the local rtol, covering global error accumulation over <= 20 s).
 *    Consistency: err_T2 <= err_T1 + 1e-12 (floor for points where err_T1 ~ 0).
 *  - Augmented ODE: {rtol:1e-10, atol:1e-13}, maxSteps 50000; gate
 *    |J - S| <= 1e-6*|S| + 1e-9*S_scale with S_scale = T*t*(1+lam*t), a proven
 *    bound on |dy_i/dk_j| (|dA/dkf| <= A0*t + kr*T*t^2/2 <= S_scale).
 *    The atol is scale-aware per point, never one blanket absolute tolerance.
 *  - Finite differences: h = 6e-6 * max(|p_j|, 1e-2) (~eps^(1/3), optimal
 *    central-difference step); central h capped at p_j/2 so rates stay > 0;
 *    at p_j = 0 forward one-sided with the same h. Gates: central
 *    1e-7*|J| + 1e-8*S_scale (rounding ~ eps*|y|/h ~ 1e-10, truncation
 *    ~ h^2*|y'''|/6 ~ 1e-10 at test scales); one-sided 1e-5*|J| + 1e-5*S_scale
 *    (O(h) truncation). Tiny-but-representable long-time entries are NOT
 *    checked against these atol floors — group E checks them at 1e-13
 *    relative against hand-derived limits instead.
 *  - Equilibrium literal drift: 8*eps*value (rounding of a 4-term sum).
 *  - Null-direction residual: 1e-12 * (term-magnitude sum).
 *
 * Every comparison asserts finiteness AND its bound AT THE POINT (record);
 * the final statistics test only reports coverage/maxima and is not a
 * precision gate. Negative controls prove the recorder rejects NaN and
 * rejects a 1e-12 relative deviation under the 1e-13 gate.
 *
 * Domain categories (S2 §5): ordinary scientific domain (rates in
 * [1e-6,1e3] or exactly 0, validated times); extreme stress domain (tiny
 * representable concentrations, extreme ratios, zero-rate guards); honest
 * overflow boundaries where the TRUE value is unrepresentable (E5); and a
 * documented shared-function limit: when |phiPrime| itself overflows
 * (lam <~ 1e-154 with large t), rate*phiPrime products can be non-finite even
 * if the true product is representable — E4 exercises only the exact zero
 * branches there and the limitation is reported, not masked.
 */
import { describe, expect, it } from 'vitest';

import { integrateDopri5, type Dopri5Settings } from '../solver/dopri5';
import type { RhsFunction } from '../types/model';
import type { SolverResult } from '../types/solver';
import { reversibleFirstOrder as model } from './reversibleFirstOrder';

const EPS = Number.EPSILON;
const REL_STRICT = 1e-13;
const ATOL_T = 1e-14;
const ODE_T1: Dopri5Settings = { rtol: 1e-8, atol: 1e-11, maxSteps: 20000 };
const ODE_T2: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 20000 };
const AUG_SETTINGS: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 50000 };
const FD_STEP_REL = 6e-6;
const FD_PARAM_FLOOR = 1e-2;

const analytical = model.analytical;
const jacobian = model.jacobian;
if (!analytical || !jacobian) throw new Error('M1 must expose analytical and jacobian');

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

/** Proven bound on |dy_i/dk_j|: T*t*(1 + lam*t). */
function sensScale(t: number, y0: readonly number[], p: readonly number[]): number {
  const total = y0[0] + y0[1];
  return total * t * (1 + (p[0] + p[1]) * t);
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
 * f = (-kf*A + kr*B, kf*A - kr*B); f_y = [[-kf, kr], [kf, -kr]];
 * f_kf = (-A, +A); f_kr = (+B, -B). z = [A, B, dA/dkf, dB/dkf, dA/dkr, dB/dkr].
 * No production jacobian is used anywhere in this reference.
 */
const augRhs: RhsFunction = (_t, z, p) => {
  const kf = p[0];
  const kr = p[1];
  const a = z[0];
  const b = z[1];
  const s1a = z[2];
  const s1b = z[3];
  const s2a = z[4];
  const s2b = z[5];
  return [
    -kf * a + kr * b,
    kf * a - kr * b,
    -kf * s1a + kr * s1b - a,
    kf * s1a - kr * s1b + a,
    -kf * s2a + kr * s2b + b,
    kf * s2a - kr * s2b - b,
  ];
};

describe('reversibleFirstOrder (P5-1 S2 M1)', () => {
  describe('A: interface and physical structure', () => {
    it('A1: metadata, species row order, parameter column order', () => {
      expect(model.id).toBe('reversible-first-order');
      expect(model.name).toContain('可逆一级反应');
      expect(model.species).toEqual(['A', 'B']);
      expect(model.parameters.map((s) => s.id)).toEqual(['kf', 'kr']);
      for (const spec of model.parameters) {
        expect(spec.unit).toBe('s⁻¹');
        expect(spec.lower).toBe(1e-6);
        expect(spec.upper).toBe(1e3);
        expect(spec.logScale).toBe(true);
      }
      expect(model.parameters[0].initial).toBe(0.1);
      expect(model.parameters[1].initial).toBe(0.05);
      expect(model.description).toContain('守恒');
      expect(model.description).toContain('不可辨识');
      expect(model.description).toContain('下界');
    });

    it('A2: rhs matches independent hand calculation (exact binary literals)', () => {
      // kf*A = 0.25*0.5 = 0.125; kr*B = 0.125*0.25 = 0.03125; flux = 0.09375.
      expect(model.rhs(0, [0.5, 0.25], [0.25, 0.125])).toEqual([-0.09375, 0.09375]);
      expect(model.rhs(7, [0.5, 0.25], [0.25, 0.125])).toEqual([-0.09375, 0.09375]);
    });

    it('A3: t = 0 returns the initial state exactly', () => {
      const ics = [
        [1, 0],
        [0.4, 0.6],
        [0, 0],
        [1e-290, 2e-290],
      ];
      const ps = [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ];
      for (const y0 of ics) {
        for (const p of ps) {
          const y = analytical(0, y0, p);
          expect(y[0] === y0[0], `A3 A: y0=${y0} p=${p}`).toBe(true);
          expect(y[1] === y0[1], `A3 B: y0=${y0} p=${p}`).toBe(true);
        }
      }
    });

    it('A4: t = 0 jacobian is exactly zero (signed zeros allowed)', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ]) {
        for (const row of jacobian(0, [0.4, 0.6], p)) {
          for (const v of row) expect(v === 0, `A4: p=${p}`).toBe(true);
        }
      }
    });

    it('A5: concentrations stay finite and non-negative on a stress grid', () => {
      const rates = [0, 1e-6, 0.05, 0.3, 1e3];
      const ics = [
        [1, 0],
        [0.4, 0.6],
        [0, 0],
        [1e-290, 0],
      ];
      const times = [0, 1e-8, 0.1, 1, 10, 1e3];
      for (const kf of rates) {
        for (const kr of rates) {
          for (const y0 of ics) {
            for (const t of times) {
              const y = analytical(t, y0, [kf, kr]);
              for (let i = 0; i < 2; i++) {
                expect(Number.isFinite(y[i]), `A5 finite: kf=${kf} kr=${kr} t=${t}`).toBe(true);
                expect(y[i] >= 0, `A5 non-negative: kf=${kf} kr=${kr} t=${t}`).toBe(true);
              }
            }
          }
        }
      }
    });

    it('A6: rhs conserves A+B exactly; analytical conserves to rounding', () => {
      const cases: Array<[number[], number[]]> = [
        [[1, 0], [0.3, 0.1]],
        [[0.4, 0.6], [1e-6, 1e3]],
        [[0.2, 0.8], [0, 0.2]],
        [[1e-290, 1e-290], [1e3, 1e-6]],
      ];
      for (const [y0, p] of cases) {
        const total = y0[0] + y0[1];
        for (const t of [0, 0.1, 1, 10, 1e3]) {
          const f = model.rhs(t, analytical(t, y0, p), p);
          expect(f[0] + f[1] === 0, `A6 rhs: t=${t} p=${p}`).toBe(true);
          const y = analytical(t, y0, p);
          expect(Math.abs(y[0] + y[1] - total), `A6 analytical: t=${t}`).toBeLessThanOrEqual(
            8 * EPS * total,
          );
        }
      }
    });

    it('A7: jacobian column sums are exactly zero (conservation)', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0.2],
        [1e3, 1e-6],
        [0, 0],
      ]) {
        for (const t of [0, 0.5, 2, 50]) {
          const j = jacobian(t, [0.4, 0.6], p);
          expect(j[0][0] + j[1][0] === 0, `A7 col kf: t=${t} p=${p}`).toBe(true);
          expect(j[0][1] + j[1][1] === 0, `A7 col kr: t=${t} p=${p}`).toBe(true);
        }
      }
    });

    it('A8: time derivative of analytical matches rhs (central difference)', () => {
      const t = 2;
      const h = 1e-5;
      const y0 = [0.8, 0.2];
      const p = [0.7, 0.2];
      const plus = analytical(t + h, y0, p);
      const minus = analytical(t - h, y0, p);
      const f = model.rhs(t, analytical(t, y0, p), p);
      for (let i = 0; i < 2; i++) {
        record('A8-dfdt', (plus[i] - minus[i]) / (2 * h), f[i], 1e-6, 1e-8, `A8 species ${i}`);
      }
    });
  });

  describe('B: independent analytic special cases', () => {
    it('B1: kf = kr — deviation-decay closed form A = (T + (A0-B0)e^(-2kt))/2', () => {
      for (const k of [0.05, 0.3, 2]) {
        for (const y0 of [
          [1, 0],
          [0.4, 0.6],
        ]) {
          const total = y0[0] + y0[1];
          for (const t of [0.1, 1, 5, 20]) {
            const y = analytical(t, y0, [k, k]);
            const dev = (y0[0] - y0[1]) * Math.exp(-2 * k * t);
            record('B-special', y[0], (total + dev) / 2, REL_STRICT, ATOL_T * total, `B1 A k=${k} t=${t} y0=${y0}`);
            record('B-special', y[1], (total - dev) / 2, REL_STRICT, ATOL_T * total, `B1 B k=${k} t=${t} y0=${y0}`);
          }
        }
      }
    });

    it('B2: kf = 0 — B decays alone, A = A0 + B0(1 - e^(-kr t))', () => {
      for (const kr of [1e-6, 0.05, 0.3, 10]) {
        for (const y0 of [
          [1, 0],
          [0.4, 0.6],
          [0, 1],
        ]) {
          const total = y0[0] + y0[1];
          for (const t of [1e-3, 1, 20, 1e3]) {
            const y = analytical(t, y0, [0, kr]);
            const bRef = y0[1] * Math.exp(-kr * t);
            const aRef = y0[0] + y0[1] * -Math.expm1(-kr * t);
            record('B-special', y[0], aRef, REL_STRICT, ATOL_T * total, `B2 A kr=${kr} t=${t} y0=${y0}`);
            record('B-special', y[1], bRef, REL_STRICT, ATOL_T * total, `B2 B kr=${kr} t=${t} y0=${y0}`);
          }
        }
      }
    });

    it('B3: kr = 0 — pure forward decay, B = B0 + A0(1 - e^(-kf t))', () => {
      for (const kf of [1e-6, 0.05, 0.3, 10]) {
        for (const y0 of [
          [1, 0],
          [0.4, 0.6],
        ]) {
          const total = y0[0] + y0[1];
          for (const t of [1e-3, 1, 20, 1e3]) {
            const y = analytical(t, y0, [kf, 0]);
            const aRef = y0[0] * Math.exp(-kf * t);
            const bRef = y0[1] + y0[0] * -Math.expm1(-kf * t);
            record('B-special', y[0], aRef, REL_STRICT, ATOL_T * total, `B3 A kf=${kf} t=${t} y0=${y0}`);
            record('B-special', y[1], bRef, REL_STRICT, ATOL_T * total, `B3 B kf=${kf} t=${t} y0=${y0}`);
          }
        }
      }
    });

    it('B4: kf = kr = 0 keeps concentrations exactly constant', () => {
      expect(analytical(1e6, [0.5, 0.25], [0, 0])).toEqual([0.5, 0.25]);
    });

    it('B5: exactly-equilibrium IC stays at equilibrium (exact binary literals)', () => {
      // kf=0.25, kr=0.125, T=0.375: A_eq = kr*T/lam = 0.125, B_eq = 0.25.
      const y0 = [0.125, 0.25];
      const p = [0.25, 0.125];
      for (const t of [0, 0.5, 2, 10, 100]) {
        const y = analytical(t, y0, p);
        expect(Math.abs(y[0] - 0.125), `B5 A t=${t}`).toBeLessThanOrEqual(8 * EPS * 0.125);
        expect(Math.abs(y[1] - 0.25), `B5 B t=${t}`).toBeLessThanOrEqual(8 * EPS * 0.25);
      }
    });

    it('B6: zero total concentration stays exactly zero', () => {
      for (const t of [0, 1, 100, 1e6]) {
        for (const p of [
          [0.3, 0.1],
          [0, 0],
        ]) {
          const y = analytical(t, [0, 0], p);
          expect(y[0] === 0 && y[1] === 0, `B6 t=${t} p=${p}`).toBe(true);
        }
      }
    });

    it('B7: long-time equilibrium concentrations match hand-derived limits', () => {
      const cases: Array<[number, number, number[], number]> = [
        [1e3, 1e-6, [1, 0], 50],
        [0.3, 0.1, [1, 0], 200],
        [0.3, 0.1, [0.4, 0.6], 200],
        [1e-6, 1e3, [0, 1], 50],
      ];
      for (const [kf, kr, y0, t] of cases) {
        const lam = kf + kr;
        const total = y0[0] + y0[1];
        const y = analytical(t, y0, [kf, kr]);
        record('B-special', y[0], (kr / lam) * total, REL_STRICT, ATOL_T * total, `B7 A kf=${kf} kr=${kr} t=${t}`);
        record('B-special', y[1], (kf / lam) * total, REL_STRICT, ATOL_T * total, `B7 B kf=${kf} kr=${kr} t=${t}`);
      }
    });
  });

  describe('C: independent DOPRI5 integration (two tiers)', () => {
    it('C1: both tiers match analytical; tighter tier is consistently closer', () => {
      const times = [0.5, 1, 2, 5, 10, 20];
      const cases: Array<[number[], number[]]> = [
        [[0.3, 0.1], [1, 0]],
        [[0.05, 0.05], [0.4, 0.6]],
        [[2, 0.5], [0, 1]],
        [[0, 0.2], [0.3, 0.7]],
        [[0, 0], [0.3, 0.7]],
      ];
      for (const [p, y0] of cases) {
        const tag = `p=${p} y0=${y0}`;
        const r1 = integrate(model.rhs, y0, p, times, ODE_T1, `C-T1 ${tag}`);
        const r2 = integrate(model.rhs, y0, p, times, ODE_T2, `C-T2 ${tag}`);
        for (let i = 0; i < times.length; i++) {
          const ref = analytical(times[i], y0, p);
          for (let k = 0; k < 2; k++) {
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
          [1, 0],
          [0.4, 0.6],
        ]) {
          for (const t of [0.5, 2, 8]) {
            const j = jacobian(t, y0, p);
            const scale = sensScale(t, y0, p);
            for (let col = 0; col < 2; col++) {
              const fd = fdColumn(t, y0, p, col);
              const oneSided = p[col] === 0;
              const rel = oneSided ? 1e-5 : 1e-7;
              const atol = (oneSided ? 1e-5 : 1e-8) * scale;
              for (let row = 0; row < 2; row++) {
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
        [[0.3, 0.1], [1, 0]],
        [[0.05, 0.05], [0.4, 0.6]],
        [[2, 0.5], [1, 0]],
        [[0, 0.2], [0.3, 0.7]],
        [[0.3, 0], [1, 0]],
        [[0, 0], [0.4, 0.6]],
      ];
      for (const [p, y0] of cases) {
        const z0 = [y0[0], y0[1], 0, 0, 0, 0];
        const r = integrate(augRhs, z0, p, times, AUG_SETTINGS, `D-aug p=${p} y0=${y0}`);
        for (let i = 0; i < times.length; i++) {
          const t = times[i];
          const z = r.y[i];
          const j = jacobian(t, y0, p);
          const scale = sensScale(t, y0, p);
          const atol = 1e-9 * scale;
          const label = `D2 t=${t} p=${p} y0=${y0}`;
          // Reference credibility: the augmented concentrations themselves
          // must agree with the (independently validated) analytical solution.
          const yRef = analytical(t, y0, p);
          record('D-aug-y', z[0], yRef[0], 1e-7, 1e-10, `${label} A`);
          record('D-aug-y', z[1], yRef[1], 1e-7, 1e-10, `${label} B`);
          record('D-aug', j[0][0], z[2], 1e-6, atol, `${label} dA/dkf`);
          record('D-aug', j[1][0], z[3], 1e-6, atol, `${label} dB/dkf`);
          record('D-aug', j[0][1], z[4], 1e-6, atol, `${label} dA/dkr`);
          record('D-aug', j[1][1], z[5], 1e-6, atol, `${label} dB/dkr`);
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
      const kf = 1e-8;
      const kr = 2e-9;
      const lam = kf + kr;
      const t = 1e-3;
      const y0 = [1, 0.5];
      const r0 = kf * y0[0] - kr * y0[1];
      const y = analytical(t, y0, [kf, kr]);
      const a2 = y0[0] - r0 * t + (lam * r0 * t * t) / 2;
      const b2 = y0[1] + r0 * t - (lam * r0 * t * t) / 2;
      const trunc = lam * lam * Math.abs(r0) * t * t * t;
      record('E-stress', y[0], a2, 0, trunc + 8 * EPS * y0[0], 'E1 A');
      record('E-stress', y[1], b2, 0, trunc + 8 * EPS * y0[1], 'E1 B');
    });

    it('E2: long time, kf >> kr, tiny representable A_eq survives', () => {
      const kf = 1e3;
      const kr = 1e-6;
      const lam = kf + kr;
      const y0 = [1e-290, 0];
      const total = y0[0];
      const t = 50;
      const y = analytical(t, y0, [kf, kr]);
      record('E-stress', y[0], (kr / lam) * total, REL_STRICT, 0, 'E2 A_eq ~ 1e-299');
      record('E-stress', y[1], (kf / lam) * total, REL_STRICT, 0, 'E2 B_eq ~ 1e-290');
    });

    it('E3: tiny representable jacobian entries match long-time limits at 1e-13', () => {
      const kf = 1e3;
      const kr = 1e-6;
      const lam = kf + kr;
      const y0 = [1e-290, 0];
      const total = y0[0];
      const t = 50;
      const j = jacobian(t, y0, [kf, kr]);
      // phiPrime -> -1/lam^2: dA/dkf -> -kr*T/lam^2, dA/dkr -> +kf*T/lam^2.
      const tiny = (kr / lam) * (total / lam);
      const big = (kf / lam) * (total / lam);
      // Both references must be NORMAL doubles (>= 2.225e-308) so the 1e-13
      // relative gate is meaningful; measured magnitudes ~1e-302 and ~1e-293.
      expect(tiny).toBeGreaterThanOrEqual(2.2250738585072014e-308);
      expect(big).toBeGreaterThanOrEqual(2.2250738585072014e-308);
      record('E-stress', j[0][0], -tiny, REL_STRICT, 0, 'E3 dA/dkf ~ -1e-302');
      record('E-stress', j[0][1], big, REL_STRICT, 0, 'E3 dA/dkr ~ +1e-293');
      record('E-stress', j[1][0], tiny, REL_STRICT, 0, 'E3 dB/dkf');
      record('E-stress', j[1][1], -big, REL_STRICT, 0, 'E3 dB/dkr');
    });

    it('E4: zero-rate exact branches survive an honestly-overflowed phiPrime', () => {
      // lam = 1e-200, t = 1e160: true phiPrime ~ -5e319 is unrepresentable
      // (honest -Infinity from the shared S1 function). The kr = 0 term of
      // dA/dkf is analytically exactly 0 and must NOT become 0*(-Inf) = NaN.
      const t = 1e160;
      const y0 = [1, 0];
      const j = jacobian(t, y0, [1e-200, 0]);
      expect(j[0][0]).toBe(-1e160); // -A0*t*E with E = 1 exactly
      expect(j[1][0]).toBe(1e160);
      const y = analytical(t, y0, [1e-200, 0]);
      expect(y[0]).toBe(1);
      record('E-stress', y[1], 1e-200 * t, REL_STRICT, 0, 'E4 B ~ kf*A0*t');
      // Symmetric kf = 0 branch.
      const j2 = jacobian(t, [0, 1], [0, 1e-200]);
      expect(j2[0][1]).toBe(1e160); // B0*t*E
      expect(j2[1][1]).toBe(-1e160);
      // Known shared-function limit (reported, not masked): j[0][1] here is
      // +Infinity although the true value ~ +5e119 is representable, because
      // phiPrime itself overflowed. This is outside the supported stress
      // domain (lam >= ~1e-150); no finite-value claim is made for it.
    });

    it('E5: honest overflow when the true total is unrepresentable (category 3)', () => {
      const y = analytical(1, [1e308, 1e308], [0.25, 0.125]);
      expect(y[0]).toBe(Number.POSITIVE_INFINITY);
      expect(y[1]).toBe(Number.POSITIVE_INFINITY);
    });

    it('E6: near-equilibrium perturbation decays independently at 1e-13 of delta', () => {
      const kf = 0.25;
      const kr = 0.125;
      const lam = kf + kr;
      const y0 = [0.125 + 1e-12, 0.25 - 1e-12];
      const delta = y0[0] - 0.125;
      for (const t of [0.5, 2, 10]) {
        const y = analytical(t, y0, [kf, kr]);
        const ref = 0.125 + delta * Math.exp(-lam * t);
        record('E-stress', y[0], ref, REL_STRICT, 8 * EPS * 0.125, `E6 A t=${t}`);
      }
    });

    it('E7: R-S2-01 regression — large total, no spurious total*phi overflow', () => {
      // kf=kr=1e-6, T=1e305, t=1e8: x=200, phi ~ 5e5, so the old total*phi
      // intermediate ~ 5e310 overflowed although the true A, B ~ 5e304 are
      // representable. Independent equilibrium references; the exponential
      // tail at x=200 contributes relative e^-200 ~ 1.4e-87 << 1e-13.
      const kf = 1e-6;
      const kr = 1e-6;
      const lam = kf + kr;
      const y0 = [1e305, 0];
      const total = y0[0] + y0[1];
      const t = 1e8;
      expect(lam * t).toBe(200);
      expect(Math.exp(-lam * t)).toBeLessThan(1e-80);
      const y = analytical(t, y0, [kf, kr]);
      expect(Number.isFinite(y[0]), 'E7 A finite').toBe(true);
      expect(Number.isFinite(y[1]), 'E7 B finite').toBe(true);
      expect(y[0] >= 0, 'E7 A non-negative').toBe(true);
      expect(y[1] >= 0, 'E7 B non-negative').toBe(true);
      record('E-stress', y[0], (kr / lam) * total, REL_STRICT, 0, 'E7 A_eq ~ 5e304');
      record('E-stress', y[1], (kf / lam) * total, REL_STRICT, 0, 'E7 B_eq ~ 5e304');
    });

    it('E8: R-S2-02 regression — large total, no spurious total*phiPrime overflow', () => {
      // kf=kr=1e-6, T=1e298, t=1e8: phiPrime ~ -2.5e11, so the old
      // total*phiPrime intermediate ~ -2.5e309 overflowed although the true
      // rate-related sensitivity terms ~ -/+2.5e303 are representable.
      // Independent long-time limits; the additive -A0*t*E / B0*t*E terms are
      // ~ 1.4e219 (relative ~ 5.5e-85) and phiPrime deviates from -1/lam^2 by
      // relative (1+x)e^-x ~ 2.8e-85 — both far below the 1e-13 gate.
      const kf = 1e-6;
      const kr = 1e-6;
      const lam = kf + kr;
      const y0 = [1e298, 0];
      const total = y0[0] + y0[1];
      const t = 1e8;
      expect(lam * t).toBe(200);
      expect(Math.exp(-lam * t)).toBeLessThan(1e-80);
      const j = jacobian(t, y0, [kf, kr]);
      for (const row of j) {
        for (const v of row) expect(Number.isFinite(v), 'E8 entry finite').toBe(true);
      }
      const refF = (kr / lam) * (total / lam);
      const refR = (kf / lam) * (total / lam);
      record('E-stress', j[0][0], -refF, REL_STRICT, 0, 'E8 dA/dkf ~ -2.5e303');
      record('E-stress', j[0][1], refR, REL_STRICT, 0, 'E8 dA/dkr ~ +2.5e303');
      record('E-stress', j[1][0], refF, REL_STRICT, 0, 'E8 dB/dkf ~ +2.5e303');
      record('E-stress', j[1][1], -refR, REL_STRICT, 0, 'E8 dB/dkr ~ -2.5e303');
    });

    it('E9: zero-rate / zero-total exact branches survive the fraction-first order', () => {
      const t = 1e8;
      // kf = 0 with a large total: the kf terms are analytically exactly zero,
      // so B = B0*E and dA/dkr = B0*t*E must hold bit-exactly.
      const y0 = [1e305, 1e305];
      const kr = 1e-6;
      const e = Math.exp(-kr * t);
      const y = analytical(t, y0, [0, kr]);
      expect(Number.isFinite(y[0]), 'E9 A finite').toBe(true);
      expect(y[1] === y0[1] * e, 'E9 B === B0*E').toBe(true);
      const j = jacobian(t, y0, [0, kr]);
      expect(j[0][1] === y0[1] * (t * e), 'E9 dA/dkr === B0*tE').toBe(true);
      expect(j[1][1] === -(y0[1] * (t * e)), 'E9 dB/dkr === -B0*tE').toBe(true);
      // Zero total: everything exactly zero even at large rates and times.
      for (const p of [
        [1e3, 1e3],
        [0, 0],
      ]) {
        const yz = analytical(t, [0, 0], p);
        expect(yz[0] === 0 && yz[1] === 0, `E9 zero-total y p=${p}`).toBe(true);
        for (const row of jacobian(t, [0, 0], p)) {
          for (const v of row) expect(v === 0, `E9 zero-total J p=${p}`).toBe(true);
        }
      }
    });
  });

  describe('F: function-level identifiability invariants (not fit gating)', () => {
    it('F1: at exact equilibrium the (kf, kr) scale direction is null', () => {
      const kf = 0.25;
      const kr = 0.125;
      const y0 = [0.125, 0.25];
      for (const t of [0.5, 2, 10]) {
        const j = jacobian(t, y0, [kf, kr]);
        for (let row = 0; row < 2; row++) {
          const dir = j[row][0] * kf + j[row][1] * kr;
          const scale = Math.abs(j[row][0]) * kf + Math.abs(j[row][1]) * kr;
          expect(scale, `F1 non-vacuous row ${t}`).toBeGreaterThan(0);
          expect(Math.abs(dir), `F1 null direction t=${t} row=${row}`).toBeLessThanOrEqual(
            1e-12 * scale,
          );
        }
      }
    });

    it('F2: zero total initial concentration gives exactly zero sensitivities', () => {
      for (const p of [
        [0.3, 0.1],
        [0, 0],
        [1e3, 1e-6],
      ]) {
        for (const t of [0, 1, 100]) {
          for (const row of jacobian(t, [0, 0], p)) {
            for (const v of row) expect(v === 0, `F2 t=${t} p=${p}`).toBe(true);
          }
        }
      }
    });

    it('F3: non-equilibrium multi-time A observation carries independent information', () => {
      const p = [0.3, 0.1];
      const y0 = [1, 0];
      const j1 = jacobian(2, y0, p);
      const j2 = jacobian(8, y0, p);
      const det = j1[0][0] * j2[0][1] - j1[0][1] * j2[0][0];
      const n1 = Math.hypot(j1[0][0], j1[0][1]);
      const n2 = Math.hypot(j2[0][0], j2[0][1]);
      // Hand estimate for these inputs: |det|/(n1*n2) ~ 0.67; the 0.01 gate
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
        `[M1 ${g}] n=${b.n} maxAbs=${b.maxAbs.toExponential(3)} @ ${b.maxAbsLabel} | maxRel=${b.maxRel.toExponential(3)} @ ${b.maxRelLabel}`,
      );
    }
    for (const line of solverRuns) console.info(`[M1 solver] ${line}`);
  });
});