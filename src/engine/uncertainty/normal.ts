/**
 * Standard normal distribution functions used by the BCa interval.
 *
 * The cumulative distribution is computed from first principles — no
 * precomputed tail tables and no dependency on the profile-likelihood module:
 * - erf(z) for |z| <= 2: alternating Maclaurin series with relative stopping.
 * - erfc(x) for x > 2: Abramowitz & Stegun 7.1.14 continued fraction, evaluated
 *   with Lentz's modified algorithm (stable in the far tail, where 1 - erf(x)
 *   would cancel to zero).
 * The quantile starts from Acklam's rational approximation and is refined by
 * Newton iteration on log Phi, which preserves RELATIVE accuracy in the tail
 * where Phi(p) itself is smaller than the smallest normal double.
 *
 * Accuracy (documented, verified in normal.test.ts against independent
 * quadrature and published constants): cumulative probability to ~1e-15
 * absolute in the central region and ~1e-15 relative in the tail; quantile to
 * ~1e-14 in |z| <= 8, and still relatively refined down to the smallest
 * positive double because the Newton step is computed in the log domain.
 */

const SQRT_2 = Math.SQRT2;
const SQRT_PI = Math.sqrt(Math.PI);

/**
 * erf(z) by its Maclaurin series. Only called for |z| <= 2, where the largest
 * term is O(1) so the alternating sum keeps ~1e-16 absolute accuracy.
 */
function erfSeries(z: number): number {
  const z2 = z * z;
  let term = z;
  let sum = z;
  for (let n = 1; n < 200; n++) {
    term *= (-z2 / n) * ((2 * n - 1) / (2 * n + 1));
    sum += term;
    if (Math.abs(term) <= 1e-17 * Math.abs(sum)) break;
  }
  return (2 / SQRT_PI) * sum;
}

/**
 * Continued fraction for erfc(x), x > 2 (A&S 7.1.14):
 *   erfc(x) = exp(-x^2)/sqrt(pi) / (x + (1/2)/(x + 1/(x + (3/2)/(x + 2/(x + ...)))))
 * Returns the reciprocal fraction value (denominator f); erfc = exp(-x^2)/sqrt(pi)/f.
 * Lentz's algorithm is used because the fraction converges without ever
 * forming exp(-x^2) * large numbers or differences of near-equal terms.
 */
function erfcContinuedFraction(x: number): number {
  const TINY = 1e-300;
  let f = x; // b0
  let c = f;
  let d = 0;
  for (let n = 1; n <= 400; n++) {
    const a = n / 2; // a1 = 1/2, a2 = 1, a3 = 3/2, ...
    const b = x;
    d = b + a * d;
    if (d === 0) d = TINY;
    c = b + a / c;
    if (c === 0) c = TINY;
    d = 1 / d;
    const delta = c * d;
    f *= delta;
    if (Math.abs(delta - 1) <= 1e-16) break;
  }
  return f;
}

/** erfc(x) for x >= 0. */
function erfcNonNegative(x: number): number {
  if (x <= 2) return 1 - erfSeries(x);
  const expPart = Math.exp(-x * x);
  if (expPart === 0) return 0;
  return expPart / (SQRT_PI * erfcContinuedFraction(x));
}

/** log(erfc(x)) for x >= 0, without underflow for x > 27. */
function logErfcNonNegative(x: number): number {
  if (x <= 2) return Math.log(erfcNonNegative(x));
  return -x * x - Math.log(SQRT_PI) - Math.log(erfcContinuedFraction(x));
}

/**
 * Standard normal CDF Phi(x). Handling of non-finite input follows IEEE math
 * conventions: Phi(+Inf) = 1, Phi(-Inf) = 0, Phi(NaN) = NaN.
 */
export function normalCdf(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Infinity) return 1;
  if (x === -Infinity) return 0;
  if (x >= 0) return 1 - 0.5 * erfcNonNegative(x / SQRT_2);
  return 0.5 * erfcNonNegative(-x / SQRT_2);
}

/** log(Phi(x)), accurate in the lower tail where Phi(x) underflows. */
function logNormalCdf(x: number): number {
  if (x === -Infinity) return -Infinity;
  if (x === Infinity) return 0;
  if (x >= 0) return Math.log(normalCdf(x));
  return -Math.LN2 + logErfcNonNegative(-x / SQRT_2);
}

/** Acklam's rational approximation; |error| <= 1.15e-9 over (0, 1). */
function acklamLowerTail(p: number): number {
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const low = 0.02425;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  );
}

/** Newton refinement on log Phi; the log-domain step is stable at any depth. */
function refineLowerQuantile(p: number, q0: number): number {
  let q = q0;
  const lp = Math.log(p);
  for (let i = 0; i < 3; i++) {
    const logPhi = logNormalCdf(q);
    const logPdf = -0.5 * Math.log(2 * Math.PI) - 0.5 * q * q;
    const slope = Math.exp(logPdf - logPhi); // phi(q)/Phi(q)
    if (!Number.isFinite(slope) || slope <= 0) break;
    const step = (logPhi - lp) / slope;
    if (!Number.isFinite(step)) break;
    q -= step;
    if (Math.abs(step) <= 1e-16 * Math.max(1, Math.abs(q))) break;
  }
  return q;
}

/**
 * Standard normal quantile Phi^-1(p) for p in (0, 1).
 *
 * The upper half is computed as -Phi^-1(1 - p) so both tails share the
 * log-domain refinement; the two halves are therefore exactly antisymmetric.
 * Throws RangeError outside the open unit interval (p = 0 and p = 1 are not
 * finite quantiles; callers must treat them as undefined, e.g. a BCa
 * zero-proportion rejection, never as a very large number).
 */
export function normalQuantile(p: number): number {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    throw new RangeError(`normalQuantile requires p in (0, 1); received ${String(p)}`);
  }
  if (p === 0.5) return 0;
  if (p > 0.5) return -normalQuantile(1 - p);
  return refineLowerQuantile(p, acklamLowerTail(p));
}
