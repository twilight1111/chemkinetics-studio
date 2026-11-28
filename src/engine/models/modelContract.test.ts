import { describe, expect, it } from 'vitest';
import { getModel, listModels } from './registry';
import type { KineticModel } from '../types/model';
import * as engine from '../index';

/**
 * Generic public-contract regression over listModels() (P5-1 S3, option A).
 *
 * Capability matrix frozen by the S3 supplemental ruling (a regression
 * assertion on the CURRENT seven models, not a universal interface demand —
 * analytical/jacobian are optional in types/model.ts):
 *   first-order-decay        rhs + analytical + jacobian
 *   consecutive-first-order  rhs + analytical (jacobian absent by signed-off
 *                            design; the engine's documented central-difference
 *                            fallback in fitting/jacobian.ts covers it)
 *   reversible-first-order   rhs + analytical + jacobian
 *   parallel-first-order     rhs + analytical + jacobian
 *   second-order-decay       rhs + analytical + jacobian (P5-2 M3)
 *   bimolecular-second-order rhs + analytical + jacobian (P5-2 M4)
 *   reversible-bimolecular   rhs + analytical + jacobian (P5-2 M6)
 *
 * Pre-registered tolerances (fixed before the first run, ordinary inputs only;
 * extreme-value stress belongs to the signed-off model-specific suites):
 *   analytical at t=0: |out_i - y0_i| <= 1e-12 (absolute)
 *   analytical non-negativity at ordinary points: out_i >= 0 (exact)
 *   jacobian at t=0: every entry === 0 (signed zeros allowed)
 *   jacobian vs scale-aware central difference of the model's own analytical:
 *     h_j = 1e-5 * p_j (initials are positive, so p_j - h_j stays positive),
 *     |J_ij - fd_ij| <= 2e-5 * |fd_ij| + 1e-9
 *   purity / repeatability: inputs unchanged and repeat calls bit-identical
 *     (toEqual)
 *
 * Ordinary inputs: y0 = [1, 0.5, 0.25] by species index (and the all-zero
 * state), params = declared initials, t in {0, 0.5, 1, 2, 5, 10}.
 */

const EXPECTED_IDS = [
  'first-order-decay',
  'consecutive-first-order',
  'reversible-first-order',
  'parallel-first-order',
  'second-order-decay',
  'bimolecular-second-order',
  'reversible-bimolecular',
];
const JACOBIAN_PROVIDERS = [
  'first-order-decay',
  'reversible-first-order',
  'parallel-first-order',
  'second-order-decay',
  'bimolecular-second-order',
  'reversible-bimolecular',
];
const JACOBIAN_ABSENT = ['consecutive-first-order'];

const TIMES = [0, 0.5, 1, 2, 5, 10];
const IC_VALUES = [1, 0.5, 0.25];

const models = listModels();

function ordinaryY0(model: KineticModel): number[] {
  return model.species.map((_, i) => IC_VALUES[i]);
}

function initialParams(model: KineticModel): number[] {
  return model.parameters.map((p) => p.initial);
}

function requireAnalytical(model: KineticModel): NonNullable<KineticModel['analytical']> {
  const analytical = model.analytical;
  if (!analytical) {
    throw new Error(`${model.id} must provide analytical (frozen capability matrix)`);
  }
  return analytical;
}

describe('A: public metadata', () => {
  it('registry exposes exactly seven models with unique non-empty ids', () => {
    expect(models.length).toBe(7);
    const ids = models.map((m) => m.id);
    expect(ids).toEqual(EXPECTED_IDS);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.trim().length).toBeGreaterThan(0);
  });

  for (const model of models) {
    it(`${model.id}: species and parameter declarations are well-formed`, () => {
      expect(model.name.trim().length).toBeGreaterThan(0);
      expect(model.description.trim().length).toBeGreaterThan(0);
      expect(model.species.length).toBeGreaterThan(0);
      expect(new Set(model.species).size).toBe(model.species.length);
      for (const sp of model.species) expect(sp.trim().length).toBeGreaterThan(0);
      expect(model.parameters.length).toBeGreaterThan(0);
      const paramIds = model.parameters.map((p) => p.id);
      expect(new Set(paramIds).size).toBe(paramIds.length);
      for (const p of model.parameters) {
        expect(p.id.trim().length).toBeGreaterThan(0);
        expect(p.label.trim().length).toBeGreaterThan(0);
        expect(p.unit.trim().length).toBeGreaterThan(0);
        expect(Number.isFinite(p.initial)).toBe(true);
        expect(Number.isFinite(p.lower)).toBe(true);
        expect(Number.isFinite(p.upper)).toBe(true);
        expect(p.lower).toBeLessThan(p.upper);
        expect(p.initial).toBeGreaterThanOrEqual(p.lower);
        expect(p.initial).toBeLessThanOrEqual(p.upper);
        if (p.logScale === true) expect(p.lower).toBeGreaterThan(0);
      }
    });
  }
});

describe('B: rhs contract (all seven models)', () => {
  for (const model of models) {
    it(`${model.id}: dimension, finiteness, input purity, repeatability`, () => {
      const params = initialParams(model);
      const y0Variants = [ordinaryY0(model), model.species.map(() => 0)];
      for (const y0 of y0Variants) {
        for (const t of TIMES) {
          const yCopy = [...y0];
          const pCopy = [...params];
          const out = model.rhs(t, y0, params);
          expect(out.length).toBe(model.species.length);
          for (const v of out) expect(Number.isFinite(v)).toBe(true);
          expect(y0).toEqual(yCopy);
          expect(params).toEqual(pCopy);
          expect(model.rhs(t, y0, params)).toEqual(out);
        }
      }
    });
  }
});

describe('C: analytical contract (all seven models)', () => {
  it('every registered model provides analytical (frozen capability matrix)', () => {
    for (const model of models) {
      expect(typeof model.analytical).toBe('function');
    }
    expect(models.filter((m) => m.analytical).length).toBe(7);
  });

  for (const model of models) {
    const analytical = requireAnalytical(model);

    it(`${model.id}: analytical(0) returns the initial state`, () => {
      const y0 = ordinaryY0(model);
      const out = analytical(0, y0, initialParams(model));
      expect(out.length).toBe(model.species.length);
      y0.forEach((v, i) => {
        expect(Math.abs(out[i] - v)).toBeLessThanOrEqual(1e-12);
      });
    });

    it(`${model.id}: ordinary inputs give finite non-negative outputs, pure and repeatable`, () => {
      const params = initialParams(model);
      const y0Variants = [ordinaryY0(model), model.species.map(() => 0)];
      for (const y0 of y0Variants) {
        for (const t of TIMES) {
          const yCopy = [...y0];
          const pCopy = [...params];
          const out = analytical(t, y0, params);
          expect(out.length).toBe(model.species.length);
          for (const v of out) {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
          }
          expect(y0).toEqual(yCopy);
          expect(params).toEqual(pCopy);
          expect(analytical(t, y0, params)).toEqual(out);
        }
      }
    });
  }
});

describe('D: jacobian contract (six providers) and known absence', () => {
  it('analytical jacobian provider set is exactly the signed-off six', () => {
    expect(models.filter((m) => m.jacobian).map((m) => m.id)).toEqual(JACOBIAN_PROVIDERS);
  });

  it('consecutive-first-order declares no jacobian (known optional-capability absence, engine FD fallback)', () => {
    const res = getModel('consecutive-first-order');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.jacobian).toBeUndefined();
    expect(typeof res.value.analytical).toBe('function');
  });

  const jacobianModels = models.filter((m) => m.jacobian);

  for (const model of jacobianModels) {
    const jacobian = model.jacobian!;
    const analytical = requireAnalytical(model);

    it(`${model.id}: matrix dimensions, finiteness, input purity, repeatability`, () => {
      const params = initialParams(model);
      const y0Variants = [ordinaryY0(model), model.species.map(() => 0)];
      for (const y0 of y0Variants) {
        for (const t of TIMES) {
          const yCopy = [...y0];
          const pCopy = [...params];
          const j = jacobian(t, y0, params);
          expect(j.length).toBe(model.species.length);
          for (const row of j) {
            expect(row.length).toBe(model.parameters.length);
            for (const v of row) expect(Number.isFinite(v)).toBe(true);
          }
          expect(y0).toEqual(yCopy);
          expect(params).toEqual(pCopy);
          expect(jacobian(t, y0, params)).toEqual(j);
        }
      }
    });

    it(`${model.id}: t = 0 sensitivity is exactly zero (signed zeros allowed)`, () => {
      const j = jacobian(0, ordinaryY0(model), initialParams(model));
      for (const row of j) {
        for (const v of row) expect(v === 0).toBe(true);
      }
    });

    it(`${model.id}: physical-parameter derivatives match scale-aware central differences`, () => {
      const params = initialParams(model);
      const y0 = ordinaryY0(model);
      for (const t of [0.5, 2, 10]) {
        const j = jacobian(t, y0, params);
        for (let c = 0; c < params.length; c++) {
          const h = 1e-5 * params[c];
          const pPlus = [...params];
          const pMinus = [...params];
          pPlus[c] += h;
          pMinus[c] -= h;
          const yp = analytical(t, y0, pPlus);
          const ym = analytical(t, y0, pMinus);
          for (let r = 0; r < model.species.length; r++) {
            const fd = (yp[r] - ym[r]) / (2 * h);
            expect(Math.abs(j[r][c] - fd)).toBeLessThanOrEqual(2e-5 * Math.abs(fd) + 1e-9);
          }
        }
      }
    });
  }
});

describe('E: public API consistency', () => {
  it('engine barrel exports are the same objects the registry returns', () => {
    const barrelById: Record<string, KineticModel> = {
      'first-order-decay': engine.firstOrderDecay,
      'consecutive-first-order': engine.consecutiveFirstOrder,
      'reversible-first-order': engine.reversibleFirstOrder,
      'parallel-first-order': engine.parallelFirstOrder,
      'second-order-decay': engine.secondOrderDecay,
      'bimolecular-second-order': engine.bimolecularSecondOrder,
      'reversible-bimolecular': engine.reversibleBimolecular,
    };
    expect(Object.keys(barrelById).sort()).toEqual(models.map((m) => m.id).sort());
    for (const model of models) {
      expect(barrelById[model.id]).toBe(model);
    }
  });

  it('listModels returns a fresh array; caller array mutation cannot alter the registry', () => {
    const snapshot = listModels().map((m) => m.id);
    const received = listModels();
    received.pop();
    expect(listModels().map((m) => m.id)).toEqual(snapshot);
  });
});

describe('F: coverage accounting (no vacuous passes)', () => {
  it('metadata/RHS 7, analytical 7, analytical jacobian 6, known absence 1', () => {
    expect(models.length).toBe(7);
    expect(models.filter((m) => typeof m.analytical === 'function').length).toBe(7);
    expect(models.filter((m) => typeof m.jacobian === 'function').length).toBe(6);
    expect(models.filter((m) => m.jacobian === undefined).map((m) => m.id)).toEqual(JACOBIAN_ABSENT);
  });
});