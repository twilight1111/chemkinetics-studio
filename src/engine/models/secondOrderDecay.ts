import type { KineticModel } from '../types/model';
import { stableTripleProduct } from './secondOrderNumerics';

/**
 * A → B, empirical 1:1 second order (P5-2 M3). k in L·mol⁻¹·s⁻¹.
 * `analytical` / `jacobian` take elapsed time since the initial state (t − t0).
 *
 * This model is the empirical second-order decay dA/dt = −k·A², NOT the
 * elementary 2A → B stoichiometry (whose rate is −2kA²). A is consumed and B
 * produced in a 1:1 ratio, so A + B is conserved:
 *   dA/dt = −k A²,   dB/dt = +k A².
 *
 * With x = k*A0*t:
 *   A(t) = A0 / (1 + x),   B(t) = B0 + A0 * x / (1 + x).
 * x is formed by stableTripleProduct(k, A0, t) so that the pair k*A0 (or k*t,
 * or A0*t) is chosen to avoid a spurious overflow of an intermediate while
 * the true x is representable. Both A and the B increment are then single
 * correctly-rounded fractions; progress is never inferred from A0 − A, so
 * tiny conversion stays accurate instead of cancelling.
 *
 * Jacobian (physical parameter, rows A,B; column k — NO logScale chain rule at
 * the model layer):
 *   dA/dk = −t·A(t)²,   dB/dk = +t·A(t)².
 * t·A² is formed by stableTripleProduct(t, A, A) for the same reason.
 *
 * Multiplication-order audit (S2 §5):
 *  - x is never formed as (k*A0)*t blindly; the helper picks a finite pair.
 *  - 1 + x cannot overflow for finite x (x <= max double).
 *  - x/(1+x) ∈ [0,1], so A0*frac <= A0: no inflated intermediate in B.
 *  - When x honestly overflows (true k*A0*t > max double), A is recovered
 *    from the equivalent form A = 1/(1/A0 + k*t), which never needs x. If k*t
 *    also overflows, A is the correctly rounded zero (true A < 1/max). If
 *    1/A0 overflows, A = 0 and that error is bounded by a subnormal
 *    concentration (A0 < ~5.6e-309 is below the smallest normal double).
 *  - Jacobian: A(t) can be 0 only when the true A(t) is below half a subnormal
 *    spacing (or A0 = 0), and then t·A² < 1.8e308·6e-648 underflows to the
 *    correctly rounded zero as well.
 *
 * Zero branches are exact, not clamps: k = 0, A0 = 0 or t = 0 give x = 0 and
 * return the initial state unchanged; A0 = 0 also makes every sensitivity
 * exactly zero.
 *
 * Supported domain: non-negative finite concentrations and rates, finite
 * t >= 0. Ordinary scientific use: k within [1e-6, 1e3], validated data
 * times. Extreme stress range: A0 up to ~1e300 (x up to the double max),
 * tiny progress x ~ 1e-20, and long-time tails down to ~1e-6. When the true
 * value itself exceeds the double range, +/-Infinity is returned honestly;
 * such results are not scientifically validated (category C of the plan).
 */
/** A(t) = A0/(1 + k*A0*t), honest about an overflowed x. */
function decayedA(a0: number, k: number, t: number): number {
  const x = stableTripleProduct(k, a0, t);
  if (x === 0) return a0;
  if (Number.isFinite(x)) return a0 / (1 + x);
  // x honestly overflowed (true k*A0*t > max): use the equivalent reciprocal
  // form, which is exact in real arithmetic and avoids x entirely. k*t may
  // itself overflow while its reciprocal is representable (k = 1e3, t = 2e305
  // gives A ~ 5e-309), so the reciprocal is formed from 1/k and 1/t and the
  // denominator from 1/(k*t) = (1/k)*(1/t), never from k*t.
  const invKt = (1 / k) * (1 / t);
  return invKt / (1 + (1 / a0) * invKt);
}

export const secondOrderDecay: KineticModel = {
  id: 'second-order-decay',
  name: 'A → B（二级反应）',
  description:
    '二级反应（经验 1:1 二级衰减，非 2A→B）：dA/dt = −k·A²，dB/dt = +k·A²。' +
    'k 单位 L·mol⁻¹·s⁻¹，A+B 总量守恒，A 与 B 按 1:1 转化。' +
    '仅观测 A 且 A0 > 0 时单个速率常数 k 可辨识；A0 = 0 时无反应、k 不可辨识。' +
    '参数触及正下界不代表该方向的反应在物理上不存在。',
  species: ['A', 'B'],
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
    const rate = p[0] * y[0] * y[0];
    return [-rate, rate];
  },
  analytical: (t, y0, p) => {
    const a0 = y0[0];
    const b0 = y0[1];
    const k = p[0];
    const x = stableTripleProduct(k, a0, t);
    if (x === 0) return [a0, b0];
    if (Number.isFinite(x)) return [a0 / (1 + x), b0 + a0 * (x / (1 + x))];
    const a = decayedA(a0, k, t);
    return [a, a0 + b0 - a];
  },
  jacobian: (t, y0, p) => {
    const a0 = y0[0];
    const k = p[0];
    if (a0 === 0) return [[0], [0]];
    const a = decayedA(a0, k, t);
    const tA2 = stableTripleProduct(t, a, a);
    return [[-tA2], [tA2]];
  },
};