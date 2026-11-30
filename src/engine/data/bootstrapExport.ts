import type { ExperimentDataset } from '../types/data';
import type { FitResult } from '../types/fitting';
import type { BootstrapConfig, BootstrapResult } from '../types/uncertainty';
import { PARAMETRIC_BCA_ASSUMPTIONS, RESIDUAL_BCA_ASSUMPTIONS } from '../uncertainty/bootstrap';

/**
 * Bootstrap export serializers. Provenance convention matches export.ts:
 * '#' metadata comments + header + rows, canonical units (s, mol/L).
 * BootstrapResult carries no model id, so the originating fit is required.
 *
 * Boundary note: bootstrap replicate datasets are INTERNAL synthetic
 * simulations (synthetic=true, meta.bootstrapMethod/bootstrapSeed): parametric
 * replicates add Gaussian noise, residual replicates add resampled empirical
 * residuals; either can produce negative concentrations. They are never real
 * measurements and are NOT exported here — only the per-replicate refit
 * outcomes (parameters, convergence, failure classification) are recorded.
 */
const SIMULATED_OBSERVATIONS_NOTE =
  '内部重采样观测为合成模拟数据（synthetic=true；参数化法为高斯噪声、残差法为经验残差重采样，均可产生负浓度），不是真实测量，未随本文件导出；导出仅含每次重拟合的结果记录。';

function bcaAssumptions(method: BootstrapResult['bcaMethod']): string {
  return method === 'residual-bca' ? RESIDUAL_BCA_ASSUMPTIONS : PARAMETRIC_BCA_ASSUMPTIONS;
}

function bcaMeta(result: BootstrapResult): string[] {
  if (result.bcaMethod === undefined) return [];
  const jk = result.jackknife;
  return [
    `# bca_method=${result.bcaMethod}`,
    ...(jk
      ? [
          `# bca_jackknife_deletion_unit=${jk.deletionUnit}`,
          `# bca_jackknife_n_observations=${jk.nObservations}`,
          `# bca_jackknife_n_successful=${jk.nSuccessful}`,
          `# bca_jackknife_n_failed=${jk.nFailed}`,
          `# bca_jackknife_bound_hit_observations=${jk.boundHitObservations}`,
          `# bca_jackknife_valid=${jk.valid}`,
          ...Object.entries(jk.failureCounts).map(
            ([k, n]) => `# bca_jackknife_failure_count_${k}=${n}`,
          ),
        ]
      : []),
    ...result.parameters.flatMap((p) =>
      p.bca === undefined
        ? []
        : [
            `# bca_status_${p.id}=${p.bca.status}`,
            ...(p.bca.rejectionReasons.length > 0
              ? [`# bca_rejection_${p.id}=${p.bca.rejectionReasons.join('|')}`]
              : []),
          ],
    ),
    `# bca_assumptions=${bcaAssumptions(result.bcaMethod)}`,
  ];
}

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
    `# interval_method=percentile`,
    ...(result.bcaMethod !== undefined
      ? [`# interval_method=${result.bcaMethod === 'residual-bca' ? 'bca-residual' : 'bca-parametric'}`]
      : []),
    ...(result.residualPoolSizes !== undefined
      ? [
          '# residual_grouping=species',
          ...Object.entries(result.residualPoolSizes).map(
            ([sp, n]) => `# residual_pool_size_${sp}=${n}`,
          ),
        ]
      : []),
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
    ...bcaMeta(result),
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
      // §8.5: a percentile-only run must not add bca/jackknife keys at all.
      ...(result.bcaMethod !== undefined
        ? {
            bca: {
              method: result.bcaMethod,
              assumptions: bcaAssumptions(result.bcaMethod),
              deletionUnit: result.jackknife?.deletionUnit ?? null,
              jackknife:
                result.jackknife === undefined
                  ? null
                  : {
                      nObservations: result.jackknife.nObservations,
                      nSuccessful: result.jackknife.nSuccessful,
                      nFailed: result.jackknife.nFailed,
                      boundHitObservations: result.jackknife.boundHitObservations,
                      failureCounts: result.jackknife.failureCounts,
                      valid: result.jackknife.valid,
                    },
              parameters: result.parameters.map((p) => ({
                parameter: p.id,
                unit: p.unit,
                originalEstimate: p.estimate,
                percentileCi: p.ci,
                bca:
                  p.bca === undefined
                    ? null
                    : {
                        status: p.bca.status,
                        ci: p.bca.ci,
                        z0: p.bca.z0,
                        acceleration: p.bca.acceleration,
                        adjustedAlpha: p.bca.adjustedAlpha,
                        rejectionReasons: p.bca.rejectionReasons,
                        nBootstrap: p.bca.nBootstrap,
                        nJackknife: p.bca.nJackknife,
                      },
              })),
            },
          }
        : {}),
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

/**
 * Parametric BCa summary: one row per parameter, separate from the legacy
 * 15-column parameter CSV (that file is frozen for old consumers). Rejected
 * BCa rows export empty endpoints and their machine-readable reasons; the
 * percentile endpoints stay populated because they remain valid (D8).
 */
export function bootstrapBcaToCsv(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
): string {
  const jk = result.jackknife;
  const header = [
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
  ].join(',');
  const rows = result.parameters.map((p) => {
    const b = p.bca;
    return [
      p.id,
      p.unit,
      p.estimate,
      csvCell(p.ci?.[0]),
      csvCell(p.ci?.[1]),
      csvCell(b?.ci?.[0]),
      csvCell(b?.ci?.[1]),
      csvCell(b?.z0),
      csvCell(b?.acceleration),
      csvCell(b?.adjustedAlpha?.[0]),
      csvCell(b?.adjustedAlpha?.[1]),
      csvCell(b?.status),
      b === undefined ? '' : b.rejectionReasons.join('|'),
      csvCell(b?.nBootstrap),
      csvCell(b?.nJackknife),
      csvCell(jk?.nObservations),
      csvCell(jk?.nSuccessful),
      csvCell(jk?.nFailed),
    ].join(',');
  });
  return [...provenanceMeta(result, fit, dataset), header, ...rows].join('\n') + '\n';
}

/** Every observation-deletion jackknife refit — successes AND failures. */
export function bootstrapJackknifeToCsv(
  result: BootstrapResult,
  fit: FitResult,
  dataset: ExperimentDataset,
): string {
  const paramIds = Object.keys(fit.params);
  const header = [
    'index',
    't',
    'species',
    'status',
    'converged',
    'bound_hit',
    'bound_hit_params',
    'quality_status',
    'failure_reason',
    'failure_code',
    ...paramIds,
  ].join(',');
  const records = result.jackknife?.records ?? [];
  const rows = records.map((r) =>
    [
      r.index,
      r.t,
      r.species,
      r.status,
      r.converged,
      r.boundHit,
      r.boundHitParams.join('|'),
      csvCell(r.qualityStatus),
      csvCell(r.failureReason),
      csvCell(r.failureCode),
      ...paramIds.map((id) => csvCell(r.params?.[id])),
    ].join(','),
  );
  return [...provenanceMeta(result, fit, dataset), header, ...rows].join('\n') + '\n';
}