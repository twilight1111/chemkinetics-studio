/**
 * P5-2 Batch A scientific validation for bimolecularSecondOrder (M4).
 *
 * The model object is imported DIRECTLY (registration is Batch B).
 * Independent references:
 *  - Group B: 80-digit Decimal closed-form constants generated OUTSIDE the
 *    repository (Python decimal, prec=80, exact binary inputs), stored as
 *    exact decimal strings and parsed once with Number(), including d/m from
 *    1e-2 down to one ulp, both A0>B0 and A0<B0, strong excess, near-complete
 *    tails, extreme d/m underflow and overflowed intermediates.
 *  - Group C: DOPRI5 integration of the hand-written mass-action rhs in two
 *    accuracy tiers.
 *  - Group D: (1) finite differences of `analytical` (auxiliary, with a
 *    roundoff-derived floor) and (2) a 6-dimensional augmented sensitivity
 *    ODE derived BY HAND from f = (−kAB, −kAB, +kAB):
 *      SA' = SB' = −kB·SA − kA·SB − AB,  SC' = +kB·SA + kA·SB + AB.
 *    The production jacobian is never used to build a reference.
 *  - Group E: exact equal-IC and swap symmetries, consistency with M3 at
 *    A0 = B0, zero-rate physical sensitivity, elapsed-time composition,
 *    intermediate-overflow branches, and the subnormal tail. The generator's
 *    d·u = 750 case is validated here (E7) against its own Decimal reference
 *    with an absolute gate, because a subnormal result has no meaningful
 *    1e-13 relative claim.
 *
 * Conservation is asserted for A+C, B+C and A−B — never A+B+C.
 *
 * PRE-REGISTERED tolerances (frozen before the first run):
 *  - REL = 1e-13 against Decimal references; REF_ATOL = 1e-310 absorbs
 *    entries whose true value is below the double range (they parse to 0,
 *    e.g. m4q's A); the subnormal-tail case (E7) uses an absolute 1e-322
 *    gate because a subnormal result has no meaningful 1e-13 relative claim.
 *  - DOPRI tiers T1/T2 and gates as M3; augmented ODE {rtol:1e-10,
 *    atol:1e-13}, gate |J−S| <= 1e-6|S| + 1e-12.
 *  - Finite differences: h = 6e-6·max(|k|,1e-2) central (capped at k/2) or
 *    h0 = 6e-8 forward at k = 0; central gate 1e-7|J| + 8·eps·ymax/h,
 *    one-sided 1e-5|J| + 8·eps·ymax/h.
 *  - W1 (C0 double rounding): exact equality with fl(C0 + E) from a prec-900
 *    Decimal reference (record gate REL, atol 0). The pre-fix value differs by
 *    1 ulp, so the old implementation must fail these.
 *  - W2 (mixed-definition conservation): A === B at d = 0 and the conserved
 *    sums A+C, B+C, B−A within 2 ulp of their initial values; this budget is
 *    far above the ≤1e-31 relative mixed-definition residual and far below
 *    any wrong computation.
 *  - W3 (A/B/Jacobian accuracy): Decimal references for the u-underflow and
 *    near-MIN_NORMAL regimes; gates 4 ulp for normal A/B and 0.5 ulp (MIN_VALUE
 *    units) for subnormal A/B, 8 ulp for the Jacobian.
 */
import { describe, expect, it } from 'vitest';

import { integrateDopri5, type Dopri5Settings } from '../solver/dopri5';
import type { RhsFunction } from '../types/model';
import type { SolverResult } from '../types/solver';
import { bimolecularSecondOrder as model } from './bimolecularSecondOrder';
import { secondOrderDecay } from './secondOrderDecay';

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
const m3Analytical = secondOrderDecay.analytical;
const m3Jacobian = secondOrderDecay.jacobian;
if (!analytical || !jacobian || !m3Analytical || !m3Jacobian) {
  throw new Error('M3 and M4 must expose analytical and jacobian');
}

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
  c0: number;
  t: number;
  A: number;
  B: number;
  C: number;
  dA: number;
  dC: number;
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
  c0: string;
  t: string;
  A: string;
  B: string;
  C: string;
  dA: string;
  dC: string;
}

const REF_ROWS: RefRow[] = [
  { label: 'm4a', k: '2.9999999999999998889776975375e-1', a0: '1.0000000000000000000000000000e0', b0: '5.0000000000000000000000000000e-1', c0: '2.0000000000000001110223024625e-1', t: '2.0000000000000000000000000000e0',
    A: '7.9416651068553223943418623485e-1', B: '2.9416651068553223943418623485e-1', C: '4.0583348931446777166804401140e-1', dA: '-4.6723438270333494584145089505e-1', dC: '4.6723438270333494584145089505e-1' },
  { label: 'm4b', k: '6.9999999999999995559107901499e-1', a0: '2.0000000000000000000000000000e0', b0: '1.0000000000000000555111512313e-1', c0: '0', t: '5.0000000000000000000000000000e0',
    A: '1.9001229400543766506322500944e0', B: '1.2294005437665618336521754655e-4', C: '9.9877059945623349367749905579e-2', dA: '-1.1680060878630844144532276036e-3', dC: '1.1680060878630844144532276036e-3' },
  { label: 'm4c', k: '2.5000000000000000000000000000e-1', a0: '4.0000000000000002220446049250e-1', b0: '4.0000000000000002220446049250e-1', c0: '1.0000000000000000555111512313e-1', t: '3.0000000000000000000000000000e0',
    A: '3.0769230769230770544642632692e-1', B: '3.0769230769230770544642632692e-1', C: '1.9230769230769232230914928870e-1', dA: '-2.8402366863905327869399416568e-1', dC: '2.8402366863905327869399416568e-1' },
  { label: 'm4d', k: '5.0000000000000000000000000000e-1', a0: '1.0000000000000000000000000000e0', b0: '1.0100000000000000088817841970e0', c0: '0', t: '2.0000000000000000000000000000e0',
    A: '4.9626144529391165017867997880e-1', B: '5.0626144529391165906046417580e-1', C: '5.0373855470608834982132002120e-1', dA: '-5.0247607307628237287174077847e-1', dC: '5.0247607307628237287174077847e-1' },
  { label: 'm4e', k: '5.0000000000000000000000000000e-1', a0: '1.0000000000000000000000000000e0', b0: '1.0000009999999999177333620537e0', c0: '0', t: '2.0000000000000000000000000000e0',
    A: '4.9999962500011461417028287523e-1', B: '5.0000062500011453190364492893e-1', C: '5.0000037499988538582971712477e-1', dA: '-5.0000024999976039613129661553e-1', dC: '5.0000024999976039613129661553e-1' },
  { label: 'm4f', k: '5.0000000000000000000000000000e-1', a0: '1.0000000000000000000000000000e0', b0: '1.0000000000010000889005823410e0', c0: '0', t: '2.0000000000000000000000000000e0',
    A: '4.9999999999962496666228173672e-1', B: '5.0000000000062505556286407774e-1', C: '5.0000000000037503333771826328e-1', dA: '-5.0000000000025002222514534563e-1', dC: '5.0000000000025002222514534563e-1' },
  { label: 'm4g', k: '5.0000000000000000000000000000e-1', a0: '1.0000000000000000000000000000e0', b0: '1.0000000000000002220446049250e0', c0: '0', t: '2.0000000000000000000000000000e0',
    A: '4.9999999999999991673327315311e-1', B: '5.0000000000000013877787807814e-1', C: '5.0000000000000008326672684689e-1', dA: '-5.0000000000000005551115123126e-1', dC: '5.0000000000000005551115123126e-1' },
  { label: 'm4h', k: '5.0000000000000000000000000000e-1', a0: '1.0000000000000000208166817117e-3', b0: '1.0000000000000000000000000000e2', c0: '0', t: '3.0000000000000000000000000000e0',
    A: '7.1857948344777009847830348046e-69', B: '9.9998999999999999999979183318e1', C: '1.0000000000000000208166817117e-3', dA: '-2.1557168929588068623315073391e-66', dC: '2.1557168929588068623315073391e-66' },
  { label: 'm4i', k: '9.9999999999999995474811182589e-7', a0: '1.0000000000000000000000000000e0', b0: '2.0000000000000000000000000000e0', c0: '2.5000000000000000000000000000e-1', t: '1.0000000000000000208166817117e-3',
    A: '9.9999999800000000300000004454e-1', B: '1.9999999980000000030000000445e0', C: '2.5000000199999999699999995546e-1', dA: '-1.9999999940000000546333634202e-3', dC: '1.9999999940000000546333634202e-3' },
  { label: 'm4j', k: '1.0000000000000000000000000000e0', a0: '1.0000000000000000000000000000e0', b0: '1.5000000000000000000000000000e0', c0: '0', t: '5.0000000000000000000000000000e1',
    A: '4.6293146216975346392868495901e-12', B: '5.0000000000462931462169753464e-1', C: '9.9999999999537068537830246536e-1', dA: '-1.1573286554350989367550436916e-10', dC: '1.1573286554350989367550436916e-10' },
  { label: 'm4k', k: '9.9999999999999995474811182589e-7', a0: '1.0000000000000000000000000000e13', b0: '2.0000000000000000000000000000e13', c0: '0', t: '7.2000000000000001824061734990e-5',
    A: '1.0161154012121611482822655420e-300', B: '1.0000000000000000000000000000e13', C: '1.0000000000000000000000000000e13', dA: '-7.3160308887275604529780340712e-292', dC: '7.3160308887275604529780340712e-292' },
  { label: 'm4l', k: '1.0000000000000000000000000000e3', a0: '1.6999999999999999388307957887e308', b0: '1.6999999999999999388307957887e308', c0: '0', t: '1.0000000000000000208166817117e-2',
    A: '9.9999999999999997918331828828e-2', B: '9.9999999999999997918331828828e-2', C: '1.6999999999999999388307957887e308', dA: '-9.9999999999999997918331828828e-5', dC: '9.9999999999999997918331828828e-5' },
  { label: 'm4m', k: '9.9999999999999996973312221251e199', a0: '1.0000000000000000000000000000e0', b0: '1.5000000000000000000000000000e0', c0: '0', t: '9.9999999999999996973312221251e199',
    A: '0', B: '5.0000000000000000000000000000e-1', C: '1.0000000000000000000000000000e0', dA: '0', dC: '0' },
  { label: 'm4o', k: '1.2500000000000000000000000000e-1', a0: '8.0000000000000004440892098501e-1', b0: '8.0000000000000004440892098501e-1', c0: '4.0000000000000002220446049250e-1', t: '8.0000000000000000000000000000e0',
    A: '4.4444444444444445815090153858e-1', B: '4.4444444444444445815090153858e-1', C: '7.5555555555555560846247993893e-1', dA: '-1.5802469135802470110483862497e0', dC: '1.5802469135802470110483862497e0' },
  { label: 'm4p', k: '2.0000000000000001110223024625e-1', a0: '5.0000000000000000000000000000e-1', b0: '5.0000000000000002775557561563e-2', c0: '1.0000000000000000555111512313e-1', t: '2.0000000000000000000000000000e1',
    A: '4.5756347334344794634512514740e-1', B: '7.5634733434479491206827089676e-3', C: '1.4243652665655205920598997572e-1', dA: '-6.9215382671372495628603439644e-2', dC: '6.9215382671372495628603439644e-2' },
  { label: 'm4q', k: '1.0000000000000000000000000000e3', a0: '1.0000000000000000691278685996e-290', b0: '1.0000000000000000617278335279e290', c0: '0', t: '1.0000000000000000000000000000e3',
    A: '0', B: '1.0000000000000000617278335279e290', C: '1.0000000000000000691278685996e-290', dA: '0', dC: '0' },
  { label: 'm4r', k: '9.9999999999999995474811182589e-7', a0: '1.0000000000000000208166817117e-3', b0: '1.0000000000000000000000000000e0', c0: '0', t: '1.0000000000000000000000000000e3',
    A: '9.9900050033270863775037510573e-4', B: '9.9999900050033270861693369339e-1', C: '9.9949966729138306630660599107e-7', dA: '-9.9899950183204093128287343743e-1', dC: '9.9899950183204093128287343743e-1' },
];
const REF_CASES: RefCase[] = REF_ROWS.map((r) => ({
  label: r.label,
  k: Number(r.k), a0: Number(r.a0), b0: Number(r.b0), c0: Number(r.c0), t: Number(r.t),
  A: Number(r.A), B: Number(r.B), C: Number(r.C),
  dA: Number(r.dA), dC: Number(r.dC),
}));

/**
 * Augmented sensitivity system, derived by hand from f = (−kAB, −kAB, +kAB):
 * f_y = [[−kB, −kA], [−kB, −kA], [+kB, +kA]], f_k = (−AB, −AB, +AB).
 * z = [A, B, C, dA/dk, dB/dk, dC/dk]. No production jacobian is used here.
 */
const augRhs: RhsFunction = (_t, z, p) => {
  const k = p[0];
  const a = z[0];
  const b = z[1];
  const sa = z[3];
  const sb = z[4];
  const ab = a * b;
  const sA = -k * b * sa - k * a * sb - ab;
  return [-k * ab, -k * ab, k * ab, sA, sA, -sA];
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

describe('bimolecularSecondOrder (P5-2 Batch A M4)', () => {
  describe('A: interface and physical structure', () => {
    it('A1: metadata, species, parameter unit and bounds', () => {
      expect(model.id).toBe('bimolecular-second-order');
      expect(model.name).toContain('A + B');
      expect(model.species).toEqual(['A', 'B', 'C']);
      expect(model.parameters.map((s) => s.id)).toEqual(['k']);
      const spec = model.parameters[0];
      expect(spec.unit).toBe('L·mol⁻¹·s⁻¹');
      expect(spec.initial).toBe(0.1);
      expect(spec.lower).toBe(1e-6);
      expect(spec.upper).toBe(1e3);
      expect(spec.logScale).toBe(true);
      expect(model.description).toContain('A−B');
      expect(model.description).toContain('A+C');
      expect(model.description).toContain('A+B+C');
      expect(model.description).toContain('限制性');
      expect(model.description).toContain('可辨识');
    });

    it('A2: rhs matches exact hand calculation', () => {
      // rate = 0.25 * 0.5 * 0.25 = 0.03125 exactly.
      expect(model.rhs(0, [0.5, 0.25, 0.1], [0.25])).toEqual([-0.03125, -0.03125, 0.03125]);
      expect(model.rhs(5, [0.5, 0.25, 0.1], [0.25])).toEqual([-0.03125, -0.03125, 0.03125]);
    });

    it('A3: t = 0 returns the initial state exactly', () => {
      const ics = [
        [1, 0.5, 0.2],
        [0, 0, 0],
        [0, 0.5, 0.25],
        [0.3, 0, 0.1],
        [1e-290, 1e290, 1e-290],
      ];
      for (const y0 of ics) {
        for (const p of [[0.3], [0], [1e3]]) {
          const y = analytical(0, y0, p);
          for (let i = 0; i < 3; i++) {
            expect(y[i] === y0[i], `A3 species ${i} y0=${y0} p=${p}`).toBe(true);
          }
        }
      }
    });

    it('A4: t = 0 jacobian is exactly zero', () => {
      for (const p of [[0.3], [0], [1e3]]) {
        for (const y0 of [[0.4, 0.3, 0.3], [0, 0.5, 0]]) {
          for (const row of jacobian(0, y0, p)) {
            for (const v of row) expect(v === 0, `A4 p=${p}`).toBe(true);
          }
        }
      }
    });

    it('A5: concentrations stay finite and non-negative on a stress grid', () => {
      const rates = [0, 1e-6, 0.3, 1e3];
      const ics = [
        [1, 0.5, 0.2],
        [0, 0, 0],
        [0, 0.5, 0.25],
        [0.3, 0, 0.1],
        [1e-290, 1e-290, 1e-290],
        [1e-290, 1e290, 0],
      ];
      for (const k of rates) {
        for (const y0 of ics) {
          for (const t of [0, 1e-8, 0.1, 1, 10, 1e3]) {
            const y = analytical(t, y0, [k]);
            for (let i = 0; i < 3; i++) {
              expect(Number.isFinite(y[i]), `A5 finite k=${k} y0=${y0} t=${t}`).toBe(true);
              expect(y[i] >= 0, `A5 non-negative k=${k} y0=${y0} t=${t}`).toBe(true);
            }
          }
        }
      }
    });

    it('A6: rhs conserves A−B and A+C exactly; analytical to rounding', () => {
      const cases: Array<[number[], number[]]> = [
        [[1, 0.5, 0.2], [0.3]],
        [[0.4, 0.4, 0.1], [1e-6]],
        [[2, 0.1, 0], [1e3]],
        [[1e-290, 1e290, 1e-290], [1e3]],
      ];
      for (const [y0, p] of cases) {
        for (const t of [0, 0.1, 1, 10, 1e3]) {
          const y = analytical(t, y0, p);
          const f = model.rhs(t, y, p);
          expect(f[0] - f[1], `A6 rhs A−B exact k=${p} t=${t}`).toBe(0);
          expect(f[0] + f[2], `A6 rhs A+C exact k=${p} t=${t}`).toBe(0);
          expect(f[1] + f[2], `A6 rhs B+C exact k=${p} t=${t}`).toBe(0);
          const scale = y0[0] + y0[1] + y0[2];
          // A+C and B+C are conserved; A−B is conserved. A+B+C is not.
          expect(Math.abs(y[2] + y[0] - (y0[2] + y0[0])), `A6 A+C t=${t}`).toBeLessThanOrEqual(
            8 * EPS * scale,
          );
          expect(Math.abs(y[1] - y[0] - (y0[1] - y0[0])), `A6 A−B t=${t}`).toBeLessThanOrEqual(
            8 * EPS * scale,
          );
          expect(Math.abs(y[2] + y[1] - (y0[2] + y0[1])), `A6 B+C t=${t}`).toBeLessThanOrEqual(
            8 * EPS * scale,
          );
        }
      }
    });

    it('A7: A+B+C decreases by the extent (it is NOT conserved)', () => {
      const y0 = [1, 0.5, 0.2];
      const total = y0[0] + y0[1] + y0[2];
      const y = analytical(2, y0, [0.3]);
      expect(y[0] + y[1] + y[2]).toBeLessThan(total);
      // The decrease equals C−C0 by construction of the reaction extent.
      record('A-structure', y[0] + y[1] + y[2], total - (y[2] - y0[2]), 1e-14, 0, 'A7 A+B+C decrease');
    });

    it('A8: jacobian rows satisfy dA/dk = dB/dk = −dC/dk exactly', () => {
      for (const p of [[0.3], [0], [1e3]]) {
        for (const t of [0, 0.5, 2, 50]) {
          const j = jacobian(t, [0.4, 0.3, 0.3], p);
          expect(j[0][0] === j[1][0], `A8 rows A,B p=${p} t=${t}`).toBe(true);
          expect(j[2][0] === -j[0][0], `A8 row C p=${p} t=${t}`).toBe(true);
        }
      }
    });

    it('A9: time derivative of analytical matches rhs (central difference)', () => {
      const t = 2;
      const h = 1e-5;
      const y0 = [0.8, 0.3, 0.1];
      const p = [0.7];
      const plus = analytical(t + h, y0, p);
      const minus = analytical(t - h, y0, p);
      const f = model.rhs(t, analytical(t, y0, p), p);
      for (let i = 0; i < 3; i++) {
        record('A9-dfdt', (plus[i] - minus[i]) / (2 * h), f[i], 1e-6, 1e-8, `A9 species ${i}`);
      }
    });
  });

  describe('B: independent Decimal and closed-form references', () => {
    it('B1: analytical and jacobian match 80-digit Decimal constants', () => {
      for (const c of REF_CASES) {
        const y = analytical(c.t, [c.a0, c.b0, c.c0], [c.k]);
        const j = jacobian(c.t, [c.a0, c.b0, c.c0], [c.k]);
        record('B-decimal', y[0], c.A, REL, REF_ATOL, `${c.label} A`);
        record('B-decimal', y[1], c.B, REL, REF_ATOL, `${c.label} B`);
        record('B-decimal', y[2], c.C, REL, REF_ATOL, `${c.label} C`);
        record('B-decimal', j[0][0], c.dA, REL, REF_ATOL, `${c.label} dA/dk`);
        record('B-decimal', j[1][0], c.dA, REL, REF_ATOL, `${c.label} dB/dk`);
        record('B-decimal', j[2][0], c.dC, REL, REF_ATOL, `${c.label} dC/dk`);
      }
    });

    it('B2: A0 = B0 = 1, k = 1, t = 1 gives exact binary values', () => {
      expect(analytical(1, [1, 1, 0], [1])).toEqual([0.5, 0.5, 0.5]);
      expect(jacobian(1, [1, 1, 0], [1])).toEqual([[-0.25], [-0.25], [0.25]]);
      expect(analytical(1, [1, 1, 0.25], [1])).toEqual([0.5, 0.5, 0.75]);
    });

    it('B3: equal initial concentrations reproduce the M3 decay curve', () => {
      for (const k of [1e-4, 0.25, 2.5]) {
        for (const m of [0.4, 1, 2]) {
          for (const t of [0, 0.5, 2, 10]) {
            const y4 = analytical(t, [m, m, 0.1], [k]);
            const y3 = m3Analytical(t, [m, 0], [k]);
            const j4 = jacobian(t, [m, m, 0.1], [k]);
            const j3 = m3Jacobian(t, [m, 0], [k]);
            record('B-m3', y4[0], y3[0], REL, 1e-14 * m, `B3 A k=${k} m=${m} t=${t}`);
            expect(y4[1] === y4[0], `B3 A = B k=${k} m=${m} t=${t}`).toBe(true);
            record('B-m3', j4[0][0], j3[0][0], REL, 1e-14 * m, `B3 dA k=${k} m=${m} t=${t}`);
          }
        }
      }
    });

    it('B4: long-time limits with excess reactant and non-zero C0', () => {
      const y = analytical(100, [1, 0.3, 0.1], [10]);
      record('B-special', y[0], 0.7, REL, 0, 'B4 A_inf = d');
      record('B-special', y[2], 0.4, REL, 0, 'B4 C_inf = C0 + m');
      expect(y[1]).toBeGreaterThanOrEqual(0);
      expect(y[1], 'B4 limiting reactant exhausted to < 1e-300').toBeLessThanOrEqual(1e-300);
    });

    it('B5: conservation invariants hold at the Decimal reference points', () => {
      for (const c of REF_CASES) {
        const y = analytical(c.t, [c.a0, c.b0, c.c0], [c.k]);
        const scale = c.a0 + c.b0 + c.c0;
        expect(Math.abs(y[2] + y[0] - (c.c0 + c.a0)), `${c.label} A+C`).toBeLessThanOrEqual(
          8 * EPS * scale,
        );
        expect(Math.abs(y[2] + y[1] - (c.c0 + c.b0)), `${c.label} B+C`).toBeLessThanOrEqual(
          8 * EPS * scale,
        );
        expect(Math.abs(y[1] - y[0] - (c.b0 - c.a0)), `${c.label} A−B`).toBeLessThanOrEqual(
          8 * EPS * scale,
        );
      }
    });

    it('B6: swapping A and B swaps concentrations and jacobian exactly', () => {
      const times = [0, 0.5, 2, 10];
      for (const p of [[0.3], [0]]) {
        for (const y0 of [
          [1, 0.4, 0.2],
          [0.2, 1, 0],
          [1e-290, 1e290, 0.1],
        ]) {
          for (const t of times) {
            const forward = analytical(t, y0, p);
            const swapped = analytical(t, [y0[1], y0[0], y0[2]], p);
            expect(swapped[0] === forward[1], `B6 A swap t=${t} p=${p}`).toBe(true);
            expect(swapped[1] === forward[0], `B6 B swap t=${t} p=${p}`).toBe(true);
            expect(swapped[2] === forward[2], `B6 C swap t=${t} p=${p}`).toBe(true);
            const jf = jacobian(t, y0, p);
            const js = jacobian(t, [y0[1], y0[0], y0[2]], p);
            record('B-swap', js[0][0], jf[1][0], REL, 0, `B6 jA swap t=${t} p=${p}`);
            record('B-swap', js[1][0], jf[0][0], REL, 0, `B6 jB swap t=${t} p=${p}`);
            record('B-swap', js[2][0], jf[2][0], REL, 0, `B6 jC swap t=${t} p=${p}`);
          }
        }
      }
    });
  });

  describe('C: independent DOPRI5 integration (two tiers)', () => {
    it('C1: both tiers match analytical; tighter tier is consistently closer', () => {
      const times = [0.5, 1, 2, 5, 10];
      const cases: Array<[number[], number[]]> = [
        [[0.3], [1, 0.5, 0.2]],
        [[0.7], [1, 0.5, 0]],
        [[0.25], [0.4, 0.4, 0.1]],
        [[0.5], [1, 1.01, 0]],
        [[1e-6], [1, 2, 0.25]],
      ];
      for (const [p, y0] of cases) {
        const tag = `p=${p} y0=${y0}`;
        const r1 = integrate(model.rhs, y0, p, times, ODE_T1, `C-T1 ${tag}`);
        const r2 = integrate(model.rhs, y0, p, times, ODE_T2, `C-T2 ${tag}`);
        for (let i = 0; i < times.length; i++) {
          const ref = analytical(times[i], y0, p);
          for (let s = 0; s < 3; s++) {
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
        [1, 0.5, 0.2],
        [0.4, 0.4, 0.1],
        // Small enough that the k = 0 forward difference stays above its
        // roundoff floor, so that branch actually runs.
        [0.2, 0.1, 0.05],
      ];
      for (const p of params) {
        for (const y0 of ics) {
          if (p[0] === 0 && Math.max(y0[0], y0[1]) * 2 > 0.5) continue;
          for (const t of [0.5, 2]) {
            const y = analytical(t, y0, p);
            const j = jacobian(t, y0, p);
            const fd = fdColumn(t, y0, p);
            const ymax = Math.max(Math.abs(y[0]), Math.abs(y[1]), Math.abs(y[2]));
            const atol = (8 * EPS * ymax) / fd.h;
            const rel = fd.oneSided ? 1e-5 : 1e-7;
            for (let row = 0; row < 3; row++) {
              record('D-fd', j[row][0], fd.value[row], rel, atol, `D1 t=${t} p=${p} y0=${y0} row ${row}`);
            }
          }
        }
      }
    });

    it('D2: augmented sensitivity ODE matches the physical-parameter jacobian', () => {
      const times = [0.5, 1, 2, 5];
      const cases: Array<[number[], number[]]> = [
        [[0.3], [1, 0.5, 0.2]],
        [[0.7], [1, 0.5, 0]],
        [[0.25], [0.4, 0.4, 0.1]],
        [[0.5], [1, 1.01, 0]],
      ];
      for (const [p, y0] of cases) {
        const z0 = [y0[0], y0[1], y0[2], 0, 0, 0];
        const r = integrate(augRhs, z0, p, times, AUG_SETTINGS, `D-aug p=${p} y0=${y0}`);
        for (let i = 0; i < times.length; i++) {
          const t = times[i];
          const z = r.y[i];
          const j = jacobian(t, y0, p);
          const label = `D2 t=${t} p=${p} y0=${y0}`;
          const yRef = analytical(t, y0, p);
          for (let s = 0; s < 3; s++) {
            record('D-aug-y', z[s], yRef[s], 1e-7, 1e-10, `${label} species ${s}`);
          }
          for (let row = 0; row < 3; row++) {
            record('D-aug', j[row][0], z[3 + row], 1e-6, 1e-12, `${label} row ${row}`);
          }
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

  describe('E: exact limits, overflow branches and stress cases', () => {
    it('E1: zero reactant keeps the state exactly constant with zero sensitivity', () => {
      for (const t of [0, 1, 1e6]) {
        for (const p of [[0], [1e3]]) {
          expect(analytical(t, [0, 0.5, 0.25], p), `E1 a0=0 t=${t} p=${p}`).toEqual([0, 0.5, 0.25]);
          expect(analytical(t, [0.5, 0, 0.25], p), `E1 b0=0 t=${t} p=${p}`).toEqual([0.5, 0, 0.25]);
          for (const row of jacobian(t, [0, 0.5, 0.25], p)) {
            for (const v of row) expect(v === 0, `E1 jac a0=0 t=${t} p=${p}`).toBe(true);
          }
          for (const row of jacobian(t, [0.5, 0, 0.25], p)) {
            for (const v of row) expect(v === 0, `E1 jac b0=0 t=${t} p=${p}`).toBe(true);
          }
        }
      }
    });

    it('E2: k = 0 keeps concentrations constant but the physical sensitivity is not zero', () => {
      const y0 = [0.5, 0.25, 0.1];
      expect(analytical(4, y0, [0])).toEqual(y0);
      // -t*A0*B0 = -4 * 0.125 = -0.5 exactly.
      expect(jacobian(4, y0, [0])).toEqual([[-0.5], [-0.5], [0.5]]);
    });

    it('E3: elapsed-time composition (semigroup) holds for d > 0 and d = 0', () => {
      const t0 = 1.3;
      const dt = 2.7;
      for (const y0 of [
        [0.9, 0.2, 0.1],
        [0.4, 0.4, 0.05],
      ]) {
        const full = analytical(t0 + dt, y0, [0.4]);
        const mid = analytical(t0, y0, [0.4]);
        const rest = analytical(dt, mid, [0.4]);
        const scale = y0[0] + y0[1] + y0[2];
        for (let i = 0; i < 3; i++) {
          record('E-stress', rest[i], full[i], REL, 1e-14 * scale, `E3 species ${i} y0=${y0}`);
        }
      }
    });

    it('E4: overflowed m·φ uses the g = 1 limit without NaN (d = 0)', () => {
      const y = analytical(0.01, [1.7e308, 1.7e308, 0], [1e3]);
      expect(Number.isFinite(y[0])).toBe(true);
      expect(Number.isFinite(y[1])).toBe(true);
      expect(Number.isFinite(y[2])).toBe(true);
      expect(y[0] === y[1], 'E4 A = B at d = 0').toBe(true);
      record('E-stress', y[0], 0.1, REL, 0, 'E4 A = m/(1+m·u)');
      record('E-stress', y[2], 1.7e308, REL, 0, 'E4 C ~ m');
      const j = jacobian(0.01, [1.7e308, 1.7e308, 0], [1e3]);
      record('E-stress', j[0][0], -1e-4, REL, 0, 'E4 dA/dk = -t·A·B');
    });

    it('E5: overflowed u and d·u take the completed-reaction limit', () => {
      const y = analytical(1e200, [1, 1.5, 0], [1e200]);
      expect(Object.is(y[0], 0), 'E5 A exactly 0 (e^(-∞) underflow)').toBe(true);
      expect(y[1]).toBe(0.5);
      expect(y[2]).toBe(1);
      for (const row of jacobian(1e200, [1, 1.5, 0], [1e200])) {
        for (const v of row) expect(v === 0, 'E5 jacobian exactly 0 at A = 0').toBe(true);
      }
    });

    it('E6: extreme d/m underflow keeps a representable extent (m = 1e-290)', () => {
      const c = REF_CASES.find((x) => x.label === 'm4q')!;
      const y = analytical(c.t, [c.a0, c.b0, c.c0], [c.k]);
      record('E-stress', y[2], c.C, REL, REF_ATOL, 'E6 C = 1e-290 extent');
      record('E-stress', y[0], 0, REL, REF_ATOL, 'E6 A = 0');
      record('E-stress', y[1], c.B, REL, REF_ATOL, 'E6 B = excess');
    });

    it('E7: exponential underflow with representable quotient (subnormal tail)', () => {
      // k = 1e-6, A0 = 1e6, B0 = 2e6, t = 750: d·u = 750, so e^(-750)
      // underflows, while the quotient e^(-750)/(1/m + φ) is a subnormal
      // number ~9.5e-321. The reference is the 80-digit Decimal value,
      // parsed once from its exact decimal string.
      const REF_A = Number('9.5084248173753549056096920563e-321');
      const c = REF_CASES.find((x) => x.label === 'm4q')!;
      const y = analytical(750, [1e6, 2e6, 0], [1e-6]);
      expect(y[0]).toBeGreaterThan(0);
      expect(Math.abs(y[0] - REF_A), 'E7 subnormal absolute error <= 1e-322').toBeLessThanOrEqual(
        1e-322,
      );
      record('E-stress', y[1], 1e6, REL, 0, 'E7 B = m + residual');
      record('E-stress', y[2], 1e6, REL, 0, 'E7 C = m');
      expect(c.label).toBe('m4q');
    });
  });

  describe('F: function-level identifiability invariants', () => {
    it('F1: product sensitivity is non-zero for A0, B0 > 0 and t > 0', () => {
      for (const p of [[0], [0.3], [1e3]]) {
        for (const t of [0.5, 2, 50]) {
          // Gate on the independently computed concentrations: dC/dk = t·A·B
          // is positive exactly while both reactants remain representable.
          const y = analytical(t, [1, 0.5, 0], p);
          const dC = jacobian(t, [1, 0.5, 0], p)[2][0];
          if (Math.min(y[0], y[1]) > 0) {
            expect(dC, `F1 p=${p} t=${t}`).toBeGreaterThan(0);
          } else {
            expect(dC === 0, `F1 p=${p} t=${t}: completed reaction -> exact 0`).toBe(true);
          }
        }
      }
    });

    it('F2: increasing k always advances the reaction', () => {
      const y0 = [1, 0.5, 0];
      for (const t of [0.5, 2, 10]) {
        const low = analytical(t, y0, [0.1]);
        const high = analytical(t, y0, [0.2]);
        expect(high[2], `F2 C t=${t}`).toBeGreaterThan(low[2]);
        expect(high[0], `F2 A t=${t}`).toBeLessThan(low[0]);
      }
    });
  });

  describe('G: numerical edge-case closure (F2-F4)', () => {
    it('G1 (F2): underflowed k*t keeps a representable reaction extent (d = 0)', () => {
      // k*t = 1e-326 underflows to 0, but the progress m^2*u ~ 1e290 is
      // representable. References are 120-digit Decimal values generated
      // outside the repository from the exact binary inputs.
      const a0 = 1e308;
      const k = 1e-6;
      const t = 1e-320;
      const y = analytical(t, [a0, a0, 0], [k]);
      // The true A = B = m/(1+m*u) differs from m by ~1e290, which is below
      // half an ulp of 1e308: rounding to the initial value is the correctly
      // rounded output, not lost progress.
      expect(y[0], 'F2 A rounds to m (output representation limit)').toBe(a0);
      expect(y[1], 'F2 B rounds to m').toBe(a0);
      expect(y[2], 'F2 extent must not be erased').toBeGreaterThan(0);
      record('G-edge', y[2], Number('9.9998886718268298111989591222803816704483e+289'), REL, 0, 'F2 C extent');
      const j = jacobian(t, [a0, a0, 0], [k]);
      record('G-edge', j[0][0], Number('-9.9998886718268302537130257084818333588472e+295'), REL, 0, 'F2 dA/dk');
      record('G-edge', j[2][0], Number('9.9998886718268302537130257084818333588472e+295'), REL, 0, 'F2 dC/dk');
      expect(j[0][0]).toBeLessThan(0);
      expect(j[2][0]).toBeGreaterThan(0);
    });

    it('G2 (F3): overflowed k*t keeps the representable d*u exponent (d > 0)', () => {
      // k*t = 2e308 overflows, but d*u = 2 and m*u = 2e8 are representable,
      // so A = 1.565e-309 must not collapse to 0 and phi must not be 1/d.
      const m = 1e-300;
      const d = 1e-308;
      const k = 1e3;
      const t = 2e305;
      const y = analytical(t, [m, m + d, 0], [k]);
      expect(y[0], 'F3 A must not collapse to zero').toBeGreaterThan(0);
      // d used by the reference is B0 - A0 of the two binary inputs, exactly
      // the double subtraction the model performs.
      record('G-edge', y[0], Number('1.5651764111192159906004372573439451355632e-309'), REL, 0, 'F3 A');
      record('G-edge', y[1], Number('1.1565176402729970536169407484779543455990e-308'), REL, 0, 'F3 B');
      record('G-edge', y[2], Number('9.9999999843482361393987584460832242835220e-301'), REL, 0, 'F3 C');
      const j = jacobian(t, [m, m + d, 0], [k]);
      record('G-edge', j[0][0], Number('-3.6203082591971077495306611859338176925547e-312'), 0, 1e-322, 'F3 dA/dk subnormal');
      record('G-edge', j[2][0], Number('3.6203082591971077495306611859338176925547e-312'), 0, 1e-322, 'F3 dC/dk subnormal');
      // The A/B swap must exchange exactly the two reactant rows.
      expect(analytical(t, [m + d, m, 0], [k])).toEqual([y[1], y[0], y[2]]);
    });

    it('G3 (F3): overflowed k*t with d = 0 uses the reciprocal limit', () => {
      // Here phi = u = Infinity, so m*phi is taken from m*k*t and A from the
      // reciprocal form 1/(1/m + k*t) with k*t unrepresentable.
      const m = 1e-300;
      const k = 1e3;
      const t = 2e305;
      const y = analytical(t, [m, m, 0], [k]);
      expect(y[0], 'F3b A must not collapse to zero').toBeGreaterThan(0);
      expect(y[0], 'F3b A = B at d = 0').toBe(y[1]);
      record('G-edge', y[0], Number('4.9999999750000004287322344364726483178209e-309'), REL, 0, 'F3b A');
      record('G-edge', y[1], Number('4.9999999750000004287322344364726483178209e-309'), REL, 0, 'F3b B');
      record('G-edge', y[2], Number('9.9999999500000005005909140647652524922350e-301'), REL, 0, 'F3b C');
      const j = jacobian(t, [m, m, 0], [k]);
      record('G-edge', j[0][0], Number('-4.9999999500000006787322301506276150051521e-312'), 0, 1e-322, 'F3b dA/dk subnormal');
      record('G-edge', j[2][0], Number('4.9999999500000006787322301506276150051521e-312'), 0, 1e-322, 'F3b dC/dk subnormal');
    });

    it('G4 (F4): rhs keeps a representable rate when k*A overflows', () => {
      const rate = model.rhs(0, [1e308, 1e-3, 0], [1e3]);
      const ref = Number('1.0000000000000000317957453411621407788957e+308');
      expect(Number.isFinite(rate[0]), 'F4 rate finite').toBe(true);
      record('G-edge', rate[0], -ref, REL, 0, 'F4 rhs A');
      record('G-edge', rate[1], -ref, REL, 0, 'F4 rhs B');
      record('G-edge', rate[2], ref, REL, 0, 'F4 rhs C');
      // Ordinary non-negative inputs keep the plain left-associative product
      // bit-for-bit: the helper returns (k*A)*B whenever that pair is normal.
      const k = 0.1;
      const a = 2;
      const b = 0.5;
      expect(model.rhs(0, [a, b, 0], [k])).toEqual([-k * a * b, -k * a * b, k * a * b]);
    });

    it('G5 (F2 residual): underflowed progress keeps a subnormal extent (d = 0 and d > 0)', () => {
      // A0 = B0 = 1e4, k = fl(1e-6), t = MIN_VALUE = 2^-1074:
      // q = m·k·t ~ 4.94e-330 rounds to 0, while C = m^2·k·t/(1+q) is the
      // representable subnormal 100·2^-1074. A = B = m/(1+q) differs from m
      // by ~4.94e-322, below half an ulp of 1e4, so rounding to m is the
      // representation limit — the progress itself must appear in C.
      const a0 = 1e4;
      const k = 1e-6;
      const t = Number.MIN_VALUE;
      const y = analytical(t, [a0, a0, 0], [k]);
      expect(y[0], 'F2b A rounds to m (output representation limit)').toBe(a0);
      expect(y[1], 'F2b B rounds to m').toBe(a0);
      expect(y[2], 'F2b extent must not be erased').toBeGreaterThan(0);
      record(
        'G-edge',
        y[2],
        Number('4.940656458412465218191654365888489225720362455768e-322'),
        REL,
        0,
        'F2b C subnormal',
      );
      const j = jacobian(t, [a0, a0, 0], [k]);
      record(
        'G-edge',
        j[0][0],
        Number('-4.940656458412465441765687928682213723650598026143e-316'),
        REL,
        0,
        'F2b dA/dk',
      );
      record(
        'G-edge',
        j[2][0],
        Number('4.940656458412465441765687928682213723650598026143e-316'),
        REL,
        0,
        'F2b dC/dk',
      );

      // Same u-underflow branch with d = 1e308 > 0 and k = fl(1e-6): m·phi
      // still underflows (m = 1e-4), d·u = 4.94e-22 is far below an ulp of m,
      // so A and B stay at their representation limit while C = mx·m·k·t·h
      // carries the progress as the representable 4.94e-26.
      const m = 1e-4;
      const mx = 1e308;
      const kd = 1e-6;
      const yd = analytical(t, [m, mx, 0], [kd]);
      expect(yd[0], 'F2b(d>0) A at representation limit').toBe(m);
      record(
        'G-edge',
        yd[0],
        Number('1.000000000000000047921241958213454736578493893444e-4'),
        REL,
        0,
        'F2b(d>0) A',
      );
      expect(yd[1], 'F2b(d>0) B = mx (representation limit)').toBe(mx);
      record(
        'G-edge',
        yd[1],
        Number('1.000000000000000010979063629440455417404923096773e+308'),
        REL,
        0,
        'F2b(d>0) B',
      );
      expect(yd[2], 'F2b(d>0) extent must not be erased').toBeGreaterThan(0);
      record(
        'G-edge',
        yd[2],
        Number('4.940656458412465509199050074310598132414371717558e-26'),
        REL,
        0,
        'F2b(d>0) C',
      );
      const jd = jacobian(t, [m, mx, 0], [kd]);
      record(
        'G-edge',
        jd[0][0],
        Number('-4.940656458412465732771863132792333158655612924423e-20'),
        REL,
        0,
        'F2b(d>0) dA/dk',
      );
      record(
        'G-edge',
        jd[2][0],
        Number('4.940656458412465732771863132792333158655612924423e-20'),
        REL,
        0,
        'F2b(d>0) dC/dk',
      );
    });

    it('G6 (F2 ordering): representable u keeps the extent at MIN_VALUE', () => {
      // A0 = 1e-6, B0 = 1e3, k = 1e3, t = MIN_VALUE: u = k·t = 1000·MIN_VALUE
      // is a representable subnormal, so this does NOT enter the u-underflow
      // branch. The true C = mx·m·k·t·h/(1 + q) ~ MIN_VALUE while q = m·k·t
      // ~ 4.94e-327 rounds to 0; grouping mx·m·t would erase the progress,
      // whereas the generic numerator keeps it.
      const t = Number.MIN_VALUE;
      const k = 1e3;
      const y = analytical(t, [1e-6, 1e3, 0], [k]);
      expect(k * t, 'G6 u = k·t is not underflowed').toBeGreaterThan(0);
      expect(y[0], 'G6 A rounds to m').toBe(1e-6);
      expect(y[1], 'G6 B rounds to mx').toBe(1e3);
      expect(y[2], 'G6 extent = nearest double of the Decimal reference').toBe(Number.MIN_VALUE);
      record('G-edge', y[0], Number('9.999999999999999547481118258862586856139387236908e-7'), REL, 0, 'G6 A');
      record('G-edge', y[1], Number('1.000000000000000002524757246869760614338407123114e+3'), REL, 0, 'G6 B');
      record('G-edge', y[2], Number('4.940656458412465218191654365888489225720362455768e-324'), REL, 0, 'G6 C');
      const j = jacobian(t, [1e-6, 1e3, 0], [k]);
      // dC/dk = t·A·B ~ 4.94e-327 is below the smallest double: 0 is the
      // correctly rounded derivative, not a lost representable value.
      record(
        'G-edge',
        j[0][0],
        Number('-4.940656458412465230665612563559246838576557384586e-327'),
        REL,
        REF_ATOL,
        'G6 dA/dk below range',
      );
      record(
        'G-edge',
        j[2][0],
        Number('4.940656458412465230665612563559246838576557384586e-327'),
        REL,
        REF_ATOL,
        'G6 dC/dk below range',
      );
      expect(Math.abs(j[0][0]), 'G6 dA/dk rounds to 0 (sign preserved)').toBe(0);
      expect(j[2][0], 'G6 dC/dk rounds to 0').toBe(0);
    });

    it('G7 (F2 normal path): subnormal u must not lose the h correction', () => {
      // A0 = 1e-4, B0 = 1e308, k = 1e3, t = MIN_VALUE: u = 4.94e-321 is a
      // representable subnormal and d·u = 4.94e-13, so φ = u·h with
      // h = 1 − 2.47e-13. Rounding φ onto the subnormal grid (one ulp =
      // MIN_VALUE, φ ~ 1000 ulps) discards h and inflates C by 2.47e-13;
      // evaluating the extent through u and h keeps the correction.
      const t = Number.MIN_VALUE;
      const k = 1e3;
      const m = 1e-4;
      const mx = 1e308;
      const y = analytical(t, [m, mx, 0], [k]);
      expect(y[0], 'G7 A reflects conversion').toBeLessThan(m);
      record('G-edge', y[0], Number('9.999999999995059822758948993364497529592096915682e-5'), REL, 0, 'G7 A');
      expect(y[1], 'G7 B = mx (representation limit)').toBe(mx);
      record('G-edge', y[1], Number('1.000000000000000010979063629440455417404923096773e+308'), REL, 0, 'G7 B');
      record('G-edge', y[2], Number('4.940656458411245228462301702041068832069427781699e-17'), REL, 0, 'G7 C');
      const j = jacobian(t, [m, mx, 0], [k]);
      record(
        'G-edge',
        j[0][0],
        Number('-4.940656458410024724150299463668882945324276303086e-20'),
        REL,
        0,
        'G7 dA/dk',
      );
      record(
        'G-edge',
        j[2][0],
        Number('4.940656458410024724150299463668882945324276303086e-20'),
        REL,
        0,
        'G7 dC/dk',
      );
    });

    it('G8 (F2 rounding): four-factor extent must round to MIN_VALUE, not 0', () => {
      // A0 = 1000, B0 = fl(0.00149), k = fl(0.49), t = MIN_VALUE:
      // u = fl(k·t) = 0 because 0.49·MIN_VALUE < half a subnormal spacing, so
      // this is the u-underflow branch with d·u ~ 2.4e-321 and h = 1. The true
      // extent is mx·m·k·t = 0.7301·MIN_VALUE, whose nearest double is
      // MIN_VALUE. Rounding mx·m·t first gives 1·MIN_VALUE and multiplying by
      // k = 0.49 then lands below half a subnormal spacing: the representable
      // progress is erased. The four-factor product below carries one binary
      // exponent, so its single final rounding sees 0.7301·MIN_VALUE.
      const t = Number.MIN_VALUE;
      const k = 0.49;
      const a0 = 1000;
      const b0 = 0.00149;
      expect(k * t, 'G8 u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, 0], [k]);
      expect(y[0], 'G8 A at representation limit').toBe(a0);
      expect(y[1], 'G8 B = m (representation limit)').toBe(b0);
      expect(y[2], 'G8 extent must round to MIN_VALUE, not 0').toBe(Number.MIN_VALUE);
      record(
        'G-edge',
        y[0],
        Number('1.000000000000000010222725443931324207369470968843e+3'),
        REL,
        0,
        'G8 A',
      );
      record(
        'G-edge',
        y[1],
        Number('1.490000000000000004996003610813204431906342506409e-3'),
        REL,
        0,
        'G8 B',
      );
      record(
        'G-edge',
        y[2],
        Number('3.607173280286940965744113896520233686738766575745e-324'),
        REL,
        0,
        'G8 C = 0.7301·MIN_VALUE',
      );
      const j = jacobian(t, [a0, b0, 0], [k]);
      // t·A·B = 1.49·MIN_VALUE, whose nearest double is MIN_VALUE.
      record(
        'G-edge',
        j[0][0],
        Number('-7.361578123034573608169804505586489526810898643010e-324'),
        REL,
        0,
        'G8 dA/dk',
      );
      record(
        'G-edge',
        j[1][0],
        Number('-7.361578123034573608169804505586489526810898643010e-324'),
        REL,
        0,
        'G8 dB/dk',
      );
      record(
        'G-edge',
        j[2][0],
        Number('7.361578123034573608169804505586489526810898643010e-324'),
        REL,
        0,
        'G8 dC/dk',
      );
      expect(j[0][0], 'G8 dA/dk = −MIN_VALUE').toBe(-Number.MIN_VALUE);
      expect(j[1][0], 'G8 dB/dk = −MIN_VALUE').toBe(-Number.MIN_VALUE);
      expect(j[2][0], 'G8 dC/dk = +MIN_VALUE').toBe(Number.MIN_VALUE);
    });

    it('G9a (F2 midpoint): extent 7e-7 ulp above the midpoint must round up', () => {
      // u-underflow branch (u = fl(k·t) = 0), exact d·k·t = 1.5e-317 and
      // h = 1 - d·k·t/2. The exact extent is
      //   (2652406978875216 + 1/2 + 7.2637e-7)·MIN_VALUE,
      // i.e. only 7.3e-7 of one subnormal ulp above the rounding midpoint
      // (relative distance 2.7e-22), so the correctly rounded double is the
      // UPPER neighbour. A four-mantissa-multiplication product carries
      // ~1e-16 relative rounding noise, far larger than that distance, and
      // lands one ulp low.
      const a0 = 121580746.18776844;
      const b0 = 125143826.04406326;
      const k = 7.434008987152585e-05;
      const t = 2345 * Number.MIN_VALUE;
      expect(k * t, 'G9a u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, 0], [k]);
      // Independent reference (Python Decimal, prec 500, from_float):
      // 1.310463167051813419316090559663363711146852587619722352792454e-308.
      expect(y[2], 'G9a must round up to the upper neighbour').toBe(
        Number('1.3104631670518137e-308'),
      );
      record(
        'G-edge',
        y[2],
        Number('1.310463167051813419316090559663363711146852587619722352792454e-308'),
        REL,
        0,
        'G9a C just above midpoint',
      );
    });

    it('G9b (F2 midpoint): extent 7e-6 ulp below the midpoint must round down', () => {
      // Same branch, exact extent = (1443637692894364 + 1/2 - 7.4909e-6)·MIN_VALUE:
      // 7.5e-6 of one ulp below the midpoint, so the correctly rounded double
      // is the LOWER neighbour. The four-rounding mantissa product lands one
      // ulp high, the opposite error direction to G9a.
      const a0 = 46124155.932384044;
      const b0 = 76619532.71852376;
      const k = 0.00013486243872420396;
      const t = 3029 * Number.MIN_VALUE;
      expect(k * t, 'G9b u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, 0], [k]);
      // Independent reference: 7.132517891006213337443203449969814113216830588987284983390972e-309.
      expect(y[2], 'G9b must round down to the lower neighbour').toBe(
        Number('7.13251789100621e-309'),
      );
      record(
        'G-edge',
        y[2],
        Number('7.132517891006213337443203449969814113216830588987284983390972e-309'),
        REL,
        0,
        'G9b C just below midpoint',
      );
    });

    it('G9c (F2 direction): opposite mantissa-error direction away from a midpoint', () => {
      // 0.4714 ulp below an integer ulp (not near a midpoint): the exact
      // extent is 2.1477864855185080864...e-308 and rounds down, while the
      // four-rounding mantissa product lands above the exact value and yields
      // 2.1477864855185086e-308. This pins the error SIGN of the product, not
      // just its magnitude: G9a errs low, G9b and G9c err high.
      const a0 = 105538395.36843237;
      const b0 = 134662537.1069874;
      const k = 7.506224616079813e-05;
      const t = 4075 * Number.MIN_VALUE;
      expect(k * t, 'G9c u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, 0], [k]);
      // Independent reference: 2.147786485518508086497730958725011420420914031441089709240984e-308.
      expect(y[2], 'G9c must round to the nearest double').toBe(
        Number('2.147786485518508e-308'),
      );
      record(
        'G-edge',
        y[2],
        Number('2.147786485518508086497730958725011420420914031441089709240984e-308'),
        REL,
        0,
        'G9c C opposite error direction',
      );
    });

    it('G9d (adaptive refinement): the first bracket straddles the midpoint, the second decides', () => {
      // u = fl(k·t) = 0 with d = fl(mx − m) = MAX_VALUE, so x = d·k·t ≈ 2.22e-16
      // and the first rational bracket [S_1, S_0] = [1 − x/2, 1] spans 0.512
      // ulp of the extent: its corners round to the two neighbouring doubles
      // 2.220446049250264e-19 and 2.2204460492502645e-19, so it cannot decide.
      // The exact extent is only 4.0e-3 ulp BELOW that rounding midpoint. The
      // second partial sum S_2 = 1 − x/2 + x²/6 narrows the bracket by a factor
      // x²/6 ≈ 8.2e-33 relative (~1.7e16), and both corners then round to the
      // lower double. This exercises the refinement path: a single-term return
      // would have to guess between the two neighbours.
      const a0 = 0.0009999999999999827;
      const b0 = Number.MAX_VALUE;
      const k = 0.2499999999999989;
      const t = Number.MIN_VALUE;
      expect(k * t, 'G9d u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, 0], [k]);
      // Independent reference (Python Decimal, prec 900, from_float, exact h
      // series, d = fl(mx − m)):
      // 2.220446049250264254671313231161045484189951443481400778888794e-19,
      // i.e. 0.496000 ulp above the lower double and 0.004000 ulp below the
      // midpoint, so it rounds DOWN.
      expect(y[2], 'G9d must round down to the lower neighbour').toBe(
        Number('2.220446049250264e-19'),
      );
      record(
        'G-edge',
        y[2],
        Number('2.220446049250264254671313231161045484189951443481400778888794e-19'),
        REL,
        0,
        'G9d two-term refinement',
      );
    });
  });

  describe('W: final acceptance (C0 rounding, conservation, A/B accuracy)', () => {
    const ulpAt = (x: number): number => {
      const a = Math.abs(x);
      if (a === 0) return Number.MIN_VALUE;
      if (a < 2 ** -1022) return Number.MIN_VALUE;
      return 2 ** (Math.floor(Math.log2(a)) - 52);
    };

    // ULP distance of `actual` from the correctly rounded reference `ref`,
    // with the direction logged so every case reports its error sign. The
    // real gate is the ulp bound; record() adds the shared abs/rel bucket.
    const checkAcc = (label: string, actual: number, ref: number, gate: number): void => {
      const err = actual - ref;
      const u = err / ulpAt(ref);
      const dir = err > 0 ? '+' : err < 0 ? '-' : '0';
      console.info(
        `[M4 W3] ${label}: actual=${actual} ref=${ref} ulp=${u.toFixed(3)} dir=${dir}`,
      );
      expect(Math.abs(u), `${label}: |ulp err| <= ${gate}`).toBeLessThanOrEqual(gate);
      record('W3', actual, ref, REL, 0, label);
    };

    // Mixed-definition conservation residual (A from the rounded du, C from
    // the exact d·k·t) in ulp of the conserved initial quantity.
    const consUlp = (lhs: number, rhs: number): number =>
      rhs === 0 ? Math.abs(lhs) / ulpAt(lhs) : Math.abs(lhs - rhs) / ulpAt(rhs);
    const checkCons = (label: string, lhs: number, rhs: number): void => {
      const u = consUlp(lhs, rhs);
      console.info(`[M4 W2] ${label}: residual=${u.toFixed(3)} ulp of initial`);
      expect(u, `${label}: conservation within 2 ulp`).toBeLessThanOrEqual(2);
    };

    it('W1a (C0 double rounding): exact sum just above 2^-61 must round up', () => {
      // u = fl(k·t) = 0 (G9d parameters), exact extent
      // E = 2.220446049250264254671313231161045484190e-19. C0 is chosen so the
      // exact sum C0 + E lies just above the binade boundary 2^-61 = 0x1p-61:
      //   fl(C0 + fl(E)) = 0x1.0000000000000p-61 (too low by 1 ulp)
      // while the correctly rounded fl(C0 + E) = 0x1.0000000000001p-61.
      // Independent reference (Python Decimal, prec 900, from_float).
      const a0 = 0.0009999999999999827;
      const b0 = Number.MAX_VALUE;
      const k = 0.2499999999999989;
      const t = Number.MIN_VALUE;
      const c0 = 2.1163626406917542e-19;
      expect(k * t, 'W1a u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, c0], [k]);
      expect(y[2], 'W1a C = fl(C0 + E), rounded once').toBe(
        Number('4.336808689942019e-19'),
      );
      record(
        'W1',
        y[2],
        Number('4.33680868994201845632761040448872742298162738e-19'),
        REL,
        0,
        'W1a single rounding up',
      );
    });

    it('W1b (C0 double rounding): opposite direction, C0 + fl(E) rounds high', () => {
      // Same branch with k = fl(0.24999999999999): the exact extent rounds
      // DOWN (E = 2.2204460492501853685...e-19), so fl(C0 + fl(E)) lands one
      // ulp HIGH (0x1.0000000000002p-61) while fl(C0 + E) = 0x1.0000000000001p-61.
      const a0 = 0.0009999999999999827;
      const b0 = Number.MAX_VALUE;
      const k = 0.24999999999999;
      const t = Number.MIN_VALUE;
      const c0 = 2.1163626406918336e-19;
      expect(k * t, 'W1b u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, c0], [k]);
      expect(y[2], 'W1b C = fl(C0 + E), rounded once').toBe(
        Number('4.336808689942019e-19'),
      );
      record(
        'W1',
        y[2],
        Number('4.33680868994201901484729427818021254035064373e-19'),
        REL,
        0,
        'W1b single rounding down',
      );
    });

    it('W1c (C0 double rounding): d = 0 exact rational path includes C0', () => {
      // d = 0, u = fl(k·t) = 0: E = m·M²/(1+M) is rational (h = 1). With
      // C0 = 1.3309779961735633e95 the exact C = 1.06799351796045517378...e96
      // lies just above 2^319; fl(C0 + fl(E)) = 0x1.0000000000000p+319 is one
      // ulp low. The corrected path rounds the exact rational C once.
      const a0 = 8.7e209;
      const b0 = 8.7e209;
      const k = 0.25;
      const t = Number.MIN_VALUE;
      const c0 = 1.3309779961735633e95;
      expect(k * t, 'W1c u = k·t underflows to 0').toBe(0);
      const y = analytical(t, [a0, b0, c0], [k]);
      expect(y[0], 'W1c A = B at d = 0').toBe(y[1]);
      expect(y[2], 'W1c C = fl(C0 + E), rounded once').toBe(
        Number('1.0679935179604553e+96'),
      );
      record(
        'W1',
        y[2],
        Number('1.06799351796045517378545894190838363528768116e+96'),
        REL,
        0,
        'W1c d = 0 exact rational',
      );
    });

    it('W2a (conservation, d = 0): A === B exactly, A+C and B+C conserved', () => {
      // A and B are the same float when the initial concentrations are equal;
      // the conserved sums A+C = A0+C0 and B+C = B0+C0 must agree with their
      // initial values within 2 ulp even though C is rounded from the exact
      // d·k·t while A/B use the rounded du (mixed definition).
      const cases: [number, number, number, number, number, string][] = [
        [8.7e209, 8.7e209, 0, 0.25, Number.MIN_VALUE, 'u0 normal'],
        [1e-310, 1e-310, 0, 0.49, Number.MIN_VALUE, 'u0 subnormal'],
        [1e-300, 1e-300, 0, 1, 1, 'generic d=0'],
        [0.4, 0.4, 0.05, 1e3, Number.MIN_VALUE, 'G7 d=0'],
      ];
      for (const [a0, b0, c0, k, t, name] of cases) {
        const y = analytical(t, [a0, b0, c0], [k]);
        expect(y[0], `W2a ${name}: A === B at d = 0`).toBe(y[1]);
        checkCons(`W2a ${name} A+C`, y[0] + y[2], a0 + c0);
        checkCons(`W2a ${name} B+C`, y[1] + y[2], b0 + c0);
      }
    });

    it('W2b (conservation, d > 0): A+C, B+C and B−A within 2 ulp', () => {
      // Spans u-underflow (normal + subnormal + nonzero C0), the G7 branch
      // (0 < u < MIN_NORMAL) and generic normal/swap/near-MIN_NORMAL cases.
      const cases: [number, number, number, number, number, string][] = [
        [1e-3, Number.MAX_VALUE, 0, 0.2499999999999989, Number.MIN_VALUE, 'u0 normal'],
        [1e-320, 1e-315, 0, 0.25, Number.MIN_VALUE, 'u0 subnormal'],
        [1e-3, 1e308, 1.3309779961735633e95, 0.25, Number.MIN_VALUE, 'u0 C0>0'],
        [1e-4, 1e308, 0, 1e3, Number.MIN_VALUE, 'G7'],
        [0.5, 2.0, 0.25, 0.7, 3.0, 'generic'],
        [2.0, 0.5, 0.25, 0.7, 3.0, 'generic swap'],
        [6.3e-308, 1.0, 0, 1.0, 1.0, 'near MIN_NORMAL'],
      ];
      for (const [a0, b0, c0, k, t, name] of cases) {
        const y = analytical(t, [a0, b0, c0], [k]);
        checkCons(`W2b ${name} A+C`, y[0] + y[2], a0 + c0);
        checkCons(`W2b ${name} B+C`, y[1] + y[2], b0 + c0);
        checkCons(`W2b ${name} B-A`, y[1] - y[0], b0 - a0);
      }
    });

    it('W3a (A/B accuracy, normal): u-underflow, G7 and generic within 4 ulp', () => {
      // Reference: exact closed form at prec-900 Decimal (see W3 header).
      const cases: [string, number, number, number, number, number, string, string][] = [
        ['U1 u0', 0.0009999999999999827, Number.MAX_VALUE, 0, 0.2499999999999989, Number.MIN_VALUE,
          '9.9999999999998245153731702e-4', '1.7976931348623157081452742e+308'],
        ['U2 u0 d=0', 8.7e209, 8.7e209, 0, 0.25, Number.MIN_VALUE,
          '8.7000000000000003440771755e+209', '8.7000000000000003440771755e+209'],
        ['G1 G7', 1e-4, 1e308, 0, 1e3, Number.MIN_VALUE,
          '9.9999999999950598227589490e-5', '1.0000000000000000109790636e+308'],
        ['G3 u0', 1e-4, 1e308, 0, 0.5, Number.MIN_VALUE,
          '9.9999999999999980088891310e-5', '1.0000000000000000109790636e+308'],
        ['N1 generic', 1.0, 2.0, 0, 0.1, 1.0,
          '8.2621286824212354807812478e-1', '1.8262128682421235480781248e+0'],
        ['N5 generic', 0.5, 2.0, 0.25, 0.7, 3.0,
          '1.6243565406533530702192208e-2', '1.5162435654065335307021922e+0'],
        ['N7 swap', 2.0, 0.5, 0.25, 0.7, 3.0,
          '1.5162435654065335307021922e+0', '1.6243565406533530702192208e-2'],
        ['N8 near MIN_NORMAL', 6.3e-308, 1.0, 0, 1.0, 1.0,
          '2.3176404793800864522548350e-308', '1.0000000000000000000000000e+0'],
      ];
      for (const [name, a0, b0, c0, k, t, aRef, bRef] of cases) {
        const y = analytical(t, [a0, b0, c0], [k]);
        checkAcc(`W3a ${name} A`, y[0], Number(aRef), 4);
        checkAcc(`W3a ${name} B`, y[1], Number(bRef), 4);
      }
    });

    it('W3b (A/B accuracy, subnormal): exactly rounded within 0.5 MIN_VALUE', () => {
      // limiting collapses to m exactly when m·φ underflows to 0, so A = m and
      // B = m + d are the committed floats; the gate 0.5 MIN_VALUE = 0.5 ulp
      // of a subnormal result admits only the exact value.
      const cases: [string, number, number, number, number, number, string, string][] = [
        ['U3 u0 d=0', 1e-310, 1e-310, 0, 0.49, Number.MIN_VALUE,
          '9.9999999999999694493275029e-311', '9.9999999999999694493275029e-311'],
        ['U4 u0 d>0', 1e-320, 1e-315, 0, 0.25, Number.MIN_VALUE,
          '9.9998886718268300541337524e-321', '9.9999999848168380869801553e-316'],
      ];
      for (const [name, a0, b0, c0, k, t, aRef, bRef] of cases) {
        const y = analytical(t, [a0, b0, c0], [k]);
        checkAcc(`W3b ${name} A`, y[0], Number(aRef), 0.5);
        checkAcc(`W3b ${name} B`, y[1], Number(bRef), 0.5);
      }
    });

    it('W3c (Jacobian): physical dA/dk=dB/dk=−t·A·B, dC/dk=+t·A·B within 8 ulp', () => {
      const cases: [string, number, number, number, number, number, string][] = [
        ['U1 u0', 0.0009999999999999827, Number.MAX_VALUE, 0, 0.2499999999999989, Number.MIN_VALUE,
          '8.8817841970010954756543824e-19'],
        ['U5 u0 C0', 1e-3, 1e308, 1.3309779961735633e95, 0.25, Number.MIN_VALUE,
          '4.9406564584124649886053865e-19'],
        ['N1 generic', 1.0, 2.0, 0, 0.1, 1.0, '1.5088405718910001542726753e+0'],
        ['N5 generic', 0.5, 2.0, 0.25, 0.7, 3.0, '7.3887604580749886639516800e-2'],
        ['N7 swap', 2.0, 0.5, 0.25, 0.7, 3.0, '7.3887604580749886639516800e-2'],
        ['N8 near MIN_NORMAL', 6.3e-308, 1.0, 0, 1.0, 1.0, '2.3176404793800864522548350e-308'],
      ];
      for (const [name, a0, b0, c0, k, t, jRef] of cases) {
        const J = jacobian(t, [a0, b0, c0], [k]);
        const ref = Number(jRef);
        checkAcc(`W3c ${name} dC/dk`, J[2][0], ref, 8);
        checkAcc(`W3c ${name} dA/dk`, J[0][0], -ref, 8);
        checkAcc(`W3c ${name} dB/dk`, J[1][0], -ref, 8);
      }
    });
  });

  it('report: per-group error statistics (coverage only; gates ran per point)', () => {
    const required = ['A9-dfdt', 'B-decimal', 'B-m3', 'B-swap', 'C-ode-t1', 'C-ode-t2', 'D-fd', 'D-aug', 'D-aug-y', 'E-stress'];
    for (const g of required) {
      const b = buckets.get(g);
      expect(b, `bucket ${g} exists`).toBeDefined();
      expect(b!.n, `bucket ${g} non-empty`).toBeGreaterThan(0);
    }
    for (const [g, b] of buckets) {
      console.info(
        `[M4 ${g}] n=${b.n} maxAbs=${b.maxAbs.toExponential(3)} @ ${b.maxAbsLabel} | maxRel=${b.maxRel.toExponential(3)} @ ${b.maxRelLabel}`,
      );
    }
    for (const line of solverRuns) console.info(`[M4 solver] ${line}`);
  });
});