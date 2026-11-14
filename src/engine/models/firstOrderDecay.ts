import type { KineticModel } from '../types/model';

/**
 * A → B, first order. k in s⁻¹.
 * `analytical` takes elapsed time since the initial state (t − t0).
 */
export const firstOrderDecay: KineticModel = {
  id: 'first-order-decay',
  name: 'A → B（一级反应）',
  description: '单步一级衰变：dA/dt = −k·A，dB/dt = k·A。速率常数 k 单位 s⁻¹。',
  species: ['A', 'B'],
  parameters: [
    {
      id: 'k',
      label: '速率常数 k',
      unit: 's⁻¹',
      initial: 0.1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
  ],
  rhs: (_t, y, p) => {
    const k = p[0];
    const a = y[0];
    return [-k * a, k * a];
  },
  analytical: (t, y0, p) => {
    const k = p[0];
    const a0 = y0[0];
    const b0 = y0[1];
    const a = a0 * Math.exp(-k * t);
    const b = b0 + a0 * -Math.expm1(-k * t);
    return [a, b];
  },
  // dA/dk = -t*A(t), dB/dk = t*A(t); mass conservation gives dA/dk + dB/dk = 0.
  jacobian: (t, y0, p) => {
    const a = y0[0] * Math.exp(-p[0] * t);
    const dA = -t * a;
    return [[dA], [-dA]];
  },
};