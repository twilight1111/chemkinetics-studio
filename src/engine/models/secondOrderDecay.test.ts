/**
 * P5-2 Batch A scientific validation for secondOrderDecay (M3).
 *
 * The model object is imported DIRECTLY (registration is Batch B).
 * Independent references (never the production formula re-spelled as the sole
 * evidence):
 *  - Group B: 80-digit Decimal closed-form constants generated OUTSIDE the
 *    repository (Python decimal, prec=80, exact binary inputs via
 *    Decimal(float)), stored as exact decimal strings and parsed once with
 *    Number(); plus exact-binary hand values and exact zero branches.
 *  - Group C: DOPRI5 time integration of the hand-written mass-action rhs in
 *    two accuracy tiers (T1/T2) against the closed form, with a convergence
 *    consistency check.
 *  - Group D: (1) scale-aware central/one-sided finite differences of
 *    `analytical` as an AUXILIARY check with a roundoff-derived floor, and
 *    (2) a 4-dimensional augmented sensitivity ODE built BY HAND from
 *    f = (−kA², +kA²):
 *      SA' = −2kA·SA − A²,  SB' = +2kA·SA + A²,  S(0) = 0.
 *    The production jacobian is never used to build a reference.
 *  - Group E: independent short-time Taylor expansion, overflowed-x fallback
 *    branches, honest overflow, exact t = 0 / k = 0 / A0 = 0 branches,
 *    subnormal input, elapsed-time composition, and physical k-sensitivity
 *    at k = 0.
 *
 * PRE-REGISTERED tolerances (frozen before the first run):
 *  - REL = 1e-13 against Decimal references; REF_ATOL = 1e-310 absorbs
 *    entries whose true value is below the double range (they parse to 0,
 *    e.g. m3i's A = 1e-400) without masking any normal-range error.
 *  - DOPRI tiers: T1 {rtol:1e-8, atol:1e-11}, T2 {rtol:1e-10, atol:1e-13},
 *    maxSteps 20000, non-stiff cases only; gates T1 |err| <= 1e-5|ref|+1e-8,
 *    T2 <= 1e-7|ref|+1e-10; consistency err_T2 <= err_T1 + 1e-12.
 *  - Augmented ODE: {rtol:1e-10, atol:1e-13}, maxSteps 50000; gate
 *    |J − S| <= 1e-6|S| + 1e-12; reference concentrations re-checked against
 *    analytical at 1e-7|y| + 1e-10.
 *  - Finite differences: h = 6e-6·max(|k|,1e-2) (central, capped at k/2), or
 *    h0 = 6e-8 forward at k = 0 on a small-a0·t grid; gates
 *    central 1e-7|J| + 8·eps·A/h, one-sided 1e-5|J| + 8·eps·A/h.
 *  - Taylor: truncation bound x³ plus 8·eps·A0.
 *
 * Every comparison asserts finiteness AND its bound at the point. The final
 * statistics test only reports coverage and is not a gate.
 */
import { describe, expect, it } from 'vitest';

import { integrateDopri5, type Dopri5Settings } from '../solver/dopri5';
import type { RhsFunction } from '../types/model';
import type { SolverResult } from '../types/solver';
import { secondOrderDecay as model } from './secondOrderDecay';

const EPS = Number.EPSILON;
const REL = 1e-13;
const REF_ATOL = 1e-310;
const ODE_T1: Dopri5Settings = { rtol: 1e-8, atol: 1e-11, maxSteps: 20000 };
const ODE_T2: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 20000 };
const AUG_SETTINGS: Dopri5Settings = { rtol: 1e-10, atol: 1e-13, maxSteps: 50000 };
const FD_STEP_REL = 6e-6;
const FD_PARAM_FLOOR = 1e-2;

const analytical = model.analytical;
const jacobian = model.jacobian;
if (!analytical || !jacobian) throw new Error('M3 must expose analytical and jacobian');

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

interface RefCase {
  label: string;
  k: number;
  a0: number;
  b0: number;
  t: number;
  A: number;
  B: number;
  dA: number;
  dB: number;
}

/**
 * 80-digit Decimal references (Python decimal, generated outside the repo with
 * the exact binary inputs). The digits are kept as exact decimal strings and
 * parsed once through Number(): writing them as numeric literals would round
 * them to doubles silently and trip `no-loss-of-precision`.
 */
interface RefRow {
  label: string;
  k: string;
  a0: string;
  b0: string;
  t: string;
  A: string;
  B: string;
  dA: string;
  dB: string;
}

const REF_ROWS: RefRow[] = [
  { label: 'm3a', k: '2.9999999999999998889776975375e-1', a0: '1.0000000000000000000000000000e0', b0: '0', t: '2.0000000000000000000000000000e0',
    A: '6.2500000000000000867361737988e-1', B: '3.7499999999999999132638262012e-1', dA: '-7.8125000000000002168404344971e-1', dB: '7.8125000000000002168404344971e-1' },
  { label: 'm3b', k: '5.0000000000000002775557561563e-2', a0: '4.0000000000000002220446049250e-1', b0: '2.9999999999999998889776975375e-1', t: '1.0000000000000000000000000000e1',
    A: '3.3333333333333334566914471806e-1', B: '3.6666666666666666543308552819e-1', dA: '-1.1111111111111111933498536759e0', dB: '1.1111111111111111933498536759e0' },
  { label: 'm3c', k: '2.5000000000000000000000000000e0', a0: '2.0000000000000001110223024625e-1', b0: '1.0000000000000000555111512313e-1', t: '1.0000000000000000000000000000e0',
    A: '1.3333333333333333826765788722e-1', B: '1.6666666666666667838568748215e-1', dA: '-1.7777777777777779093597658815e-2', dB: '1.7777777777777779093597658815e-2' },
  { label: 'm3d', k: '9.9999999999999995474811182589e-7', a0: '1.0000000000000000000000000000e0', b0: '5.0000000000000000000000000000e-1', t: '1.0000000000000000000000000000e5',
    A: '9.0909090909090909464891637803e-1', B: '5.9090909090909090535108362197e-1', dA: '-8.2644628099173554398976531542e4', dB: '8.2644628099173554398976531542e4' },
  { label: 'm3e', k: '1.0000000000000000000000000000e3', a0: '1.0000000000000000000000000000e0', b0: '2.5000000000000000000000000000e-1', t: '5.0000000000000000000000000000e-1',
    A: '1.9960079840319361277445109780e-3', B: '1.2480039920159680638722554890e0', dA: '-1.9920239361596168939565977825e-6', dB: '1.9920239361596168939565977825e-6' },
  { label: 'm3f', k: '6.9999999999999995559107901499e-1', a0: '9.9999999999999995474811182589e-7', b0: '1.9999999999999999094962236518e-6', t: '1.0000000000000000000000000000e3',
    A: '9.9930048965723988690331152811e-7', B: '2.0006995103427599773410239495e-6', dA: '-9.9860146862919940217753208045e-10', dB: '9.9860146862919940217753208045e-10' },
  { label: 'm3g', k: '2.5000000000000000000000000000e-1', a0: '1.0000000000000000000000000000e6', b0: '0', t: '4.0000000000000000000000000000e0',
    A: '9.9999900000099999900000100000e-1', B: '9.9999900000099999900000100000e5', dA: '-3.9999920000119999840000200000e0', dB: '3.9999920000119999840000200000e0' },
  { label: 'm3h', k: '1.0000000000000000000000000000e3', a0: '9.9999999999999992109683308321e249', b0: '0', t: '9.9999999999999992109683308321e249',
    A: '1.0000000000000000789031669168e-253', B: '9.9999999999999992109683308321e249', dA: '-1.0000000000000000789031669168e-256', dB: '1.0000000000000000789031669168e-256' },
  // A and the sensitivity are below the double range; Number() parses them
  // to zero and the REF_ATOL gate covers the comparison.
  { label: 'm3i', k: '9.9999999999999996973312221251e199', a0: '9.9999999999999996973312221251e199', b0: '0', t: '9.9999999999999996973312221251e199',
    A: '1.0000000000000000605337555750e-400', B: '9.9999999999999996973312221251e199', dA: '-1.0000000000000000908006333625e-600', dB: '1.0000000000000000908006333625e-600' },
  { label: 'm3j', k: '1.0000000000000000250590918352e-300', a0: '1.0000000000000000000000000000e0', b0: '0', t: '1.0000000000000000525047602552e300',
    A: '4.9999999999999998060903697740e-1', B: '5.0000000000000001939096302260e-1', dA: '-2.4999999999999999373522704120e299', dB: '2.4999999999999999373522704120e299' },
  { label: 'm3k', k: '1.0000000000000000000000000000e1', a0: '1.0000000000000000000000000000e0', b0: '2.5000000000000000000000000000e-1', t: '1.0000000000000000000000000000e2',
    A: '9.9900099900099900099900099900e-4', B: '1.2490009990009990009990009990e0', dA: '-9.9800299600499400699200899001e-5', dB: '9.9800299600499400699200899001e-5' },
  { label: 'm3l', k: '5.0000000000000000000000000000e-1', a0: '2.0000000000000000000000000000e0', b0: '1.5000000000000000000000000000e0', t: '3.0000000000000000000000000000e0',
    A: '5.0000000000000000000000000000e-1', B: '3.0000000000000000000000000000e0', dA: '-7.5000000000000000000000000000e-1', dB: '7.5000000000000000000000000000e-1' },
  { label: 'm3m', k: '9.9999999999999995474811182589e-7', a0: '1.0000000000000000000000000000e0', b0: '5.0000000000000000000000000000e-1', t: '1.0000000000000000208166817117e-3',
    A: '9.9999999900000000100000002344e-1', B: '5.0000000099999999899999997656e-1', dA: '-9.9999999800000002381668171496e-4', dB: '9.9999999800000002381668171496e-4' },
];
const REF_CASES: RefCase[] = REF_ROWS.map((r) => ({
  label: r.label,
  k: Number(r.k), a0: Number(r.a0), b0: Number(r.b0), t: Number(r.t),
  A: Number(r.A), B: Number(r.B), dA: Number(r.dA), dB: Number(r.dB),
}));

/**
 * Augmented sensitivity system, derived by hand from f = (−kA², +kA²):
 * f_y = [−2kA, 0; 0, 0], f_k = (−A², +A²).
 * z = [A, B, dA/dk, dB/dk]. No production jacobian is used here.
 */
const augRhs: RhsFunction = (_t, z, p) => {
  const k = p[0];
  const a = z[0];
  const sa = z[2];
  const a2 = a * a;
  return [-k * a2, k * a2, -2 * k * a * sa - a2, 2 * k * a * sa + a2];
};

interface FdResult {
  value: number[];
  h: number;
  oneSided: boolean;
}

const fdColumn = (t: number, y0: readonly number[], p: readonly number[]): FdResult => {
  const k = p[0];
  if (k > 0) {
    const h = Math.min(FD_STEP_REL * Math.max(k, FD_PARAM_FLOOR), k / 2);
    const plus = analytical(t, y0, [k + h]);
    const minus = analytical(t, y0, [k - h]);
    return { value: plus.map((v, i) => (v - minus[i]) / (2 * h)), h, oneSided: false };
  }
  const h = FD_STEP_REL * FD_PARAM_FLOOR;
  const plus = analytical(t, y0, [h]);
  const base = analytical(t, y0, p);
  return { value: plus.map((v, i) => (v - base[i]) / h), h, oneSided: true };
};

describe('secondOrderDecay (P5-2 Batch A M3)', () => {
  describe('A: interface and physical structure', () => {
    it('A1: metadata, species, parameter unit and bounds', () => {
      expect(model.id).toBe('second-order-decay');
      expect(model.name).toContain('二级反应');
      expect(model.species).toEqual(['A', 'B']);
      expect(model.parameters.map((s) => s.id)).toEqual(['k']);
      const spec = model.parameters[0];
      expect(spec.unit).toBe('L·mol⁻¹·s⁻¹');
      expect(spec.initial).toBe(0.1);
      expect(spec.lower).toBe(1e-6);
      expect(spec.upper).toBe(1e3);
      expect(spec.logScale).toBe(true);
      expect(model.description).toContain('A+B');
      expect(model.description).toContain('守恒');
      expect(model.description).toContain('2A→B');
      expect(model.description).toContain('可辨识');
    });

    it('A2: rhs matches exact 1:1 hand calculation', () => {
      // rate = 0.25 * 0.5 * 0.5 = 0.0625 exactly.
      expect(model.rhs(0, [0.5, 0.25], [0.25])).toEqual([-0.0625, 0.0625]);
      expect(model.rhs(9, [0.5, 0.25], [0.25])).toEqual([-0.0625, 0.0625]);
      expect(model.rhs(1, [0, 1], [1e3])).toEqual([-0, 0]);
    });

    it('A3: t = 0 returns the initial state exactly', () => {
      const ics = [
        [1, 0],
        [0.4, 0.3],
        [0, 0.5],
        [1e-290, 1e290],
      ];
      for (const y0 of ics) {
        for (const p of [[0.3], [0], [1e3]]) {
          const y = analytical(0, y0, p);
          expect(y[0] === y0[0], `A3 A y0=${y0} p=${p}`).toBe(true);
          expect(y[1] === y0[1], `A3 B y0=${y0} p=${p}`).toBe(true);
        }
      }
    });

    it('A4: t = 0 jacobian is exactly zero (signed zeros allowed)', () => {
      for (const p of [[0.3], [0], [1e3]]) {
        for (const y0 of [[0.4, 0.3], [0, 0.5]]) {
          for (const row of jacobian(0, y0, p)) {
            for (const v of row) expect(v === 0, `A4 p=${p}`).toBe(true);
          }
        }
      }
    });

    it('A5: concentrations stay finite and non-negative on a stress grid', () => {
      const rates = [0, 1e-6, 0.05, 0.3, 1e3];
      const ics = [
        [1, 0],
        [0.4, 0.3],
        [0, 0.5],
        [1e-290, 1e290],
      ];
      for (const k of rates) {
        for (const y0 of ics) {
          for (const t of [0, 1e-8, 0.1, 1, 10, 1e3]) {
            const y = analytical(t, y0, [k]);
            for (let i = 0; i < 2; i++) {
              expect(Number.isFinite(y[i]), `A5 finite k=${k} t=${t}`).toBe(true);
              expect(y[i] >= 0, `A5 non-negative k=${k} t=${t}`).toBe(true);
            }
          }
        }
      }
    });

    it('A6: rhs conserves A+B exactly; analytical to rounding', () => {
      const cases: Array<[number[], number[]]> = [
        [[1, 0], [0.3]],
        [[0.4, 0.3], [1e-6]],
        [[2, 1.5], [1e3]],
        [[1e-290, 1e-290], [1e3]],
      ];
      for (const [y0, p] of cases) {
        const total = y0[0] + y0[1];
        for (const t of [0, 0.1, 1, 10, 1e3]) {
          const y = analytical(t, y0, p);
          const f = model.rhs(t, y, p);
          expect(f[0] + f[1], `A6 rhs exact k=${p} t=${t}`).toBe(0);
          expect(Math.abs(y[0] + y[1] - total), `A6 analytical k=${p} t=${t}`).toBeLessThanOrEqual(
            8 * EPS * total,
          );
        }
      }
    });

    it('A7: jacobian column sums are exactly zero (A+B conserved)', () => {
      for (const p of [[0.3], [0], [1e3]]) {
        for (const t of [0, 0.5, 2, 50]) {
          const j = jacobian(t, [0.4, 0.3], p);
          expect(j[0][0] + j[1][0], `A7 k=${p} t=${t}`).toBe(0);
        }
      }
    });

    it('A8: time derivative of analytical matches rhs (central difference)', () => {
      const t = 2;
      const h = 1e-5;
      const y0 = [0.8, 0.1];
      const p = [0.7];
      const plus = analytical(t + h, y0, p);
      const minus = analytical(t - h, y0, p);
      const f = model.rhs(t, analytical(t, y0, p), p);
      for (let i = 0; i < 2; i++) {
        record('A8-dfdt', (plus[i] - minus[i]) / (2 * h), f[i], 1e-6, 1e-8, `A8 species ${i}`);
      }
    });
  });

  describe('B: independent Decimal and exact closed-form references', () => {
    it('B1: analytical and jacobian match 80-digit Decimal constants', () => {
      for (const c of REF_CASES) {
        const y = analytical(c.t, [c.a0, c.b0], [c.k]);
        const j = jacobian(c.t, [c.a0, c.b0], [c.k]);
        record('B-decimal', y[0], c.A, REL, REF_ATOL, `${c.label} A`);
        record('B-decimal', y[1], c.B, REL, REF_ATOL, `${c.label} B`);
        record('B-decimal', j[0][0], c.dA, REL, REF_ATOL, `${c.label} dA/dk`);
        record('B-decimal', j[1][0], c.dB, REL, REF_ATOL, `${c.label} dB/dk`);
      }
    });

    it('B2: k = 1, A0 = 1, t = 1 gives the exact binary values', () => {
      expect(analytical(1, [1, 0], [1])).toEqual([0.5, 0.5]);
      expect(jacobian(1, [1, 0], [1])).toEqual([[-0.25], [0.25]]);
      expect(analytical(1, [1, 0.25], [1])).toEqual([0.5, 0.75]);
    });

    it('B3: k = 0 and A0 = 0 keep concentrations exactly constant for all t', () => {
      for (const t of [0, 1, 100, 1e6]) {
        expect(analytical(t, [0.5, 0.25], [0])).toEqual([0.5, 0.25]);
        expect(analytical(t, [0, 0.25], [1e3])).toEqual([0, 0.25]);
      }
    });

    it('B4: long-time limit consumes all A into B', () => {
      const c = REF_CASES.find((x) => x.label === 'm3k')!;
      record('B-special', c.A, 1 / 1001, 1e-14, 0, 'B4 A_inf = 1/1001');
      record('B-special', c.B, 1.25 - 1 / 1001, 1e-14, 0, 'B4 B_inf = 1.25 - 1/1001');
    });

    it('B5: sensitivity signs and magnitude identity hold', () => {
      for (const c of REF_CASES) {
        const j = jacobian(c.t, [c.a0, c.b0], [c.k]);
        // The sign is only asserted where the independent reference is a
        // representable negative sensitivity. At m3i the reaction is complete
        // and the true dA/dk ~ -1e-597 underflows to zero, so the model
        // returns -0.
        if (c.k > 0 && c.a0 > 0 && c.t > 0 && c.dA < 0) {
          expect(j[0][0] < 0, `${c.label}: dA/dk < 0`).toBe(true);
          expect(j[1][0] > 0, `${c.label}: dB/dk > 0`).toBe(true);
        }
        expect(j[0][0] === -j[1][0], `${c.label}: dB/dk = -dA/dk`).toBe(true);
      }
    });
  });

  describe('C: independent DOPRI5 integration (two tiers)', () => {
    it('C1: both tiers match analytical; tighter tier is consistently closer', () => {
      const times = [0.5, 1, 2, 5, 10];
      const cases: Array<[number[], number[]]> = [
        [[0.3], [1, 0]],
        [[0.05], [0.4, 0.3]],
        [[2.5], [0.2, 0.1]],
        [[0.7], [1, 0.2]],
        [[1e-3], [2, 1.5]],
      ];
      for (const [p, y0] of cases) {
        const tag = `p=${p} y0=${y0}`;
        const r1 = integrate(model.rhs, y0, p, times, ODE_T1, `C-T1 ${tag}`);
        const r2 = integrate(model.rhs, y0, p, times, ODE_T2, `C-T2 ${tag}`);
        for (let i = 0; i < times.length; i++) {
          const ref = analytical(times[i], y0, p);
          for (let s = 0; s < 2; s++) {
            const label = `C ${tag} t=${times[i]} species ${s}`;
            record('C-ode-t1', r1.y[i][s], ref[s], 1e-5, 1e-8, `${label} [T1]`);
            record('C-ode-t2', r2.y[i][s], ref[s], 1e-7, 1e-10, `${label} [T2]`);
            const e1 = Math.abs(r1.y[i][s] - ref[s]);
            const e2 = Math.abs(r2.y[i][s] - ref[s]);
            expect(e2, `${label}: tier-2 error <= tier-1 error + 1e-12`).toBeLessThanOrEqual(
              e1 + 1e-12,
            );
          }
        }
      }
    });
  });

  describe('D: jacobian independent references', () => {
    it('D1: finite differences with a roundoff-derived floor (auxiliary)', () => {
      const params = [[0.3], [0.05], [1e-6], [2.5], [0]];
      const ics = [
        [1, 0],
        [0.4, 0.3],
      ];
      for (const p of params) {
        for (const y0 of ics) {
          // The one-sided k = 0 case needs a small a0*t so O(h) truncation is
          // negligible; this is a chosen test-grid restriction, not a loosened
          // tolerance.
          if (p[0] === 0 && y0[0] * 2 > 1) continue;
          for (const t of [0.5, 2]) {
            const j = jacobian(t, y0, p);
            const fd = fdColumn(t, y0, p);
            const a = analytical(t, y0, p)[0];
            const atol = (8 * EPS * Math.abs(a)) / fd.h;
            const rel = fd.oneSided ? 1e-5 : 1e-7;
            for (let row = 0; row < 2; row++) {
              record('D-fd', j[row][0], fd.value[row], rel, atol, `D1 t=${t} p=${p} y0=${y0} row ${row}`);
            }
          }
        }
      }
    });

    it('D2: augmented sensitivity ODE matches the physical-parameter jacobian', () => {
      const times = [0.5, 1, 2, 5, 8];
      const cases: Array<[number[], number[]]> = [
        [[0.3], [1, 0]],
        [[0.05], [0.4, 0.3]],
        [[2.5], [0.2, 0.1]],
        [[0.7], [1, 0.2]],
      ];
      for (const [p, y0] of cases) {
        const z0 = [y0[0], y0[1], 0, 0];
        const r = integrate(augRhs, z0, p, times, AUG_SETTINGS, `D-aug p=${p} y0=${y0}`);
        for (let i = 0; i < times.length; i++) {
          const t = times[i];
          const z = r.y[i];
          const j = jacobian(t, y0, p);
          const label = `D2 t=${t} p=${p} y0=${y0}`;
          const yRef = analytical(t, y0, p);
          for (let s = 0; s < 2; s++) {
            record('D-aug-y', z[s], yRef[s], 1e-7, 1e-10, `${label} species ${s}`);
          }
          record('D-aug', j[0][0], z[2], 1e-6, 1e-12, `${label} dA/dk`);
          record('D-aug', j[1][0], z[3], 1e-6, 1e-12, `${label} dB/dk`);
        }
      }
    });

    it('D3: negative controls — the recorder rejects NaN and gate violations', () => {
      expect(() => record('neg', NaN, 1, REL, 0, 'neg NaN actual')).toThrow();
      expect(() => record('neg', 1, NaN, REL, 0, 'neg NaN ref')).toThrow();
      expect(() => record('neg', 1 + 1e-12, 1, REL, 0, 'neg 1e-12 vs 1e-13 gate')).toThrow();
      expect(buckets.has('neg')).toBe(false);
    });
  });

  describe('E: stability stress tests', () => {
    it('E1: small x matches the independent short-time Taylor expansion', () => {
      const k = 1e-6;
      const a0 = 1;
      const b0 = 0.5;
      const t = 1e-3;
      const x = k * a0 * t;
      const y = analytical(t, [a0, b0], [k]);
      const a2 = a0 * (1 - x + x * x);
      const b2 = b0 + a0 * (x - x * x);
      record('E-stress', y[0], a2, 0, a0 * x * x * x + 8 * EPS * a0, 'E1 A');
      record('E-stress', y[1], b2, 0, a0 * x * x * x + 8 * EPS * b0, 'E1 B');
    });

    it('E2: overflowed x uses the reciprocal fallback (k*t finite)', () => {
      const k = 1e3;
      const a0 = 1e300;
      const b0 = 0;
      const t = 1e6; // k*a0*t = 1e309 -> Infinity
      const y = analytical(t, [a0, b0], [k]);
      const j = jacobian(t, [a0, b0], [k]);
      record('E-stress', y[0], 1e-9, REL, 0, 'E2 A = 1/(1/A0 + k*t)');
      record('E-stress', y[1], 1e300, REL, 0, 'E2 B ~ A0');
      record('E-stress', j[0][0], -1e-12, REL, 0, 'E2 dA/dk = -t*A^2');
      expect(j[0][0] * j[1][0] <= 0, 'E2 jacobian signs').toBe(true);
    });

    it('E3: honest overflow of B when the true total is unrepresentable', () => {
      const a0 = 1.7e308;
      const b0 = 1.7e308;
      const y = analytical(10, [a0, b0], [1]);
      expect(Number.isFinite(y[0])).toBe(true);
      expect(y[1]).toBe(Number.POSITIVE_INFINITY);
      expect(y[0]).toBeLessThanOrEqual(a0);
    });

    it('E4: subnormal A0 with negligible conversion returns the input exactly', () => {
      const a0 = Number.MIN_VALUE;
      const y = analytical(1, [a0, 0], [0.5]);
      // x = 0.5 * MIN_VALUE rounds to +0 (half a subnormal spacing), so the
      // exact branch returns the initial state; the true change is unrepresentable.
      expect(Object.is(y[0], a0)).toBe(true);
      expect(Object.is(y[1], 0)).toBe(true);
    });

    it('E5: elapsed-time composition (semigroup) holds', () => {
      const k = 0.4;
      const t0 = 1.3;
      const dt = 2.7;
      const y0 = [0.9, 0.2];
      const full = analytical(t0 + dt, y0, [k]);
      const mid = analytical(t0, y0, [k]);
      const rest = analytical(dt, mid, [k]);
      const total = y0[0] + y0[1];
      record('E-stress', rest[0], full[0], REL, 1e-14 * total, 'E5 A composition');
      record('E-stress', rest[1], full[1], REL, 1e-14 * total, 'E5 B composition');
    });

    it('E6: k = 0 keeps concentrations constant but the physical sensitivity is not zero', () => {
      const y0 = [0.5, 0.25];
      expect(analytical(4, y0, [0])).toEqual(y0);
      const j = jacobian(4, y0, [0]);
      // -t*A0^2 = -4 * 0.25 = -1 exactly.
      expect(j[0][0]).toBe(-1);
      expect(j[1][0]).toBe(1);
    });
  });

  describe('F: function-level identifiability invariants', () => {
    it('F1: A-observation carries a non-zero k sensitivity for A0 > 0, t > 0', () => {
      for (const p of [[0], [0.3], [1e3]]) {
        for (const t of [0.5, 2, 50]) {
          expect(jacobian(t, [1, 0], p)[0][0], `F1 p=${p} t=${t}`).toBeLessThan(0);
        }
      }
    });

    it('F2: A0 = 0 gives exactly zero sensitivities everywhere', () => {
      for (const p of [[0.3], [0], [1e3]]) {
        for (const t of [0, 1, 100]) {
          for (const row of jacobian(t, [0, 0.5], p)) {
            for (const v of row) expect(v === 0, `F2 t=${t} p=${p}`).toBe(true);
          }
        }
      }
    });
  });

  describe('G: numerical edge-case closure (F1)', () => {
    it('G1: overflowed k*t still returns the representable subnormal A (F1)', () => {
      // k*A0*t and k*t both overflow for these inputs, while the true
      // A = 1/(1 + k*A0*t) ~ 5e-309 is a representable subnormal. References
      // are 120-digit Decimal values generated outside the repository from
      // the exact binary inputs (temp/p52ref/gen_edge.py).
      const k = 1e3;
      const a0 = 1;
      const b0 = 0;
      const t = 2e305;
      const y = analytical(t, [a0, b0], [k]);
      const refA = Number('5.0000000000000003037322374723177075206343e-309');
      const refB = Number('1.0000000000000000000000000000000000000000e+0');
      const refDa = Number('-5.0000000000000003037322374723177075206343e-312');
      const refDb = Number('5.0000000000000003037322374723177075206343e-312');
      expect(y[0], 'F1 A must not collapse to zero').toBeGreaterThan(0);
      record('G-edge', y[0], refA, REL, 0, 'F1 A subnormal');
      record('G-edge', y[1], refB, REL, 0, 'F1 B = b0 + a0 - A');
      const j = jacobian(t, [a0, b0], [k]);
      // t*A^2 ~ 5e-312 is subnormal: its output spacing (4.9e-324) bounds the
      // achievable relative accuracy, so an absolute subnormal gate is used.
      record('G-edge', j[0][0], refDa, 0, 1e-322, 'F1 dA/dk subnormal');
      record('G-edge', j[1][0], refDb, 0, 1e-322, 'F1 dB/dk subnormal');
      expect(j[0][0]).toBeLessThan(0);
      expect(j[1][0]).toBeGreaterThan(0);
    });

    it('G2: ordinary inputs keep the original calculation path', () => {
      // Control case away from any overflow: the fix must not alter the
      // ordinary branch. Decimal references from the same generator.
      const y = analytical(2, [1, 0], [0.1]);
      record('G-edge', y[0], Number('8.3333333333333332562345121788085742949996e-1'), REL, 0, 'F1 control A');
      record('G-edge', y[1], Number('1.6666666666666667437654878211914257050004e-1'), REL, 0, 'F1 control B');
      record('G-edge', jacobian(2, [1, 0], [0.1])[0][0], Number('-1.3888888888888888631892818373806359949956e0'), REL, 0, 'F1 control dA/dk');
    });
  });

  it('report: per-group error statistics (coverage only; gates ran per point)', () => {
    const required = ['A8-dfdt', 'B-decimal', 'C-ode-t1', 'C-ode-t2', 'D-fd', 'D-aug', 'D-aug-y', 'E-stress'];
    for (const g of required) {
      const b = buckets.get(g);
      expect(b, `bucket ${g} exists`).toBeDefined();
      expect(b!.n, `bucket ${g} non-empty`).toBeGreaterThan(0);
    }
    for (const [g, b] of buckets) {
      console.info(
        `[M3 ${g}] n=${b.n} maxAbs=${b.maxAbs.toExponential(3)} @ ${b.maxAbsLabel} | maxRel=${b.maxRel.toExponential(3)} @ ${b.maxRelLabel}`,
      );
    }
    for (const line of solverRuns) console.info(`[M3 solver] ${line}`);
  });
});