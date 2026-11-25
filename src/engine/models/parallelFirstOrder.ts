import type { KineticModel } from '../types/model';
import { relaxationPhi, relaxationPhiPrime } from './relaxation';

/**
 * A → B and A → C, parallel first order (P5-1 M2). k1, k2 in s⁻¹.
 * `analytical` / `jacobian` take elapsed time since the initial state (t − t0).
 *
 * With lam = k1 + k2, E = e^(-lam*t), phi = relaxationPhi(lam, t):
 *   A(t) = A0*E,   B(t) = B0 + A0*k1*phi,   C(t) = C0 + A0*k2*phi.
 * k1*phi and k2*phi are dimensionless channel fractions in [0, 1] (phi <=
 * 1/lam), so grouping rate*phi first can never spuriously overflow, and
 * A0*(k1*phi) <= A0. The shared, signed-off S1 relaxation functions are
 * reused as-is; nothing here re-implements or clamps them.
 *
 * Jacobian (physical parameters, rows A,B,C; columns k1,k2 — NO logScale
 * chain rule at the model layer), phiPrime = relaxationPhiPrime(lam, t):
 *   dA/dk1 = dA/dk2 = -A0*t*E
 *   dB/dk1 = A0*(t*E - k2*phiPrime)      (cancellation-avoiding rewrite of
 *   dB/dk2 = A0*k1*phiPrime              phi + k1*phiPrime via the identity
 *   dC/dk1 = A0*k2*phiPrime              phi + lam*phiPrime = t*E; the direct
 *   dC/dk2 = A0*(t*E - k1*phiPrime)      phi + k1*phiPrime form is forbidden)
 *
 * Multiplication-order audit (S2 §5):
 *  - tE = t*E <= t never spuriously overflows; A0*tE <= A0*t.
 *  - phiPrime can honestly overflow to -Infinity when the true |phiPrime| ~
 *    max(t^2/2, 1/lam^2) exceeds the double range (lam <~ 1e-154 or
 *    t >~ 1.9e154). Exact zero branches (A0 = 0, k1 = 0, k2 = 0) prevent
 *    0 * (-Infinity) = NaN; they are analytically exact limits, not clamps.
 *  - When phiPrime itself overflowed, k*phiPrime products can be non-finite
 *    even if the true product is representable — a shared-function domain
 *    limit outside the supported stress domain (lam >= ~1e-150), reported
 *    rather than masked.
 *
 * Supported domain: non-negative finite concentrations and rates, finite
 * t >= 0. Ordinary scientific use: rates within [1e-6, 1e3] (zero rates are
 * also supported exactly), validated data times. When the true value itself
 * exceeds the double range, +/-Infinity is returned honestly; such results
 * are not scientifically validated.
 */
export const parallelFirstOrder: KineticModel = {
  id: 'parallel-first-order',
  name: 'A → B / A → C（平行一级反应）',
  description:
    '平行一级反应：A 经两条一级通道分别生成 B 与 C：dA/dt = −(k₁+k₂)·A，dB/dt = k₁·A，dC/dt = k₂·A。' +
    'k₁、k₂ 单位 s⁻¹，A+B+C 总量守恒。仅观测 A 且两参数自由时只能辨识 k₁+k₂；固定已知参数可能改变可辨识性结论。',
  species: ['A', 'B', 'C'],
  parameters: [
    {
      id: 'k1',
      label: '速率常数 k₁（A → B）',
      unit: 's⁻¹',
      initial: 0.1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
    {
      id: 'k2',
      label: '速率常数 k₂（A → C）',
      unit: 's⁻¹',
      initial: 0.05,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
  ],
  rhs: (_t, y, p) => {
    const k1 = p[0];
    const k2 = p[1];
    const a = y[0];
    return [-(k1 + k2) * a, k1 * a, k2 * a];
  },
  analytical: (t, y0, p) => {
    const k1 = p[0];
    const k2 = p[1];
    const a0 = y0[0];
    const b0 = y0[1];
    const c0 = y0[2];
    const lam = k1 + k2;
    const e = Math.exp(-lam * t);
    const phi = relaxationPhi(lam, t);
    return [a0 * e, b0 + a0 * (k1 * phi), c0 + a0 * (k2 * phi)];
  },
  jacobian: (t, y0, p) => {
    const a0 = y0[0];
    if (a0 === 0) {
      // Every sensitivity carries the exact factor A0.
      return [
        [0, 0],
        [0, 0],
        [0, 0],
      ];
    }
    const k1 = p[0];
    const k2 = p[1];
    const lam = k1 + k2;
    const e = Math.exp(-lam * t);
    const tE = t * e;
    const phiPrime = relaxationPhiPrime(lam, t);
    const k1P = k1 === 0 ? 0 : k1 * phiPrime;
    const k2P = k2 === 0 ? 0 : k2 * phiPrime;
    const dA = -a0 * tE;
    return [
      [dA, dA],
      [a0 * (tE - k2P), a0 * k1P],
      [a0 * k2P, a0 * (tE - k1P)],
    ];
  },
};