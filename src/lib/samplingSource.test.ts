/**
 * P4-3 B2 (plan §7 row #8): designConfigKey math-input semantics and
 * isSamplingSourceCurrent reference identity. Key order independence; σ
 * VALUES in the key; sigmaConfirmed / suspectAcknowledged / provenance out of
 * the key; fitDataset dimension; confirmation flips never invalidate a source.
 * Fit fixtures are real deterministic fitModel outputs.
 */
import { describe, expect, it } from 'vitest';
import { fitModel, type ExperimentDataset, type FitResult } from '@/engine';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import type { SamplingUiConfig } from '@/stores/samplingStore';
import {
  designConfigKey,
  isSamplingSourceCurrent,
  type DesignConfigKeyInput,
  type SamplingRunProvenance,
  type SamplingSource,
} from './samplingSource';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;
const foundAbc = PRESET_DATASETS.find((p) => p.id === 'preset-abc');
if (!foundAbc) throw new Error('preset-abc missing');
const abcPreset = foundAbc;

function realFit(): FitResult {
  const res = fitModel(cleanPreset.dataset, {
    modelId: 'first-order-decay',
    initialState: DEMO_INITIAL_STATE,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const fit = realFit();
const dsA = cleanPreset.dataset;
const dsB = abcPreset.dataset;

const baseInput: DesignConfigKeyInput = {
  modelId: 'first-order-decay',
  observedSpecies: ['A', 'B'],
  sigma: { A: 0.01, B: 0.02 },
  tRange: [0, 60],
  budget: 6,
  candidateCount: 101,
  minTimeSeparation: 0,
  maxIterations: 100,
};

const provenance: SamplingRunProvenance = Object.freeze({
  suspectAcknowledged: false,
  sigmaConfirmed: Object.freeze({ A: true, B: true }),
  fitQualityStatus: 'ok',
  fitConverged: true,
  datasetId: dsA.id,
  datasetName: dsA.name,
  datasetSynthetic: dsA.synthetic,
  fitDatasetId: dsA.id,
});

function makeSource(
  dataset: ExperimentDataset,
  fitArg: FitResult,
  input: DesignConfigKeyInput,
  prov: SamplingRunProvenance = provenance,
): SamplingSource {
  return { dataset, fit: fitArg, configKey: designConfigKey(input), provenance: prov };
}

function currentOf(source: SamplingSource, overrides?: Partial<{
  dataset: ExperimentDataset | null;
  fit: FitResult | null;
  fitDataset: ExperimentDataset | null;
  configKey: string;
}>) {
  return {
    dataset: source.dataset as ExperimentDataset | null,
    fit: source.fit as FitResult | null,
    fitDataset: source.dataset as ExperimentDataset | null,
    configKey: source.configKey,
    ...overrides,
  };
}

describe('designConfigKey: order independence', () => {
  it('sigma record key order does not matter', () => {
    const a = designConfigKey({ ...baseInput, sigma: { A: 0.01, B: 0.02 } });
    const b = designConfigKey({ ...baseInput, sigma: { B: 0.02, A: 0.01 } });
    expect(a).toBe(b);
  });

  it('observedSpecies order does not matter', () => {
    const a = designConfigKey({ ...baseInput, observedSpecies: ['A', 'B'] });
    const b = designConfigKey({ ...baseInput, observedSpecies: ['B', 'A'] });
    expect(a).toBe(b);
  });
});

describe('designConfigKey: every math input changes the key', () => {
  const variants: [string, Partial<DesignConfigKeyInput>][] = [
    ['modelId', { modelId: 'consecutive-first-order' }],
    ['observedSpecies membership', { observedSpecies: ['A'] }],
    ['sigma value', { sigma: { A: 0.03, B: 0.02 } }],
    ['tRange', { tRange: [0, 100] }],
    ['budget', { budget: 8 }],
    ['candidateCount', { candidateCount: 201 }],
    ['minTimeSeparation', { minTimeSeparation: 2 }],
    ['maxIterations', { maxIterations: 200 }],
  ];

  it.each(variants)('%s changes the key', (_label, patch) => {
    expect(designConfigKey({ ...baseInput, ...patch })).not.toBe(designConfigKey(baseInput));
  });
});

describe('designConfigKey: procedural confirmation state is NOT a math input', () => {
  // Mirrors the manager's mapping from UI config to key input.
  function keyOfUi(ui: SamplingUiConfig, modelId: string): string {
    return designConfigKey({
      modelId,
      observedSpecies: ui.observedSpecies,
      sigma: ui.sigma,
      tRange: ui.tRange,
      budget: ui.budget,
      candidateCount: ui.candidateCount,
      minTimeSeparation: ui.minTimeSeparation,
      maxIterations: ui.maxIterations,
    });
  }

  const uiBase: SamplingUiConfig = {
    observedSpecies: ['A', 'B'],
    sigma: { A: 0.01, B: 0.02 },
    sigmaConfirmed: { A: true, B: true },
    tRange: [0, 60],
    budget: 6,
    candidateCount: 101,
    minTimeSeparation: 0,
    maxIterations: 100,
  };

  it('flipping sigmaConfirmed does not change the key', () => {
    const flipped: SamplingUiConfig = { ...uiBase, sigmaConfirmed: { A: false, B: false } };
    expect(keyOfUi(flipped, 'first-order-decay')).toBe(keyOfUi(uiBase, 'first-order-decay'));
  });

  it('suspectAcknowledged / provenance differences do not change the key', () => {
    const s1 = makeSource(dsA, fit, baseInput, provenance);
    const s2 = makeSource(dsA, fit, baseInput, {
      ...provenance,
      suspectAcknowledged: true,
      fitQualityStatus: 'suspect',
      sigmaConfirmed: { A: false, B: false },
    });
    expect(s1.configKey).toBe(s2.configKey);
  });
});

describe('isSamplingSourceCurrent: full reference identity', () => {
  it('accepts a source whose dataset/fit/fitDataset references and key all match', () => {
    const source = makeSource(dsA, fit, baseInput);
    expect(isSamplingSourceCurrent(source, currentOf(source))).toBe(true);
  });

  it('rejects null source / dataset / fit / fitDataset', () => {
    const source = makeSource(dsA, fit, baseInput);
    expect(isSamplingSourceCurrent(null, currentOf(source))).toBe(false);
    expect(isSamplingSourceCurrent(source, currentOf(source, { dataset: null }))).toBe(false);
    expect(isSamplingSourceCurrent(source, currentOf(source, { fit: null }))).toBe(false);
    expect(isSamplingSourceCurrent(source, currentOf(source, { fitDataset: null }))).toBe(false);
  });

  it('rejects a deep-equal dataset clone (same id, different reference)', () => {
    const source = makeSource(dsA, fit, baseInput);
    const clone = structuredClone(dsA);
    expect(clone.id).toBe(dsA.id);
    expect(clone).toEqual(dsA);
    expect(isSamplingSourceCurrent(source, currentOf(source, { dataset: clone, fitDataset: clone }))).toBe(false);
  });

  it('rejects a different fit reference with identical content', () => {
    const source = makeSource(dsA, fit, baseInput);
    const otherFit = { ...fit };
    expect(otherFit).toEqual(fit);
    expect(isSamplingSourceCurrent(source, currentOf(source, { fit: otherFit }))).toBe(false);
  });

  it('rejects when fitDataset is a different dataset than the current one (gate ⑥ dimension)', () => {
    const source = makeSource(dsA, fit, baseInput);
    expect(isSamplingSourceCurrent(source, currentOf(source, { fitDataset: dsB }))).toBe(false);
  });

  it('rejects a changed config key', () => {
    const source = makeSource(dsA, fit, baseInput);
    const changedKey = designConfigKey({ ...baseInput, budget: 8 });
    expect(isSamplingSourceCurrent(source, currentOf(source, { configKey: changedKey }))).toBe(false);
  });

  it('stays current after confirmation flips (key unchanged, provenance is a frozen snapshot)', () => {
    const source = makeSource(dsA, fit, baseInput);
    const snapshot = structuredClone(source.provenance);
    // Live UI confirmations flip; the math key is recomputed from UI values only.
    const flippedUi: DesignConfigKeyInput = { ...baseInput };
    const liveKey = designConfigKey(flippedUi);
    expect(isSamplingSourceCurrent(source, currentOf(source, { configKey: liveKey }))).toBe(true);
    expect(source.provenance).toEqual(snapshot);
    expect(source.provenance.sigmaConfirmed).toEqual({ A: true, B: true });
  });
});