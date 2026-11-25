/**
 * Shared relaxation integrals for first-order kinetic models (P5-1).
 *
 *   phi(lam, t)      = (1 - e^(-lam*t)) / lam          (phi = t when lam = 0)
 *   phiPrime(lam, t) = d phi / d lam
 *                    = ((lam*t + 1) * e^(-lam*t) - 1) / lam^2   (= -t^2/2 at lam = 0)
 *
 * With x = lam*t >= 0:  phi = t * h(x), h(x) = (1 - e^(-x)) / x, h(0) = 1,
 *                       phi' = t^2 * g(x), g(x) = ((1 + x) e^(-x) - 1) / x^2, g(0) = -1/2.
 * Series (exact definitions, used for the small-x Taylor branches):
 *   h(x) = sum_{n>=0} (-1)^n x^n / (n+1)!
 *   g(x) = sum_{n>=0} (-1)^(n+1) (n+1) x^n / (n+2)!
 * Key identity: phi + lam * phiPrime = t * e^(-lam*t).
 *
 * Preconditions (caller contract, NOT validated here): lam >= 0, t >= 0, both
 * finite. NaN or negative inputs are out-of-contract; upstream validation and
 * parameter bounds must reject them. This module never clamps concentrations,
 * derivatives or intermediate values to mask errors.
 *
 * Numerical guarantees are expressed as CONDITIONAL estimates: the branch
 * error bounds assume libm Math.exp / Math.expm1 are accurate to ~1 ulp, which
 * JavaScript does not guarantee across platforms. The measured error of this
 * implementation against an independent double-double reference (see
 * relaxation.test.ts) is the authoritative statement for the running
 * environment; do not read the constants below as strict cross-platform bounds.
 *
 * Domain notes:
 *  - Supported scientific domain (for P5-1 usage): lam = kf+kr or k1+k2 from
 *    bounded parameters (lam <= 2e3), validated data times t. Within it the
 *    functions return values with no intermediate more inflated than the
 *    result: t^2, lam^2 and x^2 are never formed as standalone intermediates
 *    (small x uses t*(t*g), large x uses (N/lam)/lam).
 *  - If the true value exceeds the float range, +/-Infinity is returned with
 *    the correct sign (honest overflow, category C in the plan); callers must
 *    not treat such a result as scientifically validated.
 *  - If x = lam*t underflows to 0 while lam > 0 and t > 0 (e.g. both ~1e-200),
 *    the x === 0 branch returns phi = t exactly: the relative difference
 *    between t and phi is < x/2 < 3e-324, below any representable deviation.
 */

/** Taylor term count per branch, n = 0..14. 15 terms drive the truncation
 * error (~1.5e-18 absolute at x <= 0.5) far below rounding noise; a 16th term
 * is not required — 15 is a sufficient precision/complexity choice, not a
 * claim that more terms would necessarily add error. */
const TERM_COUNT = 15;

/** Branch threshold: at x = 0.5 the direct-form numerator
 * |N(x)| = |(1+x)e^(-x) - 1| >= 0.0902 keeps its operand-cancellation
 * amplification <= ~11, while the 15-term Taylor truncation at x <= 0.5 is
 * already below double rounding noise. 0.5 is exactly representable, so the
 * comparison itself introduces no threshold ambiguity. */
const TAYLOR_LIMIT = 0.5;

// Factorials up to 16! are exact integers (< 2^53), so each coefficient below
// is a single correctly-rounded IEEE division.
const FACTORIAL: number[] = [1];
for (let n = 1; n <= TERM_COUNT + 1; n++) {
  FACTORIAL.push(FACTORIAL[n - 1] * n);
}

const H_COEFFS: number[] = [];
const G_COEFFS: number[] = [];
for (let n = 0; n < TERM_COUNT; n++) {
  const sign = n % 2 === 0 ? 1 : -1;
  H_COEFFS.push(sign / FACTORIAL[n + 1]); // (-1)^n / (n+1)!
  G_COEFFS.push((-sign * (n + 1)) / FACTORIAL[n + 2]); // (-1)^(n+1) (n+1) / (n+2)!
}

function evalHorner(coeffs: number[], x: number): number {
  let acc = coeffs[TERM_COUNT - 1];
  for (let n = TERM_COUNT - 2; n >= 0; n--) {
    acc = acc * x + coeffs[n];
  }
  return acc;
}

/** phi(lam, t) = (1 - e^(-lam*t)) / lam, piecewise stable in x = lam*t. */
export function relaxationPhi(lam: number, t: number): number {
  const x = lam * t;
  if (x === 0) {
    // lam = 0, t = 0, or x underflowed to 0 with lam, t > 0.
    return t;
  }
  if (x <= TAYLOR_LIMIT) {
    return t * evalHorner(H_COEFFS, x);
  }
  if (Number.isFinite(x)) {
    // expm1 keeps full accuracy for the numerator at moderate x; its argument
    // is <= 0, so no overflow is possible here.
    return -Math.expm1(-x) / lam;
  }
  // x overflowed to Infinity: e^(-x) is 0 far below double resolution.
  return 1 / lam;
}

/** d/d-lam phi(lam, t), piecewise stable in x = lam*t. Never forms t^2,
 * lam^2 or x^2 as standalone intermediates. */
export function relaxationPhiPrime(lam: number, t: number): number {
  const x = lam * t;
  if (x === 0) {
    // lam = 0 (or t = 0, or x underflowed): limit is -t^2/2, ordered so the
    // intermediate 0.5*t stays half the true magnitude (no premature t^2).
    return -0.5 * t * t;
  }
  if (x <= TAYLOR_LIMIT) {
    return t * (t * evalHorner(G_COEFFS, x));
  }
  if (Number.isFinite(x)) {
    // Direct form: for x > 0.5 the numerator (1+x)e^(-x) - 1 keeps |N| >=
    // 0.09 with a positive term <= 0.91, so no harmful cancellation occurs,
    // and dividing by lam twice avoids forming lam^2 (which could underflow).
    const n = (1 + x) * Math.exp(-x) - 1;
    return (n / lam) / lam;
  }
  // x = Infinity: the numerator limit is exactly -1.
  return (-1 / lam) / lam;
}
