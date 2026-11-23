import type { EngineError, SamplingDesignConfig, SamplingDesignResult } from '@/engine';
import {
  designConfigKey,
  isSamplingSourceCurrent,
  type SamplingRunProvenance,
  type SamplingSource,
} from '@/lib/samplingSource';
import { useDatasetStore } from '@/stores/datasetStore';
import { useResultsStore } from '@/stores/resultsStore';
import { useSamplingStore } from '@/stores/samplingStore';
import { SamplingClient, type SamplingWorkerFactory } from './samplingClient';

/**
 * Module-owned lifecycle for sampling-design tasks (plan §5.3/§5.4): one
 * client, monotonically increasing task ids, seven start gates, a provenance
 * snapshot frozen AFTER the gates and BEFORE begin, and an independent
 * three-layer source re-verification on done — never relying solely on a
 * future React effect for invalidation.
 */
let nextTaskId = 1;
let client: SamplingClient | null = null;

/**
 * Gate ⑦ precheck contract. Stage C injects the real samplingValidation
 * (UI bounds + grid-capacity mirror); B2 ships the injectable interface only.
 * The parameter is REQUIRED: there is no default no-op, so no production
 * start path can bypass the final precheck.
 */
export type SamplingPrecheck = (input: SamplingDesignConfig) => EngineError | null;

function handleDone(taskId: number, result: SamplingDesignResult): void {
  const s = useSamplingStore.getState();
  // Layer 1: not the active running task -> silent discard, zero store writes.
  if (s.status !== 'running' || s.taskId !== taskId) return;
  const r = useResultsStore.getState();
  const current = {
    dataset: useDatasetStore.getState().dataset,
    fit: r.fitResult,
    fitDataset: r.fitDataset,
    configKey: currentSamplingConfigKey(),
  };
  // Layer 2: task matches but the source went stale -> rejectStale (guarded),
  // idle with no result and no fabricated error.
  if (!isSamplingSourceCurrent(s.source, current)) {
    s.rejectStale(taskId);
    return;
  }
  // Layer 3: source fully current -> complete.
  s.complete(taskId, result, Date.now());
}

function ensureClient(factory?: SamplingWorkerFactory): SamplingClient {
  if (!client) {
    client = new SamplingClient(
      {
        onStarted: (taskId) => useSamplingStore.getState().markStarted(taskId),
        onDone: handleDone,
        onError: (taskId, error) => useSamplingStore.getState().fail(taskId, error, Date.now()),
      },
      factory,
    );
  }
  return client;
}

/** Math-input key of the CURRENT design configuration (model identity from the fit). */
export function currentSamplingConfigKey(): string {
  const fit = useResultsStore.getState().fitResult;
  const c = useSamplingStore.getState().config;
  return designConfigKey({
    modelId: fit ? fit.modelId : '',
    observedSpecies: c.observedSpecies,
    sigma: c.sigma,
    tRange: c.tRange,
    budget: c.budget,
    candidateCount: c.candidateCount,
    minTimeSeparation: c.minTimeSeparation,
    maxIterations: c.maxIterations,
  });
}

/** Whether the stored sampling source still matches the live stores. */
export function isSamplingSourceLive(): boolean {
  const r = useResultsStore.getState();
  return isSamplingSourceCurrent(useSamplingStore.getState().source, {
    dataset: useDatasetStore.getState().dataset,
    fit: r.fitResult,
    fitDataset: r.fitDataset,
    configKey: currentSamplingConfigKey(),
  });
}

export type StartSamplingResult = { ok: true; taskId: number } | { ok: false; error: EngineError };

/**
 * Starts a sampling design after the seven gates of plan §5.3, in order.
 * The engine input's modelId/initialState/params are anchored to the FIT
 * (never the modelStore draft). Any previous worker is terminated by the
 * client on start, so a superseded task can never deliver results.
 */
export function startSampling(
  precheck: SamplingPrecheck,
  factory?: SamplingWorkerFactory,
): StartSamplingResult {
  const store = useSamplingStore.getState();
  const r = useResultsStore.getState();
  const fit = r.fitResult;
  // Gate ①: a successful fit must exist.
  if (!fit) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '采样设计需要当前数据集的一次成功拟合结果；请先完成拟合' },
    };
  }
  // Gate ②: the optimizer must have converged.
  if (!fit.converged) {
    return {
      ok: false,
      error: { code: 'FIT_NOT_CONVERGED', message: '拟合未收敛，不能作为采样设计的名义参数；请检查模型与初值后重新拟合' },
    };
  }
  const quality = fit.quality.status;
  // Gate ③: scientifically invalid fits are rejected with their reasons.
  if (quality === 'invalid') {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: `拟合质量无效，不能用于采样设计：${fit.quality.reasons.join('；')}` },
    };
  }
  // Gate ④: suspect fits require an acknowledgment bound to THIS fit reference.
  if (quality === 'suspect' && store.suspectAcknowledgedForFit !== fit) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '该拟合存在科学疑点，须对当前拟合结果显式确认风险后方可作为名义参数' },
    };
  }
  const config = store.config;
  // Gate ⑤: every observed species needs a finite positive, explicitly
  // confirmed σ (an instrument/prior declaration, never a residual estimate).
  const blocked: string[] = [];
  for (const sp of config.observedSpecies) {
    const sigma = config.sigma[sp];
    if (
      sigma === undefined ||
      !Number.isFinite(sigma) ||
      sigma <= 0 ||
      config.sigmaConfirmed[sp] !== true
    ) {
      blocked.push(sp);
    }
  }
  if (blocked.length > 0) {
    return {
      ok: false,
      error: {
        code: 'FIT_WEIGHTS_INVALID',
        message: `以下观测物种的测量 σ 须为有限正数且已显式确认（仪器/先验声明，非残差估计）：${blocked.join('、')}`,
      },
    };
  }
  // Gate ⑥: the fit must provably originate from the current dataset.
  const dataset = useDatasetStore.getState().dataset;
  const fitDataset = r.fitDataset;
  if (!fitDataset || !dataset || fitDataset !== dataset) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '无法确认当前拟合来源于当前数据集；请对当前数据集重新拟合后再设计' },
    };
  }
  const input: SamplingDesignConfig = {
    modelId: fit.modelId,
    initialState: fit.initialState,
    params: fit.params,
    observedSpecies: config.observedSpecies,
    sigma: config.sigma,
    tRange: config.tRange,
    budget: config.budget,
    candidateCount: config.candidateCount,
    minTimeSeparation: config.minTimeSeparation,
    maxIterations: config.maxIterations,
  };
  // Gate ⑦: injected precheck (Stage C supplies the real samplingValidation).
  const precheckError = precheck(input);
  if (precheckError) return { ok: false, error: precheckError };

  // Gates passed: freeze the provenance snapshot BEFORE begin. Later UI
  // confirmation flips can never mutate what this run actually started with.
  const provenance: SamplingRunProvenance = Object.freeze({
    suspectAcknowledged: store.suspectAcknowledgedForFit === fit,
    sigmaConfirmed: Object.freeze({ ...config.sigmaConfirmed }),
    fitQualityStatus: quality,
    fitConverged: fit.converged,
    datasetId: dataset.id,
    datasetName: dataset.name,
    datasetSynthetic: dataset.synthetic,
    fitDatasetId: fitDataset.id,
  });
  const source: SamplingSource = {
    dataset,
    fit,
    configKey: currentSamplingConfigKey(),
    provenance,
  };
  const taskId = nextTaskId++;
  const c = ensureClient(factory);
  useSamplingStore.getState().begin(taskId, source, Date.now());
  c.start(taskId, input);
  return { ok: true, taskId };
}

/** Real cancellation: terminates the worker thread; no result, not a failure. */
export function cancelSampling(): void {
  if (useSamplingStore.getState().status !== 'running') return;
  client?.cancel();
  useSamplingStore.getState().cancel(Date.now());
}

/** Unmount cleanup; idle-safe no-op when nothing is running. */
export function disposeSampling(): void {
  client?.dispose();
  client = null;
  if (useSamplingStore.getState().status === 'running') {
    useSamplingStore.getState().cancel(Date.now());
  }
}

export function activeSamplingTaskId(): number | null {
  return client?.runningTaskId ?? null;
}