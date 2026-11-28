import {
  getModel,
  type EngineError,
  type ProfileLikelihoodConfig,
  type ProfileLikelihoodResult,
} from '@/engine';
import { fitConfigKey } from '@/lib/bootstrapSource';
import { isProfileSourceCurrent, type ProfileSource, type ProfileSourceCheck } from '@/lib/profileSource';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useProfileStore } from '@/stores/profileStore';
import { useResultsStore } from '@/stores/resultsStore';
import { ProfileClient, type ProfileWorkerFactory } from './profileClient';

let nextTaskId = 1;
let client: ProfileClient | null = null;

function currentConfigKey(): string {
  const model = useModelStore.getState();
  const fit = useResultsStore.getState().fitResult;
  return fitConfigKey({
    modelId: model.selectedModelId,
    bounds: model.bounds,
    weightMode: model.weightMode,
    speciesSigma: model.speciesSigma,
    fitInitialParams: model.fitInitialParams,
    ic: fit ? fit.initialState : null,
  });
}

function currentSourceCheck(): ProfileSourceCheck {
  const config = useProfileStore.getState().config;
  return {
    dataset: useDatasetStore.getState().dataset,
    fit: useResultsStore.getState().fitResult,
    configKey: currentConfigKey(),
    parameter: config.parameter,
    confidence: config.confidence,
    gridPoints: config.gridPoints,
  };
}

export function isProfileSourceLive(): boolean {
  return isProfileSourceCurrent(useProfileStore.getState().source, currentSourceCheck());
}

function handleDone(taskId: number, result: ProfileLikelihoodResult): void {
  const state = useProfileStore.getState();
  if (state.status !== 'running' || state.taskId !== taskId) return;
  if (!isProfileSourceCurrent(state.source, currentSourceCheck())) {
    state.rejectStale(taskId);
    return;
  }
  state.complete(taskId, result, Date.now());
}

function handleError(taskId: number, error: EngineError): void {
  const state = useProfileStore.getState();
  if (state.status !== 'running' || state.taskId !== taskId) return;
  if (!isProfileSourceCurrent(state.source, currentSourceCheck())) {
    state.rejectStale(taskId);
    return;
  }
  state.fail(taskId, error, Date.now());
}

function ensureClient(factory?: ProfileWorkerFactory): ProfileClient {
  if (!client) {
    client = new ProfileClient(
      {
        onProgress: (taskId, completed, total) =>
          useProfileStore.getState().reportProgress(taskId, completed, total),
        onDone: handleDone,
        onError: handleError,
      },
      factory,
    );
  }
  return client;
}

export type StartProfileResult = { ok: true; taskId: number } | { ok: false; error: EngineError };

function buildGrid(
  lower: number,
  upper: number,
  count: number,
  logScale: boolean,
): number[] | null {
  if (!Number.isInteger(count) || count < 9 || count > 201) return null;
  if (logScale && lower <= 0) return null;
  const lo = logScale ? Math.log(lower) : lower;
  const hi = logScale ? Math.log(upper) : upper;
  return Array.from({ length: count }, (_, index) => {
    const value = lo + ((hi - lo) * index) / (count - 1);
    return logScale ? Math.exp(value) : value;
  });
}

export function startProfile(factory?: ProfileWorkerFactory): StartProfileResult {
  const dataset = useDatasetStore.getState().dataset;
  const results = useResultsStore.getState();
  const fit = results.fitResult;
  const config = useProfileStore.getState().config;
  if (!dataset || !fit) {
    return { ok: false, error: { code: 'FIT_CONFIG_INVALID', message: 'Profile Likelihood 需要当前数据集的一次成功拟合结果' } };
  }
  if (results.fitDataset !== dataset) {
    return {
      ok: false,
      error: {
        code: 'PROFILE_INPUT_MISMATCH',
        message: '当前拟合结果并非由当前数据集生成；请重新拟合后再执行 Profile Likelihood',
      },
    };
  }
  if (!fit.converged) {
    return { ok: false, error: { code: 'FIT_NOT_CONVERGED', message: '原始拟合未收敛，不能作为剖面似然基准' } };
  }
  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) return { ok: false, error: modelRes.error };
  const parameter = modelRes.value.parameters.find((spec) => spec.id === config.parameter);
  if (!parameter || !Object.prototype.hasOwnProperty.call(fit.uncertainty.params, config.parameter)) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '请选择原始拟合中的一个自由参数进行剖面分析' },
    };
  }
  const bounds = fit.boundsUsed[parameter.id];
  const grid = buildGrid(bounds[0], bounds[1], config.gridPoints, parameter.logScale === true);
  if (!grid) {
    return {
      ok: false,
      error: { code: 'FIT_CONFIG_INVALID', message: '网格点数必须为 9–201 的整数，且对数参数下界必须为正数' },
    };
  }
  const input: ProfileLikelihoodConfig = {
    dataset,
    fit,
    parameter: parameter.id,
    grid,
    confidence: config.confidence,
  };
  const source: ProfileSource = Object.freeze({
    dataset,
    fit,
    configKey: currentConfigKey(),
    parameter: config.parameter,
    confidence: config.confidence,
    gridPoints: config.gridPoints,
  });
  const taskId = nextTaskId++;
  const worker = ensureClient(factory);
  useProfileStore.getState().begin(taskId, source, grid.length, Date.now());
  worker.start(taskId, input);
  return { ok: true, taskId };
}

export function cancelProfile(): void {
  if (useProfileStore.getState().status !== 'running') return;
  client?.cancel();
  useProfileStore.getState().cancel(Date.now());
}

export function disposeProfile(): void {
  client?.dispose();
  client = null;
  if (useProfileStore.getState().status === 'running') {
    useProfileStore.getState().cancel(Date.now());
  }
}

export function activeProfileTaskId(): number | null {
  return client?.runningTaskId ?? null;
}
