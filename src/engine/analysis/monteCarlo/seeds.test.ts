import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MC_MASTER_SEED,
  deriveTrialSeed,
  deriveTrialSeeds,
  fnv1a32,
  mix32,
} from './seeds';

describe('MC-U1 hierarchical seeds', () => {
  it('is deterministic for identical inputs', () => {
    expect(deriveTrialSeed('S1', 'data', 17)).toBe(deriveTrialSeed('S1', 'data', 17));
    expect(deriveTrialSeeds('S1', 17)).toEqual(deriveTrialSeeds('S1', 17));
  });

  it('returns uint32 values', () => {
    for (const stream of ['data', 'boot', 'boot-alt', 'opt'] as const) {
      for (let i = 0; i < 500; i++) {
        const seed = deriveTrialSeed('S5', stream, i);
        expect(Number.isInteger(seed)).toBe(true);
        expect(seed).toBeGreaterThanOrEqual(0);
        expect(seed).toBeLessThanOrEqual(0xffffffff);
      }
    }
  });

  it('has no collisions across streams, trials and scenarios', () => {
    const seen = new Set<number>();
    const keys = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11'];
    let total = 0;
    for (const key of keys) {
      for (const stream of ['data', 'boot', 'boot-alt', 'opt'] as const) {
        for (let i = 0; i < 400; i++) {
          const seed = deriveTrialSeed(key, stream, i);
          seen.add(seed);
          total++;
        }
      }
    }
    expect(seen.size).toBe(total);
  });

  it('separates the three streams for the same trial', () => {
    const s = deriveTrialSeeds('S1', 42);
    expect(s.data).not.toBe(s.boot);
    expect(s.boot).not.toBe(s.opt);
    expect(s.data).not.toBe(s.opt);
  });

  it('rejects invalid indices', () => {
    expect(() => deriveTrialSeed('S1', 'data', -1)).toThrow();
    expect(() => deriveTrialSeed('S1', 'data', 1.5)).toThrow();
  });

  it('uses the frozen master seed', () => {
    expect(MC_MASTER_SEED).toBe(20261129);
  });

  it('hash/finalizer are deterministic and 32-bit', () => {
    expect(fnv1a32('S1')).toBe(fnv1a32('S1'));
    expect(fnv1a32('S1')).not.toBe(fnv1a32('S2'));
    for (const x of [0, 1, 0xdeadbeef, 0xffffffff]) {
      const m = mix32(x);
      expect(m).toBeGreaterThanOrEqual(0);
      expect(m).toBeLessThanOrEqual(0xffffffff);
    }
  });
});

describe('MC-U7 no ambient randomness or wall clock', () => {
  const dir = __dirname;
  const files = ['seeds.ts', 'dgp.ts', 'stats.ts', 'trial.ts', 'aggregate.ts'];

  it('does not use Math.random or Date.now in the deterministic core', () => {
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source.includes('Math.random')).toBe(false);
      expect(source.includes('Date.now')).toBe(false);
    }
  });
});
