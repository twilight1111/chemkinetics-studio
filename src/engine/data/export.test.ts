import { describe, expect, it } from 'vitest';
import { datasetToCsv, fitResidualsToCsv, fitResultToJson } from './export';
import { parseCsv } from './csv';
import { generateSyntheticDataset } from './synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import type { FitResult } from '../types/fitting';

function demoDataset() {
  const res = generateSyntheticDataset(
    firstOrderDecay,
    { t0: 0, values: { A: 1, B: 0 } },
    [0.1],
    { name: 'rt', tGrid: [0, 2, 4, 6], noiseSd: 0.01, seed: 42 },
  );
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const fitFixture: FitResult = {
  modelId: 'first-order-decay',
  params: { k: 0.1 },
  paramUnits: { k: 's⁻¹' },
  initialState: { t0: 0, values: { A: 1, B: 0 } },
  boundsUsed: { k: [1e-6, 1e3] },
  residuals: [
    { t: 0, species: 'A', observed: 1, predicted: 1, residual: 0 },
    { t: 2, species: 'A', observed: 0.82, predicted: 0.8187, residual: 0.0013 },
  ],
  fittedCurve: { t: [0, 2], y: [[1, 0], [0.8187, 0.1813]] },
  metrics: {
    sse: 1.69e-6,
    rmse: 0.0013,
    mae: 0.00065,
    r2: 0.999,
    aic: -20,
    aicc: null,
    bic: -19,
    n: 2,
    p: 1,
  },
  diagnostics: {
    overall: { n: 2, sse: 1.69e-6, rmse: 0.0013, mae: 0.00065, r2: 0.999, mean: 0.00065, std: 0.00092, autocorrelationLag1: null },
    bySpecies: {
      A: { n: 2, sse: 1.69e-6, rmse: 0.0013, mae: 0.00065, r2: 0.999, mean: 0.00065, std: 0.00092, autocorrelationLag1: null },
    },
  },
  uncertainty: {
    params: { k: { standardError: 0.001, ci95: [0.098, 0.102] } },
    conditionNumber: 1,
    rank: 1,
    nFree: 1,
    correlation: { k: { k: 1 } },
    identifiable: true,
    residualVariance: 1.69e-6,
    assumptions: 'fixture',
  },
  observations: { used: 2, excludedMissing: 0 },
  evaluations: 30,
  converged: true,
  quality: { status: 'ok', trustworthy: true, reasons: [] },
  weightMode: 'ols',
  weightsUsed: [1, 1],
  objectiveValue: 1.69e-6,
  optimization: { method: 'brent', iterations: 30, starts: 1, termination: 'converged' },
  warnings: [],
};

describe('export', () => {
  it('dataset CSV round-trips through parseCsv exactly', () => {
    const ds = demoDataset();
    const csv = datasetToCsv(ds);
    const back = parseCsv(csv, { name: 'rt', timeUnit: 's', concentrationUnit: 'mol/L' });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.value.species).toEqual(ds.species);
    expect(back.value.points).toEqual(ds.points);
    expect(back.value.synthetic).toBe(true);
  });

  it('fitResultToJson carries full provenance', () => {
    const ds = demoDataset();
    const json = JSON.parse(fitResultToJson(fitFixture, ds));
    expect(json.params.k).toBe(0.1);
    expect(json.paramUnits.k).toBe('s⁻¹');
    expect(json.initialState.values.A).toBe(1);
    expect(json.boundsUsed.k).toEqual([1e-6, 1e3]);
    expect(json.dataset.synthetic).toBe(true);
    // C.5: the original declared units are recorded alongside canonical params.
    expect(json.dataset.units).toEqual({ time: 's', concentration: 'mol/L' });
    expect(json.observations.used).toBe(2);
    expect(json.residuals.length).toBe(2);
    expect(json.converged).toBe(true);
    // 1.4: scientific quality travels with the result, distinct from convergence.
    expect(json.quality).toEqual({ status: 'ok', trustworthy: true, reasons: [] });
    expect(json.weightMode).toBe('ols');
    expect(json.weightsUsed).toEqual([1, 1]);
    expect(json.objectiveValue).toBe(1.69e-6);
    expect(json.uncertainty.params.k.standardError).toBe(0.001);
    expect(json.uncertainty.identifiable).toBe(true);
    expect(json.uncertainty.correlation).toEqual({ k: { k: 1 } });
    expect(json.optimization.termination).toBe('converged');
  });

  it('fitResidualsToCsv has a header and one row per residual', () => {
    const csv = fitResidualsToCsv(fitFixture);
    // C.4: residual export is labelled in canonical internal units.
    expect(csv).toContain('# time_unit=s');
    expect(csv).toContain('# concentration_unit=mol/L');
    // 1.4: the quality verdict is recorded alongside convergence.
    expect(csv).toContain('# quality_status=ok');
    expect(csv).toContain('# quality_trustworthy=true');
    const lines = csv
      .trim()
      .split('\n')
      .filter((l) => !l.startsWith('#'));
    expect(lines[0]).toBe('t,species,observed,predicted,residual');
    expect(lines.length).toBe(3);
    expect(lines[1]).toBe('0,A,1,1,0');
  });
});