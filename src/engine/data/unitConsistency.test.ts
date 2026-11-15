import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { datasetToCsv } from './export';
import { fitModel } from '../fitting';
import type { ExperimentDataset, InitialState } from '../types/data';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
}

const IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };

function importWith(name: string, timeUnit: 's' | 'min', concentrationUnit: 'mol/L' | 'mmol/L') {
  const res = parseCsv(fixture(name), { name, timeUnit, concentrationUnit });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(ds: ExperimentDataset) {
  const res = fitModel(ds, { modelId: 'first-order-decay', initialState: IC });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe('P1-R2 Task B: 06 min/mmol/L converts once to canonical s / mol/L and recovers k=0.01 s^-1', () => {
  it('converts time x60 and concentration x0.001 exactly once', () => {
    const ds = importWith('06_units_min_mmol.csv', 'min', 'mmol/L');
    expect(ds.points.map((p) => p.t)).toEqual([0, 60, 120, 180, 240, 300]);
    expect(ds.points[0].concentrations.A).toBeCloseTo(1, 12); // 1000 mmol/L -> 1 mol/L
    expect(ds.points[1].concentrations.A).toBeCloseTo(0.5488116361, 9);
    expect(ds.points[0].concentrations.B).toBeCloseTo(0, 12);
    // Declared units are preserved as metadata; data is canonical.
    expect(ds.units).toEqual({ time: 'min', concentration: 'mmol/L' });
  });

  it('fits k close to 0.01 s^-1 with negligible RMSE (noiseless analytical data)', () => {
    const ds = importWith('06_units_min_mmol.csv', 'min', 'mmol/L');
    const r = fit(ds);
    expect(Math.abs(r.params.k - 0.01) / 0.01).toBeLessThan(1e-4);
    expect(r.metrics.rmse).toBeLessThan(1e-6);
    expect(r.metrics.r2).toBeGreaterThan(0.999999);
    expect(r.converged).toBe(true);
  });
});

describe('P1-R2 Task B: min/mmol/L and equivalent s/mol/L give identical physical results', () => {
  const a = importWith('06_units_min_mmol.csv', 'min', 'mmol/L');
  const b = importWith('06_units_min_mmol_equivalent_s_molar.csv', 's', 'mol/L');

  it('internal time points and concentrations match', () => {
    expect(a.points.map((p) => p.t)).toEqual(b.points.map((p) => p.t));
    for (let i = 0; i < a.points.length; i++) {
      for (const sp of a.species) {
        expect(a.points[i].concentrations[sp]).toBeCloseTo(b.points[i].concentrations[sp] as number, 9);
      }
    }
  });

  it('fitted k, predictions, residuals and metrics agree (floating-point tolerance)', () => {
    const ra = fit(a);
    const rb = fit(b);
    expect(ra.params.k).toBeCloseTo(rb.params.k, 9);
    expect(ra.metrics.sse).toBeCloseTo(rb.metrics.sse, 12);
    expect(ra.metrics.rmse).toBeCloseTo(rb.metrics.rmse, 12);
    expect(ra.metrics.r2).toBeCloseTo(rb.metrics.r2 as number, 12);
    // AIC/BIC = n·ln(SSE/n)+… ; for noiseless data SSE sits at the ~1e-18 solver
    // noise floor, so a ~1e-7 relative SSE difference (float unit conversion)
    // amplifies through ln to ~2e-6. Tolerance reflects that, not a unit defect:
    // k/SSE/RMSE/R²/residuals above all agree to >=9 decimals.
    expect(ra.metrics.aic).toBeCloseTo(rb.metrics.aic, 4);
    expect(ra.metrics.bic).toBeCloseTo(rb.metrics.bic, 4);
    expect(ra.residuals.length).toBe(rb.residuals.length);
    for (let i = 0; i < ra.residuals.length; i++) {
      expect(ra.residuals[i].predicted).toBeCloseTo(rb.residuals[i].predicted, 9);
      expect(ra.residuals[i].residual).toBeCloseTo(rb.residuals[i].residual, 9);
    }
    for (let i = 0; i < ra.fittedCurve.t.length; i++) {
      expect(ra.fittedCurve.t[i]).toBeCloseTo(rb.fittedCurve.t[i], 9);
      expect(ra.fittedCurve.y[i][0]).toBeCloseTo(rb.fittedCurve.y[i][0], 9);
    }
  });
});

describe('P1-R2 Task B: unit conflicts and no double conversion', () => {
  it('rejects min/mmol/L file imported as s/mol/L (DATA_UNIT_CONFLICT)', () => {
    const res = parseCsv(fixture('06_units_min_mmol.csv'), {
      name: 'conflict',
      timeUnit: 's',
      concentrationUnit: 'mol/L',
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
  });

  it('rejects s/mol/L file imported as min/mmol/L (DATA_UNIT_CONFLICT)', () => {
    const res = parseCsv(fixture('06_units_min_mmol_equivalent_s_molar.csv'), {
      name: 'conflict',
      timeUnit: 'min',
      concentrationUnit: 'mmol/L',
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
  });

  it('exported canonical CSV re-imports without double conversion (physical data unchanged)', () => {
    const ds = importWith('06_units_min_mmol.csv', 'min', 'mmol/L');
    const exported = datasetToCsv(ds); // labelled s / mol/L
    const res = parseCsv(exported, { name: 'roundtrip', timeUnit: 's', concentrationUnit: 'mol/L' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points.map((p) => p.t)).toEqual(ds.points.map((p) => p.t));
    for (let i = 0; i < ds.points.length; i++) {
      for (const sp of ds.species) {
        expect(res.value.points[i].concentrations[sp]).toBeCloseTo(ds.points[i].concentrations[sp] as number, 12);
      }
    }
    // Re-imported data fits the same k (no scaling drift).
    expect(fit(res.value).params.k).toBeCloseTo(fit(ds).params.k, 9);
  });
});