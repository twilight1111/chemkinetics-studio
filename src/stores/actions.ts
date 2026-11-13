import {
  checkObservationsForModel,
  fitModel,
  getModel,
  solveOde,
  validateInitialState,
  type EngineError,
  type InitialState,
} from '@/engine';
import type { PresetDataset } from '@/presets/datasets';
import { useDatasetStore } from './datasetStore';
import { useModelStore } from './modelStore';
import { useResultsStore } from './resultsStore';

function uiError(code: EngineError['code'], message: string): EngineError {
  return { code, message };
}

/** Numerical preview curve from the user-confirmed initial state and current parameters. */
export function runPreview(): void {
  const { dataset } = useDatasetStore.getState();
  const { selectedModelId, initialState, params, bounds } = useModelStore.getState();
  const { setPreview } = useResultsStore.getState();

  if (!dataset) {
    setPreview(null, uiError('DATA_EMPTY', '请先导入 CSV 或选择示例数据'));
    return;
  }
  if (!initialState.confirmed) {
    setPreview(
      null,
      uiError('INITIAL_STATE_INVALID', '请先在初始状态面板显式确认 t₀ 与各物种初始浓度'),
    );
    return;
  }
  const modelRes = getModel(selectedModelId);
  if (!modelRes.ok) {
    setPreview(null, modelRes.error);
    return;
  }
  const model = modelRes.value;
  const ic: InitialState = { t0: initialState.t0, values: initialState.values };
  const icRes = validateInitialState(model, ic);
  if (!icRes.ok) {
    setPreview(null, icRes.error);
    return;
  }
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

/** Bounded single-parameter fit (P1-D). Requires a user-confirmed initial state. */
export function runFit(): void {
  const { dataset } = useDatasetStore.getState();
  const { selectedModelId, initialState, bounds } = useModelStore.getState();
  const { setFitResult } = useResultsStore.getState();

  if (!dataset) {
    setFitResult(null, uiError('DATA_EMPTY', '请先导入 CSV 或选择示例数据'));
    return;
  }
  if (!initialState.confirmed) {
    setFitResult(
      null,
      uiError('INITIAL_STATE_INVALID', '请先在初始状态面板显式确认 t₀ 与各物种初始浓度'),
    );
    return;
  }
  const res = fitModel(dataset, {
    modelId: selectedModelId,
    initialState: { t0: initialState.t0, values: initialState.values },
    bounds,
  });
  if (res.ok) setFitResult(res.value, null);
  else setFitResult(null, res.error);
}