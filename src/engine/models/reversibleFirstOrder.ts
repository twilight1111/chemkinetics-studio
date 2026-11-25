import type { KineticModel } from '../types/model';
import { relaxationPhi, relaxationPhiPrime } from './relaxation';

/**
 * A ⇌ B, reversible first order (P5-1 M1). kf, kr in s⁻¹.
 * `analytical` / `jacobian` take elapsed time since the initial state (t − t0).
 *
 * With lam = kf + kr, T = A0 + B0, E = e^(-lam*t), phi = relaxationPhi(lam, t):
 *   A(t) = A0*E + kr*T*phi,   B(t) = B0*E + kf*T*phi.
 * This is a sum of non-negative terms for non-negative physical inputs (no
 * A0 − R0*phi cancellation form). The shared, signed-off S1 relaxation
 * functions are reused as-is; nothing here re-implements or clamps them.
 *
 * Jacobian (physical parameters, rows A,B; columns kf,kr — NO logScale chain
 * rule at the model layer), with phiPrime = relaxationPhiPrime(lam, t):
 *   dA/dkf = -A0*t*E + kr*T*phiPrime,   dA/dkr = B0*t*E - kf*T*phiPrime,
 *   dB/dkf = -dA/dkf,                    dB/dkr = -dA/dkr  (A+B conserved).
 *
 * Multiplication-order audit (S2 §5, revised by S2-Closeout R-S2-01/02):
 *  - tE = t*E is formed once; t*E <= t, so it never spuriously overflows.
 *  - phi <= min(t, 1/lam) is always finite for finite lam,t.
 *    |phiPrime| <= min(t^2/2, 1/lam^2) for lam > 0: phiPrime = t^2*g(x) with
 *    |g(x)| <= 1/2, and phiPrime = N/lam^2 with |N| <= 1. Honest overflow to
 *    -Infinity therefore requires min(t^2/2, 1/lam^2) beyond the double
 *    range, i.e. t >~ 1.9e154 together with lam <~ 7.5e-155 — a property of
 *    the true value, not of this file's arithmetic.
 *  - Dimensionless channel fractions are formed FIRST: kr*phi and kf*phi lie
 *    in [0, 1] (phi <= 1/lam), so total*(kr*phi) <= total never overflows
 *    through an inflated intermediate. The previous total*phi grouping
 *    spuriously overflowed (R-S2-01: kf=kr=1e-6, T=1e305, t=1e8 gives
 *    total*phi ~ 5e310 while the true terms ~ 5e304 are representable).
 *    Likewise total*(kr*phiPrime) avoids the total*phiPrime intermediate
 *    (R-S2-02: T=1e298, t=1e8 gives total*phiPrime ~ -2.5e309 while the true
 *    terms ~ -2.5e303 are representable).
 *  - This ordering is NOT claimed optimal on the whole IEEE-754 input domain:
 *    the fraction itself underflows when rate*phi or rate*phiPrime falls
 *    below ~5e-324 (e.g. rate ~1e-6 with t <~ 1e-318), where a
 *    concentration-first grouping could preserve a representable product.
 *    Such inputs are outside the validated domain below.
 *  - Exact zero factors (kr = 0, kf = 0, T = 0) take explicit zero branches:
 *    the corresponding term is analytically exactly zero, and the branch
 *    prevents 0 * (-Infinity) = NaN when phiPrime honestly overflowed.
 *    These are exact limit branches, not clamps or regularization.
 *
 * Supported domain: non-negative finite concentrations and rates, finite
 * t >= 0. Ordinary scientific use: rates within [1e-6, 1e3] (zero rates are
 * also supported exactly), validated data times. Validated stress range:
 * totals up to ~1e305, rate ratios up to 1e9, tiny representable
 * concentrations (~1e-299) and jacobian entries (~1e-302). Known shared-S1
 * limit (unchanged, reported not masked): when phiPrime itself overflowed,
 * rate*phiPrime is non-finite even if the true product is representable.
 * When the true value itself exceeds the double range, +/-Infinity is
 * returned honestly; such results are not scientifically validated.
 */
export const reversibleFirstOrder: KineticModel = {
  id: 'reversible-first-order',
  name: 'A ⇌ B（可逆一级反应）',
  description:
    '可逆一级反应 A ⇌ B：dA/dt = −kf·A + kr·B，dB/dt = kf·A − kr·B。kf、kr 单位 s⁻¹，A+B 总量守恒。' +
    '初始状态恰为平衡态（kf·A0 = kr·B0）时，两个自由速率参数的整体尺度不可辨识。' +
    '参数触及正下界不代表该方向的反应在物理上不存在。',
  species: ['A', 'B'],
  parameters: [
    {
      id: 'kf',
      label: '正向速率常数 kf',
      unit: 's⁻¹',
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
    const flux = p[0] * y[0] - p[1] * y[1];
    return [-flux, flux];
  },
  analytical: (t, y0, p) => {
    const kf = p[0];
    const kr = p[1];
    const a0 = y0[0];
    const b0 = y0[1];
    const lam = kf + kr;
    const total = a0 + b0;
    const e = Math.exp(-lam * t);
    const phi = relaxationPhi(lam, t);
    const krTerm = kr === 0 ? 0 : total * (kr * phi);
    const kfTerm = kf === 0 ? 0 : total * (kf * phi);
    return [a0 * e + krTerm, b0 * e + kfTerm];
  },
  jacobian: (t, y0, p) => {
    const kf = p[0];
    const kr = p[1];
    const a0 = y0[0];
    const b0 = y0[1];
    const total = a0 + b0;
    const lam = kf + kr;
    const e = Math.exp(-lam * t);
    const tE = t * e;
    const phiPrime = relaxationPhiPrime(lam, t);
    const krP = kr === 0 || total === 0 ? 0 : total * (kr * phiPrime);
    const kfP = kf === 0 || total === 0 ? 0 : total * (kf * phiPrime);
    const dAdkf = -a0 * tE + krP;
    const dAdkr = b0 * tE - kfP;
    return [
      [dAdkf, dAdkr],
      [-dAdkf, -dAdkr],
    ];
  },
};