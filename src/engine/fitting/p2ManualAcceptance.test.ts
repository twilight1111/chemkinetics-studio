/**
 * P2 manual-acceptance regression: the five user-provided CSVs in
 * ../data/__fixtures__/p2/ (copied byte-for-byte from P2_M01_M04_test_data/,
 * never modified). Each case is imported through the real parseCsv path and fit
 * through fitModel with the software DEFAULT bounds and the user-confirmed IC —
 * exactly the UI path. Tolerances are the acceptance criteria from the task spec
 * (M01/M03 ≤ 0.1%, M02 ≤ 2%), chosen before inspecting fitted values, not tuned
 * to output. M04-B is the structural-unidentifiability negative test and is
 * asserted at the FIT stage (not merely data confirmation).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '../data/csv';
import { fitModel } from './index';
import { getModel } from '../models/registry';
import { checkObservationsForModel, validateInitialState } from '../data/validate';
import { fitResidualsToCsv, fitResultToJson } from '../data/export';
import * as solver from '../solver';
import type { ExperimentDataset, InitialState } from '../types/data';

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../data/__fixtures__/p2/${name}`, import.meta.url)),
    'utf8',
  );
}

const sMolar = { name: 'p2-acceptance', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };

function importOk(name: string): ExperimentDataset {
  const res = parseCsv(fixture(name), sMolar);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function relErr(est: number, truth: number): number {
  return Math.abs(est - truth) / Math.abs(truth);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P2 M01 — clean two-parameter recovery (A -> B -> C, noiseless)', () => {
  const truth = { k1: 0.08, k2: 0.025 };
  const ic: InitialState = { t0: 0, values: { A: 1.2, B: 0, C: 0 } };

  it('imports A,B,C and recovers BOTH rate constants to <= 0.1% with near-numerical residuals', () => {
    const ds = importOk('P2_M01_clean_two_parameter.csv');
    expect(ds.species).toEqual(['A', 'B', 'C']);
    expect(ds.points.length).toBe(61);

    const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(fit.converged).toBe(true);
    expect(fit.optimization.termination).toBe('converged');
    expect(fit.optimization.method).toBe('lm');
    // Both parameters, not just one.
    expect(relErr(fit.params.k1, truth.k1)).toBeLessThanOrEqual(1e-3);
    expect(relErr(fit.params.k2, truth.k2)).toBeLessThanOrEqual(1e-3);
    // Noiseless data => residuals at numerical error, not model error.
    expect(fit.metrics.sse).toBeLessThan(1e-12);
    expect(fit.metrics.r2).not.toBeNull();
    expect(fit.quality.status).toBe('ok');
    expect(fit.quality.trustworthy).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.uncertainty.rank).toBe(2);
    expect(fit.uncertainty.nFree).toBe(2);
    expect(fit.observations).toEqual({ used: 183, excludedMissing: 0 });
    expect(fit.metrics.n).toBe(183);
    expect(fit.metrics.p).toBe(2);
    expect(fit.initialState.values).toEqual({ A: 1.2, B: 0, C: 0 });
  });
});

describe('P2 M02 — 0.5% multiplicative noise (A -> B -> C)', () => {
  const truth = { k1: 0.08, k2: 0.025 };
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

  it('recovers both constants to <= 2%, reports real residuals and covering CIs (no forced noiseless, no fake CI)', () => {
    const ds = importOk('P2_M02_noisy_0p5pct.csv');
    const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(fit.converged).toBe(true);
    expect(relErr(fit.params.k1, truth.k1)).toBeLessThanOrEqual(0.02);
    expect(relErr(fit.params.k2, truth.k2)).toBeLessThanOrEqual(0.02);
    // Noise must remain visible in the residuals — not driven to zero.
    expect(fit.metrics.sse).toBeGreaterThan(1e-6);
    expect(fit.metrics.rmse).toBeGreaterThan(0);
    expect(fit.metrics.r2 as number).toBeGreaterThan(0.99);
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.uncertainty.residualVariance).not.toBeNull();
    // Real, small-sample CIs that cover the truth (deterministic CSV + seed).
    for (const id of ['k1', 'k2'] as const) {
      const pu = fit.uncertainty.params[id];
      expect(pu.standardError).not.toBeNull();
      expect(pu.ci95).not.toBeNull();
      if (pu.standardError === null || !pu.ci95) continue;
      expect(pu.standardError).toBeGreaterThan(0);
      expect(pu.ci95[0]).toBeLessThanOrEqual(truth[id]);
      expect(pu.ci95[1]).toBeGreaterThanOrEqual(truth[id]);
    }
    expect(fit.quality.trustworthy).toBe(true);
  });
});

describe('P2 M03 — non-zero initial B and C enter the model', () => {
  const truth = { k1: 0.06, k2: 0.018 };
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0.2, C: 0.1 } };

  it('uses the confirmed non-zero B0/C0 (never auto-zeroed) and recovers both constants to <= 0.1%', () => {
    const ds = importOk('P2_M03_nonzero_initial_B_C.csv');
    expect(ds.points.length).toBe(56);
    const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(fit.converged).toBe(true);
    expect(relErr(fit.params.k1, truth.k1)).toBeLessThanOrEqual(1e-3);
    expect(relErr(fit.params.k2, truth.k2)).toBeLessThanOrEqual(1e-3);
    expect(fit.metrics.sse).toBeLessThan(1e-12);
    // The confirmed non-zero IC is carried into the result and the prediction.
    expect(fit.initialState.values).toEqual({ A: 1, B: 0.2, C: 0.1 });
    expect(fit.fittedCurve.y[0][0]).toBeCloseTo(1, 10);
    expect(fit.fittedCurve.y[0][1]).toBeCloseTo(0.2, 10);
    expect(fit.fittedCurve.y[0][2]).toBeCloseTo(0.1, 10);
    expect(fit.observations).toEqual({ used: 168, excludedMissing: 0 });
    expect(fit.quality.trustworthy).toBe(true);
    expect(fit.uncertainty.identifiable).toBe(true);
  });
});

describe('P2 M04-A — near-degenerate k1 ~= k2 (noiseless, rich window)', () => {
  const truth = { k1: 0.05, k2: 0.0505 };
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

  it('recovers two close-but-distinct constants, stays identifiable, and exposes rank/condition/correlation', () => {
    const ds = importOk('P2_M04A_near_degenerate.csv');
    expect(ds.points.length).toBe(81);
    const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(fit.converged).toBe(true);
    expect(relErr(fit.params.k1, truth.k1)).toBeLessThanOrEqual(1e-3);
    expect(relErr(fit.params.k2, truth.k2)).toBeLessThanOrEqual(1e-3);
    // The two rates remain distinct — not collapsed onto a single degenerate value.
    expect(Math.abs(fit.params.k1 - fit.params.k2)).toBeGreaterThan(1e-4);
    // Closeness alone must NOT trigger an unidentifiable verdict on rich data.
    expect(fit.uncertainty.identifiable).toBe(true);
    expect(fit.uncertainty.rank).toBe(2);
    expect(Number.isFinite(fit.uncertainty.conditionNumber)).toBe(true);
    expect(fit.metrics.sse).toBeLessThan(1e-12);
    // Preliminary correlation is reported, symmetric and bounded.
    const rho = fit.uncertainty.correlation.k1.k2;
    expect(rho).not.toBeNull();
    if (rho !== null) {
      expect(Number.isFinite(rho)).toBe(true);
      expect(Math.abs(rho)).toBeLessThanOrEqual(1);
      expect(fit.uncertainty.correlation.k2.k1).toBe(rho);
    }
    expect(fit.quality.trustworthy).toBe(true);
  });
});

describe('P2 M04-B — A-only data: k2 structurally unidentifiable at the FIT stage', () => {
  const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

  it('accepts A-only import and confirms A0/B0/C0 (missing B/C columns do NOT block confirmation)', () => {
    const ds = importOk('P2_M04B_A_only_unidentifiable.csv');
    expect(ds.species).toEqual(['A']);
    expect(ds.points.length).toBe(41);
    const modelRes = getModel('consecutive-first-order');
    expect(modelRes.ok).toBe(true);
    if (!modelRes.ok) return;
    // The IC is valid even though B and C have no observation column.
    const icRes = validateInitialState(modelRes.value, ic);
    expect(icRes.ok).toBe(true);
    const obsRes = checkObservationsForModel(ds, modelRes.value, ic);
    expect(obsRes.ok).toBe(true);
  });

  it('FIT stage rejects with FIT_NOT_IDENTIFIABLE for k2 before the optimizer runs (no arbitrary k2, no full success)', () => {
    const solveSpy = vi.spyOn(solver, 'solveOde');
    const ds = importOk('P2_M04B_A_only_unidentifiable.csv');
    const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(res.error.message).toContain('k2');
    expect(res.error.details?.parameter).toBe('k2');
    // Structural rejection happens before any ODE solve / LM evaluation.
    expect(solveSpy).not.toHaveBeenCalled();
  });

  it('positive control: the same model with A,B,C observed DOES fit, so the rejection is data-driven not a blanket block', () => {
    const ds = importOk('P2_M01_clean_two_parameter.csv');
    const res = fitModel(ds, {
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 1.2, B: 0, C: 0 } },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.params.k2).toBeGreaterThan(0);
    expect(res.value.uncertainty.identifiable).toBe(true);
  });
});

describe('P2 export provenance — diagnostics, correlation and quality travel with the result', () => {
  it('M01 JSON and residual CSV carry IC, bounds, correlation, rank/condition and quality', () => {
    const ds = importOk('P2_M01_clean_two_parameter.csv');
    const res = fitModel(ds, {
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 1.2, B: 0, C: 0 } },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;

    const json = JSON.parse(fitResultToJson(fit, ds));
    expect(json.initialState.values).toEqual({ A: 1.2, B: 0, C: 0 });
    expect(json.boundsUsed.k1).toEqual([1e-6, 1e3]);
    expect(json.uncertainty.correlation.k1.k2).toBe(fit.uncertainty.correlation.k1.k2);
    expect(json.uncertainty.rank).toBe(2);
    expect(json.quality.status).toBe('ok');
    expect(json.diagnostics.bySpecies.C).toBeDefined();

    const csv = fitResidualsToCsv(fit);
    expect(csv).toContain('# corr_k1_k2=');
    expect(csv).toContain('# quality_status=ok');
    expect(csv).toContain('# initial_B=0');
    expect(csv).toContain('# param_k1=');
    // One row per observation (183), header present.
    const dataRows = csv.split('\n').filter((l) => l !== '' && !l.startsWith('#'));
    expect(dataRows.length).toBe(184); // header + 183 residuals
  });
});