/**
 * Export consistency tests (P3-UI-07): serialized JSON/CSV must match the
 * actual computed result exactly — every replicate (success AND failure),
 * full provenance metadata, suppressed CIs exported as empty (never numbers),
 * and internal synthetic observations explicitly NOT exported as measurements.
 */
import { describe, expect, it } from 'vitest';
import Papa from 'papaparse';
import {
  bootstrapUncertainty,
  consecutiveFirstOrder,
  fitModel,
  generateSyntheticDataset,
  runBootstrap,
  err,
  type BootstrapConfig,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';
import {
  bootstrapParamsToCsv,
  bootstrapReplicatesToCsv,
  bootstrapResultToJson,
} from './bootstrapExport';

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };

function fixture(): { dataset: ExperimentDataset; fit: FitResult } {
  const dsRes = generateSyntheticDataset(consecutiveFirstOrder, ic, [0.08, 0.025], {
    name: 'export-test',
    tGrid: Array.from({ length: 21 }, (_, i) => i * 3),
    noiseSd: 0.002,
    relativeNoise: true,
    seed: 11,
  });
  if (!dsRes.ok) throw new Error(dsRes.error.message);
  const fitRes = fitModel(dsRes.value, { modelId: 'consecutive-first-order', initialState: ic });
  if (!fitRes.ok) throw new Error(fitRes.error.message);
  return { dataset: dsRes.value, fit: fitRes.value };
}

const config: BootstrapConfig = { method: 'parametric', nResamples: 40, seed: 2026, confidence: 0.9 };

function run(ds: ExperimentDataset, f: FitResult, cfg: BootstrapConfig): BootstrapResult {
  const res = bootstrapUncertainty({ dataset: ds, fit: f, config: cfg });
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

function metaLines(csv: string): string[] {
  return csv.split('\n').filter((l) => l.startsWith('#'));
}

describe('bootstrapResultToJson', () => {
  it('round-trips the full result and config with complete provenance', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config);
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    expect(parsed.kind).toBe('bootstrap-result');
    expect(parsed.result).toEqual(JSON.parse(JSON.stringify(result)));
    expect(parsed.config).toEqual(config);
    expect(parsed.model.id).toBe(fit.modelId);
    expect(parsed.model.originalEstimates).toEqual(fit.params);
    expect(parsed.model.paramUnits).toEqual(fit.paramUnits);
    expect(parsed.model.initialState).toEqual(fit.initialState);
    expect(parsed.dataset.units).toEqual(dataset.units);
    expect(parsed.dataset.canonicalUnits).toEqual({ time: 's', concentration: 'mol/L' });
    expect(parsed.result.seed).toBe(2026);
    expect(parsed.result.confidence).toBe(0.9);
    expect(parsed.result.reliability.status).toBe(result.reliability.status);
    expect(parsed.simulatedObservationsNote).toContain('合成模拟数据');
    expect(parsed.simulatedObservationsNote).toContain('不是真实测量');
  });

  it('dataset/fit mismatch is an explicit engine error, never a silent result', () => {
    const { dataset, fit } = fixture();
    const first = dataset.points[0];
    const a = first?.concentrations.A;
    if (!first || a === undefined) throw new Error('fixture must contain A at t0');
    const tampered: ExperimentDataset = {
      ...dataset,
      points: dataset.points.map((p, i) =>
        i === 0 ? { ...p, concentrations: { ...p.concentrations, A: a + 0.5 } } : p,
      ),
    };
    const res = bootstrapUncertainty({ dataset: tampered, fit, config });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('expected mismatch error');
    expect(res.error.code).toBe('BOOTSTRAP_INPUT_MISMATCH');
  });

  it('exports not-executed refusals with the machine-readable reason', () => {
    const { dataset, fit } = fixture();
    const notConvergedFit: FitResult = { ...fit, converged: false };
    const res = bootstrapUncertainty({ dataset, fit: notConvergedFit, config });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    const parsed = JSON.parse(bootstrapResultToJson(res.value, notConvergedFit, dataset, config));
    expect(parsed.result.status).toBe('not-executed');
    expect(parsed.result.notExecutedReason).toBe('fit-not-converged');
    expect(parsed.result.nAttempted).toBe(0);
  });
});

describe('bootstrapReplicatesToCsv', () => {
  it('records every successful replicate with exact parameter values', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config);
    const csv = bootstrapReplicatesToCsv(result, fit, dataset);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(result.replicates.length);
    result.replicates.forEach((r, i) => {
      const row = rows[i];
      if (!row) throw new Error('missing row');
      expect(row.index).toBe(String(r.index));
      expect(row.seed).toBe(String(r.seed));
      expect(row.status).toBe(r.status);
      expect(row.converged).toBe(String(r.converged));
      expect(row.bound_hit).toBe(String(r.boundHit));
      for (const id of Object.keys(fit.params)) {
        expect(row[id]).toBe(r.params === null ? '' : String(r.params[id]));
      }
    });
    const meta = metaLines(csv).join('\n');
    expect(meta).toContain('# model=consecutive-first-order');
    expect(meta).toContain('# seed=2026');
    expect(meta).toContain('# confidence=0.9');
    expect(meta).toContain('# n_requested=40');
    expect(meta).toContain(`# n_attempted=${result.nAttempted}`);
    expect(meta).toContain(`# success_rate=${result.successRate}`);
    expect(meta).toContain(`# reliability_status=${result.reliability.status}`);
    expect(meta).toContain('# time_unit=s');
    expect(meta).toContain('# concentration_unit=mol/L');
    expect(meta).toContain('# original_estimate_k1=');
    expect(meta).toContain('# param_unit_k1=');
    expect(meta).toContain('不是真实测量');
  });

  it('records failed replicates with reason/code classification (never dropped)', () => {
    const { dataset, fit } = fixture();
    let calls = 0;
    const result = runBootstrap(
      { dataset, fit, config: { ...config, nResamples: 20 } },
      (ds, cfg) => {
        calls++;
        if (calls % 4 === 0) return err('FIT_NOT_CONVERGED', 'forced failure for export test');
        return fitModel(ds, cfg);
      },
    );
    if (!result.ok) throw new Error(result.error.message);
    const b = result.value;
    expect(b.nFailed).toBe(5);
    const rows = parseCsv(bootstrapReplicatesToCsv(b, fit, dataset));
    expect(rows).toHaveLength(20);
    const failed = rows.filter((r) => r.status === 'failed');
    expect(failed).toHaveLength(5);
    for (const r of failed) {
      expect(r.failure_reason).toBe('fit-error');
      expect(r.failure_code).toBe('FIT_NOT_CONVERGED');
      expect(r.k1).toBe('');
      expect(r.k2).toBe('');
    }
    const meta = metaLines(bootstrapReplicatesToCsv(b, fit, dataset)).join('\n');
    // 'fit-error' failures are counted by engine code, per the result contract.
    expect(meta).toContain('# failure_count_FIT_NOT_CONVERGED=5');
  });
});

describe('bootstrapParamsToCsv', () => {
  it('matches the computed parameter statistics exactly, with CI level', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, config);
    const rows = parseCsv(bootstrapParamsToCsv(result, fit, dataset));
    expect(rows).toHaveLength(result.parameters.length);
    result.parameters.forEach((p, i) => {
      const row = rows[i];
      if (!row) throw new Error('missing row');
      expect(row.parameter).toBe(p.id);
      expect(row.unit).toBe(p.unit);
      expect(row.original_estimate).toBe(String(p.estimate));
      expect(row.bootstrap_mean).toBe(p.mean === null ? '' : String(p.mean));
      expect(row.standard_error).toBe(p.standardError === null ? '' : String(p.standardError));
      expect(row.bias).toBe(p.bias === null ? '' : String(p.bias));
      expect(row.ci_level).toBe('0.9');
      expect(row.ci_lower).toBe(p.ci === null ? '' : String(p.ci[0]));
      expect(row.ci_upper).toBe(p.ci === null ? '' : String(p.ci[1]));
      expect(row.bound_hit_rate).toBe(String(p.boundHitRate));
      expect(row.reliability_status).toBe(result.reliability.status);
      expect(row.intervals_reliable).toBe(String(result.intervalsReliable));
    });
  });

  it('suppressed CIs (too few successes) export as empty cells, never numbers', () => {
    const { dataset, fit } = fixture();
    const result = run(dataset, fit, { ...config, nResamples: 10 });
    expect(result.nSuccessful).toBeLessThan(30);
    for (const p of result.parameters) expect(p.ci).toBeNull();
    expect(result.reliability.status).toBe('unreliable');
    const rows = parseCsv(bootstrapParamsToCsv(result, fit, dataset));
    for (const row of rows) {
      expect(row.ci_lower).toBe('');
      expect(row.ci_upper).toBe('');
      expect(row.intervals_reliable).toBe('false');
    }
    const parsed = JSON.parse(bootstrapResultToJson(result, fit, dataset, config));
    for (const p of parsed.result.parameters) expect(p.ci).toBeNull();
  });

  it('not-executed results export provenance but zero data rows', () => {
    const { dataset, fit } = fixture();
    const notConvergedFit: FitResult = { ...fit, converged: false };
    const res = bootstrapUncertainty({ dataset, fit: notConvergedFit, config });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.status).toBe('not-executed');
    expect(parseCsv(bootstrapReplicatesToCsv(res.value, notConvergedFit, dataset))).toHaveLength(0);
    expect(parseCsv(bootstrapParamsToCsv(res.value, notConvergedFit, dataset))).toHaveLength(0);
    const meta = metaLines(bootstrapReplicatesToCsv(res.value, notConvergedFit, dataset)).join('\n');
    expect(meta).toContain('# status=not-executed');
    expect(meta).toContain('# not_executed_reason=fit-not-converged');
  });
});