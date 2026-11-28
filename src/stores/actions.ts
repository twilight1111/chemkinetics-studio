import {
  checkObservationsForModel,
  fitModel,
  getModel,
  solveOde,
  toInternalError,
  type EngineError,
  type SpeciesErrorModel,
  type WeightConfig,
} from '@/engine';
import type { PresetDataset } from '@/presets/datasets';
import { useDatasetStore } from './datasetStore';
import { DEFAULT_SIGMA, useModelStore } from './modelStore';
import { useResultsStore } from './resultsStore';

function uiError(code: EngineError['code'], message: string): EngineError {
  return { code, message };
}

/** Numerical preview curve from the user-confirmed initial state and current parameters. */
export function runPreview(): void {
  const { dataset } = useDatasetStore.getState();
  const { selectedModelId, params, bounds } = useModelStore.getState();
  const { setPreview } = useResultsStore.getState();

  if (!dataset) {
    setPreview(null, uiError('DATA_EMPTY', '请先导入 CSV 或选择示例数据'));
    return;
  }
  const ic = useModelStore.getState().getConfirmedInitialState();
  if (!ic) {
    setPreview(
      null,
      uiError('INITIAL_STATE_INVALID', '请先在初始状态面板显式确认 t₀ 与各物种初始浓度（须为有限非负数值）'),
    );
    return;
  }
  const modelRes = getModel(selectedModelId);
  if (!modelRes.ok) {
    setPreview(null, modelRes.error);
    return;
  }
  const model = modelRes.value;
  const obsRes = checkObservationsForModel(dataset, model, ic);
  if (!obsRes.ok) {
    setPreview(null, obsRes.error);
    return;
  }

  const paramValues: number[] = [];
  for (const spec of model.parameters) {
    const value = params[spec.id] ?? spec.initial;
    const [lo, hi] = bounds[spec.id] ?? [spec.lower, spec.upper];
    if (!Number.isFinite(value) || value < lo || value > hi) {
      setPreview(
        null,
        uiError('PARAM_OUT_OF_BOUNDS', `参数 ${spec.id}=${value} 超出范围 [${lo}, ${hi}]`),
      );
      return;
    }
    paramValues.push(value);
  }

  const tEnd = dataset.points[dataset.points.length - 1].t;
  const n = 201;
  const tEval = Array.from({ length: n }, (_, i) => ic.t0 + ((tEnd - ic.t0) * i) / (n - 1));
  const res = solveOde(
    {
      rhs: model.rhs,
      t0: ic.t0,
      y0: model.species.map((sp) => ic.values[sp]),
      params: paramValues,
    },
    { method: 'dopri5', tEval, rtol: 1e-8, atol: 1e-10 },
  );
  if (res.ok) setPreview(res.value, null);
  else setPreview(null, res.error);
}

/** Load a preset as a suggestion: initial state is prefilled but NOT confirmed. */
export function loadPreset(preset: PresetDataset): void {
  useResultsStore.getState().clear();
  useDatasetStore.getState().setDataset(preset.dataset);
  const ms = useModelStore.getState();
  ms.selectModel(preset.modelId);
  ms.prefillFromData(preset.dataset);
}

/**
 * One-click simulated experiment: known-truth IC and parameters, preview curve,
 * then fit. Returns null on full success, or the concrete error that blocked it
 * (the caller decides whether to navigate).
 */
export function runOneClickDemo(preset: PresetDataset): EngineError | null {
  useResultsStore.getState().clear();
  useDatasetStore.getState().setDataset(preset.dataset);
  const ms = useModelStore.getState();
  ms.selectModel(preset.modelId);
  ms.setParams(preset.trueParams);
  ms.setConfirmedInitialState(preset.initialState);
  runPreview();
  runFit();
  const { previewError, fitError } = useResultsStore.getState();
  return fitError ?? previewError ?? null;
}

/** Bounded least-squares fit (OLS or user-declared WLS). Requires a confirmed IC. */
export function runFit(): void {
  const { dataset } = useDatasetStore.getState();
  const { selectedModelId, bounds, fitInitialParams, weightMode, speciesSigma } = useModelStore.getState();
  const { setFitResult } = useResultsStore.getState();

  if (!dataset) {
    setFitResult(null, uiError('DATA_EMPTY', '请先导入 CSV 或选择示例数据'));
    return;
  }
  const ic = useModelStore.getState().getConfirmedInitialState();
  if (!ic) {
    setFitResult(
      null,
      uiError('INITIAL_STATE_INVALID', '请先在初始状态面板显式确认 t₀ 与各物种初始浓度（须为有限非负数值）'),
    );
    return;
  }
  let weights: WeightConfig | undefined;
  if (weightMode === 'wls') {
    const modelRes = getModel(selectedModelId);
    if (!modelRes.ok) {
      setFitResult(null, modelRes.error);
      return;
    }
    const bySpecies: Record<string, SpeciesErrorModel> = {};
    for (const sp of modelRes.value.species) {
      if (!dataset.species.includes(sp)) continue;
      bySpecies[sp] = { kind: 'absolute', sigma: speciesSigma[sp] ?? DEFAULT_SIGMA };
    }
    weights = { mode: 'wls', bySpecies };
  }
  // fitModel reports illegal input, non-identifiability and non-convergence as
  // EngineResult failures with their own codes; those pass through unchanged and
  // are never misreported as a crash. Only a genuine unhandled throw (e.g. a
  // model's numerical-stability guard) is caught here and surfaced with the same
  // internal-error semantics the workers use, so the synchronous and worker
  // paths stay consistent and the UI never crashes on a thrown exception.
  try {
    const res = fitModel(dataset, {
      modelId: selectedModelId,
      initialState: ic,
      bounds,
      weights,
      optimizer: { initialParams: fitInitialParams },
    });
    if (res.ok) setFitResult(res.value, null, dataset);
    else setFitResult(null, res.error);
  } catch (e) {
    setFitResult(null, toInternalError(e));
  }
}