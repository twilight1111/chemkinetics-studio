/**
 * Hierarchical deterministic seeds for the Monte Carlo study.
 *
 * Master seed -> per (scenario key, stream, trial index) uint32. The three
 * streams (data, bootstrap, optimizer) are independent: no linear base+r
 * scheme and no stream sharing, so a change in one cannot shift another.
 * All arithmetic is 32-bit integer (imul/shift/xor), identical on every
 * platform and independent of execution order or parallelism.
 */

export const MC_MASTER_SEED = 20261129;

const STREAM_TAGS = {
  data: 0x9e3779b1,
  boot: 0x85ebca6b,
  'boot-alt': 0xc2b2ae35,
  opt: 0x27d4eb2f,
} as const;

export type SeedStream = keyof typeof STREAM_TAGS;

/** FNV-1a 32-bit over UTF-16 code units; deterministic and dependency-free. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** splitmix32-style integer finalizer. */
export function mix32(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return (h ^ (h >>> 15)) >>> 0;
}

/**
 * Seed for one trial. `scenarioKey` is the DATA-SHARING key (S9/S10/S11 use
 * 'S1' so their datasets are the same draws as the main study). The master
 * seed only enters the initial hash, keeping a single frozen root.
 */
export function deriveTrialSeed(
  scenarioKey: string,
  stream: SeedStream,
  index: number,
): number {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Trial index must be a non-negative integer, got ${index}`);
  }
  const root = mix32(fnv1a32(scenarioKey) ^ MC_MASTER_SEED);
  const streamed = mix32(root ^ STREAM_TAGS[stream]);
  return mix32(streamed ^ Math.imul(index + 1, 0x9e3779b1));
}

export interface TrialSeeds {
  data: number;
  boot: number;
  opt: number;
}

export function deriveTrialSeeds(
  scenarioKey: string,
  index: number,
  bootStream: SeedStream = 'boot',
): TrialSeeds {
  return {
    data: deriveTrialSeed(scenarioKey, 'data', index),
    boot: deriveTrialSeed(scenarioKey, bootStream, index),
    opt: deriveTrialSeed(scenarioKey, 'opt', index),
  };
}
