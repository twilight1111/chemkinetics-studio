import { describe, expect, it } from 'vitest';
import { getModel } from '../../models/registry';
import type { SpeciesId } from '../../types/data';
import {
  cfoMean,
  datasetFingerprint,
  dgpMean,
  foMean,
  generateDataset,
  noiseSd,
  rfoMean,
} from './dgp';
import type { DgpSpec } from './types';

function close(actual: number, expected: number, rel = 1e-12): void {
  const scale = Math.max(1, Math.abs(expected));
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(rel * scale);
}

function modelAnalytical(
  modelId: string,
  species: SpeciesId[],
  params: Record<string, number>,
  initial: Record<SpeciesId, number>,
  t: number,
): Record<SpeciesId, number> {
  const model = getModel(modelId);
  if (!model.ok) throw new Error(`missing model ${modelId}`);
  const y0 = species.map((sp) => initial[sp] ?? 0);
  const p = model.value.parameters.map((spec) => params[spec.id]);
  const y = model.value.analytical!(t, y0, p);
  const out: Record<SpeciesId, number> = {};
  species.forEach((sp, i) => {
    out[sp] = y[i];
  });
  return out;
}

describe('MC-U2 DGP agrees with engine analytical models', () => {
  const times = [0, 1, 3, 10, 60];

  it('first order', () => {
    const truth = { k: 0.1 };
    const initial = { A: 1, B: 0 };
    for (const t of times) {
      const ours = foMean(t, truth, initial);
      const ref = modelAnalytical('first-order-decay', ['A', 'B'], truth, initial, t);
      close(ours.A, ref.A);
      close(ours.B, ref.B);
    }
  });

  it('consecutive first order (distinct rates, all species)', () => {
    const truth = { k1: 0.08, k2: 0.025 };
    const initial = { A: 1, B: 0, C: 0 };
    for (const t of times) {
      const ours = cfoMean(t, truth, initial);
      const ref = modelAnalytical(
        'consecutive-first-order',
        ['A', 'B', 'C'],
        truth,
        initial,
        t,
      );
      close(ours.A, ref.A);
      close(ours.B, ref.B);
      close(ours.C, ref.C);
    }
  });

  it('consecutive first order near the k1 ~= k2 limit stays continuous', () => {
    const initial = { A: 1, B: 0, C: 0 };
    for (const [k1, k2] of [
      [0.1, 0.1],
      [0.1, 0.1 * (1 + 1e-13)],
      [0.1, 0.1 * (1 - 1e-13)],
    ]) {
      for (const t of times) {
        const ours = cfoMean(t, { k1, k2 }, initial);
        const ref = modelAnalytical(
          'consecutive-first-order',
          ['A', 'B', 'C'],
          { k1, k2 },
          initial,
          t,
        );
        close(ours.A, ref.A);
        close(ours.B, ref.B, 1e-10);
        close(ours.C, ref.C, 1e-10);
      }
    }
  });

  it('consecutive first order with k2 < k1', () => {
    const truth = { k1: 0.3, k2: 0.02 };
    const initial = { A: 1, B: 0, C: 0 };
    for (const t of times) {
      const ours = cfoMean(t, truth, initial);
      const ref = modelAnalytical(
        'consecutive-first-order',
        ['A', 'B', 'C'],
        truth,
        initial,
        t,
      );
      close(ours.B, ref.B);
    }
  });

  it('reversible first order', () => {
    for (const [truth, initial] of [
      [{ kf: 0.5, kr: 0.05 }, { A: 1, B: 0 }],
      [{ kf: 0.1, kr: 0.2 }, { A: 0.33, B: 0.13 }],
    ] as const) {
      for (const t of times) {
        const ours = rfoMean(t, truth, initial);
        const ref = modelAnalytical('reversible-first-order', ['A', 'B'], truth, initial, t);
        close(ours.A, ref.A);
        close(ours.B, ref.B);
      }
    }
  });
});

const SPEC: DgpSpec = {
  kind: 'cfo',
  truth: { k1: 0.08, k2: 0.025 },
  initial: { A: 1, B: 0, C: 0 },
  times: [0, 3, 6, 9],
  observedSpecies: ['A', 'B', 'C'],
  noise: { kind: 'absolute', sigma: 0.01 },
  truncate: false,
};

describe('MC-U2 dataset generation', () => {
  it('is deterministic for a fixed seed and differs across seeds', () => {
    const a = generateDataset(SPEC, 'x', 123);
    const b = generateDataset(SPEC, 'x', 123);
    expect(datasetFingerprint(a)).toBe(datasetFingerprint(b));
    const c = generateDataset(SPEC, 'x', 124);
    expect(datasetFingerprint(c)).not.toBe(datasetFingerprint(a));
  });

  it('keeps negative observations untruncated in the main design', () => {
    // Truth near zero plus large noise must produce at least one negative draw.
    const spec: DgpSpec = {
      ...SPEC,
      kind: 'fo',
      truth: { k: 0.8 },
      initial: { A: 0.01, B: 0 },
      observedSpecies: ['A', 'B'],
      noise: { kind: 'absolute', sigma: 0.5 },
    };
    let anyNegative = false;
    for (let seed = 0; seed < 20 && !anyNegative; seed++) {
      const ds = generateDataset(spec, 'neg', seed);
      for (const p of ds.points) {
        for (const sp of ds.species) {
          if ((p.concentrations[sp] ?? 0) < 0) anyNegative = true;
        }
      }
    }
    expect(anyNegative).toBe(true);
  });

  it('clamps at zero only when truncate is set (S11)', () => {
    const spec: DgpSpec = {
      ...SPEC,
      kind: 'fo',
      truth: { k: 0.8 },
      initial: { A: 0.01, B: 0 },
      observedSpecies: ['A', 'B'],
      noise: { kind: 'absolute', sigma: 0.5 },
      truncate: true,
    };
    for (let seed = 0; seed < 20; seed++) {
      const ds = generateDataset(spec, 'trunc', seed);
      for (const p of ds.points) {
        for (const sp of ds.species) {
          expect(p.concentrations[sp] ?? 0).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('scales relative noise by the clean mean', () => {
    const spec: DgpSpec = { ...SPEC, noise: { kind: 'relative', relSigma: 0.05 } };
    expect(noiseSd(spec, 2)).toBeCloseTo(0.1, 15);
    expect(noiseSd(SPEC, 2)).toBe(0.01);
  });

  it('fingerprint covers times and every observed value', () => {
    const base = generateDataset(SPEC, 'x', 7);
    const changedValue = structuredClone(base);
    changedValue.points[2].concentrations.B =
      (changedValue.points[2].concentrations.B ?? 0) + 1e-9;
    expect(datasetFingerprint(changedValue)).not.toBe(datasetFingerprint(base));

    const changedTime = structuredClone(base);
    changedTime.points[1].t += 1e-9;
    expect(datasetFingerprint(changedTime)).not.toBe(datasetFingerprint(base));
  });

  it('dgpMean dispatches by kind', () => {
    const fo: DgpSpec = {
      ...SPEC,
      kind: 'fo',
      truth: { k: 0.1 },
      observedSpecies: ['A', 'B'],
    };
    expect(dgpMean(fo, 0).A).toBeCloseTo(1, 15);
    expect(dgpMean(SPEC, 0).C).toBeCloseTo(0, 15);
  });
});
