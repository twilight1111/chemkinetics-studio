import type { BootstrapInput, EngineError } from '@/engine';
import { fitConfigKey, isBootstrapSourceCurrent, type BootstrapSource } from '@/lib/bootstrapSource';
import { useBootstrapStore } from '@/stores/bootstrapStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import { BootstrapClient, type WorkerFactory } from './bootstrapClient';

/**
 * Module-owned lifecycle for bootstrap tasks: one client, monotonically
 * increasing task ids, store-guarded callbacks. Components never touch the
 * worker directly; unmount cleanup goes through disposeBootstrap().
 */
let nextTaskId = 1;
let client: BootstrapClient | null = null;

function ensureClient(factory?: WorkerFactory): BootstrapClient {
  if (!client) {
    client = new BootstrapClient(
      {
        onProgress: (taskId, completed, total) =>
          useBootstrapStore.getState().reportProgress(taskId, completed, total),
        onDone: (taskId, result) => useBootstrapStore.getState().complete(taskId, result, Date.now()),
        onError: (taskId, error) => useBootstrapStore.getState().fail(taskId, error, Date.now()),
      },
      factory,
    );
  }
  return client;
}

/** Config key of the CURRENT model/fit configuration (IC taken from the fit). */
export function currentBootstrapConfigKey(): string {
  const m = useModelStore.getState();
  const fit = useResultsStore.getState().fitResult;
  return fitConfigKey({
    modelId: m.selectedModelId,
    bounds: m.bounds,
    weightMode: m.weightMode,
    speciesSigma: m.speciesSigma,
    fitInitialParams: m.fitInitialParams,
    ic: fit ? fit.initialState : null,
  });
}

/** Whether the stored bootstrap source still matches the live stores. */
export function isBootstrapSourceLive(): boolean {
  const s = useBootstrapStore.getState();
  return isBootstrapSourceCurrent(s.source, {
    dataset: useDatasetStore.getState().dataset,
    fit: useResultsStore.getState().fitResult,
    configKey: currentBootstrapConfigKey(),
  });
}

export type StartBootstrapResult = { ok: true; taskId: number } | { ok: false; error: EngineError };

/**
 * Starts a parametric bootstrap for the current dataset + fit. Any previous
 * worker is terminated first, so an in-flight old task can never deliver
 * results over the new one. Config validation is done by the engine itself.
 */
export function startBootstrap(factory?: WorkerFactory): StartBootstrapResult {
  const dataset = useDatasetStore.getState().dataset;
  const fit = useResultsStore.getState().fitResult;
  if (!dataset || !fit) {
    return {
      ok: false,
      error: {
        code: 'FIT_CONFIG_INVALID',
        message: 'Bootstrap 需要当前数据集的一次成功拟合结果；请先完成拟合',
      },
    };
  }
  const ui = useBootstrapStore.getState().config;
  const input: BootstrapInput = {
    dataset,
    fit,
    config: {
      method: 'parametric',
      nResamples: ui.nResamples,
      seed: ui.seed,
      confidence: ui.confidence,
      includeBca: ui.includeBca,
    },
  };
  const source: BootstrapSource = { dataset, fit, configKey: currentBootstrapConfigKey() };
  const taskId = nextTaskId++;
  const c = ensureClient(factory);
  // Unified total: bootstrap replicates plus one jackknife refit per used
  // observation. The engine reports the same total from its own callback.
  const total = ui.nResamples + (ui.includeBca ? fit.residuals.length : 0);
  useBootstrapStore.getState().begin(taskId, source, total, Date.now());
  c.start(taskId, input);
  return { ok: true, taskId };
}

/** Real cancellation: terminates the worker thread; no result, not a failure. */
export function cancelBootstrap(): void {
  if (useBootstrapStore.getState().status !== 'running') return;
  client?.cancel();
  useBootstrapStore.getState().cancel(Date.now());
}

/** Unmount cleanup; idle-safe no-op when nothing is running. */
export function disposeBootstrap(): void {
  client?.dispose();
  client = null;
  if (useBootstrapStore.getState().status === 'running') {
    useBootstrapStore.getState().cancel(Date.now());
  }
}

export function activeBootstrapTaskId(): number | null {
  return client?.runningTaskId ?? null;
}