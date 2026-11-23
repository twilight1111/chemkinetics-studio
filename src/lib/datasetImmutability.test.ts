/**
 * P4-3 Stage C (plan §7 row #2): dataset immutability guards. The reference
 * identity semantics of the whole sampling-design invalidation chain rely on
 * datasets being replaced, never mutated in place. These tests pin the audited
 * convention: parseCsv produces fresh deep-equal objects per parse; preset
 * reload keeps the module reference; runFit/runPreview/exports/chart option
 * builders/resampling never mutate their inputs. No Object.freeze is added
 * anywhere — the convention is verified, not enforced by freezing.
 * File location: this suite spans engine + stores + chart layers, so it lives
 * in src/lib alongside other cross-layer tests (bootstrapSource.test.ts);
 * src/engine/** is barred by ESLint from importing stores/components.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bootstrapUncertainty,
  datasetToCsv,
  estimateNoiseScale,
  fitModel,
  fitResidualsToCsv,
  fitResultToJson,
  parseCsv,
  simulateReplicateDataset,
  type FitResult,
} from '@/engine';
import {
  bootstrapHistogramOption,
  bootstrapScatterOption,
  successfulPairs,
  successfulValues,
} from '@/components/charts/bootstrapChartOptions';
import { samplingTimesChartOption } from '@/components/charts/samplingChartOptions';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { loadPreset, runFit, runOneClickDemo, runPreview } from '@/stores/actions';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;
const foundDemo = PRESET_DATASETS.find((p) => p.id === 'demo-ab');
if (!foundDemo) throw new Error('demo-ab missing');
const demoPreset = foundDemo;
const foundAbc = PRESET_DATASETS.find((p) => p.id === 'preset-abc');
if (!foundAbc) throw new Error('preset-abc missing');
const abcPreset = foundAbc;

const CSV_TEXT = [
  '# time_unit=s',
  '# concentration_unit=mol/L',
  'time,A,B',
  '0,1,0',
  '10,0.37,0.63',
  '20,0.135,0.865',
].join('\n');

const CSV_OPTIONS = { name: 'immutability', timeUnit: 's', concentrationUnit: 'mol/L' } as const;

function realFit(preset: typeof cleanPreset): FitResult {
  const res = fitModel(preset.dataset, {
    modelId: preset.modelId,
    initialState: preset.initialState,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

afterEach(() => {
  vi.useRealTimers();
  useDatasetStore.getState().clear();
  useResultsStore.getState().clear();
});

describe('parseCsv: fresh references, deep-equal content', () => {
  it('parsing the same CSV twice yields different references with identical content', () => {
    // id/importedAt are timestamp-derived; freeze the clock so content
    // equality is exact and the test pins structure, not timing luck.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const a = parseCsv(CSV_TEXT, CSV_OPTIONS);
    const b = parseCsv(CSV_TEXT, CSV_OPTIONS);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value).not.toBe(b.value);
    expect(a.value.points).not.toBe(b.value.points);
    expect(a.value.points[0]).not.toBe(b.value.points[0]);
    expect(a.value.species).not.toBe(b.value.species);
    expect(a.value).toEqual(b.value);
  });

  it('mutating one parse result never leaks into another parse', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const a = parseCsv(CSV_TEXT, CSV_OPTIONS);
    const b = parseCsv(CSV_TEXT, CSV_OPTIONS);
    if (!a.ok || !b.ok) throw new Error('parse failed');
    const before = structuredClone(b.value);
    a.value.points[0].concentrations.A = 999;
    a.value.species.push('X');
    expect(b.value).toEqual(before);
  });
});

describe('preset reload: module reference identity is a fact, not a copy', () => {
  it('reloading the same preset keeps the exact module dataset reference', () => {
    loadPreset(cleanPreset);
    const first = useDatasetStore.getState().dataset;
    expect(first).toBe(cleanPreset.dataset);
    loadPreset(cleanPreset);
    expect(useDatasetStore.getState().dataset).toBe(first);
    // The convention is audited, not enforced: no freeze is added.
    expect(Object.isFrozen(cleanPreset.dataset)).toBe(false);
    expect(Object.isFrozen(cleanPreset.dataset.points)).toBe(false);
  });

  it('loading a different preset switches to that preset module reference', () => {
    loadPreset(cleanPreset);
    loadPreset(abcPreset);
    expect(useDatasetStore.getState().dataset).toBe(abcPreset.dataset);
    expect(useDatasetStore.getState().dataset).not.toBe(cleanPreset.dataset);
  });
});

describe('runPreview / runFit / demo: no in-place dataset mutation', () => {
  it('runPreview and runFit leave the dataset deep-equal and reference-identical', () => {
    loadPreset(cleanPreset);
    useModelStore.getState().setConfirmedInitialState(DEMO_INITIAL_STATE);
    const dataset = useDatasetStore.getState().dataset;
    if (!dataset) throw new Error('no dataset');
    const snapshot = structuredClone(dataset);
    runPreview();
    runFit();
    expect(useDatasetStore.getState().dataset).toBe(cleanPreset.dataset);
    expect(dataset).toEqual(snapshot);
    const r = useResultsStore.getState();
    expect(r.fitResult).not.toBeNull();
    expect(r.fitDataset).toBe(dataset);
  });

  it('engine fitModel does not mutate the dataset either', () => {
    const snapshot = structuredClone(cleanPreset.dataset);
    realFit(cleanPreset);
    expect(cleanPreset.dataset).toEqual(snapshot);
  });

  it('runOneClickDemo leaves the preset dataset untouched', () => {
    const snapshot = structuredClone(demoPreset.dataset);
    const error = runOneClickDemo(demoPreset);
    expect(error).toBeNull();
    expect(useDatasetStore.getState().dataset).toBe(demoPreset.dataset);
    expect(demoPreset.dataset).toEqual(snapshot);
  });
});

describe('exports: no input mutation', () => {
  it('datasetToCsv / fitResultToJson / fitResidualsToCsv preserve dataset and fit', () => {
    const fit = realFit(cleanPreset);
    const dsSnapshot = structuredClone(cleanPreset.dataset);
    const fitSnapshot = structuredClone(fit);
    expect(datasetToCsv(cleanPreset.dataset)).toContain('time,A,B');
    expect(fitResultToJson(fit, cleanPreset.dataset)).toContain('first-order-decay');
    expect(fitResidualsToCsv(fit)).toContain('t,species,observed,predicted,residual');
    expect(cleanPreset.dataset).toEqual(dsSnapshot);
    expect(fit).toEqual(fitSnapshot);
  });
});

describe('chart option builders: no input mutation', () => {
  it('sampling chart options preserve the dataset and fit they read from', () => {
    const fit = realFit(cleanPreset);
    const dsSnapshot = structuredClone(cleanPreset.dataset);
    const fitSnapshot = structuredClone(fit);
    const points = cleanPreset.dataset.points;
    const first = points[0];
    const last = points[points.length - 1];
    if (!first || !last) throw new Error('empty dataset');
    samplingTimesChartOption({
      optimizedTimes: [0, 10, 60],
      baselineTimes: [0, 20, 40, 60],
      dataDomain: [first.t, last.t],
      curve: {
        t: fit.fittedCurve.t,
        y: fit.fittedCurve.y,
        species: ['A', 'B'],
        label: '拟合',
      },
      timeUnit: cleanPreset.dataset.units.time,
    });
    expect(cleanPreset.dataset).toEqual(dsSnapshot);
    expect(fit).toEqual(fitSnapshot);
  });

  it('bootstrap histogram/scatter builders preserve the bootstrap result and dataset', () => {
    const fit = realFit(cleanPreset);
    const dsSnapshot = structuredClone(cleanPreset.dataset);
    const res = bootstrapUncertainty({
      dataset: cleanPreset.dataset,
      fit,
      config: { method: 'parametric', nResamples: 30, seed: 42 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Bootstrap resampling itself must not touch the original dataset.
    expect(cleanPreset.dataset).toEqual(dsSnapshot);
    const resultSnapshot = structuredClone(res.value);
    const stats = res.value.parameters[0];
    if (!stats) throw new Error('no parameter stats');
    bootstrapHistogramOption(
      stats,
      successfulValues(res.value, stats.id),
      res.value.reliability.status,
    );
    expect(res.value).toEqual(resultSnapshot);

    const abcFit = realFit(abcPreset);
    const abcRes = bootstrapUncertainty({
      dataset: abcPreset.dataset,
      fit: abcFit,
      config: { method: 'parametric', nResamples: 30, seed: 7 },
    });
    expect(abcRes.ok).toBe(true);
    if (!abcRes.ok) return;
    const [p0, p1] = abcRes.value.parameters;
    if (!p0 || !p1) throw new Error('need two parameters');
    const abcSnapshot = structuredClone(abcRes.value);
    bootstrapScatterOption(p0, p1, successfulPairs(abcRes.value, p0.id, p1.id));
    expect(abcRes.value).toEqual(abcSnapshot);
  });
});

describe('resample: no input mutation', () => {
  it('simulateReplicateDataset returns a fresh dataset without touching inputs', () => {
    const fit = realFit(demoPreset);
    const noise = estimateNoiseScale(fit);
    expect(noise).not.toBeNull();
    if (!noise) return;
    const dsSnapshot = structuredClone(demoPreset.dataset);
    const fitSnapshot = structuredClone(fit);
    const noiseSnapshot = structuredClone(noise);
    const replicate = simulateReplicateDataset(demoPreset.dataset, fit, noise, 123);
    expect(replicate).not.toBe(demoPreset.dataset);
    expect(replicate.points).not.toBe(demoPreset.dataset.points);
    expect(demoPreset.dataset).toEqual(dsSnapshot);
    expect(fit).toEqual(fitSnapshot);
    expect(noise).toEqual(noiseSnapshot);
  });
});