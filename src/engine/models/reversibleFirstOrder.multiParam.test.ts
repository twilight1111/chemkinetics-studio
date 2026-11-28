/**
 * P5-2 Batch C, C1 WP1 (+ equilibrium slice of WP5): independent scientific
 * verification of the EXISTING M5 reversible-first-order model's analytical
 * solution and 2-parameter analytical Jacobian. No production model is
 * rewritten; this file only adds acceptance tests.
 *
 * Independence discipline (§5): expected values come from a SEPARATE closed
 * form derived from a scalar linear ODE and from an independent RK4
 * integrator. They are NEVER taken from reversibleFirstOrder.analytical() or
 * .jacobian(); those are the objects under test (the "actual" side only).
 *
 * Independent reference derivation (different algebra from the model's
 * "a0·E + kr·T·φ" form): mass conservation gives B = T − A with T = A0 + B0,
 * so dA/dt = −(kf+kr)·A + kr·T is a scalar linear ODE with λ = kf+kr and
 * equilibrium a∞ = kr·T/λ. Hence A(t) = a∞ + (A0 − a∞)·e^(−λt). The partials
 * (rows A; B = −A) are
 *   ∂A/∂kf = −a∞·φ − t·(A0 − a∞)·e^(−λt)
 *   ∂A/∂kr = +b∞·φ − t·(A0 − a∞)·e^(−λt),   b∞ = kf·T/λ, φ = (1−e^(−λt))/λ,
 * which are algebraically identical to the model Jacobian but derived here
 * independently. A central-difference self-check of the closed form catches any
 * transcription error before it is used as an expectation.
 *
 * Frozen tolerances (§3.B: scale-normalized mixed absolute/relative):
 *  - T_ANALYTIC = 1e-12 relative (floor 1e-9 mol/L) vs the independent closed
 *    form; T_RK4 = 1e-9 vs the independent RK4 integrator.
 *  - T_JAC_ANALYTIC = 1e-10 relative (floor 1e-9); T_JAC_FD = 1e-6 (central
 *    difference of the independent closed form, FD-limited).
 *  - T_ZERO = 1e-12 (t = 0 Jacobian must be exactly zero entries).
 * Pre-registered BEFORE the first run; never loosened afterwards.
 */
import { describe, expect, it } from 'vitest';
import { reversibleFirstOrder } from './reversibleFirstOrder';

const T_ANALYTIC = 1e-12;
const T_RK4 = 1e-9;
const T_JAC_ANALYTIC = 1e-10;
const T_JAC_FD = 1e-6;
const T_ZERO = 1e-12;
const CONC_FLOOR = 1e-9;
const JAC_FLOOR = 1e-9;

// ---------------------------------------------------------------------------
// Independent references (NOT the model under test).
// ---------------------------------------------------------------------------

/** Scalar-linear-ODE closed form. A0,B0,kf,kr > 0. Returns [A(t), B(t)]. */
function refConc(t: number, kf: number, kr: number, a0: number, b0: number): [number, number] {
  const lam = kf + kr;
  const total = a0 + b0;
  const aInf = (kr * total) / lam;
  const a = aInf + (a0 - aInf) * Math.exp(-lam * t);
  return [a, total - a];
}

/** Independent analytic partials [dA/dkf, dA/dkr]; B-row is the negation. */
function refSens(t: number, kf: number, kr: number, a0: number, b0: number): [number, number] {
  const lam = kf + kr;
  const total = a0 + b0;
  const E = Math.exp(-lam * t);
  const phi = (1 - E) / lam;
  const aInf = (kr * total) / lam;
  const bInf = (kf * total) / lam;
  const transient = t * (a0 - aInf) * E;
  return [-aInf * phi - transient, bInf * phi - transient];
}

/** Independent RK4 integration of [dA, dB] = [−kf·A + kr·B, kf·A − kr·B]. */
function rk4(t: number, kf: number, kr: number, a0: number, b0: number): [number, number] {
  const steps = Math.max(64, Math.ceil(4000 * Math.max(1, (kf + kr) * t)));
  const h = t / steps;
  let a = a0;
  let b = b0;
  const f = (y0: number, y1: number): [number, number] => [
    -kf * y0 + kr * y1,
    kf * y0 - kr * y1,
  ];
  for (let i = 0; i < steps; i++) {
    const [k1a, k1b] = f(a, b);
    const [k2a, k2b] = f(a + (h / 2) * k1a, b + (h / 2) * k1b);
    const [k3a, k3b] = f(a + (h / 2) * k2a, b + (h / 2) * k2b);
    const [k4a, k4b] = f(a + h * k3a, b + h * k3b);
    a += (h / 6) * (k1a + 2 * k2a + 2 * k3a + k4a);
    b += (h / 6) * (k1b + 2 * k2b + 2 * k3b + k4b);
  }
  return [a, b];
}

/** Central difference of the independent closed form (per-parameter h = 1e-6·|p|). */
function refSensFD(t: number, kf: number, kr: number, a0: number, b0: number): [number, number] {
  const hkf = Math.max(Math.abs(kf) * 1e-6, 1e-12);
  const hkr = Math.max(Math.abs(kr) * 1e-6, 1e-12);
  const ap = refConc(t, kf + hkf, kr, a0, b0)[0];
  const am = refConc(t, kf - hkf, kr, a0, b0)[0];
  const bp = refConc(t, kf, kr + hkr, a0, b0)[0];
  const bm = refConc(t, kf, kr - hkr, a0, b0)[0];
  return [(ap - am) / (2 * hkf), (bp - bm) / (2 * hkr)];
}

function close(actual: number, expected: number, relTol: number, floor: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * Math.max(Math.abs(expected), floor));
}

// ---------------------------------------------------------------------------
// WP1.a — analytical solution vs independent closed form and RK4.
// ---------------------------------------------------------------------------

describe('WP1 M5 analytical solution vs independent references', () => {
  it('A1: t = 0 returns the initial state exactly', () => {
    const y0 = [1, 0];
    const y = reversibleFirstOrder.analytical!(0, y0, [0.3, 0.1]);
    expect(y[0]).toBe(1);
    expect(y[1]).toBe(0);
  });

  it('A2: long time reaches the equilibrium limit A∞=kr·T/λ, B∞=kf·T/λ', () => {
    const kf = 0.3;
    const kr = 0.1;
    const a0 = 1;
    const b0 = 0;
    const lam = kf + kr;
    const T = a0 + b0;
    const aInf = (kr * T) / lam;
    const bInf = (kf * T) / lam;
    const y = reversibleFirstOrder.analytical!(1e6, [a0, b0], [kf, kr]);
    close(y[0], aInf, 1e-9, CONC_FLOOR);
    close(y[1], bInf, 1e-9, CONC_FLOOR);
  });

  it('A3: general non-equilibrium states match the independent closed form and RK4', () => {
    const cases: Array<[number, number, number, number]> = [
      [0.3, 0.1, 1, 0],
      [0.05, 0.2, 0.7, 0.3],
      [1.5, 0.02, 2, 1],
      [0.4, 0.4, 1, 1],
    ];
    for (const [kf, kr, a0, b0] of cases) {
      for (const t of [0.1, 0.5, 1, 2, 5]) {
        const y = reversibleFirstOrder.analytical!(t, [a0, b0], [kf, kr]);
        const ref = refConc(t, kf, kr, a0, b0);
        close(y[0], ref[0], T_ANALYTIC, CONC_FLOOR);
        close(y[1], ref[1], T_ANALYTIC, CONC_FLOOR);
        const rk = rk4(t, kf, kr, a0, b0);
        close(y[0], rk[0], T_RK4, CONC_FLOOR);
        close(y[1], rk[1], T_RK4, CONC_FLOOR);
      }
    }
  });

  it('A4: extreme rate ratios stay consistent with RK4 (forward- and reverse-dominated)', () => {
    // Forward-dominated: kf >> kr (A decays fast, small residue).
    for (const t of [1e-3, 1e-2, 0.1]) {
      const y = reversibleFirstOrder.analytical!(t, [1, 0], [1e3, 1e-6]);
      const rk = rk4(t, 1e3, 1e-6, 1, 0);
      close(y[0], rk[0], 1e-8, CONC_FLOOR);
      close(y[1], rk[1], 1e-8, CONC_FLOOR);
    }
    // Reverse-dominated: kr >> kf (B produced quickly then slowly leaks to A).
    for (const t of [1e-2, 0.1, 1]) {
      const y = reversibleFirstOrder.analytical!(t, [1, 0], [1e-6, 1e3]);
      const rk = rk4(t, 1e-6, 1e3, 1, 0);
      close(y[0], rk[0], 1e-8, CONC_FLOOR);
      close(y[1], rk[1], 1e-8, CONC_FLOOR);
    }
  });

  it('A5: A + B is conserved for every tested state', () => {
    for (const [kf, kr, a0, b0] of [
      [0.3, 0.1, 1, 0],
      [1e3, 1e-6, 2, 1],
      [1e-6, 1e3, 0.5, 0.5],
    ] as Array<[number, number, number, number]>) {
      const T = a0 + b0;
      for (const t of [0, 0.01, 0.3, 2, 50]) {
        const y = reversibleFirstOrder.analytical!(t, [a0, b0], [kf, kr]);
        close(y[0] + y[1], T, 1e-12, CONC_FLOOR);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// WP1.b — two-parameter analytical Jacobian.
// ---------------------------------------------------------------------------

describe('WP1 M5 analytical Jacobian (kf, kr)', () => {
  it('J1: matches the independent analytic partials and a central-difference self-check', () => {
    const cases: Array<[number, number, number, number]> = [
      [0.3, 0.1, 1, 0],
      [0.05, 0.2, 0.7, 0.3],
      [1.5, 0.02, 2, 1],
    ];
    for (const [kf, kr, a0, b0] of cases) {
      for (const t of [0.1, 0.5, 1, 2]) {
        const J = reversibleFirstOrder.jacobian!(t, [a0, b0], [kf, kr]);
        const [dAkf, dAkr] = refSens(t, kf, kr, a0, b0);
        const [fdkf, fdkr] = refSensFD(t, kf, kr, a0, b0);
        // Analytic reference (exact algebra) and FD self-check of that reference.
        close(J[0][0], dAkf, T_JAC_ANALYTIC, JAC_FLOOR);
        close(J[0][1], dAkr, T_JAC_ANALYTIC, JAC_FLOOR);
        close(refSens(t, kf, kr, a0, b0)[0], fdkf, T_JAC_FD, JAC_FLOOR);
        close(refSens(t, kf, kr, a0, b0)[1], fdkr, T_JAC_FD, JAC_FLOOR);
        // B-row is exactly the negation of A-row (mass conservation).
        close(J[1][0], -J[0][0], 1e-12, JAC_FLOOR);
        close(J[1][1], -J[0][1], 1e-12, JAC_FLOOR);
      }
    }
  });

  it('J2: Jacobian is exactly zero at t = 0 (initial state independent of rates)', () => {
    const J = reversibleFirstOrder.jacobian!(0, [1, 0], [0.3, 0.1]);
    expect(Math.abs(J[0][0])).toBeLessThanOrEqual(T_ZERO);
    expect(Math.abs(J[0][1])).toBeLessThanOrEqual(T_ZERO);
    expect(Math.abs(J[1][0])).toBeLessThanOrEqual(T_ZERO);
    expect(Math.abs(J[1][1])).toBeLessThanOrEqual(T_ZERO);
  });
});

// ---------------------------------------------------------------------------
// WP5 (equilibrium slice) — exact equilibrium degeneracy of the sensitivity.
// ---------------------------------------------------------------------------

describe('WP5 M5 exact-equilibrium degeneracy (sensitivities)', () => {
  // kf·A0 = kr·B0: 0.1·0.3 = 0.2·0.15 = 0.03. A stays at A0, B at B0.
  const kf = 0.1;
  const kr = 0.2;
  const a0 = 0.3;
  const b0 = 0.15;

  it('E1: trajectory is constant at the equilibrium composition', () => {
    for (const t of [0, 0.5, 1, 5, 100]) {
      const y = reversibleFirstOrder.analytical!(t, [a0, b0], [kf, kr]);
      close(y[0], a0, 1e-12, CONC_FLOOR);
      close(y[1], b0, 1e-12, CONC_FLOOR);
    }
  });

  it('E2: the two parameter columns are proportional (rank-1 sensitivity ridge)', () => {
    // At exact equilibrium A0 = a∞, so ∂A/∂kf = −a∞·φ and ∂A/∂kr = +b∞·φ;
    // their ratio is the t-independent constant −a∞/b∞ = −kr/kf.
    const expectedRatio = -kr / kf;
    for (const t of [0.2, 0.5, 1, 3]) {
      const J = reversibleFirstOrder.jacobian!(t, [a0, b0], [kf, kr]);
      expect(J[0][1]).not.toBe(0);
      close(J[0][0] / J[0][1], expectedRatio, 1e-9, 1e-9);
    }
  });
});