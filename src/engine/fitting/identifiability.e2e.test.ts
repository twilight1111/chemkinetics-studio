import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '../data/csv';
import { fitModel } from './index';
import * as brent from './brent';
import * as solver from '../solver';
import type { InitialState } from '../types/data';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../data/__fixtures__/${name}`, import.meta.url)), 'utf8');
}

const sMolar = { name: 'e2e', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };

function importOk(name: string) {
  const res = parseCsv(fixture(name), sMolar);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P1-R2 Task A: unidentifiable data never reaches the optimizer (real CSV -> fitModel chain)', () => {
  it('07 A0=0: imports, then FIT_NOT_IDENTIFIABLE with zero optimizer and zero solver calls', () => {
    const brentSpy = vi.spyOn(brent, 'minimizeBrent');
    const solveSpy = vi.spyOn(solver, 'solveOde');
    const ds = importOk('07_unidentifiable_A0_0.csv');
    expect(ds.points.length).toBe(3);
    const ic: InitialState = { t0: 0, values: { A: 0, B: 1 } };
    const res = fitModel(ds, { modelId: 'first-order-decay', initialState: ic });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(brentSpy).not.toHaveBeenCalled();
    expect(solveSpy).not.toHaveBeenCalled();
  });

  it('10 t0-only: missing cells stay missing, FIT_NOT_IDENTIFIABLE, optimizer never runs', () => {
    const brentSpy = vi.spyOn(brent, 'minimizeBrent');
    const solveSpy = vi.spyOn(solver, 'solveOde');
    const ds = importOk('10_t0_only_nonmissing.csv');
    // Empty cells are missing, NOT zero-filled.
    expect(ds.points[1].concentrations.A).toBeUndefined();
    expect(ds.points[1].concentrations.B).toBeUndefined();
    expect(ds.points[2].concentrations.A).toBeUndefined();
    // Valid observations are counted from non-missing cells, not CSV rows.
    const validCells = ds.points.reduce(
      (n, p) => n + Object.values(p.concentrations).filter((v) => v !== undefined).length,
      0,
    );
    expect(validCells).toBe(2); // only A,B at t=0
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const res = fitModel(ds, { modelId: 'first-order-decay', initialState: ic });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(brentSpy).not.toHaveBeenCalled();
    expect(solveSpy).not.toHaveBeenCalled();
  });

  it('positive control: identifiable data DOES reach the optimizer, so the spies above are not vacuous', () => {
    const brentSpy = vi.spyOn(brent, 'minimizeBrent');
    const solveSpy = vi.spyOn(solver, 'solveOde');
    const csv = 'time,A,B\n0,1,0\n10,0.6,0.4\n20,0.35,0.65\n30,0.2,0.8\n';
    const res = parseCsv(csv, sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const fit = fitModel(res.value, { modelId: 'first-order-decay', initialState: ic });
    expect(fit.ok).toBe(true);
    // If these spies did not intercept the genuine calls, the not.toHaveBeenCalled()
    // assertions for 07/10 would prove nothing. This confirms they do intercept.
    expect(brentSpy).toHaveBeenCalled();
    expect(solveSpy).toHaveBeenCalled();
  });

  it('partial missing at non-initial times still fits when enough valid observations remain', () => {
    // A,B present at t=0,10,20,30 but B missing at t=10 only: still identifiable.
    const csv = 'time,A,B\n0,1,0\n10,0.6,\n20,0.35,0.65\n30,0.2,0.8\n';
    const res = parseCsv(csv, sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points[1].concentrations.B).toBeUndefined();
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const fit = fitModel(res.value, { modelId: 'first-order-decay', initialState: ic });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    // 7 non-missing cells (8 minus the one missing B), not 4 rows x 2.
    expect(fit.value.observations.used).toBe(7);
    expect(fit.value.observations.excludedMissing).toBe(1);
    expect(fit.value.params.k).toBeGreaterThan(0);
  });

  it('explicit zero concentration is a valid observation; missing is excluded (strict distinction)', () => {
    const csv = 'time,A,B\n0,1,0\n10,0.5,0\n20,0,0.9\n';
    const res = parseCsv(csv, sMolar);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const fit = fitModel(res.value, { modelId: 'first-order-decay', initialState: ic });
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    // All 6 cells are present (zeros included); none excluded.
    expect(fit.value.observations.used).toBe(6);
    expect(fit.value.observations.excludedMissing).toBe(0);
    const zeroResidual = fit.value.residuals.find((r) => r.t === 10 && r.species === 'B');
    expect(zeroResidual?.observed).toBe(0);
  });
});