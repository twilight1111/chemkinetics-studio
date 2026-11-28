import type { KineticModel } from '../types/model';
import { relaxationPhi } from './relaxation';
import { stableTripleProduct } from './secondOrderNumerics';

/**
 * A + B ⇌ C reversible bimolecular association (P5-2 M6). kf in
 * L·mol⁻¹·s⁻¹, kr in s⁻¹. `analytical` / `jacobian` take elapsed time.
 *
 * Reaction progress ξ = A0−A = B0−B = C−C0, ξ(0)=0:
 *   ξ' = kf(A0−ξ)(B0−ξ) − kr(C0+ξ) = kf ξ² − L ξ + M,
 *   L = kf(A0+B0)+kr,  M = kf A0 B0 − kr C0.
 * A−B=A0−B0, A+C=A0+C0, B+C=B0+C0 are conserved; A+B+C is NOT.
 *
 * Stable closed form (roots r1 ≤ r2 of kf r² − L r + M):
 *   λ = sqrt(D), D = kf²(A0−B0)² + 2 kf kr (A0+B0+2C0) + kr²,
 *   r1 = 2M/(L+λ), r2 = (L+λ)/(2kf), d = λ/kf,
 *   ξ = 2M Φ / (2 + (L−λ)Φ),  Φ = (1−e^(−λt))/λ,
 * equivalently ξ = r1 G with G = r2 φ/(d+r1 φ), φ = 1−e^(−λt).
 * Here G is evaluated through the dimensionless form
 *   G = Φ/(a+bΦ),  a = 2/(L+λ),  b = 4kfM/(L+λ)² = (L−λ)/(L+λ),
 * so neither d nor L−λ is formed by cancellation; b is computed from the
 * exact product kf·M via dyadic BigInt arithmetic.
 *
 * Jacobian (physical parameters, rows A,B,C; columns kf,kr — NO logScale
 * chain rule at the model layer). With x = λt, E = e^(−x), Φ = φ/λ,
 * D0 = d+r1φ, and the identities
 *   (A0−r1)(B0−r1) = (kr/kf)(C0+r1),
 *   (r2−A0)(r2−B0) = (kr/kf)(C0+r2),
 *   (A0−r1)+(B0−r1) = hypot(A0−B0, 2√((kr/kf)(C0+r1))),
 * the sensitivity of ξ is
 *   Sf = dξ/dkf = (P0 Φ + K tE + P2 ΦE)/D0²,
 *   P0 = r2²(kr/kf)(C0+r1),  P2 = r1²(kr/kf)(C0+r2),
 *   K  = r1 r2 [ d·hypot(A0−B0, 2√P0/(r2²)) − 2(kr/kf)(C0+r1) ],
 *   Sr = dξ/dkr = −[C0 d² Φ + r1²(C0+r2) J/λ + d r1(2C0+r2) K0/λ]/D0²,
 *   J  = 1−e^(−2x)−2x e^(−x),  K0 = 1−(1+x)e^(−x).
 * J/λ and K0/λ are evaluated through their small-x series (never forming the
 * ~x³ / ~x² numerator alone) so tiny λt cannot underflow the quotient.
 * Then dA/dp = dB/dp = −dξ/dp and dC/dp = +dξ/dp.
 *
 * Degenerate branches:
 *  - t = 0: exact initial state / exact zero Jacobian (no arithmetic).
 *  - kf = kr = 0: stationary state; right derivatives Sf=A0B0t, Sr=−C0t.
 *  - kf = 0, kr > 0: C decays, ξ=−C0(1−e^(−kr t)); Sf and Sr closed forms.
 *  - exact kf A0 B0 = kr C0 (decided by BigInt dyadic equality, never by a
 *    floating M===0): ξ≡0 exactly, concentrations constant; Sf=A0B0Φ(L,t),
 *    Sr=−C0Φ(L,t). A floating pseudo-zero M is NOT treated as equilibrium.
 *  - kr = 0 and A0 = B0: exact double root (λ=0), ξ = kf a²t/(1+kf a t),
 *    with the dedicated finite right-derivative formulas (the general
 *    expressions have a 0/0 limit).
 *  - computed λ underflow to 0 with A0 ≠ B0 (true D>0 but λt is below double
 *    resolution): the λ→0 limit formulas are used; this is representation
 *    underflow, not an exact double root.
 *
 * Pressure-domain scaling: when max(A0,B0,C0) > 2^256 the concentrations are
 * divided by s = 2^ceil(log2 maxcs) and kf multiplied by s (kr and time
 * unchanged). This leaves L, λ, x unchanged, maps M→M/s, r1,r2,d→/s and
 * ξ→ξ/s, and prevents the finite P/Q/D0² expressions from overflowing.
 * Sf and Sr are rescaled by s² and s with power-of-two multiplications; no
 * finite result is turned into Infinity by a spurious intermediate.
 *
 * Supported domain: non-negative finite concentrations and rates, finite
 * t ≥ 0. Zero rates and exact equilibrium are supported exactly. Ordinary
 * scientific use: kf,kr within [1e-6,1e3], validated concentrations/times.
 * Pressure stress: kf=1e-6, kr=1e3, A0=B0=C0=1e150, t up to 1e6. Outside
 * the tested scale range (e.g. mixed species spanning more than ~2^500, or
 * kf·maxC beyond the double range) the usual honest overflow may occur; such
 * results are not scientifically validated. NaN is never produced for
 * in-domain finite inputs.
 */

// ---------------------------------------------------------------------------
// Exact binary64 dyadic arithmetic (local to M6; M4 helpers are module-local
// and must not be modified). Every finite double is n·2^e with |n|<2^53.
// ---------------------------------------------------------------------------
interface Frac {
  n: bigint;
  d: bigint;
}

const F64 = new DataView(new ArrayBuffer(8));

function toFrac(x: number): Frac {
  F64.setFloat64(0, x);
  const hi = F64.getUint32(0);
  const lo = F64.getUint32(4);
  const expBits = (hi >>> 20) & 0x7ff;
  const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  const negative = hi >>> 31 === 1;
  const mant = expBits === 0 ? frac : frac | (1n << 52n);
  const e = expBits === 0 ? -1074 : expBits - 1075;
  const signed = negative ? -mant : mant;
  return e >= 0 ? { n: signed << BigInt(e), d: 1n } : { n: signed, d: 1n << BigInt(-e) };
}

function mulFrac(a: Frac, b: Frac): Frac {
  return { n: a.n * b.n, d: a.d * b.d };
}

function subFrac(a: Frac, b: Frac): Frac {
  return { n: a.n * b.d - b.n * a.d, d: a.d * b.d };
}

function bitLength(x: bigint): number {
  return x.toString(2).length;
}

function roundDiv(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  const twice = r * 2n;
  if (twice > den) return q + 1n;
  if (twice < den) return q;
  return (q & 1n) === 0n ? q : q + 1n;
}

/** Correctly rounded (round-half-even) binary64 value of n/d, d > 0. */
function roundFrac(n0: bigint, d0: bigint): number {
  if (n0 === 0n) return 0;
  let n = n0;
  let d = d0;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  if (negative) n = -n;
  let e = bitLength(n) - bitLength(d);
  if (e >= 0) {
    if (n < d << BigInt(e)) e -= 1;
  } else if (n << BigInt(-e) < d) {
    e -= 1;
  }
  if (e < -1022) {
    const q = roundDiv(n << 1074n, d);
    if (q === 0n) return 0;
    const val = Number(q) * Math.pow(2, -1074);
    return negative ? -val : val;
  }
  const shift = 52 - e;
  let q: bigint;
  if (shift >= 0) q = roundDiv(n << BigInt(shift), d);
  else q = roundDiv(n, d << BigInt(-shift));
  if (q >= 1n << 53n) {
    q >>= 1n;
    e += 1;
  }
  if (e > 1023) return negative ? -Infinity : Infinity;
  const val = Number(q) * Math.pow(2, e - 52);
  return negative ? -val : val;
}

/** Correctly rounded value of a/b for a dyadic fraction a and finite b. */
function fracOverDouble(a: Frac, b: number): number {
  if (b === 0) return NaN;
  const bf = toFrac(b);
  if (bf.n < 0n) return roundFrac(-a.n * bf.d, -a.d * bf.n);
  return roundFrac(a.n * bf.d, a.d * bf.n);
}

function fracOverFrac(a: Frac, b: Frac): number {
  if (b.n < 0n) return roundFrac(-a.n * b.d, -a.d * b.n);
  return roundFrac(a.n * b.d, a.d * b.n);
}

// ---------------------------------------------------------------------------
// Small-x series for J/λ and K0/λ (C3-0.2 frozen coefficients).
//   K0(x) = Σ_{n≥2} (−1)^n (n−1)/n! x^n
//   J(x)  = Σ_{n≥3} (−1)^n (2n−2^n)/n! x^n
// On 0 ≤ x ≤ 0.5 both alternate with decreasing terms; using n ≤ 17 for K0
// and n ≤ 21 for J leaves a strict relative truncation below 2^−60.
// ---------------------------------------------------------------------------
const SERIES_LIMIT = 0.5;

function kOverLambda(x: number, t: number, lam: number): number {
  if (x === 0) return 0;
  if (x <= SERIES_LIMIT) {
    let term = x / 2;
    let sum = term;
    for (let n = 2; n < 17; n++) {
      term = (-term * (n / (n - 1)) * x) / (n + 1);
      sum += term;
    }
    return t * sum;
  }
  if (!Number.isFinite(x)) return 1 / lam;
  const k0 = 1 - (1 + x) * Math.exp(-x);
  return k0 / lam;
}

function jOverLambda(x: number, t: number, lam: number): number {
  if (x === 0) return 0;
  if (x <= SERIES_LIMIT) {
    let term = (x * x) / 3;
    let sum = term;
    for (let n = 3; n < 21; n++) {
      const numNext = 2 ** (n + 1) - 2 * (n + 1);
      const numCur = 2 ** n - 2 * n;
      term = (-term * (numNext / numCur) * x) / (n + 1);
      sum += term;
    }
    return t * sum;
  }
  if (!Number.isFinite(x)) return 1 / lam;
  const j = -Math.expm1(-2 * x) - 2 * x * Math.exp(-x);
  return j / lam;
}

// ---------------------------------------------------------------------------
// Core solver. All quantities are in the (possibly power-of-two scaled)
// concentration unit; outputs are scaled back by the caller.
// ---------------------------------------------------------------------------
interface CoreResult {
  xi: number;
  sKf: number; // dξ/dkf
  sKr: number; // dξ/dkr
  a: number;
  b: number;
  c: number;
}

function lambdaOf(kf: number, kr: number, a0: number, b0: number, c0: number): number {
  const t1 = kf * Math.abs(a0 - b0);
  const s = a0 + b0 + 2 * c0;
  const p2 = 2 * kf * kr * s;
  let t2: number;
  if (Number.isFinite(p2)) {
    t2 = Math.sqrt(p2);
  } else {
    t2 = Math.exp(0.5 * (Math.log(2) + Math.log(kf) + Math.log(kr) + Math.log(s)));
  }
  return Math.hypot(t1, t2, kr);
}

function solveCore(
  kf: number,
  kr: number,
  a0: number,
  b0: number,
  c0: number,
  t: number,
): CoreResult {
  if (kf === 0 && kr === 0) {
    return { xi: 0, sKf: a0 * b0 * t, sKr: -c0 * t, a: a0, b: b0, c: c0 };
  }
  if (kf === 0) {
    const e = Math.exp(-kr * t);
    const phi = 1 - e;
    const xi = -c0 * phi;
    const p = a0 + c0;
    const q = b0 + c0;
    const sKf =
      (p * q * phi) / kr - c0 * (p + q) * t * e + (c0 * c0 * (e - e * e)) / kr;
    return { xi, sKf, sKr: -c0 * t * e, a: a0 - xi, b: b0 - xi, c: c0 * e };
  }

  const L = kf * (a0 + b0) + kr;
  const kfF = toFrac(kf);
  const mFrac = subFrac(
    mulFrac(kfF, mulFrac(toFrac(a0), toFrac(b0))),
    mulFrac(toFrac(kr), toFrac(c0)),
  );
  const mZero = mFrac.n === 0n;

  if (mZero) {
    // Exact equilibrium: ξ ≡ 0. λ = L because D = L² when M = 0.
    const Phi = relaxationPhi(L, t);
    return { xi: 0, sKf: a0 * b0 * Phi, sKr: -c0 * Phi, a: a0, b: b0, c: c0 };
  }

  const lam = lambdaOf(kf, kr, a0, b0, c0);

  if (kr === 0 && lam === 0) {
    // Exact double root (A0=B0) or true-D-but-λ-underflow; the λ→0 limit.
    const aRoot = (a0 + b0) / 2;
    const x = kf * aRoot * t;
    let u: number;
    let w: number;
    if (Number.isFinite(x)) {
      u = 1 / (1 + x);
      w = x * u;
    } else {
      u = 0;
      w = 1;
    }
    const xi = aRoot * w;
    const au = aRoot * u;
    const sKf = au * (au * t);
    // I/(1+x)² = t[ c0(1+x+x²/3)/(1+x)² + a x/(2(1+x)²) + a x²/(3(1+x)²) ]
    let qc: number;
    if (x > 1) {
      const r = 1 / x;
      qc = (r * r + r + 1 / 3) / ((1 + r) * (1 + r));
    } else {
      qc = (1 + x + (x * x) / 3) / ((1 + x) * (1 + x));
    }
    const sKr = -t * (c0 * qc + (aRoot / 2) * w * u + (aRoot / 3) * w * w);
    return { xi, sKf, sKr, a: a0 - xi, b: b0 - xi, c: c0 + xi };
  }

  const Lpl = L + lam;
  const lplF = toFrac(Lpl);
  const bExact = fracOverFrac(
    mulFrac(toFrac(4 * kf), mFrac),
    mulFrac(lplF, lplF),
  );
  const r1 = fracOverDouble(mulFrac({ n: 2n, d: 1n }, mFrac), Lpl);
  const r2 = Lpl / (2 * kf);
  const d = lam / kf;

  const x = lam * t;
  const E = x >= 745 ? 0 : Math.exp(-x);
  const Phi = relaxationPhi(lam, t);
  const phi = x === 0 ? 0 : -Math.expm1(-x);

  const aDim = 2 / Lpl;
  const g = Phi <= 1 ? Phi / (aDim + bExact * Phi) : 1 / (bExact + aDim / Phi);
  const xi = r1 * g;
  const D0 = d + r1 * phi;
  const oneMinusG = E === 0 ? 0 : (d * E) / D0;
  const tail = r1 * oneMinusG;

  // Exact identities avoid subtracting nearly equal equilibrium quantities.
  const pq = (kr / kf) * (c0 + r1);
  const pq2 = (kr / kf) * (c0 + r2);
  const pqSafe = pq > 0 ? pq : 0;
  const halfSum = Math.hypot(a0 - b0, 2 * Math.sqrt(pqSafe));
  const p0 = (halfSum + (a0 - b0)) / 2;
  const q0 = (halfSum - (a0 - b0)) / 2;

  const P0 = r2 * r2 * pq;
  const P2 = r1 * r1 * pq2;
  const K0 = r1 * r2 * (d * halfSum - 2 * pq);
  const tE = t * E;
  const sKf = (P0 * Phi + K0 * tE + P2 * Phi * E) / (D0 * D0);

  const jL = jOverLambda(x, t, lam);
  const kL = kOverLambda(x, t, lam);
  const sKr =
    -(c0 * d * d * Phi + r1 * r1 * (c0 + r2) * jL + d * r1 * (2 * c0 + r2) * kL) /
    (D0 * D0);

  return { xi, sKf, sKr, a: p0 + tail, b: q0 + tail, c: c0 + xi };
}

interface ScaledResult {
  a: number;
  b: number;
  c: number;
  sKf: number;
  sKr: number;
}

function solveScaled(
  kf0: number,
  kr: number,
  a00: number,
  b00: number,
  c00: number,
  t: number,
): ScaledResult {
  const maxC = Math.max(a00, b00, c00);
  let s = 1;
  let kf = kf0;
  let a0 = a00;
  let b0 = b00;
  let c0 = c00;
  if (maxC > 2 ** 256) {
    let e = Math.ceil(Math.log2(maxC));
    if (e > 1023) e = 1023;
    const cand = Math.pow(2, e);
    if (Number.isFinite(kf0 * cand)) {
      s = cand;
      kf = kf0 * s;
      a0 = a00 / s;
      b0 = b00 / s;
      c0 = c00 / s;
    }
  }
  const core = solveCore(kf, kr, a0, b0, c0, t);
  return {
    a: s * core.a,
    b: s * core.b,
    c: s * core.c,
    sKf: core.sKf * s * s,
    sKr: core.sKr * s,
  };
}

export const reversibleBimolecular: KineticModel = {
  id: 'reversible-bimolecular',
  name: 'A + B ⇌ C（可逆双分子反应）',
  description:
    '可逆双分子反应 A + B ⇌ C：dA/dt = dB/dt = −kf·A·B + kr·C，dC/dt = kf·A·B − kr·C。' +
    'kf 单位 L·mol⁻¹·s⁻¹，kr 单位 s⁻¹；A−B、A+C、B+C 守恒，A+B+C 不守恒。' +
    '初始状态满足 kf·A0·B0 = kr·C0 时浓度严格不变，但 kf、kr 仍可辨识。',
  species: ['A', 'B', 'C'],
  parameters: [
    {
      id: 'kf',
      label: '正向速率常数 kf',
      unit: 'L·mol⁻¹·s⁻¹',
      initial: 0.1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
    {
      id: 'kr',
      label: '逆向速率常数 kr',
      unit: 's⁻¹',
      initial: 0.05,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
  ],
  rhs: (_t, y, p) => {
    const flux = stableTripleProduct(p[0], y[0], y[1]) - p[1] * y[2];
    return [-flux, -flux, flux];
  },
  analytical: (t, y0, p) => {
    const a0 = y0[0];
    const b0 = y0[1];
    const c0 = y0[2];
    if (t === 0) return [a0, b0, c0];
    const r = solveScaled(p[0], p[1], a0, b0, c0, t);
    return [r.a, r.b, r.c];
  },
  jacobian: (t, y0, p) => {
    if (t === 0) {
      return [
        [0, 0],
        [0, 0],
        [0, 0],
      ];
    }
    const r = solveScaled(p[0], p[1], y0[0], y0[1], y0[2], t);
    return [
      [-r.sKf, -r.sKr],
      [-r.sKf, -r.sKr],
      [r.sKf, r.sKr],
    ];
  },
};