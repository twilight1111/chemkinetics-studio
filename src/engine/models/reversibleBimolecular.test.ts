import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { reversibleBimolecular as m6 } from './reversibleBimolecular';

/**
 * P5-2 M6 (A + B ⇌ C) acceptance suite.
 *
 * References (read-only, generated outside the repo; the production model is
 * never used to build them):
 *  - `c2`: frozen C2 decimal-semantics cards (exact rational literals, mpmath
 *    dps=60 closed form; sensitivities from an independent high-precision
 *    sensitivity-ODE integrator).
 *  - `binary64`: the SAME cards recomputed for the exact IEEE-754 doubles the
 *    engine actually receives (mp.mpf(float) is the exact binary value). This
 *    is the strict-semantics reference; it is why card 6 must NOT take the
 *    exact-equilibrium branch (its binary64 M = 6.661e-18 ≠ 0).
 *  - `pressure`: kf=1e-6, kr=1e3, A0=B0=C0=1e150, where λt ≈ 8.9e73 puts the
 *    system at equilibrium to double resolution; reference is the exact
 *    equilibrium closed form (Sf = ab/L, Sr = -c/L).
 *
 * Tolerances (pre-registered in C3-1):
 *  - states: |prod - ref| ≤ τ · S, S = max(|A0|,|B0|,|C0|,|A|,|B|,|C|),
 *    τ = 1e-13 (normal and binary64; C2 is decimal semantics, so a ~1e-16
 *    representation offset is expected).
 *  - sensitivities: |prod - ref| ≤ τ · max(|ref|, T) + floor, where T is the
 *    independently computed conditioning scale T_Sf / T_Sr (the absolute-value
 *    version of the closed-form derivative) and floor = 1e-18 · S accounts for
 *    the reference integrator's documented 1e-22 absolute tolerance (margin
 *    1e4) when the true sensitivity decays far below the state scale.
 *    τ = 2e-13 normal cards, 1e-12 special cards.
 *  - pressure: pure relative comparison, τ = 1e-12.
 */

interface Row {
  t: string;
  A: string;
  B: string;
  C: string;
  Sf: string;
  Sr: string;
}
interface Card {
  id: string;
  kf: string;
  kr: string;
  A0: string;
  B0: string;
  C0: string;
  times: string[];
  rows: Row[];
  /** High-precision kf·A0·B0 − kr·C0 for the exact binary64 inputs. */
  M?: string;
}
interface Fixture {
  c2: Card[];
  binary64: Card[];
  pressure: {
    kf: string;
    kr: string;
    A0: string;
    B0: string;
    C0: string;
    times: string[];
    equilibrium: { A: string; B: string; C: string; Sf: string; Sr: string };
  };
}

const fixture: Fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./__fixtures__/m6AcceptanceReference.json', import.meta.url)), 'utf8'),
);

const SPECIAL = new Set(['exact-equilibrium', 'M4-limit-A0eqB0-kr0', 'kf-zero', 'kr-zero-unequal', 'both-zero']);
const TAU_STATE = 1e-13;
const TAU_SENS = 2e-13;
const TAU_SENS_SPECIAL = 1e-12;
const TAU_PRESSURE = 1e-12;

function inputsOf(card: Card): { kf: number; kr: number; y0: number[] } {
  return { kf: Number(card.kf), kr: Number(card.kr), y0: [Number(card.A0), Number(card.B0), Number(card.C0)] };
}

/**
 * Independent conditioning scales T_Sf / T_Sr for the sensitivity tolerance.
 * Once more the absolute-value version of the closed-form derivative; it does
 * not import or call any production code, only elementary math.
 */
function sensitivityScales(kf: number, kr: number, a0: number, b0: number, c0: number, t: number) {
  if (t === 0) return { tSf: 0, tSr: 0 };
  if (kf === 0) {
    const lam = kr;
    if (lam === 0) return { tSf: Math.abs(a0 * b0) * t, tSr: Math.abs(c0) * t };
    const e = Math.exp(-lam * t);
    const phi = 1 - e;
    const bigPhi = phi / lam;
    const tSf =
      Math.abs(a0 * b0) * bigPhi +
      Math.abs(c0) * (Math.abs(a0) + Math.abs(b0)) * t * e +
      c0 * c0 * Math.abs(e - e * e) / lam;
    const tSr = Math.abs(c0) * t * e;
    return { tSf, tSr };
  }
  const L = kf * (a0 + b0) + kr;
  const M = kf * a0 * b0 - kr * c0;
  const p2 = 2 * kf * kr * (a0 + b0 + 2 * c0);
  const lam = Math.hypot(kf * Math.abs(a0 - b0), Math.sqrt(Math.max(p2, 0)), kr);
  if (lam === 0) {
    // kr = 0, a0 = b0: double root a = (a0+b0)/2.
    const aRoot = (a0 + b0) / 2;
    const x = kf * aRoot * t;
    const u = 1 / (1 + x);
    const w = x * u;
    const qc = (1 + x + (x * x) / 3) / ((1 + x) * (1 + x));
    const tSf = Math.abs(aRoot * aRoot * t * u * u);
    const tSr = Math.abs(t) * (Math.abs(c0 * qc) + Math.abs((aRoot / 2) * w * u) + Math.abs((aRoot / 3) * w * w));
    return { tSf, tSr };
  }
  const r1 = (2 * M) / (L + lam);
  const r2 = (L + lam) / (2 * kf);
  const d = r2 - r1;
  const x = lam * t;
  const e = Number.isFinite(x) ? Math.exp(-x) : 0;
  const phi = 1 - e;
  const bigPhi = Number.isFinite(x) ? phi / lam : 1 / lam;
  const krkf = kr / kf;
  const pq = krkf * (c0 + r1);
  const pq2 = krkf * (c0 + r2);
  const halfSum = Math.hypot(a0 - b0, 2 * Math.sqrt(Math.max(pq, 0)));
  const P0 = r2 * r2 * pq;
  const P2 = r1 * r1 * pq2;
  const K = r1 * r2 * (d * halfSum - 2 * pq);
  const D0 = d + r1 * phi;
  const tE = t * e;
  const tSf = (Math.abs(P0) * bigPhi + Math.abs(K) * tE + Math.abs(P2) * bigPhi * e) / (D0 * D0);
  let jL: number;
  let kL: number;
  if (!Number.isFinite(x)) {
    jL = 1 / lam;
    kL = 1 / lam;
  } else if (x === 0) {
    jL = 0;
    kL = 0;
  } else if (x < 0.5) {
    jL = t * ((x * x) / 3 - (x * x * x) / 3 + (11 * x * x * x * x) / 60);
    kL = t * (x / 2 - (x * x) / 3 + (x * x * x) / 8);
  } else {
    const j = 1 - Math.exp(-2 * x) - 2 * x * e;
    const k0 = 1 - (1 + x) * e;
    jL = j / lam;
    kL = k0 / lam;
  }
  const tSr =
    (Math.abs(c0) * d * d * bigPhi + r1 * r1 * Math.abs(c0 + r2) * jL + Math.abs(d * r1) * Math.abs(2 * c0 + r2) * kL) /
    (D0 * D0);
  return { tSf, tSr };
}

function stateScale(y0: readonly number[], out: readonly number[]): number {
  let s = 0;
  for (const v of y0) s = Math.max(s, Math.abs(v));
  for (const v of out) s = Math.max(s, Math.abs(v));
  return s;
}

function expectState(actual: number, ref: number, scale: number, msg: string) {
  expect(Math.abs(actual - ref), `${msg} got ${actual} ref ${ref} tol ${TAU_STATE * scale}`).toBeLessThanOrEqual(
    TAU_STATE * scale,
  );
}

function expectSens(actual: number, ref: number, tScale: number, floor: number, tau: number, msg: string) {
  const tol = tau * Math.max(Math.abs(ref), tScale) + floor;
  expect(Math.abs(actual - ref), `${msg} got ${actual} ref ${ref} tScale ${tScale} tol ${tol}`).toBeLessThanOrEqual(
    tol,
  );
}

function runCardAgainstReference(card: Card, label: string) {
  const { kf, kr, y0 } = inputsOf(card);
  const params = [kf, kr];
  const isSpecial = SPECIAL.has(card.id);
  const tau = isSpecial ? TAU_SENS_SPECIAL : TAU_SENS;

  it(`${label}/${card.id}: analytical states match, conservation and non-negativity hold`, () => {
    card.rows.forEach((row) => {
      const t = Number(row.t);
      const out = m6.analytical!(t, y0, params);
      const ref = [Number(row.A), Number(row.B), Number(row.C)];
      const scale = stateScale(y0, ref.concat(out));
      for (let i = 0; i < 3; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
        expectState(out[i], ref[i], scale, `${label}/${card.id} t=${row.t} species[${i}]`);
        expect(out[i], `${label}/${card.id} t=${row.t} species[${i}] non-negative`).toBeGreaterThanOrEqual(0);
      }
      // Three conservation relations of the reaction progress variable.
      expect(Math.abs(out[0] - out[1] - (y0[0] - y0[1]))).toBeLessThanOrEqual(1e-14 * scale);
      expect(Math.abs(out[0] + out[2] - (y0[0] + y0[2]))).toBeLessThanOrEqual(1e-14 * scale);
      expect(Math.abs(out[1] + out[2] - (y0[1] + y0[2]))).toBeLessThanOrEqual(1e-14 * scale);
    });
  });

  it(`${label}/${card.id}: analytic jacobian matches the independent sensitivity reference`, () => {
    card.rows.forEach((row) => {
      const t = Number(row.t);
      const j = m6.jacobian!(t, y0, params);
      const scale = stateScale(y0, [Number(row.A), Number(row.B), Number(row.C)]);
      const floor = 1e-18 * scale;
      const { tSf, tSr } = sensitivityScales(kf, kr, y0[0], y0[1], y0[2], t);
      // dA/dp = dB/dp = -dξ/dp, dC/dp = +dξ/dp (exact structural relations).
      for (let c = 0; c < 2; c++) {
        expect(j[0][c]).toBe(j[1][c]);
        expect(j[0][c] === 0 ? j[2][c] === 0 : j[2][c] === -j[0][c]).toBe(true);
      }
      expectSens(j[2][0], Number(row.Sf), tSf, floor, tau, `${label}/${card.id} t=${row.t} Sf`);
      expectSens(j[2][1], Number(row.Sr), tSr, floor, tau, `${label}/${card.id} t=${row.t} Sr`);
      for (const rowJ of j) for (const v of rowJ) expect(Number.isFinite(v)).toBe(true);
    });
  });
}

describe('M6 C2 frozen cards (decimal semantics)', () => {
  for (const card of fixture.c2) runCardAgainstReference(card, 'c2');
});

describe('M6 binary64-exact semantics', () => {
  for (const card of fixture.binary64) runCardAgainstReference(card, 'binary64');
});

describe('M6 exact / degenerate branches', () => {
  it('t = 0 returns the initial state exactly; jacobian is exactly zero', () => {
    for (const card of fixture.binary64) {
      const { y0 } = inputsOf(card);
      const params = [Number(card.kf), Number(card.kr)];
      expect(m6.analytical!(0, y0, params)).toEqual(y0);
      const j = m6.jacobian!(0, y0, params);
      for (const row of j) for (const v of row) expect(v).toBe(0);
    }
  });

  it('card 6 (decimal equilibrium) is NOT an exact binary64 equilibrium: M ≠ 0, drift is tiny', () => {
    const card = fixture.binary64.find((c) => c.id === 'exact-equilibrium')!;
    const { kf, kr, y0 } = inputsOf(card);
    const params = [kf, kr];
    // The naive double expression kf*A0*B0 - kr*C0 cancels to exactly 0 here;
    // the exact binary64 product difference (fixture, high precision) is not 0.
    expect(kf * y0[0] * y0[1] - kr * y0[2]).toBe(0);
    expect(Number(card.M)).not.toBe(0);
    // Because the general branch is used, the state drifts towards r1 ≈ 6.66e-18
    // (far below state scale) instead of being frozen; the binary64 section
    // already checks the values against the independent reference.
    for (const row of card.rows.slice(1)) {
      const out = m6.analytical!(Number(row.t), y0, params);
      expect(Math.abs(out[0] - y0[0])).toBeLessThanOrEqual(1e-14);
      expect(Math.abs(out[1] - y0[1])).toBeLessThanOrEqual(1e-14);
      expect(Math.abs(out[2] - y0[2])).toBeLessThanOrEqual(1e-14);
    }
  });

  it('card 5 (kr = 0, A0 = B0) hits the exact double root: A === B at every time', () => {
    const card = fixture.binary64.find((c) => c.id === 'M4-limit-A0eqB0-kr0')!;
    const { kf, kr, y0 } = inputsOf(card);
    const params = [kf, kr];
    for (const row of card.rows) {
      const out = m6.analytical!(Number(row.t), y0, params);
      expect(out[0]).toBe(out[1]);
    }
    // At long time xi -> aRoot = 0.5; at t=1e4, 1-x/(1+x) = 1/5001 ≈ 2e-4.
    const late = m6.analytical!(1e4, y0, params);
    expect(Math.abs(late[0])).toBeLessThanOrEqual(1e-3);
    expect(Math.abs(late[1])).toBeLessThanOrEqual(1e-3);
    expect(Math.abs(late[2] - (y0[2] + 0.5))).toBeLessThanOrEqual(3e-4);
  });

  it('card 11 (kf = kr = 0) is an exact stationary point: Sf = A0·B0·t, Sr = -C0·t', () => {
    const card = fixture.binary64.find((c) => c.id === 'both-zero')!;
    const { kf, kr, y0 } = inputsOf(card);
    expect(kf).toBe(0);
    expect(kr).toBe(0);
    const params = [kf, kr];
    // t = 0 exactness (signed zeros) is covered by the shared t=0 test.
    for (const row of card.rows.slice(1)) {
      const t = Number(row.t);
      const out = m6.analytical!(t, y0, params);
      expect(out).toEqual(y0);
      const j = m6.jacobian!(t, y0, params);
      expect(j[2][0]).toBe(y0[0] * y0[1] * t);
      expect(j[2][1]).toBe(-y0[2] * t);
    }
  });
});

describe('M6 physical structure', () => {
  it('A + B + C is NOT conserved (only A-B, A+C, B+C are)', () => {
    const card = fixture.c2.find((c) => c.id === 'forward-dominated')!;
    const { kf, kr, y0 } = inputsOf(card);
    const params = [kf, kr];
    const out = m6.analytical!(20, y0, params);
    const initialTotal = y0[0] + y0[1] + y0[2];
    const finalTotal = out[0] + out[1] + out[2];
    expect(Math.abs(finalTotal - initialTotal)).toBeGreaterThan(0.01);
  });

  it('reaction progress stays inside [-C0, min(A0,B0)] for every card', () => {
    for (const card of fixture.c2) {
      const { kf, kr, y0 } = inputsOf(card);
      const params = [kf, kr];
      const xiLo = -y0[2];
      const xiHi = Math.min(y0[0], y0[1]);
      for (const row of card.rows) {
        const out = m6.analytical!(Number(row.t), y0, params);
        const xi = y0[0] - out[0];
        const scale = stateScale(y0, out);
        expect(xi).toBeGreaterThanOrEqual(xiLo - 1e-14 * scale);
        expect(xi).toBeLessThanOrEqual(xiHi + 1e-14 * scale);
      }
    }
  });
});

describe('M6 pressure domain (no false overflow)', () => {
  it('kf=1e-6, kr=1e3, A0=B0=C0=1e150 at t=1 and t=1e6 matches the equilibrium reference', () => {
    const p = fixture.pressure;
    const params = [Number(p.kf), Number(p.kr)];
    const y0 = [Number(p.A0), Number(p.B0), Number(p.C0)];
    const ref = {
      A: Number(p.equilibrium.A),
      B: Number(p.equilibrium.B),
      C: Number(p.equilibrium.C),
      Sf: Number(p.equilibrium.Sf),
      Sr: Number(p.equilibrium.Sr),
    };
    for (const tStr of p.times) {
      const t = Number(tStr);
      const out = m6.analytical!(t, y0, params);
      const j = m6.jacobian!(t, y0, params);
      for (const v of out.concat(j.flat())) expect(Number.isFinite(v)).toBe(true);
      // The concentrations must not collapse to zero from A0 - ξ cancellation.
      expect(out[0]).toBeGreaterThan(1e79);
      expect(out[1]).toBeGreaterThan(1e79);
      expect(out[2]).toBeGreaterThan(1e150);
      expect(Math.abs(out[0] - ref.A) / ref.A).toBeLessThanOrEqual(TAU_PRESSURE);
      expect(Math.abs(out[1] - ref.B) / ref.B).toBeLessThanOrEqual(TAU_PRESSURE);
      expect(Math.abs(out[2] - ref.C) / ref.C).toBeLessThanOrEqual(TAU_PRESSURE);
      expect(Math.abs(j[2][0] - ref.Sf) / Math.abs(ref.Sf)).toBeLessThanOrEqual(TAU_PRESSURE);
      expect(Math.abs(j[2][1] - ref.Sr) / Math.abs(ref.Sr)).toBeLessThanOrEqual(TAU_PRESSURE);
    }
  });
});

describe('M6 public metadata', () => {
  it('declares three species A,B,C and two positive-rate parameters kf,kr', () => {
    expect(m6.id).toBe('reversible-bimolecular');
    expect(m6.species).toEqual(['A', 'B', 'C']);
    expect(m6.parameters.map((p) => p.id)).toEqual(['kf', 'kr']);
    for (const p of m6.parameters) {
      expect(p.unit.trim().length).toBeGreaterThan(0);
      expect(p.lower).toBeGreaterThan(0);
      expect(p.initial).toBeGreaterThanOrEqual(p.lower);
      expect(p.initial).toBeLessThanOrEqual(p.upper);
    }
  });

  it('rhs equals the reaction-progress ODE at an interior point', () => {
    const y = [0.3, 0.2, 0.4];
    const p = [0.7, 0.15];
    const t = 0.5;
    const flux = p[0] * y[0] * y[1] - p[1] * y[2];
    expect(m6.rhs(t, y, p)).toEqual([-flux, -flux, flux]);
  });
});