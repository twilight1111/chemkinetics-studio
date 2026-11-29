import type { DataPoint, ExperimentDataset, SpeciesId } from '../../types/data';
import { gaussian, mulberry32 } from '../../random/mulberry32';
import type { DgpSpec } from './types';

/**
 * Independent closed-form data-generating processes. Deliberately NOT the
 * engine model's `analytical` implementation: coverage decisions must never
 * depend on the code under test. MC-U2 cross-checks the two at 1e-12 as an
 * implementation audit only.
 */

export function foMean(
  t: number,
  truth: Record<string, number>,
  initial: Record<SpeciesId, number>,
): Record<SpeciesId, number> {
  const a0 = initial.A;
  const b0 = initial.B;
  const decay = Math.exp(-truth.k * t);
  const a = a0 * decay;
  return { A: a, B: b0 + a0 - a };
}

function cfoStableB(t: number, k1: number, k2: number, a0: number, b0: number): number {
  const delta = k2 - k1;
  const scale = Math.max(Math.abs(k1), Math.abs(k2));
  if (scale === 0 || Math.abs(delta) <= 1e-12 * scale) {
    // Continuous limit k2 -> k1: B = (B0 + A0 k t) e^{-k t}.
    const k = 0.5 * (k1 + k2);
    return (b0 + a0 * k * t) * Math.exp(-k * t);
  }
  if (delta > 0) {
    // e^{-k1 t} - e^{-k2 t} = -e^{-k1 t} expm1(-delta t), all args <= 0.
    const diff = -Math.exp(-k1 * t) * Math.expm1(-delta * t);
    return b0 * Math.exp(-k2 * t) + (a0 * k1 * diff) / delta;
  }
  // delta < 0: e^{-k1 t} - e^{-k2 t} = e^{-k2 t} expm1(delta t) with delta t < 0.
  const diff = Math.exp(-k2 * t) * Math.expm1(delta * t);
  return b0 * Math.exp(-k2 * t) + (a0 * k1 * diff) / delta;
}

export function cfoMean(
  t: number,
  truth: Record<string, number>,
  initial: Record<SpeciesId, number>,
): Record<SpeciesId, number> {
  const { k1, k2 } = truth;
  const a0 = initial.A;
  const b0 = initial.B;
  const c0 = initial.C ?? 0;
  const a = a0 * Math.exp(-k1 * t);
  const b = cfoStableB(t, k1, k2, a0, b0);
  return { A: a, B: b, C: a0 + b0 + c0 - a - b };
}

export function rfoMean(
  t: number,
  truth: Record<string, number>,
  initial: Record<SpeciesId, number>,
): Record<SpeciesId, number> {
  const { kf, kr } = truth;
  const a0 = initial.A;
  const b0 = initial.B;
  const total = a0 + b0;
  const lam = kf + kr;
  if (lam === 0) return { A: a0, B: b0 };
  const aInf = (kr * total) / lam;
  const a = aInf + (a0 - aInf) * Math.exp(-lam * t);
  return { A: a, B: total - a };
}

export function dgpMean(spec: DgpSpec, t: number): Record<SpeciesId, number> {
  switch (spec.kind) {
    case 'fo':
      return foMean(t, spec.truth, spec.initial);
    case 'cfo':
      return cfoMean(t, spec.truth, spec.initial);
    case 'rfo':
      return rfoMean(t, spec.truth, spec.initial);
  }
}

export function noiseSd(spec: DgpSpec, clean: number): number {
  return spec.noise.kind === 'absolute'
    ? spec.noise.sigma
    : spec.noise.relSigma * Math.abs(clean);
}

/**
 * One synthetic dataset. Draw order is fixed: times ascending, observed
 * species in declared order. Absolute noise draws are identical for all
 * species; relative noise scales by the clean value. Negative observations are
 * kept unless `truncate` is set (S11 only).
 */
export function generateDataset(spec: DgpSpec, id: string, seed: number): ExperimentDataset {
  const rng = mulberry32(seed);
  const points: DataPoint[] = spec.times.map((t) => {
    const means = dgpMean(spec, t);
    const concentrations: Partial<Record<SpeciesId, number>> = {};
    for (const sp of spec.observedSpecies) {
      const clean = means[sp];
      const sd = noiseSd(spec, clean);
      let value = clean + gaussian(rng) * sd;
      if (spec.truncate && value < 0) value = 0;
      concentrations[sp] = value;
    }
    return { t, concentrations };
  });

  return {
    id,
    name: `${id}`,
    source: 'preset',
    synthetic: true,
    species: spec.observedSpecies.slice(),
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: {
      dgp: spec.kind,
      noise: spec.noise.kind === 'absolute' ? `absolute:${spec.noise.sigma}` : `relative:${spec.noise.relSigma}`,
      truncate: spec.truncate ? 'true' : 'false',
      seed,
    },
  };
}

const scratch = new Float64Array(1);
const scratchInts = new Uint32Array(scratch.buffer);

function hashU32(h1: number, h2: number, v: number): [number, number] {
  let a = (h1 ^ v) >>> 0;
  a = Math.imul(a, 0x01000193) >>> 0;
  let b = (h2 ^ (v + 0x7f4a7c15)) >>> 0;
  b = Math.imul(b ^ (b >>> 15), 0x2c1b3c6d) >>> 0;
  return [a, b];
}

/** 64-bit (two 32-bit lanes) FNV-1a/bit-mix fingerprint of times and values. */
export function datasetFingerprint(ds: ExperimentDataset): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (const p of ds.points) {
    for (const sp of ds.species) {
      scratch[0] = p.t;
      [h1, h2] = hashU32(h1, h2, scratchInts[0]);
      [h1, h2] = hashU32(h1, h2, scratchInts[1]);
      scratch[0] = p.concentrations[sp] ?? NaN;
      [h1, h2] = hashU32(h1, h2, scratchInts[0]);
      [h1, h2] = hashU32(h1, h2, scratchInts[1]);
    }
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}
