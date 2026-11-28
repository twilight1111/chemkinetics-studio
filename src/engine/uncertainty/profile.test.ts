import { describe, expect, it } from 'vitest';
import { generateSyntheticDataset } from '../data/synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { fitModel } from '../fitting';
import { fitMultiParameterLM } from '../fitting/levenbergMarquardt';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitResult, WeightConfig } from '../types/fitting';
import { profileLikelihood } from './profile';

const singleIc: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const multiIc: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const times = Array.from({ length: 21 }, (_, i) => i * 2);

function singleDataset(noiseSd = 0.003, seed = 71): ExperimentDataset {
  const result = generateSyntheticDataset(firstOrderDecay, singleIc, [0.08], {
    name: 'profile-single',
    tGrid: times,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function multiDataset(noiseSd = 0.002, seed = 91): ExperimentDataset {
  const result = generateSyntheticDataset(consecutiveFirstOrder, multiIc, [0.08, 0.025], {
    name: 'profile-multi',
    tGrid: times,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function fit(dataset: ExperimentDataset, weights?: WeightConfig): FitResult {
  const result = fitModel(dataset, {
    modelId: dataset.species.length === 2 ? 'first-order-decay' : 'consecutive-first-order',
    initialState: dataset.species.length === 2 ? singleIc : multiIc,
    weights,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function logGrid(bounds: [number, number], count = 31): number[] {
  const lo = Math.log(bounds[0]);
  const hi = Math.log(bounds[1]);
  return Array.from({ length: count }, (_, i) => Math.exp(lo + (hi - lo) * i / (count - 1)));
}

describe('profile likelihood', () => {
  it('profiles a single free parameter without invoking a zero-parameter LM fit', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);
    const result = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k),
      confidence: 0.95,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.method).toBe('ols');
    expect(result.value.nuisanceParameterCount).toBe(0);
    expect(result.value.points).toHaveLength(result.value.grid.length);
    expect(result.value.grid).toContain(reference.params.k);
    const anchor = result.value.points.find((point) => point.value === reference.params.k);
    expect(anchor?.status).toBe('success');
    expect(anchor?.likelihoodRatio).toBeCloseTo(0, 8);
    expect(result.value.likelihoodRatioCutoff).toBeCloseTo(3.84146, 4);
    expect(result.value.interval).not.toBeNull();
    expect(result.value.interval?.[0]).toBeLessThan(reference.params.k);
    expect(result.value.interval?.[1]).toBeGreaterThan(reference.params.k);
  });

  it('re-optimizes nuisance parameters for a multi-parameter model', () => {
    const dataset = multiDataset();
    const reference = fit(dataset);
    const result = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k1',
      grid: logGrid(reference.boundsUsed.k1, 21),
      refit: { maxIterations: 250, maxEvaluations: 1200 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nuisanceParameterCount).toBe(1);
    expect(result.value.points.some((point) => point.status === 'success')).toBe(true);
    expect(result.value.points.find((point) => point.value === reference.params.k1)?.status).toBe('success');
  });

  it('uses the exact stored WLS observation weights in the likelihood-ratio profile', () => {
    const dataset = singleDataset(0.004, 113);
    const weights: WeightConfig = {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: 0.01 },
        B: { kind: 'absolute', sigma: 0.02 },
      },
    };
    const reference = fit(dataset, weights);
    const result = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k, 15),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.method).toBe('wls');
    for (const point of result.value.points) {
      if (point.status === 'success') {
        expect(point.likelihoodRatio).toBeCloseTo(
          (point.objectiveValue ?? 0) - result.value.baselineObjectiveValue,
          8,
        );
      }
    }
  });

  it('rejects a dataset whose observations no longer match the reference fit', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);
    const changed: ExperimentDataset = {
      ...dataset,
      points: dataset.points.map((point, index) =>
        index === 3
          ? { ...point, concentrations: { ...point.concentrations, A: (point.concentrations.A ?? 0) + 0.01 } }
          : point,
      ),
    };
    const result = profileLikelihood({
      dataset: changed,
      fit: reference,
      parameter: 'k',
      grid: logGrid(reference.boundsUsed.k),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('PROFILE_INPUT_MISMATCH');
  });

  it('rejects duplicate and out-of-bounds profile grid values', () => {
    const dataset = singleDataset();
    const reference = fit(dataset);
    const duplicate = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: [reference.boundsUsed.k[0], reference.params.k, reference.params.k],
    });
    expect(duplicate.ok).toBe(false);
    const outside = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: [reference.boundsUsed.k[0] / 2, reference.params.k],
    });
    expect(outside.ok).toBe(false);
  });

  it('keeps the LM identifiability/flatness bypass private to profile refits', () => {
    const flat: ExperimentDataset = {
      id: 'flat-profile-gate',
      name: 'flat-profile-gate',
      source: 'preset',
      synthetic: true,
      species: ['A', 'B', 'C'],
      units: { time: 's', concentration: 'mol/L' },
      points: Array.from({ length: 8 }, (_, i) => ({
        t: i * 2,
        concentrations: { A: 0, B: 0, C: 0 },
      })),
    };
    const config = {
      modelId: 'consecutive-first-order',
      initialState: { t0: 0, values: { A: 0, B: 0, C: 0 } },
      optimizer: { method: 'lm' as const, multiStart: 1 },
    };
    const ordinary = fitMultiParameterLM(flat, config);
    expect(ordinary.ok).toBe(false);
    if (!ordinary.ok) expect(ordinary.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    const profileOnly = fitMultiParameterLM(flat, config, { allowProfileFlatness: true });
    expect(profileOnly.ok).toBe(true);
  });
});
