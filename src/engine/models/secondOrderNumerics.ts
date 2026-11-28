/**
 * Shared stable arithmetic for the second-order models (P5-2).
 *
 * `stableTripleProduct` evaluates a*b*c for non-negative finite factors
 * without always forming (a*b)*c. This prevents an intermediate from
 * overflowing or underflowing when the true triple product is representable
 * (e.g. 1e200 * 1e200 * 1e-200 = 1e200), and it prefers a NORMAL pair
 * product so the single intermediate keeps full precision (forming a
 * subnormal pair first would round it coarsely even when another pair is
 * normal, e.g. 1e-160 * 1e-160 * 1e160).
 *
 * Preconditions (caller contract, NOT validated here): a, b, c are finite and
 * >= 0. The second-order models only reach this helper after handling
 * non-finite times or rates in explicit limit branches, and with
 * concentrations produced by their own (finite-by-construction) formulas.
 *
 * Soundness of the no-normal-pair fallback, with K = a*b*c:
 *  - If some pair overflows while no pair is normal, K > max, so +Infinity is
 *    the honest overflow. (If a*b overflows but a*c and b*c are both below
 *    MIN_NORMAL, then a*b < MIN_NORMAL^2/c^2 <= (MIN_NORMAL/MIN_VALUE)^2 =
 *    2^104, contradicting a*b > max. If two pairs overflow, say a*b and a*c,
 *    then K = a*b*c > max^2/a >= max.)
 *  - Otherwise every pair is finite and below MIN_NORMAL, so
 *    (a*b)(a*c)(b*c) = K² < MIN_NORMAL³ and K < 3.3e-462, far below half the
 *    smallest subnormal (2^-1075): 0 is the correctly rounded result.
 *
 * Accuracy: when a normal pair exists, the chosen pair is rounded once and
 * then multiplied once, so the relative error is that of a single rounded
 * intermediate (~1 ulp) unless the final result is subnormal. Values within
 * one rounding step of the overflow boundary follow round-to-nearest at the
 * final multiply. The no-normal-pair fallback returns only the correctly
 * rounded extreme (0 or +Infinity), never a nonzero approximation.
 */
const MIN_NORMAL = 2 ** -1022;

export function stableTripleProduct(a: number, b: number, c: number): number {
  if (a === 0 || b === 0 || c === 0) return 0;
  const ab = a * b;
  const ac = a * c;
  const bc = b * c;
  if (Number.isFinite(ab) && ab >= MIN_NORMAL) return ab * c;
  if (Number.isFinite(ac) && ac >= MIN_NORMAL) return ac * b;
  if (Number.isFinite(bc) && bc >= MIN_NORMAL) return bc * a;
  // No normal pair: either a pair overflowed (K > max) or K < 2^-1075 (see
  // file doc), so only the two correctly rounded extremes remain.
  const anyOverflow = !Number.isFinite(ab) || !Number.isFinite(ac) || !Number.isFinite(bc);
  return anyOverflow ? Number.POSITIVE_INFINITY : 0;
}