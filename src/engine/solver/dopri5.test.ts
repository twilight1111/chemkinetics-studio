import { describe, expect, it } from 'vitest';
import { solveOde } from './index';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { reversibleBimolecular } from '../models/reversibleBimolecular';
import type { KineticModel } from '../types/model';

function grid(tEnd: number, n = 201): number[] {
  return Array.from({ length: n }, (_, i) => (tEnd * i) / (n - 1));
}

function maxErrVsAnalytical(
  model: KineticModel,
  y0: number[],
  params: number[],
  tEnd: number,
): number {
  const analytical = model.analytical;
  if (!analytical) throw new Error(`model ${model.id} has no analytical solution`);
  const res = solveOde(
    { rhs: model.rhs, t0: 0, y0, params },
    { method: 'dopri5', tEval: grid(tEnd), rtol: 1e-8, atol: 1e-10 },
  );
  expect(res.ok).toBe(true);
  if (!res.ok) return Number.POSITIVE_INFINITY;
  let maxErr = 0;
  for (let i = 0; i < res.value.t.length; i++) {
    const exact = analytical(res.value.t[i], y0, params);
    for (let j = 0; j < y0.length; j++) {
      maxErr = Math.max(maxErr, Math.abs(res.value.y[i][j] - exact[j]));
    }
  }
  return maxErr;
}

describe('dopri5 vs analytical: A → B', () => {
  for (const k of [0.01, 0.1, 1, 10]) {
    it(`recovers analytical solution for k=${k} (max abs err <= 1e-6)`, () => {
      expect(maxErrVsAnalytical(firstOrderDecay, [1, 0], [k], 5 / k)).toBeLessThanOrEqual(1e-6);
    });
  }

  it('conserves mass |sum(y) - sum(y0)| <= 1e-9', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [0.8, 0.2], params: [0.7] },
      { method: 'dopri5', tEval: grid(20) },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const row of res.value.y) {
      expect(Math.abs(row[0] + row[1] - 1)).toBeLessThanOrEqual(1e-9);
    }
  });

  it('outputs y0 exactly when tEval starts at t0', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
      { method: 'dopri5', tEval: [0, 1, 2] },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.t[0]).toBe(0);
    expect(res.value.y[0]).toEqual([1, 0]);
  });
});

describe('dopri5 vs analytical: A → B → C stability matrix', () => {
  it('k1 = k2 exactly (degenerate branch)', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0, 0], [0.1, 0.1], 50),
    ).toBeLessThanOrEqual(1e-6);
  });

  it('k2 = k1 * (1 + 1e-10) (extremely close)', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0, 0], [0.1, 0.1 * (1 + 1e-10)], 50),
    ).toBeLessThanOrEqual(1e-6);
  });

  it('k2 = k1 + 1e-5 (close)', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0, 0], [0.1, 0.1 + 1e-5], 50),
    ).toBeLessThanOrEqual(1e-6);
  });

  it('k1=100, k2=0.01 (scale separation 1e4, relaxed tol 1e-5)', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0, 0], [100, 0.01], 500),
    ).toBeLessThanOrEqual(1e-5);
  });

  it('k1=0.01, k2=100 (scale separation 1e-4, relaxed tol 1e-5)', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0, 0], [0.01, 100], 500),
    ).toBeLessThanOrEqual(1e-5);
  });

  it('non-zero intermediate initial concentration B0=0.3, C0=0.1', () => {
    expect(
      maxErrVsAnalytical(consecutiveFirstOrder, [1, 0.3, 0.1], [0.1, 0.05], 50),
    ).toBeLessThanOrEqual(1e-6);
  });

  it('conserves mass with non-zero B0/C0', () => {
    const res = solveOde(
      { rhs: consecutiveFirstOrder.rhs, t0: 0, y0: [1, 0.3, 0.1], params: [0.3, 0.1] },
      { method: 'dopri5', tEval: grid(40) },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const row of res.value.y) {
      expect(Math.abs(row[0] + row[1] + row[2] - 1.4)).toBeLessThanOrEqual(1e-9);
    }
  });
});

describe('dopri5 sparse output with long horizon (C3-2 finding)', () => {
  // Regression for a false SOLVER_DIVERGED: after an ACCEPTED clipped step
  // whose remaining distance to tEval was ~1 ulp, the old code applied the
  // underflow test to the updated (still tiny) h and reported divergence even
  // though t had just landed exactly on the output time. Slow M6 kinetics
  // (kf=0.01, kr=0.001, A0=1, B0=0.8, C0=0) with this 0..40 s grid triggered
  // it deterministically. Reference: frozen C2 mpmath (dps=60) closed form.
  const times = [0, 0.5, 1, 2, 4, 6, 10, 16, 24, 32, 40];
  // 20-digit mpmath (dps=60) reference decimals: the extra digits beyond an
  // IEEE-754 double are intentional (preserved verbatim from the frozen C2
  // reference), so no-loss-of-precision is disabled for this block only.
  /* eslint-disable no-loss-of-precision */
  const ref = [
    [1, 0.8, 0],
    [0.99601891356109554815, 0.79601891356109559256, 0.0039810864389044518479],
    [0.99207531161565145516, 0.79207531161565149957, 0.0079246883843485448352],
    [0.98429854228263225558, 0.78429854228263229998, 0.015701457717367744424],
    [0.96917310711469472452, 0.76917310711469476893, 0.030826892885305275483],
    [0.95459374156329449627, 0.75459374156329454068, 0.045406258436705503729],
    [0.92696342690177220329, 0.7269634269017722477, 0.073036573098227796708],
    [0.88897317229298004419, 0.6889731722929800886, 0.11102682770701995581],
    [0.84389827959004456479, 0.6438982795900446092, 0.15610172040995543521],
    [0.80420593505915512541, 0.60420593505915516982, 0.19579406494084487459],
    [0.76902989726927972902, 0.56902989726927977343, 0.23097010273072027098],
  ];
  /* eslint-enable no-loss-of-precision */

  it('returns every output time instead of a false step-size underflow', () => {
    const res = solveOde(
      { rhs: reversibleBimolecular.rhs, t0: 0, y0: [1, 0.8, 0], params: [0.01, 0.001] },
      { method: 'dopri5', tEval: times, rtol: 1e-10, atol: 1e-12, maxSteps: 100000 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.t).toEqual(times);
    let maxAbs = 0;
    for (let i = 0; i < times.length; i++) {
      for (let j = 0; j < 3; j++) {
        maxAbs = Math.max(maxAbs, Math.abs(res.value.y[i][j] - ref[i][j]));
      }
    }
    // Pre-registered: reference rounded to 20 digits; rtol 1e-10 => O(1e-12).
    expect(maxAbs).toBeLessThanOrEqual(1e-9);
  });
});

describe('dopri5 error handling', () => {
  it('returns SOLVER_MAX_STEPS when step budget exhausted', () => {
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
      { method: 'dopri5', tEnd: 10, maxSteps: 3 },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('SOLVER_MAX_STEPS');
  });

  it('returns SOLVER_DIVERGED for finite-time blow-up (y\' = y^2)', () => {
    const res = solveOde(
      { rhs: (_t, y) => [y[0] * y[0]], t0: 0, y0: [1], params: [] },
      { method: 'dopri5', tEnd: 2 },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('SOLVER_DIVERGED');
  });

  it('rejects invalid options', () => {
    const problem = { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] };
    const cases = [
      { tEnd: -1 },
      { tEval: [] },
      { tEval: [2, 1] },
      { tEval: [-1, 2] },
      { rtol: 0, tEnd: 1 },
      {},
    ];
    for (const options of cases) {
      const res = solveOde(problem, options);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.error.code).toBe('SOLVER_INVALID_OPTIONS');
    }
  });
});