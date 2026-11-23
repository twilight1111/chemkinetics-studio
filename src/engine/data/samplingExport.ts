import type { ExperimentDataset, SpeciesId } from '../types/data';
import type { FitResult } from '../types/fitting';
import type { FisherInformationResult } from '../types/uncertainty';
import type { SamplingDesignConfig, SamplingDesignResult } from '../design/sampling';
import {
  classifyBaselineScore,
  classifyOptimizedScore,
  formatConditionNumber,
} from '@/lib/samplingDisplay';
import type { SamplingRunProvenance } from '@/lib/samplingSource';

/**
 * P4-3 Stage D (plan §6.4): sampling-design JSON/CSV export with frozen-at-start
 * provenance. Both serializers share ONE derivation (Stage C classifiers) so
 * the two formats can never disagree on validity verdicts. Neither function
 * reads live stores or UI state: confirmations come exclusively from the
 * provenance snapshot captured at start, so post-completion confirmation
 * flips never change what an export records.
 *
 * Null semantics: invalid/missing scores are null + valid=false + an explicit
 * invalidReason — never a fabricated finite number, never -Infinity, and a
 * valid 0 is strictly distinct from an invalid null. The baseline carries no
 * rank information in the engine result and none is invented here.
 */

export interface ScoreDto {
  logDeterminant: number | null;
  valid: boolean;
  invalidReason: 'rank-deficient' | 'cholesky-failure' | 'score-invalid' | null;
}

export interface ConditionNumberDto {
  value: number | null;
  infinite: boolean;
  meaning: string | null;
}

export interface ImprovementDto {
  deltaLogDet: number | null;
  valid: boolean;
}

export const SAMPLING_NULL_SEMANTICS =
  'null 表示无效或缺失，绝不表示零或有效评分；valid 为权威判据';

function optimizedScoreDto(fisher: FisherInformationResult): ScoreDto {
  const c = classifyOptimizedScore(fisher);
  switch (c.kind) {
    case 'valid':
      return { logDeterminant: c.logDeterminant, valid: true, invalidReason: null };
    case 'rank-deficient':
      return { logDeterminant: null, valid: false, invalidReason: 'rank-deficient' };
    case 'invalid-full-rank':
      return { logDeterminant: null, valid: false, invalidReason: 'cholesky-failure' };
  }
}

function baselineScoreDto(baseline: SamplingDesignResult['baseline']): ScoreDto {
  const c = classifyBaselineScore(baseline);
  if (c.kind === 'valid') {
    return { logDeterminant: c.logDeterminant, valid: true, invalidReason: null };
  }
  return { logDeterminant: null, valid: false, invalidReason: 'score-invalid' };
}

function improvementDto(improvement: number | null): ImprovementDto {
  if (improvement === null || !Number.isFinite(improvement)) {
    return { deltaLogDet: null, valid: false };
  }
  return { deltaLogDet: improvement, valid: true };
}

function conditionNumberDto(cond: number): ConditionNumberDto {
  const display = formatConditionNumber(cond);
  return {
    value: Number.isFinite(cond) ? cond : null,
    infinite: display.infinite,
    meaning: display.meaning,
  };
}

interface DerivedScores {
  optimized: ScoreDto;
  baseline: ScoreDto;
  improvement: ImprovementDto;
  condition: ConditionNumberDto;
}

/** Single shared derivation: JSON and CSV verdicts are identical by construction. */
function deriveScores(result: SamplingDesignResult): DerivedScores {
  return {
    optimized: optimizedScoreDto(result.fisher),
    baseline: baselineScoreDto(result.baseline),
    improvement: improvementDto(result.improvementOverBaseline),
    condition: conditionNumberDto(result.fisher.conditionNumber),
  };
}

/**
 * Math-only view of the UI config. Structurally accepts SamplingUiConfig but
 * picks ONLY math fields — sigmaConfirmed can never leak into an export.
 */
export interface SamplingMathConfig {
  observedSpecies: SpeciesId[];
  sigma: Record<SpeciesId, number>;
  tRange: [number, number];
  budget: number;
  candidateCount: number;
  minTimeSeparation: number;
  maxIterations: number;
}

/**
 * Rebuilds the exact engine config posted at start from the frozen source fit
 * plus the live math config. Valid ONLY while isSamplingSourceLive() holds:
 * the configKey covers every math field below and fit reference identity
 * covers modelId/initialState/params, so the reconstruction is field-equal to
 * the posted worker input. Confirmation flags are not part of this contract.
 */
export function reconstructSamplingDesignConfig(
  fit: FitResult,
  math: SamplingMathConfig,
): SamplingDesignConfig {
  return {
    modelId: fit.modelId,
    initialState: fit.initialState,
    params: fit.params,
    observedSpecies: math.observedSpecies,
    sigma: math.sigma,
    tRange: math.tRange,
    budget: math.budget,
    candidateCount: math.candidateCount,
    minTimeSeparation: math.minTimeSeparation,
    maxIterations: math.maxIterations,
  };
}

/** Explicit engine-config copy: canonical seconds, no confirmation flags. */
function configDto(config: SamplingDesignConfig) {
  return {
    modelId: config.modelId,
    initialState: { t0: config.initialState.t0, values: { ...config.initialState.values } },
    params: { ...config.params },
    ...(config.parameterIds ? { parameterIds: [...config.parameterIds] } : {}),
    observedSpecies: [...config.observedSpecies],
    sigma: { ...config.sigma },
    tRange: [config.tRange[0], config.tRange[1]] as [number, number],
    budget: config.budget,
    // 'D-optimal' is the engine's only supported criterion (SamplingDesignConfig).
    criterion: config.criterion ?? ('D-optimal' as const),
    // Defaults mirror the documented SamplingDesignConfig defaults; the
    // production manager always posts explicit values for all three.
    candidateCount: config.candidateCount ?? 101,
    minTimeSeparation: config.minTimeSeparation ?? 0,
    maxIterations: config.maxIterations ?? 100,
  };
}

export function samplingDesignToJson(
  result: SamplingDesignResult,
  fit: FitResult,
  dataset: ExperimentDataset,
  config: SamplingDesignConfig,
  provenance: SamplingRunProvenance,
): string {
  const scores = deriveScores(result);
  const canonicalUnits = { time: 's', concentration: 'mol/L' };
  const dto = {
    kind: 'sampling-design',
    exportedAt: new Date().toISOString(),
    canonicalUnits,
    nullSemantics: SAMPLING_NULL_SEMANTICS,
    dataset: {
      id: dataset.id,
      name: dataset.name,
      source: dataset.source,
      synthetic: dataset.synthetic,
      species: [...dataset.species],
      units: { ...dataset.units },
      canonicalUnits,
    },
    fitProvenance: {
      suspectAcknowledged: provenance.suspectAcknowledged,
      sigmaConfirmed: { ...provenance.sigmaConfirmed },
      fitQualityStatus: provenance.fitQualityStatus,
      fitConverged: provenance.fitConverged,
      datasetId: provenance.datasetId,
      datasetName: provenance.datasetName,
      datasetSynthetic: provenance.datasetSynthetic,
      fitDatasetId: provenance.fitDatasetId,
      modelId: fit.modelId,
      initialState: { t0: fit.initialState.t0, values: { ...fit.initialState.values } },
      nominalParams: { ...fit.params },
      paramUnits: { ...fit.paramUnits },
      weightMode: fit.weightMode,
    },
    config: configDto(config),
    runProvenance: { ...provenance, sigmaConfirmed: { ...provenance.sigmaConfirmed } },
    design: {
      times: [...result.times],
      score: scores.optimized,
      // Raw fisher.logDeterminant / conditionNumber are deliberately excluded:
      // score + conditionNumber DTOs are the authoritative, validity-explained
      // representation (no unexplained -Infinity/Infinity/NaN can appear).
      fisher: {
        parameterIds: [...result.fisher.parameterIds],
        matrix: result.fisher.matrix.map((row) => [...row]),
        rank: result.fisher.rank,
        nParameters: result.fisher.nParameters,
        nMeasurements: result.fisher.nMeasurements,
        identifiable: result.fisher.identifiable,
        logDeterminantValid: result.fisher.logDeterminantValid,
        conditionNumber: scores.condition,
        assumptions: result.fisher.assumptions,
        warnings: [...result.fisher.warnings],
      },
      baseline: { times: [...result.baseline.times], score: scores.baseline },
      improvement: scores.improvement,
      diagnostics: {
        iterations: result.diagnostics.iterations,
        evaluations: result.diagnostics.evaluations,
        termination: result.diagnostics.termination,
        candidateCount: result.diagnostics.candidateCount,
        budget: result.diagnostics.budget,
        minTimeSeparation: result.diagnostics.minTimeSeparation,
        tRange: [result.diagnostics.tRange[0], result.diagnostics.tRange[1]] as [number, number],
        parameterIds: [...result.diagnostics.parameterIds],
        observedSpecies: [...result.diagnostics.observedSpecies],
        startsTried: result.diagnostics.startsTried,
      },
      assumptions: result.assumptions,
      warnings: [...result.warnings],
    },
  };
  return JSON.stringify(dto, null, 2);
}

/** RFC 4180 escaping: quote-wrap when the value contains comma/quote/newline. */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function scoreMeta(prefix: string, score: ScoreDto): string[] {
  return [
    `# ${prefix}_log_det=${score.valid ? String(score.logDeterminant) : ''}`,
    `# ${prefix}_log_det_valid=${score.valid}`,
    ...(score.invalidReason ? [`# ${prefix}_invalid_reason=${score.invalidReason}`] : []),
  ];
}

export function samplingTimesToCsv(
  result: SamplingDesignResult,
  fit: FitResult,
  dataset: ExperimentDataset,
  config: SamplingDesignConfig,
  provenance: SamplingRunProvenance,
): string {
  const scores = deriveScores(result);
  const cfg = configDto(config);
  const meta: string[] = [
    '# kind=sampling-design',
    `# exported_at=${new Date().toISOString()}`,
    `# null_semantics=${csvField(SAMPLING_NULL_SEMANTICS)}`,
    '# time_unit=s',
    '# concentration_unit=mol/L',
    `# dataset_id=${csvField(dataset.id)}`,
    `# dataset_name=${csvField(dataset.name)}`,
    `# dataset_source=${csvField(dataset.source)}`,
    `# dataset_synthetic=${dataset.synthetic}`,
    `# declared_time_unit=${dataset.units.time}`,
    `# declared_concentration_unit=${dataset.units.concentration}`,
    `# fit_dataset_id=${csvField(provenance.fitDatasetId)}`,
    `# suspect_acknowledged=${provenance.suspectAcknowledged}`,
    // Per ACTUAL observed species, from the frozen start-time snapshot.
    ...cfg.observedSpecies.map(
      (sp) => `# sigma_confirmed_${sp}=${provenance.sigmaConfirmed[sp] === true}`,
    ),
    `# fit_quality_status=${provenance.fitQualityStatus}`,
    `# fit_converged=${provenance.fitConverged}`,
    `# model=${fit.modelId}`,
    `# initial_t0=${fit.initialState.t0}`,
    ...Object.entries(fit.initialState.values).map(([sp, v]) => `# initial_${sp}=${v}`),
    ...Object.entries(fit.params).map(([p, v]) => `# nominal_${p}=${v}`),
    ...Object.entries(fit.paramUnits).map(([p, u]) => `# param_unit_${p}=${csvField(u)}`),
    `# weight_mode=${fit.weightMode}`,
    `# observed_species=${csvField(cfg.observedSpecies.join('|'))}`,
    ...cfg.observedSpecies.map((sp) => `# sigma_${sp}=${cfg.sigma[sp]}`),
    `# t_range_min_s=${cfg.tRange[0]}`,
    `# t_range_max_s=${cfg.tRange[1]}`,
    `# budget=${cfg.budget}`,
    `# candidate_count=${cfg.candidateCount}`,
    `# min_time_separation_s=${cfg.minTimeSeparation}`,
    `# max_iterations=${cfg.maxIterations}`,
    `# criterion=${cfg.criterion}`,
    ...scoreMeta('optimized', scores.optimized),
    ...scoreMeta('baseline', scores.baseline),
    `# improvement_log_det=${scores.improvement.valid ? String(scores.improvement.deltaLogDet) : ''}`,
    `# improvement_log_det_valid=${scores.improvement.valid}`,
    // Rank belongs to the optimized Fisher evaluation only; baseline has none.
    `# rank=${result.fisher.rank}`,
    `# n_parameters=${result.fisher.nParameters}`,
    `# n_measurements=${result.fisher.nMeasurements}`,
    `# identifiable=${result.fisher.identifiable}`,
    `# log_determinant_valid=${result.fisher.logDeterminantValid}`,
    `# condition_number=${scores.condition.value === null ? '' : String(scores.condition.value)}`,
    `# condition_number_infinite=${scores.condition.infinite}`,
    ...(scores.condition.meaning
      ? [`# condition_number_meaning=${csvField(scores.condition.meaning)}`]
      : []),
    `# termination=${csvField(result.diagnostics.termination)}`,
    `# iterations=${result.diagnostics.iterations}`,
    `# evaluations=${result.diagnostics.evaluations}`,
    `# starts_tried=${result.diagnostics.startsTried}`,
    ...result.warnings.map((w, i) => `# warning_${i}=${csvField(w)}`),
    ...result.fisher.warnings.map((w, i) => `# fisher_warning_${i}=${csvField(w)}`),
    `# assumptions=${csvField(result.assumptions)}`,
    `# fisher_assumptions=${csvField(result.fisher.assumptions)}`,
  ];
  const rows = [
    'design,index,t_s',
    ...result.times.map((t, i) => `optimized,${i},${t}`),
    ...result.baseline.times.map((t, i) => `baseline,${i},${t}`),
  ];
  // No BOM here: the browser download call site adds it (pure-function contract).
  return [...meta, ...rows].join('\n') + '\n';
}