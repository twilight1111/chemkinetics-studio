import { getModel } from '../models/registry';
import { fitModel } from '../fitting';
import { validateDataset } from '../data/validate';
import { err, ok, type EngineResult } from '../types/errors';
import type { FitResult } from '../types/fitting';
import type {
  ComparisonCandidate,
  ComparisonExclusion,
  ComparisonExclusionCode,
  ComparisonRank,
  ComparisonRequest,
  ModelComparisonEntry,
  ModelComparisonResult,
  ModelCriteria,
  ModelDeltas,
} from '../types/comparison';
import { COMPARISON_ASSUMPTION } from '../types/comparison';
import { chooseComparisonMetric, computeAkaikeRanking, gaussianInformationCriteria } from './ic';
import {
  buildSetFromResiduals,
  compareObservationSets,
  collectCanonicalObservationSet,
  collectModelObservationSet,
  initialFingerprint,
  type ObservationSet,
} from './observationSet';

interface Draft {
  modelId: string;
  modelName: string;
  rank: ComparisonRank;
  exclusions: ComparisonExclusion[];
  warnings: string[];
  fit: FitResult | null;
  criteria: ModelCriteria | null;
}

function exclusion(code: ComparisonExclusionCode, message: string): ComparisonExclusion {
  return { code, message };
}

function mapObservationSetError(code: string, message: string): ComparisonExclusion {
  switch (code) {
    case 'INITIAL_STATE_INVALID':
    case 'DATA_TIME_BEFORE_T0':
      return exclusion('initial-state-inconsistent', `[${code}] ${message}`);
    case 'DATA_SPECIES_MISMATCH':
    case 'FIT_NO_VALID_OBSERVATIONS':
    default:
      return exclusion('dataset-inconsistent', `[${code}] ${message}`);
  }
}

function mapFitError(code: string, message: string): ComparisonExclusion {
  if (code === 'FIT_NOT_IDENTIFIABLE' || code === 'FIT_SINGULAR_JACOBIAN') {
    return exclusion('not-identifiable', `[${code}] ${message}`);
  }
  if (code === 'FIT_NOT_CONVERGED') {
    return exclusion('not-converged', `[${code}] ${message}`);
  }
  return exclusion('fit-error', `[${code}] ${message}`);
}

function describeMismatch(m: {
  nA: number;
  nB: number;
  missingKeys: string[];
  extraKeys: string[];
  valueMismatches: string[];
}): string {
  return (
    `有效观测集不一致（n=${m.nA} vs ${m.nB}；缺失 ${m.missingKeys.length}、多余 ` +
    `${m.extraKeys.length}、观测值不同 ${m.valueMismatches.length}）`
  );
}

function evaluateCandidate(
  candidate: ComparisonCandidate,
  dataset: Parameters<typeof fitModel>[0],
  canonical: ObservationSet,
  ic: ComparisonRequest['initialState'],
): EngineResult<Draft> {
  const modelRes = getModel(candidate.modelId);
  if (!modelRes.ok) return modelRes;
  const model = modelRes.value;
  const exclusions: ComparisonExclusion[] = [];
  let warnings: string[] = [];
  let fit: FitResult | null = null;

  // OLS-only: a WLS request can never enter an OLS information-criterion
  // comparison, because the likelihood (and hence K and SSE) is different.
  if (candidate.weights && candidate.weights.mode === 'wls') {
    exclusions.push(
      exclusion('wls-not-comparable', 'WLS 加权拟合不进入 OLS 信息准则比较（似然与参数计数不同）'),
    );
  }

  // Consistency gates BEFORE fitting: same confirmed IC and identical valid
  // observation set are preconditions for a valid likelihood comparison.
  if (exclusions.length === 0) {
    const setRes = collectModelObservationSet(dataset, model, ic);
    if (!setRes.ok) {
      exclusions.push(mapObservationSetError(setRes.error.code, setRes.error.message));
    } else {
      const cmp = compareObservationSets(canonical, setRes.value);
      if (!cmp.identical) {
        exclusions.push(exclusion('observation-set-inconsistent', describeMismatch(cmp.mismatch)));
      }
    }
  }

  if (exclusions.length === 0) {
    const fitRes = fitModel(dataset, {
      modelId: candidate.modelId,
      initialState: ic,
      optimizer: candidate.optimizer,
    });
    if (!fitRes.ok) {
      exclusions.push(mapFitError(fitRes.error.code, fitRes.error.message));
    } else {
      fit = fitRes.value;
    }
  }

  if (fit) {
    if (fit.weightMode !== 'ols') {
      exclusions.push(
        exclusion('wls-not-comparable', `拟合实际使用 ${fit.weightMode} 加权，不进入 OLS 比较`),
      );
    }
    if (!fit.converged) {
      exclusions.push(
        exclusion(
          'not-converged',
          `优化器未确认收敛（${fit.optimization.termination}）：参数未必是最优解`,
        ),
      );
    }
    if (fit.quality.status === 'invalid') {
      exclusions.push(
        exclusion('quality-invalid', fit.quality.reasons.join('；') || '拟合质量无效'),
      );
    }
    if (fit.uncertainty.identifiable === false) {
      exclusions.push(
        exclusion(
          'not-identifiable',
          '参数局部不可辨识（JᵀWJ 秩亏或严重病态），不能进入信息准则排名',
        ),
      );
    }
    // Defense in depth: the fit's own residuals must reproduce the canonical
    // observation set exactly (same n, keys and observed values).
    if (
      fit.observations.used !== canonical.n ||
      fit.metrics.n !== canonical.n ||
      fit.residuals.length !== canonical.n
    ) {
      exclusions.push(
        exclusion(
          'observation-set-inconsistent',
          `拟合使用的观测数 ${fit.observations.used}/${fit.metrics.n}/${fit.residuals.length} ≠ 共同 n=${canonical.n}`,
        ),
      );
    } else {
      const used = buildSetFromResiduals(fit);
      const cmp = compareObservationSets(canonical, used);
      if (!cmp.identical) {
        exclusions.push(exclusion('observation-set-inconsistent', describeMismatch(cmp.mismatch)));
      }
    }
    if (!(fit.metrics.sse > 0) || !Number.isFinite(fit.metrics.sse)) {
      exclusions.push(
        exclusion(
          'degenerate-sse',
          'SSE ≤ 0 或非有限：剖面高斯似然发散（完美拟合），信息准则非有限，不参与排名',
        ),
      );
    }
    warnings =
      fit.quality.status === 'suspect'
        ? [...fit.quality.reasons]
        : [...fit.warnings];
  }

  let rank: ComparisonRank;
  if (exclusions.length > 0) rank = 'excluded';
  else rank = fit && fit.quality.status === 'suspect' ? 'warned' : 'trusted';

  const criteria =
    fit && fit.metrics.n > 0 && fit.metrics.sse > 0 && Number.isFinite(fit.metrics.sse)
      ? gaussianInformationCriteria(fit.metrics.sse, fit.metrics.n, fit.metrics.p)
      : null;

  return ok({
    modelId: candidate.modelId,
    modelName: model.name,
    rank,
    exclusions,
    warnings,
    fit,
    criteria,
  });
}

/**
 * OLS multi-model comparison. Each candidate is refit on the SAME dataset with
 * the SAME confirmed initial state; only models whose valid observation set
 * equals the dataset's canonical set, that converged, are identifiable, passed
 * the scientific-quality gate and produced a finite Gaussian IC are ranked.
 *
 * Ranking metric: AICc when EVERY ranked model has a valid AICc (n−K−1 > 0),
 * otherwise AIC for ALL ranked models with an explicit fallback reason. Weights
 * are Akaike weights of the chosen metric and sum to ≈1. BIC is reported
 * separately and never mixed into the AIC/AICc weights.
 */
export function compareModels(request: ComparisonRequest): EngineResult<ModelComparisonResult> {
  const { dataset, initialState, candidates } = request;
  if (candidates.length === 0) {
    return err('FIT_CONFIG_INVALID', '至少需要一个候选模型进行比较');
  }
  if (!Number.isFinite(initialState.t0) || initialState.t0 < 0) {
    return err('INITIAL_STATE_INVALID', '初始时刻 t0 必须为有限非负数', { t0: initialState.t0 });
  }
  const dsRes = validateDataset(dataset);
  if (!dsRes.ok) return dsRes;
  const canonicalRes = collectCanonicalObservationSet(dataset);
  if (!canonicalRes.ok) return canonicalRes;
  const canonical = canonicalRes.value;

  const drafts: Draft[] = [];
  for (const candidate of candidates) {
    const draftRes = evaluateCandidate(candidate, dataset, canonical, initialState);
    if (!draftRes.ok) return draftRes;
    drafts.push(draftRes.value);
  }

  const ranked = drafts.filter((d) => d.rank !== 'excluded' && d.criteria && d.criteria.aic !== null);

  const aicVals = ranked.map((d) => d.criteria!.aic);
  const aiccVals = ranked.map((d) => d.criteria!.aicc);
  const bicVals = ranked.map((d) => d.criteria!.bic);
  const chosenMetric = chooseComparisonMetric(aiccVals);
  const metric = chosenMetric.metric;
  const metricFallbackReason = chosenMetric.fallbackReason;

  const aicRank = computeAkaikeRanking(aicVals);
  const aiccRank = computeAkaikeRanking(aiccVals);
  const bicRank = computeAkaikeRanking(bicVals);
  const chosen = metric === 'aicc' ? aiccRank : metric === 'aic' ? aicRank : null;

  // Rank index = order of the chosen criterion among ranked models (1-based).
  const order =
    metric === null
      ? []
      : ranked
          .map((d, i) => ({ i, value: (metric === 'aicc' ? d.criteria!.aicc : d.criteria!.aic)! }))
          .sort((a, b) => a.value - b.value)
          .map((o) => o.i);
  const rankIndexOf = new Map<number, number>();
  order.forEach((originalIndex, rankPos) => rankIndexOf.set(originalIndex, rankPos + 1));

  const rankedIndex = new Map<Draft, number>();
  ranked.forEach((d, i) => rankedIndex.set(d, i));

  const entries: ModelComparisonEntry[] = [];
  const excludedDrafts: Draft[] = [];
  for (const d of drafts) {
    const i = rankedIndex.get(d);
    if (i === undefined) {
      excludedDrafts.push(d);
      continue;
    }
    const deltas: ModelDeltas = {
      aic: aicRank.deltas[i],
      aicc: aiccRank.deltas[i],
      bic: bicRank.deltas[i],
    };
    entries.push({
      modelId: d.modelId,
      modelName: d.modelName,
      rank: d.rank,
      rankIndex: rankIndexOf.get(i) ?? null,
      exclusions: d.exclusions,
      warnings: d.warnings,
      fit: d.fit,
      criteria: d.criteria,
      deltas,
      weight: chosen ? chosen.weights[i] : null,
    });
  }
  entries.sort((a, b) => (a.rankIndex ?? 0) - (b.rankIndex ?? 0));
  for (const d of excludedDrafts) {
    entries.push({
      modelId: d.modelId,
      modelName: d.modelName,
      rank: 'excluded',
      rankIndex: null,
      exclusions: d.exclusions,
      warnings: d.warnings,
      fit: d.fit,
      criteria: d.criteria,
      deltas: null,
      weight: null,
    });
  }

  const notes: string[] = [
    'AIC/AICc/BIC 采用含残差方差参数的高斯似然：K = p + 1（p 为自由动力学参数，σ² 由剖面极大似然估计）。',
    'ΔAIC/ΔAICc/ΔBIC 各自相对同准则下的最小（最佳）值；BIC 单独展示，不参与 AIC/AICc 权重。',
    '信息准则的相对排名表示在当前数据与假设下哪个模型更简约，绝不等于模型为真的概率。',
    '被排除模型不参与排名与权重；有警告但可比较的模型参与排名，其警告单独展示。',
  ];
  if (metric === 'aic' && metricFallbackReason) notes.push(metricFallbackReason);

  return ok({
    assumption: COMPARISON_ASSUMPTION,
    n: canonical.n,
    species: [...canonical.species],
    observationFingerprint: canonical.fingerprint,
    initialStateFingerprint: initialFingerprint(initialState),
    entries,
    metric,
    metricFallbackReason,
    weightLabel:
      metric === 'aicc'
        ? 'AICc 权重（ΔAICc 越小权重越大）'
        : metric === 'aic'
          ? 'AIC 权重（AICc 回退，ΔAIC 越小权重越大）'
          : null,
    weightSum: chosen ? chosen.sum : null,
    notes,
  });
}
