import type { ExperimentDataset } from '../types/data';
import type { FitResult } from '../types/fitting';
import type { BootstrapConfig, BootstrapResult } from '../types/uncertainty';

/**
 * Bootstrap export serializers. Provenance convention matches export.ts:
 * '#' metadata comments + header + rows, canonical units (s, mol/L).
 * BootstrapResult carries no model id, so the originating fit is required.
 *
 * Boundary note: parametric-bootstrap replicate datasets are INTERNAL
 * synthetic simulations (synthetic=true, meta.bootstrapMethod/bootstrapSeed);
 * Gaussian noise can make simulated observations negative. They are never
 * real measurements and are NOT exported here — only the per-replicate refit
 * outcomes (parameters, convergence, failure classification) are recorded.
 */
const SIMULATED_OBSERVATIONS_NOTE =
  '内部重采样观测为合成模拟数据（synthetic=true，高斯噪声可产生负浓度），不是真实测量，未随本文件导出；导出仅含每次重拟合的结果记录。';

function provenanceMeta(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
): string[] {
  const failureLines = Object.entries(result.failureCounts).map(
    ([k, n]) => `# failure_count_${k}=${n}`,
  );
  return [
    '# time_unit=s',
    '# concentration_unit=mol/L',
    `# dataset_name=${dataset.name}`,
    `# dataset_synthetic=${dataset.synthetic}`,
    `# declared_time_unit=${dataset.units.time}`,
    `# declared_concentration_unit=${dataset.units.concentration}`,
    `# model=${fit.modelId}`,
    `# method=${result.method}`,
    `# seed=${result.seed}`,
    `# confidence=${result.confidence}`,
    `# n_requested=${result.nResamples}`,
    `# n_attempted=${result.nAttempted}`,
    `# n_successful=${result.nSuccessful}`,
    `# n_failed=${result.nFailed}`,
    `# success_rate=${result.successRate}`,
    `# status=${result.status}`,
    ...(result.notExecutedReason ? [`# not_executed_reason=${result.notExecutedReason}`] : []),
    `# reliability_status=${result.reliability.status}`,
    `# reliability_reasons=${result.reliability.reasons.join('|')}`,
    `# noise_scale_provenance=${result.reliability.noiseScaleProvenance}`,
    `# intervals_reliable=${result.intervalsReliable}`,
    `# initial_t0=${fit.initialState.t0}`,
    ...Object.entries(fit.initialState.values).map(([sp, v]) => `# initial_${sp}=${v}`),
    ...Object.entries(fit.params).map(([p, v]) => `# original_estimate_${p}=${v}`),
    ...Object.entries(fit.paramUnits).map(([p, u]) => `# param_unit_${p}=${u}`),
    `# weight_mode=${fit.weightMode}`,
    `# original_converged=${fit.converged}`,
    `# original_quality_status=${fit.quality.status}`,
    ...failureLines,
    ...result.warnings.map((w, i) => `# warning_${i}=${w}`),
    `# assumptions=${result.assumptions}`,
    `# simulated_observations_note=${SIMULATED_OBSERVATIONS_NOTE}`,
  ];
}

/** Full result + run configuration + originating-fit/dataset provenance. */
export function bootstrapResultToJson(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
  config: BootstrapConfig,
): string {
  return JSON.stringify(
    {
      kind: 'bootstrap-result',
      exportedAt: new Date().toISOString(),
      dataset: {
        id: dataset.id,
        name: dataset.name,
        synthetic: dataset.synthetic,
        species: dataset.species,
        units: dataset.units,
        canonicalUnits: { time: 's', concentration: 'mol/L' },
      },
      model: {
        id: fit.modelId,
        initialState: fit.initialState,
        boundsUsed: fit.boundsUsed,
        weightMode: fit.weightMode,
        originalEstimates: fit.params,
        paramUnits: fit.paramUnits,
        metrics: fit.metrics,
        converged: fit.converged,
        quality: fit.quality,
      },
      config,
      result,
      simulatedObservationsNote: SIMULATED_OBSERVATIONS_NOTE,
    },
    null,
    2,
  );
}

function csvCell(v: number | string | boolean | null | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

/** Every replicate — successes AND failures, never silently dropped. */
export function bootstrapReplicatesToCsv(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
): string {
  const paramIds = Object.keys(fit.params);
  const header = [
    'index',
    'seed',
    'status',
    'converged',
    'termination',
    'quality_status',
    'failure_reason',
    'failure_code',
    'bound_hit',
    'bound_hit_params',
    'objective_value',
    ...paramIds,
  ].join(',');
  const rows = result.replicates.map((r) =>
    [
      r.index,
      r.seed,
      r.status,
      r.converged,
      csvCell(r.termination),
      csvCell(r.qualityStatus),
      csvCell(r.failureReason),
      csvCell(r.failureCode),
      r.boundHit,
      r.boundHitParams.join('|'),
      csvCell(r.objectiveValue),
      ...paramIds.map((id) => csvCell(r.params?.[id])),
    ].join(','),
  );
  return [...provenanceMeta(result, fit, dataset), header, ...rows].join('\n') + '\n';
}

/** Per-parameter distribution summary with CI level and reliability context. */
export function bootstrapParamsToCsv(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
): string {
  const header = [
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
  ].join(',');
  const rows = result.parameters.map((p) =>
    [
      p.id,
      p.unit,
      p.estimate,
      csvCell(p.mean),
      csvCell(p.standardError),
      csvCell(p.bias),
      result.confidence,
      csvCell(p.ci?.[0]),
      csvCell(p.ci?.[1]),
      csvCell(p.min),
      csvCell(p.max),
      p.n,
      p.boundHitRate,
      result.intervalsReliable,
      result.reliability.status,
    ].join(','),
  );
  return [...provenanceMeta(result, fit, dataset), header, ...rows].join('\n') + '\n';
}