/**
 * P6-3 Stage 3: BCa/Jackknife export consistency.
 *   - JSON gains an explicit `bca` block only when BCa ran; a percentile-only
 *     run omits bca/jackknife/bcaMethod entirely (never `bca: null`).
 *   - The legacy 15-column parameter CSV stays byte-identical in header/rows.
 *   - BCa summary and jackknife exports match UI/engine values exactly;
 *     rejected BCa rows keep empty endpoints and traceable reasons.
 */
import { describe, expect, it } from 'vitest';
import Papa from 'papaparse';
import {
  PARAMETRIC_BCA_ASSUMPTIONS,
  bootstrapBcaToCsv,
  bootstrapJackknifeToCsv,
  bootstrapParamsToCsv,
  bootstrapResultToJson,
  consecutiveFirstOrder,
  err,
  fitModel,
  generateSyntheticDataset,
  runBootstrap,
  type BootstrapConfig,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'bca-export',
    tGrid: Array.from({ length: 7 }, (_, i) => i * 10),
    noiseSd: 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

const config: BootstrapConfig = {
  method: 'parametric',
  nResamples: 40,
  seed: 2026,
  confidence: 0.9,
  includeBca: true,
};

function run(
  dataset: ExperimentDataset,
  fit: FitResult,
  cfg: BootstrapConfig = config,
  forceJackknifeFailure = false,
): BootstrapResult {
  const res = runBootstrap({ dataset, fit, config: cfg }, (ds, c) => {
    const idx = ds.meta?.jackknifeIndex;
    if (forceJackknifeFailure && typeof idx === 'number' && idx === 3) {
      return err('SOLVER_DIVERGED', 'forced jackknife failure');
    }
    return fitModel(ds, c);
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function parseCsv(csv: string): Record<string, string>[] {
  const parsed = Papa.parse<Record<string, string>>(csv, {
    header: true,
    comments: '#',
    skipEmptyLines: true,
  });
  expect(parsed.errors).toEqual([]);
  return parsed.data;
}

function headerOf(csv: string): string[] {
  const line = csv.split('\n').find((l) => l.length > 0 && !l.startsWith('#'));
  return line === undefined ? [] : line.split(',');
}

describe('bootstrap JSON: explicit BCa block', () => {
  it('mirrors the engine BCa/jackknife values and states', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit);
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    expect(parsed.result).toEqual(JSON.parse(JSON.stringify(result)));
    expect(parsed.bca).not.toBeNull();
    expect(parsed.bca.method).toBe('parametric-bca');
    expect(parsed.bca.assumptions).toBe(PARAMETRIC_BCA_ASSUMPTIONS);
    expect(parsed.bca.deletionUnit).toBe('observation');
    expect(parsed.bca.jackknife).toEqual({
      nObservations: result.jackknife?.nObservations,
      nSuccessful: result.jackknife?.nSuccessful,
      nFailed: result.jackknife?.nFailed,
      boundHitObservations: result.jackknife?.boundHitObservations,
      failureCounts: result.jackknife?.failureCounts,
      valid: result.jackknife?.valid,
    });
    expect(parsed.bca.parameters).toHaveLength(result.parameters.length);
    parsed.bca.parameters.forEach((row: Record<string, unknown>, i: number) => {
      const p = result.parameters[i];
      if (!p) throw new Error('missing parameter');
      expect(row.parameter).toBe(p.id);
      expect(row.unit).toBe(p.unit);
      expect(row.originalEstimate).toBe(p.estimate);
      expect(row.percentileCi).toEqual(p.ci);
      expect(row.bca).toEqual({
        status: p.bca?.status,
        ci: p.bca?.ci,
        z0: p.bca?.z0,
        acceleration: p.bca?.acceleration,
        adjustedAlpha: p.bca?.adjustedAlpha,
        rejectionReasons: p.bca?.rejectionReasons,
        nBootstrap: p.bca?.nBootstrap,
        nJackknife: p.bca?.nJackknife,
      });
    });
  });

  it('includeBca=true keeps complete BCa, Jackknife and bcaMethod information', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit);
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    expect(parsed.bca).not.toBeNull();
    expect(parsed.bca.jackknife).not.toBeNull();
    expect(parsed.result.bcaMethod).toBe('parametric-bca');
    expect(parsed.result.jackknife.records).toHaveLength(
      parsed.result.jackknife.nObservations,
    );
    expect(parsed.bca.jackknife.nObservations).toBe(parsed.result.jackknife.nObservations);
    expect(parsed.bca.jackknife.nSuccessful).toBe(parsed.result.jackknife.nSuccessful);
    expect(parsed.bca.jackknife.nFailed).toBe(parsed.result.jackknife.nFailed);
    expect(parsed.bca.deletionUnit).toBe(result.jackknife?.deletionUnit);
    for (const row of parsed.bca.parameters) {
      expect(row.bca).not.toBeNull();
      expect(typeof row.bca.status).toBe('string');
    }
  });

  it('includeBca=false omits bca, jackknife and bcaMethod entirely', () => {
    const { dataset, fit } = fixture();
    const cfg: BootstrapConfig = { ...config, includeBca: false };
    const result = run(dataset, fit, cfg);
    const json = bootstrapResultToJson(result, fit, dataset, cfg);
    const parsed = JSON.parse(json);
    expect(parsed).not.toHaveProperty('bca');
    expect(parsed).not.toHaveProperty('jackknife');
    expect(parsed).not.toHaveProperty('bcaMethod');
    expect(parsed.result).not.toHaveProperty('bcaMethod');
    expect(parsed.result).not.toHaveProperty('jackknife');
    for (const p of parsed.result.parameters) expect(p).not.toHaveProperty('bca');
    expect(json).not.toMatch(/"bca"/);
    expect(json).not.toMatch(/bcaMethod/);
    expect(json).not.toMatch(/jackknife/);
    expect(parsed.result).toEqual(JSON.parse(JSON.stringify(result)));
  });

  it('rejected BCa keeps rejection reasons and percentile endpoints in JSON', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config, true);
    expect(result.jackknife?.nFailed).toBe(1);
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    expect(parsed.bca.jackknife.valid).toBe(false);
    expect(parsed.bca.jackknife.nFailed).toBe(1);
    expect(parsed.bca.jackknife.failureCounts.SOLVER_DIVERGED).toBe(1);
    expect(parsed.bca.parameters).toHaveLength(result.parameters.length);
    parsed.bca.parameters.forEach((row: Record<string, unknown>, i: number) => {
      const p = result.parameters[i];
      if (!p) throw new Error('missing parameter');
      const b = row.bca as Record<string, unknown>;
      expect(b.status).toBe('rejected');
      expect(b.ci).toBeNull();
      expect(b.rejectionReasons).toEqual(['jackknife-failure']);
      expect(row.percentileCi).toEqual(p.ci);
      expect(row.percentileCi).not.toBeNull();
    });
  });
});

describe('legacy parameter CSV: frozen 15 columns', () => {
  it('keeps the exact historical header and row mapping with BCa enabled', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit);
    const csv = bootstrapParamsToCsv(result, fit, dataset);
    expect(headerOf(csv)).toEqual([
      'parameter',
      'unit',
      'original_estimate',
      'bootstrap_mean',
      'standard_error',
      'bias',
      'ci_level',
      'ci_lower',
      'ci_upper',
      'min',
      'max',
      'n_successful',
      'bound_hit_rate',
      'intervals_reliable',
      'reliability_status',
    ]);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(result.parameters.length);
    rows.forEach((row, i) => {
      const p = result.parameters[i];
      if (!p) throw new Error('missing parameter');
      expect(row.ci_lower).toBe(p.ci === null ? '' : String(p.ci[0]));
      expect(row.ci_upper).toBe(p.ci === null ? '' : String(p.ci[1]));
      expect(row.intervals_reliable).toBe(String(result.intervalsReliable));
    });
  });
});

describe('bootstrapBcaToCsv', () => {
  it('exports one row per parameter matching the engine BCa values', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit);
    const csv = bootstrapBcaToCsv(result, fit, dataset);
    expect(headerOf(csv)).toEqual([
      'parameter',
      'unit',
      'original_estimate',
      'percentile_ci_lower',
      'percentile_ci_upper',
      'bca_ci_lower',
      'bca_ci_upper',
      'z0',
      'acceleration',
      'adjusted_alpha1',
      'adjusted_alpha2',
      'bca_status',
      'rejection_reasons',
      'n_bootstrap',
      'n_jackknife',
      'jackknife_n_observations',
      'jackknife_n_successful',
      'jackknife_n_failed',
    ]);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(result.parameters.length);
    rows.forEach((row, i) => {
      const p = result.parameters[i];
      if (!p) throw new Error('missing parameter');
      const b = p.bca;
      expect(row.parameter).toBe(p.id);
      expect(row.percentile_ci_lower).toBe(p.ci === null ? '' : String(p.ci[0]));
      expect(row.percentile_ci_upper).toBe(p.ci === null ? '' : String(p.ci[1]));
      expect(row.bca_ci_lower).toBe(b?.ci === null || b?.ci === undefined ? '' : String(b.ci[0]));
      expect(row.bca_ci_upper).toBe(b?.ci === null || b?.ci === undefined ? '' : String(b.ci[1]));
      expect(row.z0).toBe(b?.z0 === null || b?.z0 === undefined ? '' : String(b.z0));
      expect(row.acceleration).toBe(
        b?.acceleration === null || b?.acceleration === undefined ? '' : String(b.acceleration),
      );
      expect(row.adjusted_alpha1).toBe(
        b?.adjustedAlpha ? String(b.adjustedAlpha[0]) : '',
      );
      expect(row.bca_status).toBe(b?.status);
      expect(row.rejection_reasons).toBe((b?.rejectionReasons ?? []).join('|'));
      expect(row.n_bootstrap).toBe(String(b?.nBootstrap));
      expect(row.n_jackknife).toBe(String(b?.nJackknife));
      expect(row.jackknife_n_observations).toBe(String(result.jackknife?.nObservations));
      expect(row.jackknife_n_successful).toBe(String(result.jackknife?.nSuccessful));
      expect(row.jackknife_n_failed).toBe(String(result.jackknife?.nFailed));
    });
    expect(csv).toContain('# bca_method=parametric-bca');
    expect(csv).toContain(`# bca_assumptions=${PARAMETRIC_BCA_ASSUMPTIONS}`);
  });

  it('rejected BCa keeps percentile endpoints and exports empty BCa endpoints + reasons', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config, true);
    expect(result.jackknife?.nFailed).toBe(1);
    const rows = parseCsv(bootstrapBcaToCsv(result, fit, dataset));
    for (const row of rows) {
      expect(row.bca_status).toBe('rejected');
      expect(row.bca_ci_lower).toBe('');
      expect(row.bca_ci_upper).toBe('');
      expect(row.rejection_reasons).toBe('jackknife-failure');
      expect(row.percentile_ci_lower).not.toBe('');
      expect(row.percentile_ci_upper).not.toBe('');
    }
    const meta = bootstrapBcaToCsv(result, fit, dataset)
      .split('\n')
      .filter((l) => l.startsWith('#'))
      .join('\n');
    expect(meta).toContain('# bca_jackknife_n_failed=1');
    expect(meta).toContain('# bca_jackknife_failure_count_SOLVER_DIVERGED=1');
    expect(meta).toContain('# bca_rejection_k1=jackknife-failure');
  });
});

describe('bootstrapJackknifeToCsv', () => {
  it('exports every deletion record (successes and failures) in index order', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config, true);
    const jk = result.jackknife;
    if (!jk) throw new Error('jackknife missing');
    const rows = parseCsv(bootstrapJackknifeToCsv(result, fit, dataset));
    expect(rows).toHaveLength(jk.nObservations);
    expect(rows).toHaveLength(jk.records.length);
    rows.forEach((row, i) => {
      const r = jk.records[i];
      if (!r) throw new Error('missing record');
      expect(row.index).toBe(String(r.index));
      expect(row.t).toBe(String(r.t));
      expect(row.species).toBe(r.species);
      expect(row.status).toBe(r.status);
      expect(row.converged).toBe(String(r.converged));
      expect(row.bound_hit).toBe(String(r.boundHit));
      expect(row.failure_reason).toBe(r.failureReason ?? '');
      expect(row.failure_code).toBe(r.failureCode ?? '');
      for (const id of Object.keys(fit.params)) {
        expect(row[id]).toBe(r.params === null ? '' : String(r.params[id]));
      }
    });
    const failed = rows.filter((r) => r.status === 'failed');
    expect(failed).toHaveLength(jk.nFailed);
    expect(failed[0]?.failure_code).toBe('SOLVER_DIVERGED');
  });

  it('failure records match between the JSON summary and the Jackknife CSV', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config, true);
    const jk = result.jackknife;
    if (!jk) throw new Error('jackknife missing');
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    const rows = parseCsv(bootstrapJackknifeToCsv(result, fit, dataset));
    const failedRows = rows.filter((r) => r.status === 'failed');
    expect(parsed.bca.jackknife.nObservations).toBe(rows.length);
    expect(parsed.bca.jackknife.nFailed).toBe(failedRows.length);
    expect(parsed.bca.jackknife.nSuccessful).toBe(rows.length - failedRows.length);
    expect(parsed.bca.jackknife.failureCounts).toEqual(jk.failureCounts);
    expect(failedRows.map((r) => r.failure_code)).toEqual(
      jk.records.filter((r) => r.status === 'failed').map((r) => r.failureCode ?? ''),
    );
  });

  it('includeBca=false exports provenance but zero jackknife rows', () => {
    const { dataset, fit } = fixture();
    const cfg: BootstrapConfig = { ...config, includeBca: false };
    const result = run(dataset, fit, cfg);
    const csv = bootstrapJackknifeToCsv(result, fit, dataset);
    expect(parseCsv(csv)).toHaveLength(0);
    expect(csv).not.toContain('# bca_method=parametric-bca');
  });
});
