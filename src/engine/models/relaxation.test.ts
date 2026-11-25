/**
 * P5-1 S1 validation for relaxationPhi / relaxationPhiPrime.
 *
 * Independent reference system (plan §七), never reusing production code:
 *  1. Double-double (DD, ~106-bit mantissa) references implemented here from
 *     scratch (Knuth twoSum, Dekker twoProd, Newton reciprocal, DD power
 *     series with halving argument reduction). The DD layer is self-checked
 *     first (it(): reference credibility) against analytic special values,
 *     closure identities, an exact integer (BigInt) check that the DD product
 *     carries no error, and two independent computation paths. DD is only
 *     claimed reliable for well-scaled magnitudes (~1e-300..1e290, see
 *     ddInBand); DD widens the mantissa, not the exponent range.
 *  2. Analytic special values (exact literals, limits).
 *  3. Asymptotic limits for large x.
 *  4. Structural invariants (sign, bounds, monotonicity, the identity
 *     phi + lam*phi' = t*e^(-lam*t)).
 *
 * Two reference regimes are measured and reported SEPARATELY (S1-Final
 * R-S1-01):
 *  - CONDITIONED (stats): the reference is evaluated at the SAME double
 *    product x = fl(lam*t) that the implementation uses. It answers "is the
 *    branch formula accurate at the x actually used?" and deliberately charges
 *    nothing to the rounding of the product itself.
 *  - END-TO-END (e2eStats): lam and t are taken as the exact values their
 *    doubles represent, their product X = lam (x) t is formed in
 *    double-double (exact at these magnitudes - verified against integer
 *    arithmetic, so the reference is never built by first dropping the product
 *    back to a double), and the reference is evaluated at that DD argument.
 *    The rounding of the product is then charged to the implementation too,
 *    which makes this the stricter regime. Points where the DD reference
 *    itself is unreliable are excluded by name, counted per reason and covered
 *    by analytic limit / invariant assertions instead; no IEEE-754 input is
 *    claimed to have a high-precision reference.
 *
 * Error statistics (plan §九, S1-Closeout R-S1-09/10/11): every comparison
 * asserts finiteness AND the pre-registered 1e-13 relative target AT THE POINT
 * (recordNormal), so no precision gate depends on the final statistics test
 * running. The final statistics only report coverage and the observed maxima.
 * Results are classified three ways instead of one blanket absolute tolerance:
 *  - normal nonzero reference inside the trustworthy DD band (|ref| >= 1e-300):
 *    relative error <= 1e-13, identical for both regimes;
 *  - reference correctly rounded to zero: honest signed zero plus an
 *    independent magnitude bound proving the true value is unrepresentable;
 *  - subnormal / below-band results: the DD reference is NOT trustworthy there,
 *    so the point is routed to analytic verification (one/two subnormal
 *    spacings, or a double-precision analytic limit), never counted as a
 *    high-precision comparison. Empty buckets report N/A and are explicitly
 *    not precision evidence.
 * NaN/Infinity can never enter a statistic silently: every recorder rejects
 * non-finite actuals, references and errors, and negative controls prove it.
 *
 * Group N (R-S1-02) adds a ~500-point logarithmic x grid over 18 decades with
 * six lam/t pairings; every point that enters the end-to-end comparison also
 * passes an independent BigInt proof that the DD product is exact
 * (R-S1-08, exactProductVerified === ddCompared). No absolute tolerance is
 * raised to mask relative error anywhere.
 *
 * Known reference-domain limit (R-S1-08 negative evidence, group O): Dekker's
 * p + e = a*b exactness needs the residual e to be representable. When the
 * product's rounding residual is itself subnormal (e.g. 1e-3 * 1e-300, where
 * e ~ -4.7e-320), or the product itself is subnormal (1e-20 * 1e-290), the DD
 * product is NOT exact. Such points are demonstrated as negative evidence
 * rather than silently excluded; all compared points in groups M/N/O have
 * normal products and residuals and are verified point by point.
 * Related router limitation, reported not hidden: e2eExclusionReason gates on
 * magnitude BOUNDS, so (1e-3, 1e-300) is not excluded by magnitude (phiBound
 * sits exactly on the 1e-300 edge) even though its DD product is inexact. The
 * per-point BigInt proof rejects it loudly instead of comparing against a
 * wrong reference. No ninth exclusion reason was added to mask this.
 */
import { describe, expect, it } from 'vitest';

import { relaxationPhi, relaxationPhiPrime } from './relaxation';

// ---------------------------------------------------------------------------
// Double-double core (test-local, independent of src/engine/models/relaxation)
// ---------------------------------------------------------------------------

type DD = [number, number];

const EPS = Number.EPSILON;
/** 2^27 + 1 — Dekker splitter, exact for doubles with exponent < 27. */
const SPLIT = 134217729;

function ddf(x: number): DD {
  return [x, 0];
}

function ddNum(x: DD): number {
  return x[0] + x[1];
}

function ddRenorm(hi: number, lo: number): DD {
  const s = hi + lo;
  return [s, lo - (s - hi)];
}

/** Smallest normal double; below this, values are subnormal. */
const MIN_NORMAL = 2.2250738585072014e-308;

/** Knuth two-sum: exact residual (a + b - s) whenever no overflow occurs. */
function twoSum(a: number, b: number): [number, number] {
  const s = a + b;
  const bVirtual = s - a;
  const aVirtual = s - bVirtual;
  return [s, a - aVirtual + (b - bVirtual)];
}

function ddAdd(x: DD, y: DD): DD {
  const [s, e] = twoSum(x[0], y[0]);
  return ddRenorm(s, e + x[1] + y[1]);
}

function ddNeg(x: DD): DD {
  return [-x[0], -x[1]];
}

/**
 * Dekker split product. Requires a*SPLIT and b*SPLIT to stay finite and is
 * only meaningful when p = a*b neither over- nor underflows; callers keep DD
 * arithmetic inside the well-scaled band ~1e-300..1e290.
 */
function twoProd(a: number, b: number): [number, number] {
  const p = a * b;
  const aS = a * SPLIT;
  const aHi = aS - (aS - a);
  const aLo = a - aHi;
  const bS = b * SPLIT;
  const bHi = bS - (bS - b);
  const bLo = b - bHi;
  const e = ((aHi * bHi - p) + aHi * bLo + aLo * bHi) + aLo * bLo;
  // Beyond ~1e292 the split correction aHi*bHi itself saturates to Infinity:
  // the DD then degrades to plain double precision (the magnitude p stays
  // correct). At the other extreme a subnormal product, or a subnormal
  // rounding residual, cannot be carried either: e flushes to 0 (or to a
  // value that is no longer the exact residual), so p + e != a*b. Group O
  // proves both failures with BigInt. This is why DD comparisons are
  // band-limited (ddInBand) and every compared point is re-proved per point.
  return [p, Number.isFinite(e) ? e : 0];
}

function ddMul(x: DD, y: DD): DD {
  const [p, e] = twoProd(x[0], y[0]);
  return ddRenorm(p, e + x[0] * y[1] + x[1] * y[0]);
}

/** Reciprocal to full DD precision: double seed + 3 Newton steps (1e-16 -> 1e-64). */
function ddRecip(a: DD): DD {
  let x = ddf(1 / a[0]);
  for (let k = 0; k < 3; k++) {
    // err = a*x - 1 (exact in DD); x := x - x*err = x*(2 - a*x)
    const err = ddAdd(ddf(-1), ddMul(a, x));
    x = ddAdd(x, ddNeg(ddMul(x, err)));
  }
  return x;
}

function ddDiv(x: DD, y: DD): DD {
  return ddMul(x, ddRecip(y));
}

// ---------------------------------------------------------------------------
// DD elementary functions (series + halving argument reduction)
// ---------------------------------------------------------------------------

const DD_STOP = 1e-33;
const DD_MAX_TERMS = 200;

/** e^x as DD for 0 <= x <= 0.5 via the positive (non-cancelling) series. */
function ddExpSmall(x: number): DD {
  let term = ddf(1);
  let sum = ddf(1);
  for (let n = 1; n <= DD_MAX_TERMS; n++) {
    term = ddMul(term, ddDiv(ddf(x), ddf(n)));
    sum = ddAdd(sum, term);
    if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
    if (n === DD_MAX_TERMS) throw new Error('ddExpSmall: series did not converge');
  }
  return sum;
}

/**
 * e^x as DD for finite x >= 0. Halving count is derived from the actual
 * argument (no fixed-constant claim); the guard only stops pathological
 * inputs. Resulting relative error stays ~2e-30 for well-scaled outputs;
 * outputs below the double subnormal range flush to 0, which is exact for
 * double comparisons (the true value is not representable at all).
 */
function ddExp(x: number): DD {
  if (x > 709) return ddf(Infinity); // e^x exceeds the double range entirely
  let y = x;
  let r = 0;
  while (y > 0.5) {
    y *= 0.5;
    r++;
    if (r > 60) throw new Error('ddExp: argument reduction guard tripped');
  }
  let e = ddExpSmall(y);
  for (let k = 0; k < r; k++) e = ddMul(e, e);
  return e;
}

/**
 * e^(-x) as DD for finite x >= 0, computed directly (no reciprocal of e^x,
 * which would overflow for x > 709): halve the argument until the NEGATIVE
 * Taylor series is safely non-cancelling (|y| <= 0.5, terms <= 0.5^n/n!),
 * then square back. Halving count is derived from the actual argument. For
 * x > 745 the true value is below the smallest subnormal and the repeated
 * squaring flushes to 0, which is exact for double comparisons.
 */
function ddExpNeg(x: number): DD {
  if (x === 0) return ddf(1);
  if (x > 745) return ddf(0);
  let y = -x;
  let r = 0;
  while (y < -0.5) {
    y *= 0.5;
    r++;
    if (r > 60) throw new Error('ddExpNeg: argument reduction guard tripped');
  }
  let term = ddf(1);
  let sum = ddf(1);
  for (let n = 1; n <= DD_MAX_TERMS; n++) {
    term = ddMul(term, ddDiv(ddf(y), ddf(n)));
    sum = ddAdd(sum, term);
    if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
    if (n === DD_MAX_TERMS) throw new Error('ddExpNeg: series did not converge');
  }
  let e = sum;
  for (let k = 0; k < r; k++) e = ddMul(e, e);
  return e;
}

/**
 * h(x) = (1 - e^(-x)) / x as DD.
 * 0 <= x <= 0.5: alternating series sum (-1)^n x^n/(n+1)! via the exact
 * integer-coefficient recurrence t_n = -x*t_{n-1}/(n+1).
 * x > 0.5: direct quotient (1 - eDD)/x. Both paths are independent of the
 * production Horner table.
 */
function hDD(x: number): DD {
  if (x === 0) return ddf(1);
  if (x <= 0.5) {
    let term = ddf(1);
    let sum = ddf(1);
    for (let n = 1; n <= DD_MAX_TERMS; n++) {
      term = ddMul(term, ddDiv(ddf(-x), ddf(n + 1)));
      sum = ddAdd(sum, term);
      if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
      if (n === DD_MAX_TERMS) throw new Error('hDD: series did not converge');
    }
    return sum;
  }
  return ddDiv(ddAdd(ddf(1), ddNeg(ddExpNeg(x))), ddf(x));
}

/**
 * g(x) = ((1+x)e^(-x) - 1) / x^2 as DD.
 * 0 <= x <= 0.5: series sum (-1)^(n+1)(n+1)x^n/(n+2)! via
 * t_n = -x*t_{n-1}*(n+1)/(n*(n+2)), t_0 = -1/2.
 * x > 0.5: N/x/x with N = (1+x)eDD - 1.
 */
function gDD(x: number): DD {
  if (x === 0) return ddf(-0.5);
  if (x <= 0.5) {
    let term = ddf(-0.5);
    let sum = ddf(-0.5);
    for (let n = 1; n <= DD_MAX_TERMS; n++) {
      let t = ddMul(term, ddDiv(ddf(-x), ddf(n)));
      t = ddMul(t, ddf(n + 1));
      term = ddDiv(t, ddf(n + 2));
      sum = ddAdd(sum, term);
      if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
      if (n === DD_MAX_TERMS) throw new Error('gDD: series did not converge');
    }
    return sum;
  }
  const e = ddExpNeg(x);
  const num = ddAdd(ddMul(ddf(1 + x), e), ddf(-1));
  return ddDiv(ddDiv(num, ddf(x)), ddf(x));
}

/** N(x) = (1+x)e^(-x) - 1 as DD (numerator of g*x^2). */
function nDD(x: number): DD {
  return ddAdd(ddMul(ddf(1 + x), ddExpNeg(x)), ddf(-1));
}

// ---------------------------------------------------------------------------
// DD-ARGUMENT paths (end-to-end regime): the argument is a DD value, so the
// rounding of the product lam*t is inside the reference, not outside it.
// X[0] is exactly fl(lam*t) (Dekker twoProd returns p = a*b), so all the
// extra precision sits in X[1]; every function below is the same mathematical
// object as its double-argument twin, evaluated at a DD argument.
// ---------------------------------------------------------------------------

/** Exact DD product of the two input doubles (verified against BigInt). */
function ddProduct(lam: number, t: number): DD {
  return ddMul(ddf(lam), ddf(t));
}

/** Three-way comparison of a normalized DD against an exact double. */
function ddCmpDouble(x: DD, c: number): number {
  if (x[0] < c) return -1;
  if (x[0] > c) return 1;
  if (x[1] < 0) return -1;
  if (x[1] > 0) return 1;
  return 0;
}

/**
 * e^(-X) for a DD argument X = hi + lo: e^(-hi) * e^(-lo), with
 * e^(-lo) = 1 - lo + lo^2/2 + O(lo^3). |lo| <= 0.5 ulp(hi) <= ~6e-14 for the
 * magnitudes used, so the omitted lo^3/6 term is <= ~1e-40 relative - far
 * below the ~1e-31 DD noise floor, and the 1 - lo step itself is exact in DD
 * (Knuth twoSum residual), which is what makes this path end-to-end rather
 * than a re-skin of the double-argument reference.
 */
function ddExpNegArg(x: DD): DD {
  const base = ddExpNeg(x[0]);
  const lo = x[1];
  if (lo === 0 || base[0] === 0 || !Number.isFinite(base[0])) return base;
  const first = ddAdd(ddf(1), ddf(-lo));
  const second = ddAdd(first, ddf(0.5 * lo * lo));
  return ddMul(base, second);
}

/** h(X) = (1 - e^(-X)) / X for a DD argument, series below X = 0.5. */
function hDDArg(x: DD): DD {
  if (x[0] === 0 && x[1] === 0) return ddf(1);
  if (ddCmpDouble(x, 0.5) <= 0) {
    let term = ddf(1);
    let sum = ddf(1);
    for (let n = 1; n <= DD_MAX_TERMS; n++) {
      term = ddMul(ddNeg(x), ddDiv(term, ddf(n + 1)));
      sum = ddAdd(sum, term);
      if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
      if (n === DD_MAX_TERMS) throw new Error('hDDArg: series did not converge');
    }
    return sum;
  }
  return ddDiv(ddAdd(ddf(1), ddNeg(ddExpNegArg(x))), x);
}

/** g(X) = ((1+X)e^(-X) - 1) / X^2 for a DD argument, series below X = 0.5. */
function gDDArg(x: DD): DD {
  if (x[0] === 0 && x[1] === 0) return ddf(-0.5);
  if (ddCmpDouble(x, 0.5) <= 0) {
    let term = ddf(-0.5);
    let sum = ddf(-0.5);
    for (let n = 1; n <= DD_MAX_TERMS; n++) {
      let tl = ddMul(ddDiv(ddNeg(x), ddf(n)), term);
      tl = ddMul(tl, ddf(n + 1));
      term = ddDiv(tl, ddf(n + 2));
      sum = ddAdd(sum, term);
      if (Math.abs(term[0]) < DD_STOP * Math.abs(sum[0])) break;
      if (n === DD_MAX_TERMS) throw new Error('gDDArg: series did not converge');
    }
    return sum;
  }
  return ddDiv(ddDiv(nDDArg(x), x), x);
}

/** N(X) = (1+X)e^(-X) - 1 for a DD argument. */
function nDDArg(x: DD): DD {
  return ddAdd(ddMul(ddAdd(ddf(1), x), ddExpNegArg(x)), ddf(-1));
}

// ---------------------------------------------------------------------------
// References for phi / phi' (evaluated at the same double x = fl(lam*t))
// ---------------------------------------------------------------------------

function phiRef(lam: number, t: number): DD {
  const x = lam * t;
  if (x === 0) return ddf(t);
  if (x <= 0.5) return ddMul(ddf(t), hDD(x));
  if (Number.isFinite(x)) return ddDiv(ddAdd(ddf(1), ddNeg(ddExpNeg(x))), ddf(lam));
  return ddRecip(ddf(lam));
}

function phiPrimeRef(lam: number, t: number): DD {
  const x = lam * t;
  if (x === 0) {
    // -t^2/2 ordered as (-0.5*t)*t: keeps the DD intermediate well-scaled
    // (t up to 1.4e154 stays representable; t*t alone would not).
    return ddMul(ddf(-0.5 * t), ddf(t));
  }
  if (x <= 0.5) return ddMul(ddf(t), ddMul(ddf(t), gDD(x)));
  if (Number.isFinite(x)) return ddDiv(ddDiv(nDD(x), ddf(lam)), ddf(lam));
  return ddDiv(ddDiv(ddf(-1), ddf(lam)), ddf(lam));
}

// ---------------------------------------------------------------------------
// END-TO-END references: evaluated at the exact DD product X = lam (x) t, so
// the rounding of x is charged to the implementation as well. The branch
// decision inside the reference is made on the TRUE product (ddCmpDouble),
// which is a numerical convenience only - both DD paths describe the same
// mathematical function - so a reference branch that disagrees with the
// implementation's branch (the straddle cases in group M) is still a valid
// reference value.
// ---------------------------------------------------------------------------

function phiRefEndToEnd(lam: number, t: number): DD {
  const x = ddProduct(lam, t);
  if (x[0] === 0 && x[1] === 0) return ddf(t);
  if (ddCmpDouble(x, 0.5) <= 0) return ddMul(ddf(t), hDDArg(x));
  return ddDiv(ddAdd(ddf(1), ddNeg(ddExpNegArg(x))), ddf(lam));
}

function phiPrimeRefEndToEnd(lam: number, t: number): DD {
  const x = ddProduct(lam, t);
  if (x[0] === 0 && x[1] === 0) return ddMul(ddf(-0.5 * t), ddf(t));
  if (ddCmpDouble(x, 0.5) <= 0) return ddMul(ddf(t), ddMul(ddf(t), gDDArg(x)));
  return ddDiv(ddDiv(nDDArg(x), ddf(lam)), ddf(lam));
}

// ---------------------------------------------------------------------------
// Comparison helpers + error statistics (plan §九)
// ---------------------------------------------------------------------------

function relErr(actual: number, ref: number): number {
  return Math.abs(actual - ref) / Math.abs(ref);
}

/** Pre-registered relative target, identical for both regimes (never re-tuned). */
const REL_TARGET = 1e-13;
/** Lower edge of the magnitude band where the DD reference is claimed trustworthy. */
const DD_BAND_LOW = 1e-300;
/** Reference-vs-reference regime difference cap (product rounding scale). */
const REGIME_GAP_CAP = 2e-15;

interface BucketEntry {
  lam: number;
  t: number;
  actual: number;
  ref: number;
  err: number;
}

interface Bucket {
  max: number;
  arg: BucketEntry | null;
  count: number;
}

function freshBucket(): Bucket {
  return { max: 0, arg: null, count: 0 };
}

const stats = {
  phiNormal: freshBucket(),
  phiPrimeNormal: freshBucket(),
  phiPrimeZero: freshBucket(),
};

/**
 * R-S1-04: a DD reference is only admissible if BOTH components are finite.
 * Checking ddNum alone would let a NaN low component round-trip unnoticed.
 */
function expectFiniteDD(x: DD, label: string): void {
  expect(Number.isFinite(x[0]), `${label}: DD high component finite`).toBe(true);
  expect(Number.isFinite(x[1]), `${label}: DD low component finite`).toBe(true);
}

/**
 * R-S1-04 / R-S1-11: the per-point precision gate. Finiteness of the actual
 * value, the reference and the computed error is asserted BEFORE the bucket is
 * touched, so a NaN can never slip through because `err > max` is false, and
 * the 1e-13 target is enforced here rather than only in the statistics test.
 */
function recordNormal(
  b: Bucket,
  lam: number,
  t: number,
  actual: number,
  ref: number,
  label: string,
): void {
  expect(Number.isFinite(actual), `${label}: actual finite`).toBe(true);
  expect(Number.isFinite(ref), `${label}: reference finite`).toBe(true);
  expect(Math.abs(ref), `${label}: reference inside the trustworthy DD band`).toBeGreaterThanOrEqual(
    DD_BAND_LOW,
  );
  const err = relErr(actual, ref);
  expect(Number.isFinite(err), `${label}: relative error finite`).toBe(true);
  expect(err, `${label}: per-point relative error <= 1e-13`).toBeLessThanOrEqual(REL_TARGET);
  b.count++;
  if (err > b.max) {
    b.max = err;
    b.arg = { lam, t, actual, ref, err };
  }
}

/**
 * R-S1-09: a reference that correctly rounds to zero is NOT an absolute-error
 * sample. It requires (a) the honest signed zero and (b) an independent
 * magnitude bound that itself underflows to zero, which proves the true value
 * is below half the smallest subnormal and therefore unrepresentable.
 */
function recordRoundedZero(
  b: Bucket,
  actual: number,
  ref: number,
  magnitudeBound: number,
  negative: boolean,
  label: string,
): void {
  // `=== 0` rather than `.toBe(0)`: Vitest's toBe is Object.is, and a DD
  // reference that rounds to -0 is still a correctly-rounded zero.
  expect(ref === 0, `${label}: reference rounds to zero`).toBe(true);
  expect(Number.isFinite(actual), `${label}: actual finite`).toBe(true);
  expect(Object.is(actual, negative ? -0 : 0), `${label}: honest signed zero`).toBe(true);
  expect(Math.abs(magnitudeBound), `${label}: independent magnitude bound underflows`).toBe(0);
  b.count++;
}

/**
 * Independent upper bound on |phi'| that never forms t^2 or lam^2 on its own.
 * x <= 0.5: |g(x)| <= 1/2 - x/3 + x^2/8 (alternating series with decreasing
 * terms, g = -1/2 + x/3 - x^2/8 + ...). x > 0.5: |N(x)| = |(1+x)e^-x - 1|,
 * evaluated with Math.exp (no cancellation at these x), then ordered division.
 */
function primeMagnitudeBound(lam: number, t: number): number {
  const x = lam * t;
  if (x <= 0.5) {
    const c = 0.5 - x / 3 + (x * x) / 8;
    return (t * c) * t;
  }
  const nAbs = Math.abs((1 + x) * Math.exp(-x) - 1);
  return (nAbs / lam) / lam;
}

/**
 * DD-scale gate: twoProd assumes finite split products and the DD references
 * are only trustworthy for well-scaled results, so DD comparison is confined
 * to |value| in ~[1e-300, 1e290]; out-of-band cases use analytic assertions.
 */
function ddInBand(lam: number, t: number): boolean {
  if (!(lam > 0) || !(t >= 0) || !Number.isFinite(lam) || !Number.isFinite(t)) return false;
  const x = lam * t;
  if (!Number.isFinite(x) || x === 0 || x > 700) return false;
  const phiBound = Math.min(t, 1 / lam);
  const primeBound = Math.min(0.5 * t * t, 1 / (lam * lam));
  return (
    phiBound <= 1e290 &&
    primeBound <= 1e290 &&
    (phiBound >= 1e-300 || phiBound === 0) &&
    (primeBound >= 1e-300 || primeBound === 0)
  );
}

function checkPhi(lam: number, t: number): void {
  const label = `cond phi lam=${lam} t=${t}`;
  expect(ddInBand(lam, t), `DD band precondition ${label}`).toBe(true);
  const refDD = phiRef(lam, t);
  expectFiniteDD(refDD, label);
  const ref = ddNum(refDD);
  const actual = relaxationPhi(lam, t);
  expect(Number.isNaN(actual), `${label}: actual not NaN`).toBe(false);
  expect(actual, `${label}: phi >= 0`).toBeGreaterThanOrEqual(0);
  // In band x > 0 and t > 0, so phi > 0: a zero reference would mean the
  // routing let an untrustworthy magnitude into the high-precision path.
  expect(ref, `${label}: phi reference nonzero in band`).not.toBe(0);
  recordNormal(stats.phiNormal, lam, t, actual, ref, label);
}

function checkPhiPrime(lam: number, t: number): void {
  const label = `cond phiPrime lam=${lam} t=${t}`;
  expect(ddInBand(lam, t), `DD band precondition ${label}`).toBe(true);
  const refDD = phiPrimeRef(lam, t);
  expectFiniteDD(refDD, label);
  const ref = ddNum(refDD);
  const actual = relaxationPhiPrime(lam, t);
  expect(Number.isNaN(actual), `${label}: actual not NaN`).toBe(false);
  expect(actual, `${label}: phiPrime <= 0`).toBeLessThanOrEqual(0);
  if (ref === 0) {
    recordRoundedZero(stats.phiPrimeZero, actual, ref, primeMagnitudeBound(lam, t), true, label);
  } else {
    recordNormal(stats.phiPrimeNormal, lam, t, actual, ref, label);
  }
}

function checkPair(lam: number, t: number): void {
  checkPhi(lam, t);
  checkPhiPrime(lam, t);
}

// ---------------------------------------------------------------------------
// END-TO-END comparison, exclusion routing and grid counters
// (S1-Final R-S1-01 / R-S1-02) - the same pre-registered 1e-13 relative
// target as the conditioned regime, no absolute tolerance added.
// ---------------------------------------------------------------------------

const e2eStats = {
  phiNormal: freshBucket(),
  phiPrimeNormal: freshBucket(),
  phiPrimeZero: freshBucket(),
};

/**
 * R-S1-10: the two regime gaps are tracked SEPARATELY. Each is a
 * reference-vs-reference distance (the effect of evaluating at fl(lam*t)
 * instead of the exact product), never an implementation error, and never
 * inferred from the difference of the two implementation maxima.
 */
const regimeGapPhi = freshBucket();
const regimeGapPhiPrime = freshBucket();

/** Routing tallies for every point that goes through routeGridPoint. */
const gridCounters = {
  candidates: 0,
  ddCompared: 0,
  analyticOnly: 0,
  exactProductVerified: 0,
  reasons: new Map<string, number>(),
};

/** Analytic-route result classifications (R-S1-09), never high-precision claims. */
const analyticCounts = {
  subnormalSpacing: 0,
  roundedZero: 0,
  normalBelowBand: 0,
};

/** Smallest positive subnormal double == the subnormal grid spacing. */
const MIN_SUBNORMAL = Number.MIN_VALUE;

/**
 * Why the end-to-end DD reference is not trustworthy for this point (null =
 * it is). Each branch is a property of the reference machinery itself:
 *  - lam-is-zero / t-is-zero: exact documented limits, no reference needed.
 *  - dd-product-overflow / dd-product-underflow: the exact product leaves the
 *    range where twoProd is meaningful (verified against integer arithmetic).
 *  - x-above-700: e^(-x) underflows inside the DD band gate, so the DD
 *    reference degenerates to its asymptotic limit; the limit itself is
 *    asserted analytically instead.
 *  - x-subnormal-spacing: a subnormal product sits on the fixed MIN_VALUE
 *    grid, so its significant-bit count depends on its magnitude (x = 1e-310
 *    keeps 45 bits, x = MIN_VALUE keeps 1) and, decisively, Dekker's split
 *    correction underflows: p + e = a*b is NOT exact there (proved as negative
 *    evidence in group O). A 106-bit reference cannot be claimed.
 *  - result-above-band / result-below-band: twoProd's split correction
 *    saturates outside ~[1e-300, 1e290] (same gate as ddInBand). Below-band
 *    results are further classified as subnormal / rounded-to-zero / normal
 *    and verified analytically, never as high-precision comparisons.
 */
function e2eExclusionReason(lam: number, t: number): string | null {
  if (!Number.isFinite(lam) || !Number.isFinite(t)) return 'nonfinite-input';
  if (!(lam > 0)) return lam === 0 ? 'lam-is-zero' : 'lam-not-positive';
  if (!(t > 0)) return t === 0 ? 't-is-zero' : 't-not-positive';
  const x = ddProduct(lam, t);
  if (!Number.isFinite(x[0])) return 'dd-product-overflow';
  if (x[0] === 0 && x[1] === 0) return 'dd-product-underflow';
  if (x[0] > 700) return 'x-above-700';
  if (x[0] < MIN_NORMAL) return 'x-subnormal-spacing';
  const phiBound = Math.min(t, 1 / lam);
  const primeBound = Math.min(0.5 * t * t, 1 / (lam * lam));
  if (phiBound > 1e290 || primeBound > 1e290) return 'result-above-band';
  if ((phiBound < 1e-300 && phiBound !== 0) || (primeBound < 1e-300 && primeBound !== 0)) {
    return 'result-below-band';
  }
  return null;
}

function checkPhiEndToEnd(lam: number, t: number): void {
  const label = `e2e phi lam=${lam} t=${t}`;
  const refDD = phiRefEndToEnd(lam, t);
  expectFiniteDD(refDD, label);
  const ref = ddNum(refDD);
  const actual = relaxationPhi(lam, t);
  expect(Number.isNaN(actual), `${label}: actual not NaN`).toBe(false);
  expect(actual, `${label}: phi >= 0`).toBeGreaterThanOrEqual(0);
  expect(ref, `${label}: phi reference nonzero in band`).not.toBe(0);
  recordNormal(e2eStats.phiNormal, lam, t, actual, ref, label);
}

function checkPhiPrimeEndToEnd(lam: number, t: number): void {
  const label = `e2e phiPrime lam=${lam} t=${t}`;
  const refDD = phiPrimeRefEndToEnd(lam, t);
  expectFiniteDD(refDD, label);
  const ref = ddNum(refDD);
  const actual = relaxationPhiPrime(lam, t);
  expect(Number.isNaN(actual), `${label}: actual not NaN`).toBe(false);
  expect(actual, `${label}: phiPrime <= 0`).toBeLessThanOrEqual(0);
  if (ref === 0) {
    recordRoundedZero(e2eStats.phiPrimeZero, actual, ref, primeMagnitudeBound(lam, t), true, label);
  } else {
    recordNormal(e2eStats.phiPrimeNormal, lam, t, actual, ref, label);
  }
}

/**
 * R-S1-10: record the two regime gaps separately, each with its own per-point
 * cap. Only references that are finite, nonzero and inside the trustworthy
 * band on BOTH sides contribute; anything else is not a regime-gap sample.
 */
function recordRegimeGap(
  g: Bucket,
  lam: number,
  t: number,
  condDD: DD,
  e2eDD: DD,
  label: string,
): void {
  expectFiniteDD(condDD, `${label} conditioned`);
  expectFiniteDD(e2eDD, `${label} end-to-end`);
  const cond = ddNum(condDD);
  const e2e = ddNum(e2eDD);
  expect(Number.isFinite(cond), `${label}: conditioned reference finite`).toBe(true);
  expect(Number.isFinite(e2e), `${label}: end-to-end reference finite`).toBe(true);
  if (Math.abs(cond) < DD_BAND_LOW || Math.abs(e2e) < DD_BAND_LOW) return;
  const err = relErr(e2e, cond);
  expect(Number.isFinite(err), `${label}: regime gap finite`).toBe(true);
  expect(err, `${label}: regime gap <= 2e-15`).toBeLessThanOrEqual(REGIME_GAP_CAP);
  g.count++;
  if (err > g.max) {
    g.max = err;
    g.arg = { lam, t, actual: e2e, ref: cond, err };
  }
}

/** Both regimes on one in-band point, plus the two reference-vs-reference gaps. */
function checkPairEndToEnd(lam: number, t: number): void {
  checkPhiEndToEnd(lam, t);
  checkPhiPrimeEndToEnd(lam, t);
  recordRegimeGap(regimeGapPhi, lam, t, phiRef(lam, t), phiRefEndToEnd(lam, t), `gap phi lam=${lam} t=${t}`);
  recordRegimeGap(
    regimeGapPhiPrime,
    lam,
    t,
    phiPrimeRef(lam, t),
    phiPrimeRefEndToEnd(lam, t),
    `gap phiPrime lam=${lam} t=${t}`,
  );
}

/**
 * Independent plain-double analytic limits (R-S1-09). These deliberately use
 * Math.expm1 / Math.exp and a plain-double g series instead of the DD
 * machinery, so a below-band point is verified analytically and is NEVER
 * reported as a high-precision DD comparison.
 */
function analyticPhiLimit(lam: number, t: number, x: number): number {
  // expm1 keeps 1 - e^-x accurate on the Taylor side; for x > 0.5 the plain
  // subtraction is benign.
  return x <= 0.5 ? t * (-Math.expm1(-x) / x) : (1 - Math.exp(-x)) / lam;
}

function analyticPrimeLimit(lam: number, t: number, x: number): number {
  if (x > 0.5) return (((1 + x) * Math.exp(-x) - 1) / lam) / lam;
  // ((1+x)e^-x - 1)/x^2 cancels catastrophically for small x (at x = 1e-160
  // the numerator is exactly 0 in double), so use the series
  // g(x) = sum_{k>=0} (-1)^(k+1) (k+1) x^k / (k+2)!.
  // 16 terms leave a truncation error < 1e-19 at the x = 0.5 endpoint.
  let term = -0.5;
  let g = term;
  for (let k = 1; k <= 16; k++) {
    term *= (-x * (k + 1)) / (k * (k + 2));
    g += term;
  }
  return (t * g) * t;
}

/**
 * R-S1-09 three-way classification of a tiny result against its independent
 * analytic limit. The old blanket "|ref| < 1e-300 => absolute error < 1e-290"
 * gate is abolished: it was vacuous for every subnormal result (all of them
 * are < 1e-300 < 1e-290) and said nothing about correctly-rounded zeros.
 *  - limit === 0: the true value is below half the subnormal spacing, so the
 *    only correct answer is an honest SIGNED zero.
 *  - 0 < |limit| < MIN_NORMAL: the value lives on the fixed MIN_VALUE grid.
 *    A double is within half a spacing of the truth and the limit carries its
 *    own evaluation error, so 2 spacings is the justified constraint.
 *  - normal but below the trustworthy DD band: keep the original 1e-13
 *    relative target, explicitly as double-precision analytic evidence.
 */
function classifyBelowBand(
  actual: number,
  limit: number,
  negative: boolean,
  label: string,
  which: string,
): void {
  const tag = `${label} ${which}`;
  expect(Number.isFinite(limit), `${tag}: analytic limit finite`).toBe(true);
  expect(Number.isFinite(actual), `${tag}: actual finite`).toBe(true);
  if (limit === 0) {
    expect(Object.is(actual, negative ? -0 : 0), `${tag}: honest signed zero`).toBe(true);
    analyticCounts.roundedZero++;
    return;
  }
  expect(Math.sign(actual), `${tag}: sign matches the analytic limit`).toBe(Math.sign(limit));
  if (Math.abs(limit) < MIN_NORMAL) {
    expect(
      Math.abs(actual - limit),
      `${tag}: subnormal result within 2 MIN_VALUE spacings of the analytic limit`,
    ).toBeLessThanOrEqual(2 * MIN_SUBNORMAL);
    analyticCounts.subnormalSpacing++;
    return;
  }
  expect(
    relErr(actual, limit),
    `${tag}: normal below-band result vs the analytic limit (not a DD claim)`,
  ).toBeLessThanOrEqual(REL_TARGET);
  analyticCounts.normalBelowBand++;
}

/**
 * Analytic evidence for a point the DD reference cannot cover. Every branch
 * states a fact provable from the closed forms, the documented limits or the
 * monotone-saturation asymptotics - never a loosened numeric tolerance.
 */
function checkAnalyticLimits(lam: number, t: number, reason: string): void {
  const label = `${reason} lam=${lam} t=${t}`;
  const phi = relaxationPhi(lam, t);
  const pp = relaxationPhiPrime(lam, t);
  expect(Number.isNaN(phi), `phi not NaN ${label}`).toBe(false);
  expect(Number.isNaN(pp), `phiPrime not NaN ${label}`).toBe(false);
  expect(phi, `phi >= 0 ${label}`).toBeGreaterThanOrEqual(0);
  expect(pp, `phiPrime <= 0 ${label}`).toBeLessThanOrEqual(0);

  if (reason === 'lam-is-zero') {
    // Exact documented limits, comparable in double without any reference.
    expect(phi, `phi = t ${label}`).toBe(t);
    expect(pp, `phiPrime = -t^2/2 ${label}`).toBe(-0.5 * t * t);
    return;
  }
  if (reason === 't-is-zero') {
    expect(Object.is(phi, 0), `phi = +0 ${label}`).toBe(true);
    expect(Object.is(pp, -0), `phiPrime = -0 ${label}`).toBe(true);
    return;
  }

  // Range bounds that hold for every remaining reason (sign-preserving, so
  // they survive the loss of precision that caused the exclusion).
  if (Number.isFinite(phi)) {
    expect(phi, `phi <= min(t, 1/lam) ${label}`).toBeLessThanOrEqual(Math.min(t, 1 / lam) * (1 + 4 * EPS));
  }
  const primeCap = Math.min(0.5 * t * t, 1 / (lam * lam));
  if (Number.isFinite(pp)) {
    expect(Math.abs(pp), `|phiPrime| <= cap ${label}`).toBeLessThanOrEqual(
      primeCap * (1 + 4 * EPS) + 2 * MIN_SUBNORMAL,
    );
  }

  // The integral identity phi + lam*phi' = t*e^(-lam*t) is reference-free,
  // but it only carries information when both terms are representable
  // (R-S1-07 category a vs c): if lam*phi' underflows to 0 while its true
  // value is nonzero, the lhs has lost that whole term and comparing it
  // against the rhs would assert nothing about the implementation.
  const x = lam * t;
  const termUnderflowed = t > 0 && (pp === 0 || phi === 0);
  if (Number.isFinite(phi) && Number.isFinite(pp) && !termUnderflowed) {
    const lhs = phi + lam * pp;
    const rhs = t * Math.exp(-x);
    const scale = Math.max(Math.abs(phi), Math.abs(lam * pp));
    expect(Math.abs(lhs - rhs), `identity ${label}`).toBeLessThanOrEqual(12 * EPS * scale);
  }

  if (reason === 'x-above-700') {
    // e^(-x) < 1e-304: relaxation is complete to far better than any double.
    expect(Math.abs(phi * lam - 1), `saturation ${label}`).toBeLessThanOrEqual(1e-14);
    if (pp === 0) {
      expect(Object.is(pp, -0), `honest -0 ${label}`).toBe(true);
    } else {
      expect(relErr(pp, -(1 / lam) / lam), `asymptotic -1/lam^2 ${label}`).toBeLessThanOrEqual(1e-14);
    }
    return;
  }
  if (reason === 'dd-product-overflow') {
    // True phi = 1/lam minus an unrepresentably small term, so the correctly
    // rounded double is the DD reciprocal of lam; phi' is -1/lam^2.
    expect(phi, `phi = 1/lam ${label}`).toBe(ddNum(ddRecip(ddf(lam))));
    const primeRef = ddNum(ddDiv(ddDiv(ddf(-1), ddf(lam)), ddf(lam)));
    if (primeRef === 0) {
      expect(Object.is(pp, -0), `honest -0 ${label}`).toBe(true);
    } else {
      expect(relErr(pp, primeRef), `asymptotic -1/lam^2 ${label}`).toBeLessThanOrEqual(1e-14);
    }
    return;
  }
  if (reason === 'x-subnormal-spacing' || reason === 'dd-product-underflow') {
    // The relative gap between t and phi is < x/2, invisible in double.
    expect(phi, `phi = t ${label}`).toBe(t);
    const limit = ddNum(ddMul(ddf(-0.5 * t), ddf(t)));
    if (limit === 0) {
      expect(Object.is(pp, -0), `honest -0 ${label}`).toBe(true);
    } else {
      expect(relErr(pp, limit), `phiPrime -> -t^2/2 ${label}`).toBeLessThanOrEqual(1e-14);
    }
    return;
  }
  if (reason === 'result-above-band' || reason === 'result-below-band') {
    // h and g are bracketed analytically on the Taylor side of the threshold,
    // which is the only regime that can produce an out-of-band result with a
    // small product: 1 - x/2 <= h(x) <= 1 and x/3 - 1/2 <= g(x) <= -1/2.
    if (x <= 0.5) {
      expect(phi, `phi <= t ${label}`).toBeLessThanOrEqual(t * (1 + 4 * EPS));
      expect(phi, `phi >= t(1 - x/2) ${label}`).toBeGreaterThanOrEqual(t * (1 - 0.5 * x) * (1 - 4 * EPS));
      expect(Math.abs(pp), `|phiPrime| <= t^2/2 ${label}`).toBeLessThanOrEqual(
        0.5 * t * t * (1 + 4 * EPS) + 2 * MIN_SUBNORMAL,
      );
    }
    if (!Number.isFinite(pp)) {
      // True value beyond the float range: honest -Infinity, never clamped.
      expect(pp, `honest overflow ${label}`).toBe(-Infinity);
    }
    if (reason === 'result-below-band') {
      classifyBelowBand(phi, analyticPhiLimit(lam, t, x), false, label, 'phi');
      classifyBelowBand(pp, analyticPrimeLimit(lam, t, x), true, label, 'phiPrime');
    }
    return;
  }
  throw new Error(`no analytic route registered for reason '${reason}' (${label})`);
}

/**
 * Route one candidate: end-to-end (and conditioned) DD comparison when the
 * reference is trustworthy there, analytic special-value / invariant evidence
 * otherwise. Returns the exclusion reason or null.
 */
function routeGridPoint(lam: number, t: number): string | null {
  gridCounters.candidates++;
  const reason = e2eExclusionReason(lam, t);
  if (reason !== null) {
    gridCounters.analyticOnly++;
    gridCounters.reasons.set(reason, (gridCounters.reasons.get(reason) ?? 0) + 1);
    checkAnalyticLimits(lam, t, reason);
    return reason;
  }
  gridCounters.ddCompared++;
  // R-S1-08: every point that enters a DD comparison must first carry an
  // independent BigInt proof that twoProd's p + e IS the exact real product.
  // A failure here aborts the run; it is never converted into an exclusion.
  assertProductIsExact(lam, t);
  gridCounters.exactProductVerified++;
  checkPair(lam, t);
  checkPairEndToEnd(lam, t);
  return null;
}

/** Exact x = fl(lam*t) for a target product: exact halving, or a search. */
function tFor(lam: number, x: number): number {
  const t = x / lam;
  if (lam * t === x) return t;
  let best: number | null = null;
  const N = 1200;
  for (let k = -N; k <= N; k++) {
    const cand = t * (1 + k * EPS);
    if (lam * cand === x) {
      best = cand;
      break;
    }
  }
  if (best === null) throw new Error(`no double t with ${lam}*t === ${x}`);
  return best;
}

function fmt(b: Bucket, unit: string): string {
  // R-S1-09: an empty bucket is reported as N/A and is explicitly NOT
  // precision evidence - "no samples" must never read as "no error".
  if (b.count === 0) return 'N/A (no samples; not precision evidence)';
  if (!b.arg) return `max=0${unit} (n=${b.count}, all exact)`;
  return `max=${b.max.toExponential(3)}${unit} at lam=${b.arg.lam} t=${b.arg.t} (n=${b.count}) actual=${b.arg.actual} ref=${b.arg.ref}`;
}

function fmtReasons(reasons: Map<string, number>): string {
  return [...reasons.entries()].map(([k, v]) => `${k}=${v}`).join(' ');
}

// ---------------------------------------------------------------------------
// Exact integer tools: independent proof that the DD product used by the
// end-to-end regime carries NO error, and that its low component is exactly
// the rounding error of fl(lam*t).
// ---------------------------------------------------------------------------

/** Sign-magnitude decomposition: the finite double x equals m * 2^e exactly. */
function exactBits(x: number): { m: bigint; e: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0, false);
  const negative = bits >> 63n === 1n;
  let exponent = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & ((1n << 52n) - 1n);
  if (exponent === 0) {
    exponent = 1; // subnormal: no implicit leading one
  } else {
    mantissa |= 1n << 52n;
  }
  return { m: negative ? -mantissa : mantissa, e: exponent - 1075 };
}

/** Exact comparison of the rationals m1 * 2^e1 and m2 * 2^e2. */
function cmpScaled(m1: bigint, e1: number, m2: bigint, e2: number): number {
  const e = Math.min(e1, e2);
  const a = m1 << BigInt(e1 - e);
  const b = m2 << BigInt(e2 - e);
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Next representable double above a positive x (IEEE bit-order successor). */
function nextUpPositive(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0, false) + 1n, false);
  return view.getFloat64(0);
}

/** Previous representable double below a positive x (bit-order predecessor). */
function nextDownPositive(x: number): number {
  return -nextUpPositive(-x);
}

/**
 * twoProd(a, b) = [p, e] with p = fl(a*b). Dekker's algorithm satisfies
 * p + e = a*b EXACTLY only when both the product and its rounding residual are
 * representable with full precision. Prove that against integer arithmetic
 * instead of assuming it, and show that e is the true rounding residual of p
 * (|e| <= half the local ulp, which is what rounding to nearest guarantees).
 * Group O supplies the negative evidence for the subnormal cases where the
 * claim genuinely fails.
 */
function assertProductIsExact(a: number, b: number): void {
  const [p, e] = twoProd(a, b);
  expect(p, `p = fl(a*b) for ${a}*${b}`).toBe(a * b);
  const ba = exactBits(a);
  const bb = exactBits(b);
  const bp = exactBits(p);
  const be = exactBits(e);
  const shared = Math.min(ba.e + bb.e, bp.e);
  const productScaled = (ba.m * bb.m) << BigInt(ba.e + bb.e - shared);
  const roundedScaled = bp.m << BigInt(bp.e - shared);
  const residual = productScaled - roundedScaled;
  expect(cmpScaled(residual, shared, be.m, be.e), `exact residual for ${a}*${b}`).toBe(0);
  if (e !== 0) {
    const halfUlp = Math.max(nextUpPositive(p) - p, p - nextDownPositive(p)) / 2;
    expect(Math.abs(e), `|residual| <= 1/2 ulp for ${a}*${b}`).toBeLessThanOrEqual(halfUlp);
  }
}

// ---------------------------------------------------------------------------
// Reference credibility battery (plan §七: DD must pass known specials first)
// ---------------------------------------------------------------------------

const anchor = (label: string, actual: number, literal: number) => {
  // R-S1-04: a non-finite value must be rejected outright. Without this guard
  // `err > 3e-16` is false for NaN, so a broken reference would pass silently.
  if (!Number.isFinite(actual)) throw new Error(`DD anchor ${label}: non-finite actual ${actual}`);
  if (!Number.isFinite(literal)) throw new Error(`DD anchor ${label}: non-finite literal ${literal}`);
  if (literal === 0) throw new Error(`DD anchor ${label}: zero literal has no relative scale`);
  const err = Math.abs(actual - literal) / Math.abs(literal);
  if (!Number.isFinite(err)) throw new Error(`DD anchor ${label}: non-finite error ${err}`);
  if (err > 3e-16) throw new Error(`DD anchor ${label}: ${actual} vs ${literal} (rel ${err.toExponential(2)})`);
};

describe('relaxation — reference credibility (plan §七)', () => {
  it('DD core passes independent literals, closure and cross-path checks', () => {
    // (1) Known double-rounded literals (true value within <= 1 ulp).
    anchor('e^-1', ddNum(ddExpNeg(1)), 0.36787944117144233);
    anchor('e^-0.5', ddNum(ddExpNeg(0.5)), 0.6065306597126334);
    anchor('h(1)', ddNum(hDD(1)), 0.6321205588285577);
    anchor('g(1)', ddNum(gDD(1)), -0.26424111765711533);
    anchor('h(0.5)', ddNum(hDD(0.5)), 0.7869386805747332);
    anchor('g(0.5)', ddNum(gDD(0.5)), -0.36081604172419945);

    // (2) Closure: e^x and e^-x from the same path must multiply to 1.
    // R-S1-05: the residual is formed IN DD SPACE and only then converted.
    // The previous `ddNum(prod) - 1` was vacuous: ddNum already rounds to
    // fl(1) = 1, so the subtraction was exactly 0 for ANY product within half
    // an ulp of 1 and could never demonstrate 1e-25 DD precision.
    for (const x of [0.25, 0.5, 1, 2, 5, 36, 100]) {
      const residual = ddAdd(ddMul(ddExp(x), ddExpNeg(x)), ddf(-1));
      expectFiniteDD(residual, `closure e^${x}`);
      expect(Math.abs(ddNum(residual)), `closure e^${x} (DD-space residual)`).toBeLessThan(1e-25);
    }

    // (3) Independent-path cross-check: h series vs h direct, g series vs g
    // direct. R-S1-05: subtract in DD space, then convert the residual.
    for (const x of [0.25, 0.4, 0.49, 0.5]) {
      const e = ddAdd(ddf(1), ddNeg(ddExpNeg(x))); // 1 - e^-x by independent DD exp
      const hDirect = ddDiv(e, ddf(x));
      const hResidual = ddAdd(hDirect, ddNeg(hDD(x)));
      expectFiniteDD(hResidual, `h cross x=${x}`);
      expect(Math.abs(ddNum(hResidual)) / x, `h cross x=${x} (DD-space residual)`).toBeLessThan(1e-15);
      const gDirect = ddDiv(ddDiv(nDD(x), ddf(x)), ddf(x));
      const gResidual = ddAdd(gDirect, ddNeg(gDD(x)));
      expectFiniteDD(gResidual, `g cross x=${x}`);
      expect(Math.abs(ddNum(gResidual)), `g cross x=${x} (DD-space residual)`).toBeLessThan(1e-15);
    }

    // (4) Reciprocal exactness in DD space: 3 * recip(3) - 1 stays below
    // 1e-30 and the DD carries a nonzero low component that plain double
    // 1/3 cannot represent (ddNum itself must round back to fl(1/3)).
    // R-S1-05: only the DD-space residual is evidence; `ddNum(prod) - 1` is
    // identically 0 and has been removed rather than kept as a fake check.
    const recip3 = ddRecip(ddf(3));
    const recipResidual = ddAdd(ddf(-1), ddMul(ddf(3), recip3));
    expectFiniteDD(recipResidual, 'reciprocal closure 3*recip(3)');
    expect(Math.abs(ddNum(recipResidual))).toBeLessThan(1e-30);
    expectFiniteDD(recip3, 'recip3');
    expect(recip3[1] !== 0).toBe(true);
    expect(ddNum(recip3)).toBe(1 / 3);

    // (5) Argument reduction is driven by the actual x: e^-300 needs 10
    // halvings (a fixed "6 suffices" reduction would be wrong) and the
    // reduced result still satisfies e^300 * e^-300 = 1 to DD precision;
    // x = 1e6 flushes to 0, matching the unrepresentable true value.
    const residual300 = ddAdd(ddMul(ddExp(300), ddExpNeg(300)), ddf(-1));
    expectFiniteDD(residual300, 'closure e^300');
    expect(Math.abs(ddNum(residual300))).toBeLessThan(1e-25);
    expect(ddNum(ddExpNeg(1e6))).toBe(0);
    expect(ddNum(ddExp(0.49999999999999994))).toBeGreaterThan(1);
  });

  it('DD product is exact against integer arithmetic (end-to-end prerequisite)', () => {
    // p + e = a*b exactly, proved with BigInt rather than assumed, and e is
    // the true rounding residual of p = fl(a*b). These are ordinary doubles
    // whose product AND whose rounding residual are both normal. Group O
    // proves the claim genuinely fails when either is subnormal, which is why
    // x-subnormal-spacing is an exclusion reason.
    const pairs: Array<[number, number]> = [
      [3, 0.1],
      [0.1, 3],
      [1 + EPS, 1 - EPS],
      [1e-3, 6e5],
      [0.7, 45.3],
      [2.5, 1e-7],
      [1234.56789, 98765.4321],
      [1e200, 1e-200],
      [1 / 3, 3],
      [3, 1 / 3],
      [0.1, 0.1],
      [1e-3, 1e-3],
      [2e3, 0.3],
      [0.0417, 13.7],
      [1.25, 7.7],
      [7, 1 / 7],
    ];
    for (const [a, b] of pairs) assertProductIsExact(a, b);
    // The 106-bit product really is not a double: (1+eps)(1-eps) = 1 - eps^2
    // has a low component of exactly -2^-104 that plain double arithmetic
    // cannot represent (fl of the product is 1).
    const tight = ddProduct(1 + EPS, 1 - EPS);
    expect(tight[0]).toBe(1);
    expect(tight[1]).toBe(-(EPS * EPS));
  });

  it('DD-argument paths collapse to the double-argument paths when lo = 0', () => {
    // If the product is exact, the two regimes must be the same reference,
    // bit for bit; anything else would mean the DD-argument code introduces
    // its own bias.
    for (const x of [0.1, 0.5, 1, 5, 36, 100, 700]) {
      // R-S1-04: `toBe` is Object.is, and Object.is(NaN, NaN) is TRUE. Without
      // these finiteness guards a doubly-broken reference pair would compare
      // equal and pass silently.
      const hArg = hDDArg(ddf(x));
      const gArg = gDDArg(ddf(x));
      const eArg = ddExpNegArg(ddf(x));
      expectFiniteDD(hArg, `hDDArg x=${x}`);
      expectFiniteDD(gArg, `gDDArg x=${x}`);
      expectFiniteDD(eArg, `ddExpNegArg x=${x}`);
      expectFiniteDD(hDD(x), `hDD x=${x}`);
      expectFiniteDD(gDD(x), `gDD x=${x}`);
      expectFiniteDD(ddExpNeg(x), `ddExpNeg x=${x}`);
      expect(ddNum(hArg)).toBe(ddNum(hDD(x)));
      expect(ddNum(gArg)).toBe(ddNum(gDD(x)));
      expect(ddNum(eArg)).toBe(ddNum(ddExpNeg(x)));
    }
    // And with a real DD product the two references differ only at rounding
    // scale. The two gaps are tracked SEPARATELY as regimeGapPhi and
    // regimeGapPhiPrime (R-S1-10); their measured maxima are reported by the
    // statistics block. The difference of the two regimes' maximum errors
    // against the implementation is NOT a regime gap and must not be read as
    // one. The end-to-end regime is a strict refinement of the conditioned
    // one, not a different function.
    for (const [lam, t] of [[3, 0.1], [0.1, 3], [0.7, 45.3], [1e-3, 6e5], [2e3, 0.3]] as Array<[number, number]>) {
      const phiCond = ddNum(phiRef(lam, t));
      const phiE2E = ddNum(phiRefEndToEnd(lam, t));
      expect(relErr(phiE2E, phiCond)).toBeLessThanOrEqual(2e-15);
      const primeCond = ddNum(phiPrimeRef(lam, t));
      const primeE2E = ddNum(phiPrimeRefEndToEnd(lam, t));
      expect(relErr(primeE2E, primeCond)).toBeLessThanOrEqual(2e-15);
    }
  });
});

// ---------------------------------------------------------------------------
// Group A — lam = 0 (limit phi = t, phi' = -t^2/2)
// ---------------------------------------------------------------------------

describe('relaxation — A: lam = 0', () => {
  it('returns the exact lam -> 0 limits', () => {
    // Small t: exact literal doubles of -t^2/2. Large t: comparison against
    // the double-rounded limit value with a 1e-15 relative bound (the true
    // limit itself is only representable up to rounding; 1.4e154 is chosen
    // so that -t^2/2 ~ -9.8e307 stays finite).
    const cases: Array<[number, number, boolean]> = [
      [0, -0, true],
      [1, -0.5, true],
      [2, -2, true],
      [1e100, -5e199, false],
      [1.4e154, -9.8e307, false],
    ];
    for (const [t, primeExpect, exact] of cases) {
      expect(relaxationPhi(0, t), `phi(0, ${t})`).toBe(t);
      const pp = relaxationPhiPrime(0, t);
      if (exact) {
        expect(pp, `phiPrime(0, ${t})`).toBe(primeExpect);
      } else {
        expect(Number.isFinite(pp), `phiPrime(0, ${t}) finite`).toBe(true);
        expect(relErr(pp, primeExpect), `phiPrime(0, ${t}) rel err`).toBeLessThanOrEqual(1e-15);
      }
      expect(pp, `phiPrime(0, ${t}) sign`).toBeLessThanOrEqual(0);
    }
    expect(Object.is(relaxationPhiPrime(0, 0), -0)).toBe(true);
    // Routing check: the x === 0 branch returns its documented limit
    // expressions verbatim (math correctness covered by the literals above).
    checkPairSafeAnalytic(0, 1);
  });
});

/** Analytic (non-DD) checks for lam = 0 cases inside the x === 0 branch. */
function checkPairSafeAnalytic(lam: number, t: number): void {
  const phi = relaxationPhi(lam, t);
  const pp = relaxationPhiPrime(lam, t);
  expect(phi).toBe(t);
  expect(pp).toBe(-0.5 * t * t);
}

// ---------------------------------------------------------------------------
// Group B — t = 0
// ---------------------------------------------------------------------------

describe('relaxation — B: t = 0', () => {
  it('phi = +0 and phiPrime = -0 (honest zero of the -t^2/2 limit)', () => {
    for (const lam of [0, 1, 1e-200, 2e3, 1e200]) {
      expect(relaxationPhi(lam, 0), `phi(${lam}, 0)`).toBe(0);
      expect(Object.is(relaxationPhi(lam, 0), 0)).toBe(true);
      expect(Object.is(relaxationPhiPrime(lam, 0), -0), `phiPrime(${lam}, 0)`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Group C — x = lam*t underflows to 0 (or is subnormal) with lam, t > 0
// ---------------------------------------------------------------------------

describe('relaxation — C: positive lam*t underflowing to x = 0', () => {
  it('phi = t exactly (true deviation is unrepresentable), phiPrime honest', () => {
    const lam = 1e-200;
    const t = 1e-200;
    expect(lam * t).toBe(0); // premise: product underflows despite lam, t > 0
    const phi = relaxationPhi(lam, t);
    const pp = relaxationPhiPrime(lam, t);
    // True phi = (1 - e^-x)/lam with x = 1e-400: the relative gap to t is
    // < x/2, below the smallest representable deviation -> phi = t is the
    // correctly rounded double of the true value.
    expect(phi).toBe(t);
    expect(phi / t).toBe(1);
    // True phi' = -5e-401 is below the subnormal range -> honest -0, sign kept.
    expect(Object.is(pp, -0)).toBe(true);
  });

  it('subnormal x = 1e-310 stays on the Taylor branch and is exact in double', () => {
    const lam = 1e-200;
    const t = 1e-110;
    const x = lam * t;
    expect(x).toBe(1e-310);
    expect(x > 0 && x < MIN_NORMAL).toBe(true); // subnormal precondition
    // Small-branch limit phi -> t at relative scale x/2 = 5e-311: the
    // correctly rounded double of the true phi is t itself.
    expect(relaxationPhi(lam, t)).toBe(t);
    // True phi' = t^2*g(x) = -5e-221 + 3.3e-531: compare the returned value
    // against the limit -t^2/2 with a relative bound (the literal itself is
    // only representable up to its own rounding).
    expect(relErr(relaxationPhiPrime(lam, t), -5e-221)).toBeLessThanOrEqual(1e-15);
  });
});

// ---------------------------------------------------------------------------
// Group D — small-x Taylor branch (0 < x <= 0.5) vs DD reference
// ---------------------------------------------------------------------------

describe('relaxation — D: Taylor branch 0 < x <= 0.5', () => {
  it('matches the DD reference across the small-x decade grid', () => {
    const xs = [1e-12, 1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 0.01, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5];
    for (const x of xs) {
      checkPair(1, x); // lam = 1, t = x
      checkPair(x, 1); // lam = x, t = 1
    }
    // Non-unit scales: exact power-of-ten products.
    checkPair(1e-6, 2e5); // x = 0.2
    checkPair(2e-4, 1.5e3); // x = 0.3
    checkPair(5e2, 8e-4); // x = 0.4
    // Tiny x with both scales deep inside the DD band: x = 1e-310 is
    // subnormal, yet lam and t keep every DD intermediate well-scaled.
    const lam = 1e-20;
    const t = 1e-290; // x = 1e-310 (subnormal, nonzero) <= 0.5
    const x = lam * t;
    expect(x > 0 && x < MIN_NORMAL).toBe(true);
    checkPair(lam, t);
    // phi -> t at relative scale x/2 = 5e-311, invisible in double:
    expect(relaxationPhi(lam, t)).toBe(t);
  });
});

// ---------------------------------------------------------------------------
// Group E — branch threshold x = 0.5 from both sides
// ---------------------------------------------------------------------------

describe('relaxation — E: branch boundary x = 0.5', () => {
  it('both neighbours of the threshold stay accurate against DD', () => {
    const xBelow = 0.49999999999999994; // nextDown(0.5): Taylor side
    const xAbove = 0.5000000000000001; // nextUp(0.5): direct side
    expect(xBelow < 0.5).toBe(true);
    expect(xAbove > 0.5).toBe(true);
    for (const x of [xBelow, 0.5, xAbove]) {
      checkPair(1, x);
      checkPair(2, x / 2);
      checkPair(0.5, x * 2);
    }
    // Branch transition must be continuous at rounding level: the two sides
    // of the boundary differ by far less than the DD reference tolerance band.
    const phiLo = relaxationPhi(1, xBelow);
    const phiHi = relaxationPhi(1, xAbove);
    expect(Math.abs(phiLo - phiHi)).toBeLessThan(1e-15);
    const ppLo = relaxationPhiPrime(1, xBelow);
    const ppHi = relaxationPhiPrime(1, xAbove);
    expect(Math.abs(ppLo - ppHi)).toBeLessThan(1e-15);
  });
});

// ---------------------------------------------------------------------------
// Group F — general finite branch (0.5 < x <= 700) vs DD reference
// ---------------------------------------------------------------------------

describe('relaxation — F: general branch moderate/large x', () => {
  it('matches the DD reference for x in (0.5, 700]', () => {
    const xs = [0.6, 1, 1.5, 2, 3, 5, 8, 12, 20, 36, 50, 100, 200, 400, 700];
    for (const x of xs) {
      checkPair(1, x);
      checkPair(2, x / 2); // exact halving -> exact x
      checkPair(0.5, x * 2); // exact doubling
    }
    // lam whose reciprocal is inexact: 1/lam is not a double, so phi's
    // correctly rounded value must come from a correctly rounded division
    // (1-ulp agreement against the DD reference, not exact equality).
    const phi = relaxationPhi(3, tFor(3, 5));
    expect(relErr(phi, ddNum(ddDiv(ddAdd(ddf(1), ddNeg(ddExpNeg(5))), ddf(3))))).toBeLessThanOrEqual(
      1e-15,
    );
  });
});

describe('relaxation — G: large-x limits', () => {
  it('phi*lam -> 1 (complete relaxation) for x >= 50', () => {
    for (const x of [50, 60, 100, 200, 1000, 1e6]) {
      const lam = 1;
      const t = x;
      const phi = relaxationPhi(lam, t);
      // e^-50 = 1.9e-22: the double-rounded phi must equal 1/lam to <= 1e-14.
      expect(Math.abs(phi * lam - 1)).toBeLessThanOrEqual(1e-14);
      expect(phi).toBeGreaterThanOrEqual(0);
      expect(phi).toBeLessThanOrEqual(1 / lam);
    }
  });

  it('x = 1000 and 1e6: DD reference flushes to e^-x = 0, comparison is exact', () => {
    // e^-1000 and e^-1e6 are below the subnormal range, so the DD reference
    // (1 - 0)/lam is the correctly rounded true value in double.
    for (const x of [1000, 1e6]) {
      const phi = relaxationPhi(1, x);
      expect(phi).toBe(1);
      const pp = relaxationPhiPrime(1, x);
      expect(pp).toBe(-1);
      expect(ddNum(phiRef(1, x))).toBe(1);
      expect(ddNum(phiPrimeRef(1, x))).toBe(-1);
    }
  });
});

// ---------------------------------------------------------------------------
// Group H — x = lam*t overflows to Infinity.
// R-S1-07 classification: category (a) = an INTERMEDIATE leaves the float
// range. Whether the TRUE result is representable is a separate question and
// is labelled per case below; (b) = representable true value that a naive
// evaluation would destroy (group I), (c) = true value itself unrepresentable.
// ---------------------------------------------------------------------------

describe('relaxation — H: x overflow to Infinity', () => {
  it('returns the x -> Infinity limits exactly (analytic)', () => {
    const lam = 1e3;
    const t = 1e306;
    expect(lam * t).toBe(Infinity); // (a): only the intermediate product overflows
    // True phi = (1 - e^-x)/lam with e^-x < 1e-300 -> 1/lam correctly rounded;
    // phi' limit = -1/lam^2 via two correctly rounded divisions. Both true
    // values are representable, and the ordered division is what keeps them so.
    const phiRefNum = ddNum(ddRecip(ddf(lam)));
    const ppRefNum = ddNum(ddDiv(ddDiv(ddf(-1), ddf(lam)), ddf(lam)));
    const phi = relaxationPhi(lam, t);
    const pp = relaxationPhiPrime(lam, t);
    expect(Number.isFinite(phi) && Number.isFinite(pp)).toBe(true);
    expect(relErr(phi, phiRefNum)).toBeLessThanOrEqual(1e-15);
    expect(relErr(pp, ppRefNum)).toBeLessThanOrEqual(1e-15);
    expect(phi).toBe(1e-3); // 1/1000 correctly rounded == literal 1e-3

    const phi2 = relaxationPhi(2, 1e308);
    const pp2 = relaxationPhiPrime(2, 1e308);
    expect(phi2).toBe(0.5); // true phi = (1 - e^-inf)/2 exactly
    expect(pp2).toBe(-0.25); // -1/2/2 exactly

    // lam = t = 1e200: x = 1e400 -> Infinity, category (a). The true phi' is
    // -1/lam^2 = -1e-400, which is ITSELF below the subnormal range, category
    // (c): -0 is the correctly rounded answer, NOT a representable value that
    // got lost. The naive form -1/(lam*lam) coincidentally agrees here because
    // lam*lam = +Infinity and -1/Infinity = -0, so this example does NOT
    // demonstrate a naive-evaluation failure. Group I holds the genuine (b)
    // cases, where the true value is representable and the naive route breaks.
    expect(1e200 * 1e200).toBe(Infinity);
    expect(Object.is(-1 / (1e200 * 1e200), -0)).toBe(true);
    expect(Object.is(relaxationPhiPrime(1e200, 1e200), -0)).toBe(true);
    expect(relaxationPhi(1e200, 1e200)).toBe(1e-200); // true 1/lam, representable
  });

  it('out-of-contract t = Infinity: non-gating robustness observation only', () => {
    // The production contract requires FINITE lam and t. This assertion is a
    // robustness observation, not an extension of that contract and not a
    // validated scientific output: an out-of-contract input must neither crash
    // nor silently clamp, and x = Infinity routes to the same limit branch.
    expect(relaxationPhi(2, Infinity)).toBe(0.5);
    expect(relaxationPhiPrime(2, Infinity)).toBe(-0.25);
  });
});

// ---------------------------------------------------------------------------
// Group I — R-S1-07 category (b): the TRUE value is representable, but a naive
// evaluation order would overflow/underflow an intermediate and destroy it.
// These are the cases that actually justify the ordered divisions in Scheme B.
// ---------------------------------------------------------------------------

describe('relaxation — I: representable true values without overflowing intermediates', () => {
  it('phiPrime = -0.25 exactly where naive t^2*g would be NaN', () => {
    const lam = 2;
    const t = 1e200;
    const x = lam * t;
    expect(Number.isFinite(x)).toBe(true);
    const phi = relaxationPhi(lam, t);
    const pp = relaxationPhiPrime(lam, t);
    expect(phi).toBe(0.5);
    expect(pp).toBe(-0.25);
    expect(Number.isFinite(phi) && Number.isFinite(pp)).toBe(true);
    // Why the ordered division matters: the naive t^2 intermediate overflows
    // and multiplying it by the ~1/x^2-scaled g would give Infinity * 0 = NaN.
    expect(t * t).toBe(Infinity);
    // Analytic confirmation (e^-x is far below the float range, so N = -1
    // exactly for any double-comparable purpose):
    const truePhi = (1 - Math.exp(-x)) / lam;
    const truePhiPrime = -1 / lam / lam;
    expect(Math.abs(phi - truePhi) / truePhi).toBeLessThanOrEqual(4 * EPS);
    expect(pp).toBe(truePhiPrime);
  });

  it('phiPrime = -5e199 where naive lam^2 -> 0 would corrupt the division', () => {
    const lam = 1e-170;
    const t = 1e100;
    const x = lam * t;
    expect(x).toBe(1e-70); // small branch premise
    expect(lam * lam).toBe(0); // premise: lam^2 underflows, so -t^2/2 must not route through it
    expect(relaxationPhi(lam, t)).toBe(1e100);
    const pp = relaxationPhiPrime(lam, t);
    expect(Number.isFinite(pp)).toBe(true);
    expect(ddInBand(lam, t)).toBe(true);
    checkPair(lam, t); // registers under the 1e-13 relative target
  });
});

// ---------------------------------------------------------------------------
// Group J — R-S1-07 category (c): the TRUE value itself lies outside the float
// range, so the only honest answers are a correctly signed Infinity or a
// correctly signed zero. Category (d) - input outside the scientific
// validation domain (0 <= lam <= 2e3) - is noted separately: these outputs are
// numerically honest but are NOT scientifically validated results.
// ---------------------------------------------------------------------------

describe('relaxation — J: true values outside the representable range (category c)', () => {
  it('overflow and underflow of the TRUE value return signed infinities/zeros', () => {
    // (c) above the float range: lam = 0, t = 1e200 gives true phi' = -5e399,
    // which no double can hold -> -Infinity with the correct sign.
    expect(relaxationPhi(0, 1e200)).toBe(1e200);
    expect(relaxationPhiPrime(0, 1e200)).toBe(-Infinity);
    // (c) above the float range: lam = 1e-200, t = 1e200 (x ~ 1) gives true
    // phi' ~ -2.64e399 -> -Infinity, while phi ~ 6.3e199 stays representable.
    expect(Math.abs(1e-200 * 1e200 - 1)).toBeLessThanOrEqual(2.3e-16);
    expect(relaxationPhiPrime(1e-200, 1e200)).toBe(-Infinity);
    expect(relaxationPhi(1e-200, 1e200)).toBeGreaterThan(0);
    expect(Number.isFinite(relaxationPhi(1e-200, 1e200))).toBe(true);
    expect(relErr(relaxationPhi(1e-200, 1e200), ddNum(phiRef(1e-200, 1e200)))).toBeLessThanOrEqual(1e-13);
    // (c) below the subnormal range: lam = 1e200, t = 1 gives x = 1e200
    // (finite, general branch), N -> -1 and true phi' = -1/lam^2 = -1e-400,
    // which underflows -> honest -0. phi = 1/lam ~ 1e-200 is representable.
    expect(relErr(relaxationPhi(1e200, 1), 1e-200)).toBeLessThanOrEqual(1e-15);
    expect(Object.is(relaxationPhiPrime(1e200, 1), -0)).toBe(true);
  });

  it('category (d): these inputs are outside the validated domain, not clamped', () => {
    // The plan's validated domain is 0 <= lam <= 2e3 with finite, non-negative
    // t. lam = 0 with t = 1e200 is inside the lam bound but produces a true
    // value outside the float range; lam = 1e200 is outside the lam bound.
    // Either way the implementation must report the honest signed result
    // rather than silently clamping it into a plausible-looking number.
    expect(Number.isNaN(relaxationPhiPrime(0, 1e200))).toBe(false);
    expect(relaxationPhiPrime(0, 1e200)).toBeLessThan(-Number.MAX_VALUE);
    expect(relaxationPhiPrime(1e200, 1)).toBeLessThanOrEqual(0);
    expect(Number.isNaN(relaxationPhiPrime(1e200, 1))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Group K — sign, range and monotonicity invariants over a broad grid
// ---------------------------------------------------------------------------

describe('relaxation — K: invariants over the supported domain', () => {
  it('phi >= 0, phi <= min(t, 1/lam), phiPrime <= 0, |phiPrime| <= min(t^2/2, 1/lam^2)', () => {
    const lams = [1e-6, 1e-3, 0.1, 0.5, 1, 2, 10, 100, 2e3];
    const ts = [1e-6, 1e-3, 0.1, 1, 1e3, 1e10, 1e100, 1e120];
    for (const lam of lams) {
      const inv = 1 / lam;
      for (const t of ts) {
        const phi = relaxationPhi(lam, t);
        const pp = relaxationPhiPrime(lam, t);
        expect(Number.isNaN(phi), `phi NaN lam=${lam} t=${t}`).toBe(false);
        expect(Number.isNaN(pp), `phiPrime NaN lam=${lam} t=${t}`).toBe(false);
        expect(phi).toBeGreaterThanOrEqual(0);
        expect(pp).toBeLessThanOrEqual(0);
        expect(phi).toBeLessThanOrEqual(Math.min(t, inv) * (1 + 4 * EPS));
        expect(Math.abs(pp)).toBeLessThanOrEqual(Math.min(0.5 * t * t, inv * inv) * (1 + 4 * EPS));
      }
    }
  });

  it('phi is non-decreasing in t for fixed lam (saturation toward 1/lam)', () => {
    const ts = [0, 1e-9, 1e-6, 1e-3, 0.1, 0.5, 1, 2, 5, 50, 500, 1e120];
    for (const lam of [0, 0.37, 1, 2e3]) {
      let prev = -1;
      for (const t of ts) {
        const phi = relaxationPhi(lam, t);
        expect(phi, `monotone phi lam=${lam} t=${t}`).toBeGreaterThanOrEqual(prev);
        prev = phi;
      }
    }
  });

  it('phiPrime is non-increasing in t (dphiPrime/dt = -t*exp(-lam*t) <= 0)', () => {
    // R-S1-06: the comment here previously claimed the phi' sequence "is not
    // itself monotone". That is mathematically false. Differentiating
    // phi'(t) = ((1+x)e^-x - 1)/lam^2 at x = lam*t gives
    // dphi'/dt = -t*e^(-lam*t) <= 0 for t >= 0,
    // so for every fixed lam >= 0 phi' is NON-INCREASING in t. The tolerance
    // is pure floating-point rounding: 8 eps relative to the larger of the two
    // magnitudes, plus one subnormal spacing so a -0 -> -0 step is not
    // rejected. It is not an arbitrary absolute band - at these magnitudes it
    // is orders of magnitude below any genuine increase.
    for (const lam of [0, 0.7, 2e3]) {
      let prevPrime = Infinity;
      for (let i = 0; i <= 40; i++) {
        const t = i * 0.35;
        const pp = relaxationPhiPrime(lam, t);
        expect(Number.isFinite(pp), `finite phiPrime lam=${lam} t=${t}`).toBe(true);
        expect(pp, `phiPrime <= 0 lam=${lam} t=${t}`).toBeLessThanOrEqual(0);
        const scale = Math.max(Math.abs(pp), Number.isFinite(prevPrime) ? Math.abs(prevPrime) : 0);
        expect(
          pp - prevPrime,
          `phiPrime non-increasing lam=${lam} t=${t} prev=${prevPrime}`,
        ).toBeLessThanOrEqual(8 * EPS * scale + MIN_SUBNORMAL);
        prevPrime = pp;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Group L — integral identity phi + lam * phiPrime = t * e^(-lam t)
// ---------------------------------------------------------------------------

describe('relaxation — L: identity phi + lam*phiPrime = t*e^(-lam*t)', () => {
  it('holds within a scale-aware absolute bound on the finite-x domain', () => {
    // Cancellation: near x = 36 the two ~1/lam-magnitude terms collapse to a
    // ~1e-14 residual, so the bound is absolute against the term scale.
    const cases: Array<[number, number]> = [];
    const xs = [0.25, 0.5, 1, 2, 3, 5, 8, 12, 20, 30, 36, 40, 50, 100, 400, 700];
    for (const x of xs) {
      cases.push([1, x]);
      cases.push([2, x / 2]);
      cases.push([0.03125, x * 32]); // exact scaling
    }
    for (const [lam, tRaw] of cases) {
      const t = tFor(lam, lam * tRaw);
      const x = lam * t;
      const phi = relaxationPhi(lam, t);
      const pp = relaxationPhiPrime(lam, t);
      expect(Number.isFinite(phi) && Number.isFinite(pp), `finite lam=${lam} t=${t}`).toBe(true);
      const lhs = phi + lam * pp;
      const rhs = t * Math.exp(-x);
      const scale = Math.max(Math.abs(phi), Math.abs(lam * pp));
      expect(Math.abs(lhs - rhs), `identity lam=${lam} t=${t}`).toBeLessThanOrEqual(12 * EPS * scale);
    }
  });

  it('holds exactly where the math gives exact doubles (x = 0 branch)', () => {
    for (const t of [0, 1, 1e100]) {
      const lhs = relaxationPhi(0, t) + 0 * relaxationPhiPrime(0, t);
      expect(lhs).toBe(t);
    }
  });
});

// ---------------------------------------------------------------------------
// Group M — end-to-end (unconditioned) DD reference on curated inputs
// (R-S1-01). Every point here also feeds the conditioned regime, so the two
// error statistics stay comparable point by point.
// ---------------------------------------------------------------------------

describe('relaxation — M: end-to-end reference (R-S1-01)', () => {
  it('non-unit lam, inexact products and ordinary physical parameters', () => {
    const cases: Array<[number, number]> = [
      // lam = kf + kr style values with realistic sampling times (seconds).
      [0.0417, 13.7],
      [1.25, 7.7],
      [0.7, 45.3],
      [2e3, 0.3],
      [5e2, 8e-4],
      [1e-3, 6e5],
      // products that are provably not representable as doubles
      [3, 1 / 3],
      [7, 1 / 7],
      [0.1, 5],
      [2.5, 0.2],
      [11, 0.045454545454545456],
      [1e-6, 1e-7],
      [1e-170, 1e100],
    ];
    let inexactProducts = 0;
    for (const [lam, t] of cases) {
      expect(routeGridPoint(lam, t), `reference available lam=${lam} t=${t}`).toBeNull();
      if (ddProduct(lam, t)[1] !== 0) inexactProducts++;
    }
    expect(inexactProducts, 'cases where fl(lam*t) is not the exact product').toBeGreaterThanOrEqual(
      Math.ceil(cases.length / 2),
    );
  });

  it('near-threshold products, including pairs whose exact product crosses 0.5', () => {
    // fl(lam*t) lands on one side of the Taylor threshold while the EXACT
    // product is on the other: the conditioned regime cannot see this at all,
    // the end-to-end regime charges it to the implementation (and it stays
    // far inside the tolerance because both branches are accurate there).
    const straddles: Array<[number, number]> = [];
    for (const lam of [1, 3, 7, 0.1, 1e-3, 0.7, 2.5, 11, 1.3, 1e-6, 2e3, 1e6]) {
      const t0 = 0.5 / lam;
      for (let m = -60; m <= 60; m++) {
        const t = t0 * (1 + m * EPS);
        if (!(t > 0)) continue;
        const xb = lam * t;
        if (!Number.isFinite(xb)) continue;
        if ((xb <= 0.5) !== (ddCmpDouble(ddProduct(lam, t), 0.5) <= 0)) straddles.push([lam, t]);
      }
    }
    expect(straddles.length, 'pairs whose exact product crosses the threshold').toBeGreaterThan(0);
    for (const [lam, t] of straddles) {
      expect(routeGridPoint(lam, t), `straddle lam=${lam} t=${t}`).toBeNull();
    }
    // Both neighbours of the threshold at five different scales.
    for (const lam of [1, 2, 0.1, 3, 7]) {
      for (const x of [0.49999999999999994, 0.5, 0.5000000000000001]) {
        expect(routeGridPoint(lam, x / lam), `threshold neighbour lam=${lam} x=${x}`).toBeNull();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Group N — logarithmic stress grid (R-S1-02): ~500 x magnitudes over 18
// decades crossed with six lam pairings, plus the curated out-of-band cases.
// Excluded points are counted per reason and verified analytically.
// ---------------------------------------------------------------------------

describe('relaxation — N: logarithmic stress grid (R-S1-02)', () => {
  it('~500 logarithmically spaced x values x 6 lam pairings, with full accounting', () => {
    const POINTS_PER_DECADE = 28;
    const DECADE_MIN = -12;
    const DECADE_SPAN = 18;
    const GRID_LAMS = [1, 3, 0.1, 1e-3, 0.7, 2e3];
    const steps = DECADE_SPAN * POINTS_PER_DECADE;

    let gridCandidates = 0;
    let gridCompared = 0;
    let gridExcluded = 0;
    const comparedX = new Set<number>();
    for (let k = 0; k <= steps; k++) {
      const x = Math.pow(10, DECADE_MIN + k / POINTS_PER_DECADE);
      for (const lam of GRID_LAMS) {
        gridCandidates++;
        if (routeGridPoint(lam, x / lam) === null) {
          gridCompared++;
          comparedX.add(lam * (x / lam));
        } else {
          gridExcluded++;
        }
      }
    }
    expect(gridCandidates).toBe((steps + 1) * GRID_LAMS.length);
    expect(gridCandidates).toBeGreaterThanOrEqual(3000);
    expect(comparedX.size, 'distinct x magnitudes with a DD reference').toBeGreaterThanOrEqual(400);
    let minExp = Infinity;
    let maxExp = -Infinity;
    for (const x of comparedX) {
      const e = Math.log10(x);
      if (e < minExp) minExp = e;
      if (e > maxExp) maxExp = e;
    }
    expect(maxExp - minExp, 'decades covered by the high-precision comparisons').toBeGreaterThanOrEqual(14);

    // Curated out-of-band inputs: each must be routed to the documented
    // analytic branch, and the reason must be the expected one.
    const outOfBand: Array<[number, number, string]> = [
      [0, 1, 'lam-is-zero'],
      [0, 37.5, 'lam-is-zero'],
      [1, 0, 't-is-zero'],
      [2e3, 0, 't-is-zero'],
      [2e3, 1e306, 'dd-product-overflow'],
      [1e-200, 1e-200, 'dd-product-underflow'],
      [1e-20, 1e-290, 'x-subnormal-spacing'],
      [1e-310, 1e308, 'result-above-band'],
      [1e150, 1e-158, 'result-below-band'],
    ];
    for (const [lam, t, expected] of outOfBand) {
      expect(routeGridPoint(lam, t), `exclusion reason lam=${lam} t=${t}`).toBe(expected);
    }

    console.log(
      `[relaxation grid] candidates=${gridCounters.candidates} dd-compared=${gridCounters.ddCompared} analytic-only=${gridCounters.analyticOnly}`,
    );
    console.log(`[relaxation grid] grid subtotals candidates=${gridCandidates} compared=${gridCompared} excluded=${gridExcluded} distinctComparedX=${comparedX.size}`);
    console.log(`[relaxation grid] exclusion reasons: ${fmtReasons(gridCounters.reasons)}`);

    let reasonTotal = 0;
    for (const count of gridCounters.reasons.values()) reasonTotal += count;
    expect(gridCounters.candidates).toBe(gridCounters.ddCompared + gridCounters.analyticOnly);
    expect(reasonTotal, 'every excluded point is attributed to a reason').toBe(gridCounters.analyticOnly);
    expect(gridCounters.ddCompared, 'high-precision comparisons').toBeGreaterThanOrEqual(500);
    // R-S1-08: every compared point carries its own BigInt exactness proof.
    expect(gridCounters.exactProductVerified, 'per-point BigInt product verification').toBe(
      gridCounters.ddCompared,
    );
    console.log(
      `[relaxation grid] BigInt exact-product verifications=${gridCounters.exactProductVerified} (must equal dd-compared=${gridCounters.ddCompared})`,
    );
    console.log(
      `[relaxation grid] analytic below-band classifications: subnormalSpacing=${analyticCounts.subnormalSpacing} roundedZero=${analyticCounts.roundedZero} normalBelowBand=${analyticCounts.normalBelowBand}`,
    );
    for (const reason of [
      'lam-is-zero',
      't-is-zero',
      'dd-product-overflow',
      'dd-product-underflow',
      'x-above-700',
      'x-subnormal-spacing',
      'result-above-band',
      'result-below-band',
    ]) {
      expect(gridCounters.reasons.get(reason) ?? 0, `exclusion category ${reason} exercised`).toBeGreaterThan(0);
    }
  }, 120000);
});

// ---------------------------------------------------------------------------
// Group O — R-S1-09 boundary samples (the new tiny-result gates must not be
// empty) and R-S1-08 negative evidence (the DD product's exactness claim has a
// real, documented boundary that is reported, not hidden by a new exclusion).
// ---------------------------------------------------------------------------

describe('relaxation — O: tiny-result boundaries and reference-domain limits', () => {
  it('below-band boundary samples exercise all three R-S1-09 classifications', () => {
    const boundaries: Array<[number, number, string | null]> = [
      // phi normal (1e-160), phi' = -5e-321 subnormal -> spacing gate.
      [1, 1e-160, 'result-below-band'],
      // phi' = -5e-309 subnormal, only ~24 significant bits -> spacing gate.
      [1, 1e-154, 'result-below-band'],
      // General branch, lam = 1e308: phi = 6.32e-309 subnormal, true phi'
      // ~ -2.6e-617 -> correctly rounded -0.
      [1e308, 1e-308, 'result-below-band'],
      // Taylor branch, phi = 1e-305 subnormal, true phi' = -5e-611 -> -0.
      [1, 1e-305, 'result-below-band'],
      // x = 1e-270 stays IN band for phi, but the DD phi' reference itself
      // rounds to zero: this exercises the comparison-path zero gate.
      [1e-100, 1e-170, null],
    ];
    for (const [lam, t, expected] of boundaries) {
      expect(routeGridPoint(lam, t), `boundary routing lam=${lam} t=${t}`).toBe(expected);
    }
    expect(analyticCounts.subnormalSpacing, 'subnormal-spacing gate exercised').toBeGreaterThan(0);
    expect(analyticCounts.roundedZero, 'rounded-zero gate exercised').toBeGreaterThan(0);
    expect(analyticCounts.normalBelowBand, 'normal below-band gate exercised').toBeGreaterThan(0);
    expect(
      stats.phiPrimeZero.count + e2eStats.phiPrimeZero.count,
      'comparison-path rounded-zero gate exercised',
    ).toBeGreaterThan(0);
    console.log(
      `[relaxation tiny] analytic classifications subnormalSpacing=${analyticCounts.subnormalSpacing} roundedZero=${analyticCounts.roundedZero} normalBelowBand=${analyticCounts.normalBelowBand}; comparison-path zero samples cond=${stats.phiPrimeZero.count} e2e=${e2eStats.phiPrimeZero.count}`,
    );
  });

  it('NEGATIVE EVIDENCE: twoProd is NOT exact for a subnormal residual or product', () => {
    // R-S1-08: a BigInt failure must surface, never be absorbed by widening
    // the exclusion range. Both pairs below stay OUTSIDE the compared set and
    // the exactness proof is shown to genuinely fail on them. The eight
    // exclusion reasons are unchanged - no ninth reason was invented.
    const [p1, e1] = twoProd(1e-3, 1e-300);
    expect(p1).toBe(1e-3 * 1e-300);
    expect(Number.isFinite(e1), 'residual is a finite double').toBe(true);
    expect(e1 !== 0).toBe(true);
    expect(Math.abs(e1) < MIN_NORMAL, 'rounding residual is subnormal').toBe(true);
    expect(() => assertProductIsExact(1e-3, 1e-300)).toThrow();

    const [p2, e2] = twoProd(1e-20, 1e-290);
    expect(p2).toBe(1e-20 * 1e-290);
    expect(p2 > 0 && p2 < MIN_NORMAL, 'product itself is subnormal').toBe(true);
    expect(e2).toBe(0); // the split correction flushed away entirely
    expect(() => assertProductIsExact(1e-20, 1e-290)).toThrow();

    // The router's band gate is magnitude-bound based, so it does NOT exclude
    // (1e-3, 1e-300): phiBound = 1e-300 sits exactly on the band edge. The
    // per-point BigInt proof is what rejects it, loudly, instead of comparing
    // against an inexact reference. This is a real limitation of the reference
    // domain and is reported as such (see the Closeout report, section F).
    expect(e2eExclusionReason(1e-3, 1e-300)).toBeNull();

    // The production function is still honest at these inputs; only the
    // 106-bit REFERENCE claim is unavailable, which is exactly why such points
    // must be verified analytically rather than "compared at high precision".
    expect(relaxationPhi(1e-3, 1e-300)).toBe(1e-300);
    expect(Object.is(relaxationPhiPrime(1e-3, 1e-300), -0)).toBe(true);
    expect(relaxationPhi(1e-20, 1e-290)).toBe(1e-290);
    expect(e2eExclusionReason(1e-20, 1e-290)).toBe('x-subnormal-spacing');
  });
});

// ---------------------------------------------------------------------------
// Negative controls (R-S1-04 / R-S1-09 / R-S1-11): prove the gates actually
// reject illegal input. Without these, "all assertions passed" could simply
// mean the assertions never fire.
// ---------------------------------------------------------------------------

describe('relaxation — negative controls: illegal references cannot be swallowed', () => {
  it('recordNormal rejects non-finite, zero, out-of-band and over-tolerance samples', () => {
    const b = freshBucket();
    expect(() => recordNormal(b, 1, 1, NaN, 0.5, 'neg NaN actual')).toThrow();
    expect(() => recordNormal(b, 1, 1, Infinity, 0.5, 'neg Inf actual')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.5, NaN, 'neg NaN ref')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.5, Infinity, 'neg Inf ref')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.5, -Infinity, 'neg -Inf ref')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.5, 0, 'neg zero ref')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.5, 1e-310, 'neg subnormal ref')).toThrow();
    expect(() => recordNormal(b, 1, 1, 0.7 * (1 + 1e-10), 0.7, 'neg 1e-10 error')).toThrow();
    // A real production value whose magnitude is subnormal: the band gate
    // rejects it rather than reporting a meaningless relative error.
    expect(() =>
      recordNormal(
        b,
        1e308,
        1e-308,
        relaxationPhi(1e308, 1e-308),
        ddNum(phiRef(1e308, 1e-308)),
        'neg subnormal production result',
      ),
    ).toThrow();
    expect(b.count, 'rejected samples never enter the bucket').toBe(0);
    expect(b.max).toBe(0);
    expect(b.arg).toBeNull();

    // The exact failure mode R-S1-04 forbids: a NaN error makes `err > max`
    // false, so a max-only statistic would silently keep the previous maximum.
    const nanErr = relErr(NaN, 0.7);
    expect(Number.isNaN(nanErr)).toBe(true);
    expect(nanErr > 0).toBe(false);

    // An accurate sample IS accepted, so the gate is not vacuously rejecting.
    // 1e-15 (not 1e-16) is used because 1 + 1e-16 rounds to exactly 1, which
    // would make this a zero-error sample and prove nothing about the cap.
    recordNormal(b, 1, 1, 0.7 * (1 + 1e-15), 0.7, 'pos 1e-15 error');
    expect(b.count).toBe(1);
    expect(b.max).toBeGreaterThan(0);
    expect(b.max).toBeLessThanOrEqual(REL_TARGET);
  });

  it('anchor rejects non-finite values instead of passing on a NaN comparison', () => {
    expect(() => anchor('neg', NaN, 0.5)).toThrow();
    expect(() => anchor('neg', 0.5, NaN)).toThrow();
    expect(() => anchor('neg', Infinity, 0.5)).toThrow();
    expect(() => anchor('neg', 0.5, Infinity)).toThrow();
    expect(() => anchor('neg', 0.5, 0)).toThrow();
    expect(() => anchor('neg', 0.5 * (1 + 1e-10), 0.5)).toThrow();
    // Accepted with a genuinely nonzero error inside the 3e-16 anchor cap.
    anchor('pos', 0.5 + 1e-16, 0.5);
    expect(Math.abs(0.5 + 1e-16 - 0.5) / 0.5).toBeGreaterThan(0);
    // The swallowed-NaN mechanism, stated explicitly:
    expect(Number.isNaN(Math.abs(NaN - 0.5) / 0.5)).toBe(true);
    expect(Math.abs(NaN - 0.5) / 0.5 > 3e-16).toBe(false);
  });

  it('recordRoundedZero rejects a wrong sign, a nonzero value and a non-underflowing bound', () => {
    const b = freshBucket();
    expect(() => recordRoundedZero(b, 0, 0, 0, true, 'neg +0 where -0 required')).toThrow();
    expect(() => recordRoundedZero(b, -0, 0, 0, false, 'neg -0 where +0 required')).toThrow();
    expect(() => recordRoundedZero(b, -MIN_SUBNORMAL, 0, 0, true, 'neg nonzero actual')).toThrow();
    expect(() => recordRoundedZero(b, NaN, 0, 0, true, 'neg NaN actual')).toThrow();
    expect(() => recordRoundedZero(b, -0, 1e-320, 0, true, 'neg nonzero ref')).toThrow();
    expect(() =>
      recordRoundedZero(b, -0, 0, MIN_SUBNORMAL, true, 'neg bound does not underflow'),
    ).toThrow();
    expect(b.count, 'rejected zero samples are not counted as evidence').toBe(0);
    recordRoundedZero(b, -0, 0, 0, true, 'pos honest -0');
    expect(b.count).toBe(1);
  });

  it('classifyBelowBand rejects wrong signs, over-spacing subnormals and over-tolerance normals', () => {
    const before = { ...analyticCounts };
    expect(() => classifyBelowBand(5e-321, -5e-321, true, 'neg', 'phiPrime')).toThrow();
    expect(() => classifyBelowBand(-0, -5e-321, true, 'neg', 'phiPrime')).toThrow();
    expect(() => classifyBelowBand(0, -5e-321, true, 'neg', 'phiPrime')).toThrow();
    expect(() =>
      classifyBelowBand(-5e-321 + 3 * MIN_SUBNORMAL, -5e-321, true, 'neg', 'phiPrime'),
    ).toThrow();
    expect(() => classifyBelowBand(1e-200 * (1 + 1e-10), 1e-200, false, 'neg', 'phi')).toThrow();
    expect(() => classifyBelowBand(NaN, -5e-321, true, 'neg', 'phiPrime')).toThrow();
    expect(() => classifyBelowBand(-5e-321, NaN, true, 'neg', 'phiPrime')).toThrow();
    expect(analyticCounts, 'rejections never inflate the evidence counters').toEqual(before);
    classifyBelowBand(-5e-321, -5e-321, true, 'pos', 'phiPrime');
    expect(analyticCounts.subnormalSpacing).toBe(before.subnormalSpacing + 1);
    // Keep the reported grid evidence free of this synthetic control sample.
    analyticCounts.subnormalSpacing = before.subnormalSpacing;
  });
});

// ---------------------------------------------------------------------------
// Statistics (plan §九, R-S1-09/10/11): coverage verification and reporting of
// maxima ONLY. Every precision gate already fired at the point itself inside
// recordNormal / recordRoundedZero / recordRegimeGap / classifyBelowBand, so
// nothing here is the sole gate, and an empty bucket prints N/A rather than
// being read as evidence of accuracy.
// ---------------------------------------------------------------------------

describe('relaxation — error statistics (plan §九)', () => {
  it('CONDITIONED regime: sample counts, maxima and the rounded-zero bucket', () => {
    console.log('[relaxation DD stats] CONDITIONED phi      relative:', fmt(stats.phiNormal, ' rel'));
    console.log('[relaxation DD stats] CONDITIONED phiPrime relative:', fmt(stats.phiPrimeNormal, ' rel'));
    console.log(
      `[relaxation DD stats] CONDITIONED phiPrime correctly-rounded-to-zero: n=${stats.phiPrimeZero.count} (signed-zero + independent magnitude-bound assertions; NOT relative-precision evidence)`,
    );

    expect(stats.phiNormal.count, 'conditioned phi sample count').toBeGreaterThan(500);
    expect(stats.phiPrimeNormal.count, 'conditioned phiPrime sample count').toBeGreaterThan(500);
    // Reporting/coverage assertions. The binding per-point gate is in
    // recordNormal, which already ran for every one of these samples.
    expect(stats.phiNormal.max, 'phi max relative error vs DD').toBeLessThanOrEqual(REL_TARGET);
    expect(stats.phiPrimeNormal.max, 'phiPrime max relative error vs DD').toBeLessThanOrEqual(REL_TARGET);
    expect(stats.phiNormal.arg, 'phi maximum is attributed to a concrete input').not.toBeNull();
    expect(stats.phiPrimeNormal.arg, 'phiPrime maximum is attributed to a concrete input').not.toBeNull();
    // R-S1-09: the abolished blanket "|ref| < 1e-300 => abs err < 1e-290" gate
    // is NOT replaced by another absolute gate. Zero references are verified
    // by sign + an independent underflowing magnitude bound at the point.
    expect(stats.phiPrimeZero.count, 'rounded-zero samples are counted, not dropped').toBeGreaterThan(0);
  });

  it('END-TO-END regime: counts, maxima, and the two SEPARATE regime gaps', () => {
    console.log('[relaxation e2e stats] phi      relative:', fmt(e2eStats.phiNormal, ' rel'));
    console.log('[relaxation e2e stats] phiPrime relative:', fmt(e2eStats.phiPrimeNormal, ' rel'));
    console.log(
      `[relaxation e2e stats] phiPrime correctly-rounded-to-zero: n=${e2eStats.phiPrimeZero.count} (signed-zero assertions; NOT relative-precision evidence)`,
    );
    // R-S1-10: tracked separately, each with its own count, max and input.
    // The difference between the two regimes' maximum implementation errors is
    // NOT a regime gap and is deliberately not computed or reported as one.
    console.log('[relaxation e2e stats] regimeGap phi      (DD ref vs DD ref):', fmt(regimeGapPhi, ' rel'));
    console.log('[relaxation e2e stats] regimeGap phiPrime (DD ref vs DD ref):', fmt(regimeGapPhiPrime, ' rel'));

    expect(e2eStats.phiNormal.count, 'end-to-end phi sample count').toBeGreaterThan(500);
    expect(e2eStats.phiPrimeNormal.count, 'end-to-end phiPrime sample count').toBeGreaterThan(500);
    expect(e2eStats.phiNormal.max, 'phi max relative error vs end-to-end DD').toBeLessThanOrEqual(REL_TARGET);
    expect(e2eStats.phiPrimeNormal.max, 'phiPrime max relative error vs end-to-end DD').toBeLessThanOrEqual(
      REL_TARGET,
    );
    expect(e2eStats.phiPrimeZero.count, 'end-to-end rounded-zero samples counted').toBeGreaterThan(0);

    expect(regimeGapPhi.count, 'phi regime-gap sample count').toBeGreaterThan(500);
    expect(regimeGapPhiPrime.count, 'phiPrime regime-gap sample count').toBeGreaterThan(500);
    expect(regimeGapPhi.max, 'phi conditioned vs end-to-end reference difference').toBeLessThanOrEqual(
      REGIME_GAP_CAP,
    );
    expect(regimeGapPhiPrime.max, 'phiPrime conditioned vs end-to-end reference difference').toBeLessThanOrEqual(
      REGIME_GAP_CAP,
    );
    expect(regimeGapPhi.arg, 'phi regime-gap maximum attributed to an input').not.toBeNull();
    expect(regimeGapPhiPrime.arg, 'phiPrime regime-gap maximum attributed to an input').not.toBeNull();

    // R-S1-08: the per-point BigInt exactness proof ran for EVERY compared
    // point, with no failure absorbed into an exclusion reason.
    console.log(
      `[relaxation e2e stats] BigInt exact-product verifications=${gridCounters.exactProductVerified} dd-compared=${gridCounters.ddCompared}`,
    );
    expect(gridCounters.exactProductVerified).toBe(gridCounters.ddCompared);
    expect(gridCounters.candidates).toBe(gridCounters.ddCompared + gridCounters.analyticOnly);
    console.log(`[relaxation e2e stats] exclusion reasons: ${fmtReasons(gridCounters.reasons)}`);
  });
});
