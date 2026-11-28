import type { KineticModel } from '../types/model';
import { relaxationPhi } from './relaxation';
import { stableTripleProduct } from './secondOrderNumerics';

/**
 * A + B → C, bimolecular second order (P5-2 M4). k in L·mol⁻¹·s⁻¹.
 * `analytical` / `jacobian` take elapsed time since the initial state (t − t0).
 *
 *   dA/dt = dB/dt = −k·A·B,   dC/dt = +k·A·B.
 * A − B and A + C and B + C are conserved; A + B + C is NOT (one C per
 * consumed A and B).
 *
 * With m = min(A0,B0), mx = max(A0,B0), d = mx − m, u = k·t and the frozen S1
 * relaxation integral φ = relaxationPhi(d, u) = (1 − e^(−d·u))/d (φ = u at
 * d = 0):
 *   limiting(t) = m·e^(−d·u) / (1 + m·φ)   (equals m/(1 + m·u) at d = 0)
 *   excess(t)   = limiting(t) + d
 *   extent(t)   = mx · m·φ/(1 + m·φ)        (= m − limiting, computed
 *                                            independently to avoid cancelling
 *                                            m − A for tiny conversion)
 *   C(t)        = C0 + extent(t)
 * and `excess` is assigned to whichever initial reactant is larger.
 *
 * Stability arrangement:
 *  - limiting is evaluated as e^(−d·u) / (1/m + φ), the reciprocal form of
 *    m·e^(−d·u)/(1 + m·φ): the denominator is a sum of positive terms, so it
 *    cannot cancel, and 1/m ≈ m⁻¹ is formed once. When d·u > 700 the
 *    exponential is subnormal or zero, so the value is recovered as
 *    exp(−d·u − ln w) (relative error ~ |d·u|·eps ≈ 2e-13), which keeps the
 *    representable tail of a near-complete reaction (e.g. e^(−720) divided by
 *    a tiny w) instead of returning 0.
 *  - extent is N/(1 + m·φ) with N = m·mx·φ formed by stableTripleProduct, so
 *    tiny conversion does not cancel m − limiting and an underflowed m·φ
 *    does not erase a representable extent (extreme d/m ratios). If N
 *    honestly overflows while m·φ is finite, extent = mx·g with
 *    g = m·φ/(1 + m·φ) <= 1 keeps the result representable. g is exactly 1
 *    only when m·φ overflowed; that case has d/m < eps, so extent ≈ mx is
 *    within one rounding step of the true m.
 *  - m·φ ≤ m·u and m·φ ≤ m/d (since φ ≤ min(u, 1/d) for d > 0). For d > 0
 *    representable differences give m/d ≲ 1/eps, so m·φ can only overflow
 *    when d is subnormal (d/m < ~5.6e-309); for d = 0, m·φ = m·u can
 *    genuinely overflow when m·u > max, which is handled by the g = 1 branch.
 *  - u = k·t is never required in an unrepresentable form: the physical
 *    exponent d·u and the progress m·u are formed as triple products, and the
 *    u-overflow (u = ∞) and u-underflow (u = 0 with k, t > 0) branches recover
 *    phi and the extent from them. An intermediate overflow or underflow of
 *    k·t (k = 1e3, t = 2e305; k = 1e-6, t = 1e-320) therefore no longer
 *    erases a representable concentration or extent. When u overflows
 *    honestly, e^(-d·u) = 0 is taken only if d·u is finite; d·u = ∞ uses the
 *    exact limit phi = 1/d.
 *  - 1/m overflows only for m < ~5.6e-309; limiting then returns 0 and the
 *    absolute error is at most m, i.e. below the smallest normal double. In
 *    the u-underflow branch m·φ can underflow to 0 while the progress is
 *    representable. C = C0 + mx·m·k·t·h/(1 + m·k·t·h) is evaluated from exact
 *    BigInt dyadic products — including C0 — and a rigorous rational bracket
 *    on h that is refined term by term until both corners round to the same
 *    double; by monotonicity of rounding that double is the correctly rounded
 *    C. Folding C0 into the single final rounding avoids the double rounding
 *    (round extent, then add C0) that lands one ulp away when C0 and the
 *    extent are comparable and their sum crosses a binade boundary (W1).
 *    This covers the top subnormal binades, where any per-factor rounding
 *    (even one carried exponent) exceeds half a grid spacing (G9). For d > 0
 *    the exact C is never a rounding midpoint (transcendental h), so the
 *    bracket always separates; for d = 0 it is rational and rounds exactly,
 *    tie-even included. Should H_MAX_TERMS ever be exhausted the function
 *    throws instead of returning an unproven neighbour. This keeps a
 *    representable subnormal progress (A0 = B0 = 1e4, k = 1e-6,
 *    t = MIN_VALUE gives C = 100·MIN_VALUE), keeps
 *    0.7301·MIN_VALUE -> MIN_VALUE (G8), and rounds values 7e-7 ulp from a
 *    midpoint to the correct neighbour (G9).
 *  - Grouping mx·m·t first and then scaling by k is not used: inside this
 *    branch k·t < 2^-1075 and t >= MIN_VALUE force k < 0.5, so rounding
 *    mx·m·t to a subnormal ulp first and then multiplying by k can drop
 *    below half a spacing even when the true mx·m·k·t is above it
 *    (A0 = 1000, B0 = 0.00149, k = 0.49, t = MIN_VALUE:
 *    fl(1.49·MIN_VALUE)·0.49 = 0 while the true extent 0.7301·MIN_VALUE
 *    rounds to MIN_VALUE). Grouping mx·m·k first is also rejected: it can
 *    overflow (mx = 1e308, m = 1e3, k = 1e3) while the true extent is
 *    representable.
 *  - When 0 < u < MIN_NORMAL and d > 0, φ = u·h lies on the coarse subnormal
 *    grid: rounding φ to a double can discard the h correction even though
 *    the extent can carry it (A0 = 1e-4, B0 = 1e308, k = 1e3,
 *    t = MIN_VALUE loses 2.47e-13 relative). The extent is then evaluated as
 *    mx·m·u·h/(1 + m·u·h), with h = (1 − e^(−d·u))/(d·u) computed directly.
 *    Here d·u <= ~4 (finite), h is in [0.24, 1] and m·u <= ~4, so m·u·h is
 *    finite; h <= 1 means a triple product that rounds to 0 can only occur
 *    when the true extent is below half a subnormal spacing. d = 0 keeps
 *    φ = u exactly and the generic path.
 *  - rhs evaluates k·A·B with stableTripleProduct for non-negative inputs, so
 *    an intermediate k·A overflow does not turn a representable rate into
 *    Infinity; out-of-domain negative trial states keep the plain product.
 *
 * Jacobian (physical parameter, rows A,B,C; column k — NO logScale chain rule
 * at the model layer): dA/dk = dB/dk = −t·A(t)·B(t), dC/dk = +t·A(t)·B(t),
 * with t·A·B formed by stableTripleProduct(t, A, B).
 *
 * Zero branches are exact, not clamps: A0 = 0 or B0 = 0 means no reaction
 * (constant state), k = 0 or t = 0 returns the initial state unchanged.
 * At k = 0 the k-sensitivity is generally NOT zero: the physical derivative
 * is −t·A0·B0 (B and C likewise).
 *
 * Supported domain: non-negative finite concentrations and rates, finite
 * t >= 0. Ordinary scientific use: k within [1e-6, 1e3], validated data
 * times, moderate initial ratios. Validated stress range: A0/B0 ratios up to
 * ~1e9, d down to one ulp of mx, d·u up to the double max, tail residuals
 * spanning ~1e-6 … 1e-300. When the true state itself exceeds the double
 * range, +/-Infinity is returned honestly; such results are not
 * scientifically validated (category C of the plan).
 */
const TAIL_LIMIT = 700;
/** exp(-745.2) is the smallest positive double; below it the result is 0. */
const MIN_EXP_ARG = -745.2;
const MIN_NORMAL = 2 ** -1022;

/** e^(−du)/w for du >= 0 and w > 0, accurate into the subnormal tail. */
function expOverSum(du: number, w: number): number {
  // w = +Infinity means 1/m overflowed (m subnormal): |result| < m.
  if (!Number.isFinite(w)) return 0;
  if (du > TAIL_LIMIT) {
    // Direct exp(-du) would already be subnormal here; work in the exponent.
    const logValue = -du - Math.log(w);
    return logValue > MIN_EXP_ARG ? Math.exp(logValue) : 0;
  }
  return Math.exp(-du) / w;
}

/**
 * Exact dyadic decomposition and correctly rounded rational arithmetic for the
 * u-underflow extent. Every factor is a finite positive double, i.e. n·2^e
 * with an integer n < 2^53, so products of the branch's factors are exact
 * integers in this representation and the branch needs exactly one rounding,
 * performed on an exact rational with round-half-even.
 */
interface Dyadic {
  n: bigint;
  e: number;
}
interface Frac {
  n: bigint;
  d: bigint;
}

const F64 = new DataView(new ArrayBuffer(8));

function toDyadic(x: number): Dyadic {
  F64.setFloat64(0, x);
  const hi = F64.getUint32(0);
  const lo = F64.getUint32(4);
  const expBits = (hi >>> 20) & 0x7ff;
  const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  return expBits === 0
    ? { n: frac, e: -1074 }
    : { n: frac | (1n << 52n), e: expBits - 1075 };
}

function toFrac(x: Dyadic): Frac {
  return x.e >= 0 ? { n: x.n << BigInt(x.e), d: 1n } : { n: x.n, d: 1n << BigInt(-x.e) };
}

function bitLength(x: bigint): number {
  return x.toString(2).length;
}

/**
 * Correctly rounded n/d (n, d > 0) with round-half-even, normal and subnormal
 * results alike. e = floor(log2(n/d)) is located exactly with BigInt tests and
 * the significand is an exact integer quotient whose remainder decides the
 * rounding, so no double rounding occurs anywhere in the chain.
 */
function roundFrac(n: bigint, d: bigint): number {
  if (n === 0n) return 0;
  let e = bitLength(n) - bitLength(d);
  const gePow = (k: number): boolean => (k >= 0 ? n >= d << BigInt(k) : n << BigInt(-k) >= d);
  while (!gePow(e)) e -= 1;
  while (gePow(e + 1)) e += 1;
  if (e > 1023) return Number.POSITIVE_INFINITY;
  const roundedQ = (shift: number): bigint => {
    let N = n;
    let D = d;
    if (shift >= 0) N <<= BigInt(shift);
    else D <<= BigInt(-shift);
    const q = N / D;
    const twice = (N % D) * 2n;
    return twice > D || (twice === D && (q & 1n) === 1n) ? q + 1n : q;
  };
  if (e >= -1022) {
    const q = roundedQ(52 - e);
    return q === 1n << 53n ? 2 ** (e + 1) : Number(q) * 2 ** (e - 52);
  }
  return Number(roundedQ(1074)) * Number.MIN_VALUE;
}

/**
 * h(x) = (1 − e^(−x))/x for 0 < x < 2 is an alternating series
 * Σ(−1)^i x^i/(i+1)!. Its terms decrease in magnitude for x < 2, so the
 * partial sums bracket h: S_1 < S_3 < … < h < … < S_2 < S_0. The sums are kept
 * as exact rationals N_j/D_j with D_j = x.d^j·(j+1)! and
 * N_j = N_{j-1}·x.d·(j+1) ± x.n^j, so refining costs one BigInt multiply per
 * term. x = d·k·t ≤ maxDouble·2^-1075 ≈ 4.45e-16 < 2, so the bracket applies.
 */
const H_MAX_TERMS = 256;

/**
 * Correctly rounded C = C0 + extent of the u-underflow branch,
 *   extent = mx·m·k·t·h / (1 + m·k·t·h),  h = (1 − e^(−x))/x,  x = d·k·t,
 * with exact dyadic products. C is increasing in h, so the rigorous rational
 * bracket on h maps to an exact rational interval; rounding is monotone, hence
 * the value is correctly rounded whenever both endpoints round to the same
 * double. The bracket is refined one series term at a time until that happens.
 * For d > 0, x is a nonzero rational, e^(−x) is transcendental
 * (Lindemann–Weierstrass), so h and the extent are irrational; adding the
 * rational C0 keeps C irrational, so C never equals a dyadic midpoint and the
 * super-exponentially shrinking bracket must separate. For d = 0, h = 1 and C
 * is rational: it is rounded in one exact round-half-even step, which stays
 * correct even when C lies on a midpoint. Reaching H_MAX_TERMS is an explicit
 * error rather than a silent unproven return.
 */
function uUnderflowConcentration(
  m: number,
  mx: number,
  k: number,
  t: number,
  d: number,
  c0: number,
): number {
  const md = toDyadic(m);
  const mxd = toDyadic(mx);
  const kd = toDyadic(k);
  const td = toDyadic(t);
  const P = toFrac({ n: mxd.n * md.n * kd.n * td.n, e: mxd.e + md.e + kd.e + td.e });
  const M = toFrac({ n: md.n * kd.n * td.n, e: md.e + kd.e + td.e });
  // C0 is a non-negative dyadic rational; zero keeps the compact 0/1 form so
  // the C0 = 0 path is bit-for-bit the previous extent rounding.
  const C = c0 === 0 ? { n: 0n, d: 1n } : toFrac(toDyadic(c0));
  if (d === 0) {
    // h = 1 exactly: C = C0 + P·M/(1+M) is rational, so one exact rounding
    // (tie-even included) is the correctly rounded sum.
    return roundFrac(
      C.n * P.d * (M.d + M.n) + P.n * M.d * C.d,
      C.d * P.d * (M.d + M.n),
    );
  }
  const dd = toDyadic(d);
  const x = toFrac({ n: dd.n * kd.n * td.n, e: dd.e + kd.e + td.e });
  // C(h) = C0 + P·h/(1+M·h), folded into one rational per bracket corner.
  const at = (h: Frac): number => {
    const den = M.d * h.d + M.n * h.n;
    return roundFrac(
      C.n * P.d * den + P.n * h.n * M.d * C.d,
      C.d * P.d * den,
    );
  };
  let N = 1n;
  let D = 1n;
  let xn = 1n;
  let lo: Frac = { n: 1n, d: 1n };
  let hi: Frac = { n: 1n, d: 1n };
  for (let j = 1; j <= H_MAX_TERMS; j++) {
    const f = x.d * BigInt(j + 1);
    D *= f;
    xn *= x.n;
    N = N * f + (j % 2 === 1 ? -xn : xn);
    const corner: Frac = { n: N, d: D };
    if (j % 2 === 1) lo = corner;
    else hi = corner;
    const loV = at(lo);
    const hiV = at(hi);
    if (loV === hiV) return loV;
  }
  throw new Error(
    `bimolecularSecondOrder: u-underflow concentration bracket did not separate the nearest double within ${H_MAX_TERMS} series terms`,
  );
}

function concentrations(
  t: number,
  a0: number,
  b0: number,
  c0: number,
  k: number,
): [number, number, number] {
  const m = Math.min(a0, b0);
  const mx = Math.max(a0, b0);
  if (m === 0 || k === 0 || t === 0) return [a0, b0, c0];
  const d = mx - m;
  const u = k * t;
  if (u === 0) {
    // k, t > 0 but k*t underflowed (true k*t < 2.5e-324): u itself is not
    // representable while the progress m*u can be. phi = u*h with
    // h = (1 - e^(-du))/du; h rounds to 1 when d*u underflows, because the
    // true deviation du/2 is below the smallest double. d*u and m*u are
    // formed as triple products, so neither inherits the underflow of u.
    const du = d === 0 ? 0 : stableTripleProduct(d, k, t);
    const h = du === 0 ? 1 : relaxationPhi(du, 1);
    const mPhi = stableTripleProduct(m, k, t) * h;
    const limiting = (m * Math.exp(-du)) / (1 + mPhi);
    // C = C0 + mx·m·k·t·h/(1 + m·k·t·h), evaluated with exact dyadic products
    // (C0 folded into the rational) and a rigorous bracket on h so that the
    // single final rounding is the correctly rounded concentration. Rounding
    // the extent first and then adding C0 is a second rounding that lands one
    // ulp away when C0 and the extent are comparable and their sum crosses a
    // binade boundary (W1); folding C0 in removes it. A per-factor mantissa
    // product (even with one carried exponent) errs by ~1e-16 relative, which
    // exceeds half a grid spacing at the top of the subnormal range (G9).
    const c =
      Number.isFinite(c0) && c0 >= 0
        ? uUnderflowConcentration(m, mx, k, t, d, c0)
        : c0 + uUnderflowConcentration(m, mx, k, t, d, 0);
    const excess = limiting + d;
    return a0 <= b0 ? [limiting, excess, c] : [excess, limiting, c];
  }
  if (u === Number.POSITIVE_INFINITY) {
    // k*t overflowed (true k*t > max) while the exponent d*u and the progress
    // m*u can still be representable (d = 1e-308, m = 1e-300 at k*t ~ 2e308).
    // u is therefore never used to form them.
    const du = d === 0 ? 0 : stableTripleProduct(d, k, t);
    let mPhi: number;
    let limiting: number;
    if (d === 0) {
      // phi = u = ∞, so m*phi comes from m*k*t directly. The exponential is
      // exactly 1: A = 1/(1/m + k*t) with k*t unrepresentable, evaluated as
      // r/(1 + (1/m)*r) where r = 1/(k*t) = (1/k)*(1/t).
      mPhi = stableTripleProduct(m, k, t);
      const invKt = (1 / k) * (1 / t);
      limiting = invKt / (1 + (1 / m) * invKt);
    } else if (du === Number.POSITIVE_INFINITY) {
      // e^(-d*u) = 0 far below double resolution: phi = 1/d exactly.
      mPhi = m / d;
      limiting = expOverSum(du, 1 / m + 1 / d);
    } else {
      const h = relaxationPhi(du, 1);
      mPhi = stableTripleProduct(m, k, t) * h;
      limiting = expOverSum(du, 1 / m + (h * du) / d);
    }
    const extent = mPhi === Number.POSITIVE_INFINITY ? mx : mx * (mPhi / (1 + mPhi));
    const excess = limiting + d;
    return a0 <= b0 ? [limiting, excess, c0 + extent] : [excess, limiting, c0 + extent];
  }
  // Here u is finite and nonzero, so relaxationPhi covers d = 0 (φ = u),
  // d·u underflow and d·u overflow.
  const du = d === 0 ? 0 : d * u;
  // φ = u·h with h = (1 − e^(−d·u))/(d·u) for d > 0. When u is subnormal,
  // storing φ itself rounds it onto the coarse subnormal grid and can discard
  // h (the relative correction d·u/2 can be far below φ's grid spacing), which
  // is then visible in a representable extent (A0 = 1e-4, B0 = 1e308,
  // k = 1e3, t = MIN_VALUE: 2.47e-13 relative loss). The extent is therefore
  // evaluated through u and h directly. In this regime d·u <= ~4, h ∈ [0.24, 1]
  // and m·u <= ~4, so s = m·u·h is finite and h <= 1; a triple product that
  // rounds to 0 then only means the true extent is below half a subnormal
  // spacing.
  if (d > 0 && u < MIN_NORMAL) {
    const h = relaxationPhi(du, 1);
    const mPhi = stableTripleProduct(m, u, h);
    const numerator = stableTripleProduct(mx, m, u) * h;
    const extent = Number.isFinite(numerator)
      ? numerator / (1 + mPhi)
      : mx * (mPhi / (1 + mPhi));
    const limiting = expOverSum(du, 1 / m + u * h);
    const excess = limiting + d;
    return a0 <= b0 ? [limiting, excess, c0 + extent] : [excess, limiting, c0 + extent];
  }
  const phi = relaxationPhi(d, u);
  const mPhi = m * phi;
  // extent = m·mx·φ/(1 + m·φ). Forming m·φ first can underflow to 0 while the
  // true extent is representable (m = 1e-290, d = 1e290); the numerator is
  // therefore formed by the shared triple-product helper. If it honestly
  // overflows while m·φ is finite, fall back to mx·g with g = mφ/(1+mφ) <= 1.
  let extent: number;
  if (mPhi === Number.POSITIVE_INFINITY) {
    extent = mx;
  } else {
    const numerator = stableTripleProduct(m, mx, phi);
    extent = Number.isFinite(numerator)
      ? numerator / (1 + mPhi)
      : mx * (mPhi / (1 + mPhi));
  }
  const w = 1 / m + phi;
  const limiting = expOverSum(du, w);
  const excess = limiting + d;
  return a0 <= b0 ? [limiting, excess, c0 + extent] : [excess, limiting, c0 + extent];
}

export const bimolecularSecondOrder: KineticModel = {
  id: 'bimolecular-second-order',
  name: 'A + B → C（二级反应）',
  description:
    '双分子二级反应 A + B → C：dA/dt = dB/dt = −k·A·B，dC/dt = +k·A·B。' +
    'k 单位 L·mol⁻¹·s⁻¹。守恒关系为 A−B 恒定、A+C 恒定、B+C 恒定（A+B+C 不守恒）。' +
    '限制性反应物由较小初始浓度决定，长时间残余由初始浓度差决定。' +
    '仅观测 C 时 k 可辨识；A0 = B0 的等初始浓度与 A→B 二级反应浓度曲线一致。' +
    '参数触及正下界不代表该方向的反应在物理上不存在。',
  species: ['A', 'B', 'C'],
  parameters: [
    {
      id: 'k',
      label: '速率常数 k',
      unit: 'L·mol⁻¹·s⁻¹',
      initial: 0.1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
  ],
  rhs: (_t, y, p) => {
    // k·A·B with the stable triple product in the physical domain: the plain
    // left-associative product forms k·A first, which can overflow while the
    // rate is representable (k = 1e3, A = 1e308, B = 1e-3 -> 1e308). Solver
    // trial states can leave the non-negative domain; those keep the plain
    // product so the helper's non-negative precondition is never violated.
    const rate =
      p[0] >= 0 && y[0] >= 0 && y[1] >= 0
        ? stableTripleProduct(p[0], y[0], y[1])
        : p[0] * y[0] * y[1];
    return [-rate, -rate, rate];
  },
  analytical: (t, y0, p) => concentrations(t, y0[0], y0[1], y0[2], p[0]),
  jacobian: (t, y0, p) => {
    const [a, b] = concentrations(t, y0[0], y0[1], y0[2], p[0]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      // Only when the state itself honestly overflowed; no finite sensitivity.
      const inf = Number.POSITIVE_INFINITY;
      return [[-inf], [-inf], [inf]];
    }
    const tab = stableTripleProduct(t, a, b);
    return [[-tab], [-tab], [tab]];
  },
};