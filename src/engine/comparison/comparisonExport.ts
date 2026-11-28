import type { ComparisonRequest, ModelComparisonResult } from '../types/comparison';

/**
 * P6-1 comparison export. JSON and CSV share one representation of the result;
 * neither reads live UI state. Null criteria are written as null/empty — never
 * as 0 — and excluded models carry their explicit exclusion reasons so a reader
 * can never mistake an excluded model for a ranked zero-weight one.
 */

const NULL_SEMANTICS =
  'null/空 表示该信息准则不可用或非有限（如 SSE=0 发散、AICc 的 n−K−1≤0），绝不表示 0；被排除模型不参与排名与权重';

function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function num(v: number | null): string {
  return v === null || !Number.isFinite(v) ? '' : String(v);
}

export function comparisonResultToJson(
  result: ModelComparisonResult,
  request: ComparisonRequest,
): string {
  const { dataset, initialState, candidates } = request;
  const dto = {
    kind: 'model-comparison',
    exportedAt: new Date().toISOString(),
    canonicalUnits: { time: 's', concentration: 'mol/L' },
    nullSemantics: NULL_SEMANTICS,
    assumption: result.assumption,
    dataset: {
      id: dataset.id,
      name: dataset.name,
      source: dataset.source,
      synthetic: dataset.synthetic,
      species: [...dataset.species],
      units: { ...dataset.units },
      points: dataset.points.length,
    },
    initialState: { t0: initialState.t0, values: { ...initialState.values } },
    initialStateFingerprint: result.initialStateFingerprint,
    candidates: candidates.map((c) => ({
      modelId: c.modelId,
      ...(c.optimizer ? { optimizer: { ...c.optimizer } } : {}),
      ...(c.weights ? { weightsMode: c.weights.mode } : {}),
    })),
    comparison: {
      n: result.n,
      species: [...result.species],
      observationFingerprint: result.observationFingerprint,
      metric: result.metric,
      metricFallbackReason: result.metricFallbackReason,
      weightLabel: result.weightLabel,
      weightSum: result.weightSum,
      notes: [...result.notes],
    },
    entries: result.entries.map((e) => ({
      modelId: e.modelId,
      modelName: e.modelName,
      rank: e.rank,
      rankIndex: e.rankIndex,
      n: e.criteria?.n ?? null,
      p: e.criteria?.p ?? null,
      k: e.criteria?.k ?? null,
      sse: e.criteria?.sse ?? null,
      rmse: e.criteria?.rmse ?? null,
      aic: e.criteria?.aic ?? null,
      aicc: e.criteria?.aicc ?? null,
      bic: e.criteria?.bic ?? null,
      deltaAic: e.deltas?.aic ?? null,
      deltaAicc: e.deltas?.aicc ?? null,
      deltaBic: e.deltas?.bic ?? null,
      weight: e.weight,
      exclusions: e.exclusions.map((x) => ({ code: x.code, message: x.message })),
      warnings: [...e.warnings],
      fit: e.fit
        ? {
            converged: e.fit.converged,
            qualityStatus: e.fit.quality.status,
            weightMode: e.fit.weightMode,
            observations: { ...e.fit.observations },
            params: { ...e.fit.params },
            paramUnits: { ...e.fit.paramUnits },
            optimization: { ...e.fit.optimization },
          }
        : null,
    })),
  };
  return JSON.stringify(dto, null, 2);
}

export function comparisonRankingToCsv(
  result: ModelComparisonResult,
  request: ComparisonRequest,
): string {
  const { dataset, initialState } = request;
  const meta: string[] = [
    '# kind=model-comparison',
    `# exported_at=${new Date().toISOString()}`,
    `# null_semantics=${csvField(NULL_SEMANTICS)}`,
    '# time_unit=s',
    '# concentration_unit=mol/L',
    `# dataset_id=${csvField(dataset.id)}`,
    `# dataset_name=${csvField(dataset.name)}`,
    `# dataset_source=${csvField(dataset.source)}`,
    `# dataset_synthetic=${dataset.synthetic}`,
    `# declared_time_unit=${dataset.units.time}`,
    `# declared_concentration_unit=${dataset.units.concentration}`,
    `# initial_t0=${initialState.t0}`,
    ...Object.entries(initialState.values).map(([sp, v]) => `# initial_${sp}=${v}`),
    `# initial_state_fingerprint=${csvField(result.initialStateFingerprint)}`,
    `# n_common=${result.n}`,
    `# observed_species=${csvField(result.species.join('|'))}`,
    `# observation_fingerprint=${csvField(result.observationFingerprint)}`,
    `# metric=${result.metric ?? ''}`,
    `# metric_fallback_reason=${result.metricFallbackReason ? csvField(result.metricFallbackReason) : ''}`,
    `# weight_label=${result.weightLabel ? csvField(result.weightLabel) : ''}`,
    `# weight_sum=${num(result.weightSum)}`,
    `# assumption=${csvField(result.assumption)}`,
    ...result.notes.map((n, i) => `# note_${i}=${csvField(n)}`),
  ];
  const header = [
    'model_id',
    'model_name',
    'rank',
    'rank_index',
    'n',
    'p',
    'K',
    'sse',
    'rmse',
    'aic',
    'aicc',
    'bic',
    'delta_aic',
    'delta_aicc',
    'delta_bic',
    'weight',
    'exclusions',
    'warnings',
    'params',
  ].join(',');
  const rows = result.entries.map((e) =>
    [
      csvField(e.modelId),
      csvField(e.modelName),
      e.rank,
      e.rankIndex === null ? '' : String(e.rankIndex),
      e.criteria ? String(e.criteria.n) : '',
      e.criteria ? String(e.criteria.p) : '',
      e.criteria ? String(e.criteria.k) : '',
      num(e.criteria?.sse ?? null),
      num(e.criteria?.rmse ?? null),
      num(e.criteria?.aic ?? null),
      num(e.criteria?.aicc ?? null),
      num(e.criteria?.bic ?? null),
      num(e.deltas?.aic ?? null),
      num(e.deltas?.aicc ?? null),
      num(e.deltas?.bic ?? null),
      num(e.weight),
      csvField(e.exclusions.map((x) => `${x.code}:${x.message}`).join(' | ')),
      csvField(e.warnings.join(' | ')),
      e.fit ? csvField(JSON.stringify(e.fit.params)) : '',
    ].join(','),
  );
  return [...meta, header, ...rows].join('\n') + '\n';
}
