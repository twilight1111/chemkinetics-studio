import type { KineticModel } from '../types/model';

/**
 * A → B → C, consecutive first order. k1, k2 in s⁻¹.
 * `analytical` takes elapsed time since the initial state (t − t0).
 *
 * Numerically stable for k1 ≈ k2: with Δ = k2 − k1, the branch is chosen so
 * every expm1/exp argument is ≤ 0 (no overflow, no catastrophic cancellation),
 * and expm1(x)/x → 1 gives a continuous limit at Δ = 0. No arbitrary threshold.
 */
export const consecutiveFirstOrder: KineticModel = {
  id: 'consecutive-first-order',
  name: 'A → B → C（连串一级反应）',
  description:
    '连串一级反应：dA/dt = −k₁·A，dB/dt = k₁·A − k₂·B，dC/dt = k₂·B。k₁、k₂ 单位 s⁻¹。',
  species: ['A', 'B', 'C'],
  parameters: [
    {
      id: 'k1',
      label: '速率常数 k₁',
      unit: 's⁻¹',
      initial: 0.1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
    {
      id: 'k2',
      label: '速率常数 k₂',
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
    const b = y[1];
    return [-k1 * a, k1 * a - k2 * b, k2 * b];
  },
  analytical: (t, y0, p) => {
    const k1 = p[0];
    const k2 = p[1];
    const a0 = y0[0];
    const b0 = y0[1];
    const c0 = y0[2];

    const a = a0 * Math.exp(-k1 * t);
    const delta = k2 - k1;
    let b: number;
    if (delta === 0) {
      b = (b0 + a0 * k1 * t) * Math.exp(-k1 * t);
    } else if (delta > 0) {
      b =
        b0 * Math.exp(-k2 * t) -
        a0 * k1 * Math.exp(-k1 * t) * (Math.expm1(-delta * t) / delta);
    } else {
      b = Math.exp(-k2 * t) * (b0 + a0 * k1 * (Math.expm1(delta * t) / delta));
    }
    const c = a0 + b0 + c0 - a - b;
    return [a, b, c];
  },
};