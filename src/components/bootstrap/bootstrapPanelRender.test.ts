/**
 * F4 render-time stale-result guard — regression test.
 *
 * Reproduces the real lifecycle with a SERVER render: `renderToStaticMarkup`
 * never runs effects, so every `render()` below is exactly "the first render
 * after (re)mount, before the source-validity effect executes". The panel must
 * already hide a completed result whose stored source no longer matches the
 * live dataset/fit/config on that very first frame — no effect, timer, or
 * deferred render involved.
 *
 * Why the store hooks are mocked: zustand v5 passes `getServerSnapshot =
 * getInitialState` to `useSyncExternalStore`, so under server rendering a real
 * store renders its CREATION-TIME state and ignores test-time `setState`. To
 * observe a completed-but-stale state during SSR we replace only the four store
 * hook modules with selectors over a mutable plain object. Everything the panel
 * actually renders — the real `isBootstrapSourceCurrent` comparator, the real
 * `fitConfigKey`, the real gating JSX and child components — is unchanged.
 * The real store <-> panel wiring is covered by the required browser acceptance
 * item "dataset-change hides old result".
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bootstrapUncertainty,
  firstOrderDecay,
  fitModel,
  generateSyntheticDataset,
  type BootstrapResult,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';
import { fitConfigKey, type BootstrapSource } from '@/lib/bootstrapSource';
import BootstrapPanel from './BootstrapPanel';

const h = vi.hoisted(() => {
  type Rec = Record<string, unknown>;
  const state: Rec = {};
  const select = (selector: (s: Rec) => unknown) => selector(state);
  return { state, select };
});

vi.mock('@/stores/datasetStore', () => ({ useDatasetStore: h.select }));
vi.mock('@/stores/resultsStore', () => ({ useResultsStore: h.select }));
vi.mock('@/stores/modelStore', () => ({ useModelStore: h.select }));
vi.mock('@/stores/bootstrapStore', () => ({
  useBootstrapStore: Object.assign(h.select, { getState: () => h.state }),
}));
// The panel only reaches the worker manager from event handlers / effects,
// neither of which run under a static server render; stub it for isolation.
vi.mock('@/workers/bootstrapManager', () => ({
  startBootstrap: () => ({ ok: false, error: { code: 'mock', message: 'mock' } }),
  cancelBootstrap: () => {},
  disposeBootstrap: () => {},
}));

const IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const RESULT_MARKER = '统计假设与局限'; // BootstrapResults-only card title
const RELIABILITY_MARKER = 'Reliability';
const SE_COLUMN_MARKER = 'Bootstrap SE'; // BootstrapResults table column
const STALE_MARKER = '旧 Bootstrap 结果与当前数据/拟合不再匹配，已隐藏';

let dsOld: ExperimentDataset;
let fitOld: FitResult;
let result: BootstrapResult;
let key: string;
let source: BootstrapSource;

function makeData(seed = 3): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, IC, [0.1], {
    name: 'panel-render-test',
    tGrid: Array.from({ length: 11 }, (_, i) => i),
    noiseSd: 0.01,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(ds: ExperimentDataset): FitResult {
  const res = fitModel(ds, { modelId: 'first-order-decay', initialState: IC });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

/** Mirrors the baseline mock model-store defaults so source.configKey matches the live render. */
function configKeyFor(f: FitResult): string {
  return fitConfigKey({
    modelId: 'first-order-decay',
    bounds: {},
    weightMode: 'ols',
    speciesSigma: {},
    fitInitialParams: {},
    ic: f.initialState,
  });
}

function render(): string {
  return renderToStaticMarkup(createElement(BootstrapPanel));
}

/** Reset the mutable mock store to a clean baseline before each test. */
function resetState(): void {
  for (const k of Object.keys(h.state)) delete h.state[k];
  Object.assign(h.state, {
    dataset: null,
    fitResult: null,
    selectedModelId: 'first-order-decay',
    bounds: {},
    weightMode: 'ols',
    speciesSigma: {},
    fitInitialParams: {},
    status: 'idle',
    taskId: null,
    progress: null,
    result: null,
    error: null,
    source: null,
    config: { method: 'parametric', nResamples: 200, seed: 2026, confidence: 0.95, includeBca: true },
    startedAt: null,
    finishedAt: null,
    setConfig: () => {},
    invalidate: () => {},
  });
}

function setLive(dataset: ExperimentDataset, f: FitResult): void {
  h.state.dataset = dataset;
  h.state.fitResult = f;
}

function setCompleted(r: BootstrapResult, src: BootstrapSource): void {
  h.state.status = 'completed';
  h.state.taskId = 1;
  h.state.result = r;
  h.state.source = src;
  h.state.startedAt = 1;
  h.state.finishedAt = 2;
}

describe('BootstrapPanel render-time stale-result guard (F4)', () => {
  beforeAll(() => {
    dsOld = makeData();
    fitOld = fit(dsOld);
    const run = bootstrapUncertainty({
      dataset: dsOld,
      fit: fitOld,
      config: { method: 'parametric', nResamples: 20, seed: 2026, confidence: 0.9, minSuccessful: 5 },
    });
    if (!run.ok) throw new Error(run.error.message);
    result = run.value;
    key = configKeyFor(fitOld);
    source = { dataset: dsOld, fit: fitOld, configKey: key };
  });

  beforeEach(resetState);

  it('shows the completed result while the source still matches (positive control)', () => {
    setLive(dsOld, fitOld);
    setCompleted(result, source);
    const html = render();
    expect(html).toContain(RESULT_MARKER);
    expect(html).toContain(RELIABILITY_MARKER);
    expect(html).not.toContain(STALE_MARKER);
  });

  it('hides the result on the FIRST remount render after the dataset is replaced (no effect needed)', () => {
    setLive(dsOld, fitOld);
    setCompleted(result, source);
    expect(render()).toContain(RESULT_MARKER);

    // Replace the dataset with a NEW object reference, exactly like a re-import.
    // No effect / invalidation runs — renderToStaticMarkup never runs effects.
    const dsNew: ExperimentDataset = { ...dsOld, id: `${dsOld.id}-new` };
    h.state.dataset = dsNew;

    const html = render();
    expect(html).not.toContain(RESULT_MARKER);
    expect(html).not.toContain(RELIABILITY_MARKER);
    expect(html).not.toContain(SE_COLUMN_MARKER);
    expect(html).toContain(STALE_MARKER);
  });

  it('hides the result when the fit object is replaced (refit)', () => {
    setLive(dsOld, fitOld);
    setCompleted(result, source);

    const fitNew: FitResult = { ...fitOld };
    h.state.fitResult = fitNew;

    const html = render();
    expect(html).not.toContain(RESULT_MARKER);
    expect(html).not.toContain(RELIABILITY_MARKER);
    expect(html).toContain(STALE_MARKER);
  });

  it('hides the result when the fit config key changes (e.g. weighting mode)', () => {
    setLive(dsOld, fitOld);
    setCompleted(result, source);

    h.state.weightMode = 'wls'; // configKey differs -> source stale

    const html = render();
    expect(html).not.toContain(RESULT_MARKER);
    expect(html).toContain(STALE_MARKER);
  });

  it('does not show the stale notice while a run is active (only completed is gated)', () => {
    setLive(dsOld, fitOld);
    // A running task holds no result; the stale notice is completed-only.
    h.state.status = 'running';
    h.state.taskId = 2;
    h.state.result = null;
    h.state.source = source;
    h.state.progress = { completed: 1, total: 10 };
    h.state.startedAt = 1;

    const html = render();
    expect(html).not.toContain(STALE_MARKER);
    expect(html).not.toContain(RESULT_MARKER);
  });
});
