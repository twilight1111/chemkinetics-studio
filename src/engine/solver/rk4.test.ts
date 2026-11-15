import { describe, expect, it } from 'vitest';
import { solveOde } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';

function maxErrFixedStep(h: number): number {
  const tEval = Array.from({ length: 11 }, (_, i) => i);
  const res = solveOde(
    { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
    { method: 'rk4', tEval, fixedStep: h },
  );
  expect(res.ok).toBe(true);
  if (!res.ok) return Number.POSITIVE_INFINITY;
  const analytical = firstOrderDecay.analytical;
  if (!analytical) throw new Error('missing analytical');
  let maxErr = 0;
  for (let i = 0; i < res.value.t.length; i++) {
    const exact = analytical(res.value.t[i], [1, 0], [0.1]);
    maxErr = Math.max(maxErr, Math.abs(res.value.y[i][0] - exact[0]));
  }
  return maxErr;
}

describe('rk4', () => {
  it('shows 4th-order convergence (halving step reduces error ~16x)', () => {
    const errH = maxErrFixedStep(1);
    const errHalf = maxErrFixedStep(0.5);
    expect(errH).toBeGreaterThan(1e-9);
    const ratio = errH / errHalf;
    expect(ratio).toBeGreaterThan(12.8);
    expect(ratio).toBeLessThan(19.2);
  });

  it('is accurate with small steps (max abs err <= 1e-8)', () => {
    expect(maxErrFixedStep(0.1)).toBeLessThanOrEqual(1e-8);
  });

  it('conserves mass', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [0.8, 0.2], params: [0.7] },
      { method: 'rk4', tEnd: 20, fixedStep: 0.05 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const row of res.value.y) {
      expect(Math.abs(row[0] + row[1] - 1)).toBeLessThanOrEqual(1e-9);
    }
  });

  it('returns SOLVER_MAX_STEPS when budget exhausted', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
      { method: 'rk4', tEnd: 10, fixedStep: 0.01, maxSteps: 5 },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('SOLVER_MAX_STEPS');
  });

  it('rejects non-positive fixedStep', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
      { method: 'rk4', tEnd: 10, fixedStep: 0 },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
  });
});