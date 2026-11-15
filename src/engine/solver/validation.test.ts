import { describe, expect, it } from 'vitest';
import { solveOde } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';
import type { OdeProblem } from '../types/solver';

const problem: OdeProblem = {
  rhs: firstOrderDecay.rhs,
  t0: 0,
  y0: [1, 0],
  params: [0.1],
};

describe('solveOde option validation (二.3)', () => {
  it('rejects non-finite rtol (Infinity previously slipped through rtol > 0)', () => {
    for (const rtol of [Number.POSITIVE_INFINITY, Number.NaN, -1, 0]) {
      const res = solveOde(problem, { tEnd: 10, rtol });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
    }
  });

  it('rejects non-finite atol (Infinity previously slipped through atol >= 0)', () => {
    for (const atol of [Number.POSITIVE_INFINITY, Number.NaN, -1]) {
      const res = solveOde(problem, { tEnd: 10, atol });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
    }
  });

  it('rejects non-integer or infinite maxSteps', () => {
    for (const maxSteps of [1.5, Number.POSITIVE_INFINITY, 0, -10]) {
      const res = solveOde(problem, { tEnd: 10, maxSteps });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
    }
  });

  it('rejects negative initial concentrations', () => {
    const res = solveOde({ ...problem, y0: [1, -0.1] }, { tEnd: 10 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
  });

  it('handles all-zero concentrations without NaN or divergence (dopri5 and rk4)', () => {
    for (const method of ['dopri5', 'rk4'] as const) {
      const res = solveOde({ ...problem, y0: [0, 0] }, { method, tEnd: 10 });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      for (const y of res.value.y) {
        expect(y.every((v) => Number.isFinite(v))).toBe(true);
        expect(y[0]).toBe(0);
        expect(y[1]).toBe(0);
      }
    }
  });

  it('keeps a zero reactant exactly zero while product stays constant', () => {
    const res = solveOde({ ...problem, y0: [0, 1] }, { tEnd: 60 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const y of res.value.y) {
      expect(y[0]).toBe(0);
      expect(y[1]).toBeCloseTo(1, 12);
    }
  });

  it('an extreme tiny fixedStep hits the step cap instead of hanging', () => {
    const res = solveOde(problem, { method: 'rk4', tEnd: 60, fixedStep: 1e-9, maxSteps: 50 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('SOLVER_MAX_STEPS');
  });

  it('an extreme large fixedStep still lands on output times exactly', () => {
    const res = solveOde(problem, { method: 'rk4', tEval: [0, 10], fixedStep: 1e6 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.t).toEqual([0, 10]);
    expect(res.value.y[1].every((v) => Number.isFinite(v))).toBe(true);
    expect(res.value.y[1][0]).toBeGreaterThanOrEqual(0);
    expect(res.value.y[1][0]).toBeLessThanOrEqual(1);
  });

  it('rejects non-finite fixedStep', () => {
    for (const fixedStep of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = solveOde(problem, { method: 'rk4', tEnd: 10, fixedStep });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
    }
  });
});