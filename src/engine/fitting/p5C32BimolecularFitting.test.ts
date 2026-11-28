/**
 * P5-2 C3-2.1 — M6 (A + B ⇌ C) two-parameter fit, full-chain integration.
 *
 * Data come from `__fixtures__/m6FitScenarios.json`, generated OUTSIDE the repo
 * from the FROZEN C2 reference (mpmath 1.4.1, dps=60 closed form ξ(t); Sf/Sr
 * from an independent high-precision sensitivity-ODE integrator, cross-checked
 * against the closed form at ≤2.3e-22 max relative difference). Inputs are the
 * exact IEEE-754 doubles the engine receives. No fixture row is produced by
 * the production model, and the production model is never used as the sole
 * correctness proof: its Jacobian is compared against the independent Sf/Sr.
 *
 * Scenarios (cards): f1 forward dense, f2 forward sparse (subset design),
 * f3 reverse dominated, f4 differing A0/B0 with nonzero C0, f5 near
 * equilibrium, f6 exact binary64 equilibrium (constant state, nonzero
 * sensitivities), f7 zero initial A and C (both sensitivities zero), f8 dilute
 * (1e-3 scale), f9 fast near the upper bound.
 *
 * Pre-registered gates (fixed before this file's first execution; never
 * loosened to make a failure go away):
 * - Noiseless recovery, free params {kf,kr}, default guess (0.1, 0.05):
 *   relative error ≤ 1e-5 normally, ≤ 1e-4 for the dilute card f8 (absolute
 *   scale 1e-3 makes the lm/relChange floor comparatively coarser); RMSE ≤
 *   1e-8·max|observed|; |residual mean| ≤ 1e-9·max|observed|; R² ≥ 1−1e-12;
 *   converged, quality 'ok', rank 2, identifiable.
 * - Guess stability (moderate guesses only, all within the model bounds):
 *   ≤1e-5 for f1/f3/f4/f5, ≤1e-4 for f8. Extreme guesses are NOT required to
 *   recover; they must never be silently trusted (see below).
 * - Extreme guess honesty: a fit that ends badly (multiStart=1 from
 *   kf=0.01, kr=0.001) must either fail with FIT_NOT_CONVERGED or return
 *   quality !== 'ok'. With multiStart=3 the same guess recovers.
 * - Deterministic noise (Gaussian, absolute sd=0.002 on every species):
 *   f1 seeds 7/11/23: rel error ≤ 1%/3% (kf/kr), |error| ≤ 4·SE, RMSE within
 *   [0.5·sd, 1.5·sd], |mean| ≤ 4·sd/√n, |lag-1 autocorrelation| ≤ 0.4.
 *   Weak-condition f4: rel error ≤ 15% for both but |error| ≤ 3·SE and
 *   relative SE(kr) ≥ 5% — the interval honestly reflects weak information.
 *   Reverse-dominated f3: kf ≤ 6%, kr ≤ 0.5%, |error| ≤ 3·SE.
 * - Non-identifiable data are REJECTED with FIT_NOT_IDENTIFIABLE (f6 exact
 *   equilibrium at the data's own IC; f7 zero A0/C0), never "recovered".
 * - Jacobian contract preserved: rows A,B,C, columns [kf,kr], physical
 *   derivatives (no logScale chain at model layer); matches the independent
 *   fixture at ≤1e-12 relative. At exact equilibrium the sensitivities are
 *   NONZERO and proportional (Sf/(−Sr) = A0B0/C0), so a constant concentration
 *   trace does not erase parameter information (C3-1 semantics).
 * - Boundaries: a supplied bound box is echoed exactly; the estimate stays
 *   inside it (kf ≤ 500, kr ≤ 0.2) and still recovers ≤1e-6; an initial guess
 *   outside the box is rejected with PARAM_OUT_OF_BOUNDS, never clamped.
 *
 * Related findings from this task (Issue Ledger):
 * - C3-2-P1-01: computeFitUncertainty emitted finite SE/CI for a rank-deficient
 *   JᵀWJ (rank < nFree). Fixed: inversion gated on rank === nFree.
 * - C3-2-P1-02: DOPRI5 reported a false SOLVER_DIVERGED after an accepted
 *   clipped step (tiny remainder ~1 ulp). Fixed in solver/dopri5.ts with a
 *   solver-level regression in solver/dopri5.test.ts (fails pre-fix).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  fitModel,
  gaussian,
  getModel,
  modelJacobian,
  mulberry32,
  type ExperimentDataset,
  type FitResult,
  type InitialState,
} from '@/engine';

interface Row {
  t: string;
  A: string;
  B: string;
  C: string;
  Sf: string;
  Sr: string;
}
interface Card {
  id: string;
  kf: string;
  kr: string;
  A0: string;
  B0: string;
  C0: string;
  is_exact_equilibrium_binary64: boolean;
  L: string;
  M: string;
  D: string;
  sens_mode: string;
  max_xi_rel_closed_vs_ode: string;
  rows: Row[];
}
interface Fixture {
  meta: { provenance: string; c2_hashes: Record<string, string>; closed_form_dps: number };
  cards: Card[];
}

const fixture: Fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./__fixtures__/m6FitScenarios.json', import.meta.url)),
    'utf8',
  ),
);

const SPECIES = ['A', 'B', 'C'] as const;
const M6 = 'reversible-bimolecular';

function card(id: string): Card {
  const c = fixture.cards.find((x) => x.id === id);
  if (!c) throw new Error(`missing fixture card ${id}`);
  return c;
}

function truth(c: Card): { kf: number; kr: number } {
  return { kf: Number(c.kf), kr: Number(c.kr) };
}

function initial(c: Card): InitialState {
  return { t0: 0, values: { A: Number(c.A0), B: Number(c.B0), C: Number(c.C0) } };
}

/** Adds deterministic Gaussian noise (absolute sd) using the engine's seeded RNG. */
function datasetOf(
  c: Card,
  opts: { noiseSd?: number; seed?: number; omitB?: boolean } = {},
): ExperimentDataset {
  const sd = opts.noiseSd ?? 0;
  const rng = sd > 0 ? mulberry32(opts.seed ?? 0) : null;
  return {
    id: `c32-${c.id}`,
    name: c.id,
    source: 'preset',
    synthetic: true,
    species: [...SPECIES],
    points: c.rows.map((r, idx) => {
      const concentrations: Record<string, number> = {};
      for (const sp of SPECIES) {
        if (sp === 'B' && opts.omitB && idx === 5) continue;
        concentrations[sp] = Number(r[sp]) + (rng ? gaussian(rng) * sd : 0);
      }
      return { t: Number(r.t), concentrations };
    }),
    units: { time: 's', concentration: 'mol/L' },
    meta: { noiseSd: sd, dataSeed: opts.seed ?? 0 },
  };
}

function fitOk(
  c: Card,
  opts: {
    noiseSd?: number;
    seed?: number;
    omitB?: boolean;
    multiStart?: number;
    seedOpt?: number;
    initialParams?: Record<string, number>;
    bounds?: Record<string, [number, number]>;
  } = {},
): FitResult {
  const res = fitModel(datasetOf(c, opts), {
    modelId: M6,
    initialState: initial(c),
    bounds: opts.bounds,
    optimizer: {
      initialParams: opts.initialParams ?? { kf: 0.1, kr: 0.05 },
      multiStart: opts.multiStart ?? 1,
      seed: opts.seedOpt ?? 42,
    },
  });
  expect(res.ok, `fit ${c.id} failed: ${res.ok ? '' : res.error.code}`).toBe(true);
  if (!res.ok) throw new Error(res.error.code);
  return res.value;
}

function relErr(est: number, truthV: number): number {
  return Math.abs(est / truthV - 1);
}

function num(x: number | null, label: string): number {
  if (x === null) throw new Error(`${label} is null`);
  return x;
}

function seOf(v: FitResult, id: string): number {
  return num(v.uncertainty.params[id].standardError, `SE(${id})`);
}

function concScale(c: Card): number {
  let m = 0;
  for (const r of c.rows) for (const sp of SPECIES) m = Math.max(m, Math.abs(Number(r[sp])));
  return m;
}

function sensitivityEnergy(c: Card): number {
  let sum = 0;
  for (const r of c.rows) {
    sum += Number(r.Sf) ** 2 + Number(r.Sr) ** 2;
  }
  return sum;
}

function expectNoiselessRecovery(id: string, relGate: number): void {
  const c = card(id);
  const t = truth(c);
  const v = fitOk(c);
  expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(relGate);
  expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(relGate);
  expect(v.converged).toBe(true);
  expect(v.quality.status).toBe('ok');
  expect(v.quality.trustworthy).toBe(true);
  expect(v.uncertainty.rank).toBe(2);
  expect(v.uncertainty.identifiable).toBe(true);
  expect(num(v.metrics.r2, 'r2')).toBeGreaterThanOrEqual(1 - 1e-12);
  expect(v.metrics.rmse).toBeLessThanOrEqual(1e-8 * concScale(c));
  expect(Math.abs(v.diagnostics.overall.mean)).toBeLessThanOrEqual(1e-9 * concScale(c));
  expect(v.optimization.method).toBe('lm');
  expect(v.paramUnits.kf).toBe('L·mol⁻¹·s⁻¹');
  expect(v.paramUnits.kr).toBe('s⁻¹');
  // Observation mapping: one residual per present (t, species), in model order.
  expect(v.residuals).toHaveLength(3 * c.rows.length);
  for (let i = 0; i < c.rows.length; i++) {
    for (let j = 0; j < SPECIES.length; j++) {
      const r = v.residuals[i * SPECIES.length + j];
      const sp = SPECIES[j];
      expect(r.t).toBe(Number(c.rows[i].t));
      expect(r.species).toBe(sp);
      expect(r.observed).toBe(Number(c.rows[i][sp]));
      expect(Math.abs(r.residual)).toBeLessThanOrEqual(1e-8 * concScale(c));
    }
  }
}

describe('C3-2.1 fixture provenance', () => {
  it('is the frozen-C2-derived independent fixture with all cards', () => {
    expect(fixture.meta.provenance).toContain('C3-2');
    expect(Object.keys(fixture.meta.c2_hashes).sort()).toEqual([
      'm6_reference_data_json',
      'm6_reference_log_txt',
      'm6_reference_py',
      'test_core_py',
    ]);
    const ids = fixture.cards.map((c) => c.id);
    expect(ids).toEqual([
      'f1-forward-dense',
      'f2-forward-sparse',
      'f3-reverse-dominated',
      'f4-differing-ratio',
      'f5-near-equilibrium',
      'f6-exact-equilibrium',
      'f7-zero-initial',
      'f8-dilute',
      'f9-fast-near-upper',
    ]);
    for (const c of fixture.cards) {
      expect(c.sens_mode).toBe('ode');
      expect(Number(c.max_xi_rel_closed_vs_ode)).toBeLessThanOrEqual(1e-20);
    }
  });

  it('f6 is exact binary64 equilibrium with nonzero, proportional sensitivities', () => {
    const c = card('f6-exact-equilibrium');
    expect(c.is_exact_equilibrium_binary64).toBe(true);
    const a0 = Number(c.A0);
    const b0 = Number(c.B0);
    const c0 = Number(c.C0);
    for (const r of c.rows) {
      expect(Number(r.C)).toBe(c0);
      if (Number(r.t) === 0) continue;
      const sf = Number(r.Sf);
      const sr = Number(r.Sr);
      expect(Math.abs(sf)).toBeGreaterThan(0);
      expect(Math.abs(sr)).toBeGreaterThan(0);
      expect(Math.abs(sf / -sr - (a0 * b0) / c0)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('f7 zero initial A and C has zero sensitivities everywhere', () => {
    for (const r of card('f7-zero-initial').rows) {
      expect(Number(r.Sf)).toBe(0);
      expect(Number(r.Sr)).toBe(0);
    }
  });
});

describe('C3-2.1 noiseless joint recovery from the independent fixture', () => {
  for (const id of [
    'f1-forward-dense',
    'f2-forward-sparse',
    'f3-reverse-dominated',
    'f4-differing-ratio',
    'f5-near-equilibrium',
    'f9-fast-near-upper',
  ]) {
    it(`recovers kf, kr for ${id} (rel ≤ 1e-5)`, () => {
      expectNoiselessRecovery(id, 1e-5);
    });
  }

  it('recovers the dilute card f8 at 1e-3 scale (rel ≤ 1e-4)', () => {
    expectNoiselessRecovery('f8-dilute', 1e-4);
  });

  it('dense sampling carries strictly more sensitivity information than sparse', () => {
    const dense = sensitivityEnergy(card('f1-forward-dense'));
    const sparse = sensitivityEnergy(card('f2-forward-sparse'));
    expect(dense).toBeGreaterThan(sparse);
    expectNoiselessRecovery('f2-forward-sparse', 1e-5);
  });

  it('handles one missing observation without zero-filling or species swap', () => {
    const c = card('f1-forward-dense');
    const v = fitOk(c, { omitB: true });
    expect(v.observations.used).toBe(3 * c.rows.length - 1);
    expect(v.observations.excludedMissing).toBe(1);
    expect(v.residuals).toHaveLength(3 * c.rows.length - 1);
    expect(v.residuals.some((r) => r.species === 'B' && r.t === Number(c.rows[5].t))).toBe(false);
    expect(relErr(v.params.kf, truth(c).kf)).toBeLessThanOrEqual(1e-4);
    expect(relErr(v.params.kr, truth(c).kr)).toBeLessThanOrEqual(1e-4);
    expect(v.quality.status).toBe('ok');
  });
});

describe('C3-2.1 guess stability and honesty for bad guesses', () => {
  it('moderate guesses converge to the same estimates (f1)', () => {
    const c = card('f1-forward-dense');
    const t = truth(c);
    for (const ip of [
      { kf: 0.05, kr: 0.005 },
      { kf: 0.2, kr: 0.02 },
      { kf: 0.5, kr: 0.05 },
      { kf: 2, kr: 0.2 },
    ]) {
      const v = fitOk(c, { initialParams: ip });
      expect(v.quality.status, JSON.stringify(ip)).toBe('ok');
      expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(1e-5);
      expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(1e-5);
    }
  });

  it('reverse-dominated data recover from guesses on both sides of the optimum (f3)', () => {
    const c = card('f3-reverse-dominated');
    const t = truth(c);
    for (const ip of [
      { kf: 0.5, kr: 0.05 },
      { kf: 2, kr: 0.2 },
    ]) {
      const v = fitOk(c, { initialParams: ip });
      expect(v.quality.status).toBe('ok');
      expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(1e-5);
      expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(1e-5);
    }
  });

  it('differing-ratio and near-equilibrium cards are stable across guesses', () => {
    for (const id of ['f4-differing-ratio', 'f5-near-equilibrium']) {
      const c = card(id);
      const t = truth(c);
      for (const ip of [
        { kf: 0.02, kr: 0.002 },
        { kf: 0.05, kr: 0.005 },
        { kf: 0.2, kr: 0.02 },
        { kf: 0.5, kr: 0.05 },
        { kf: 2, kr: 0.2 },
      ]) {
        const v = fitOk(c, { initialParams: ip });
        expect(v.quality.status, `${id} ${JSON.stringify(ip)}`).toBe('ok');
        expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(1e-5);
        expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(1e-5);
      }
    }
  });

  it('dilute card recovers for guesses within the informative range (f8)', () => {
    const c = card('f8-dilute');
    const t = truth(c);
    for (const ip of [
      { kf: 0.02, kr: 0.002 },
      { kf: 0.05, kr: 0.005 },
      { kf: 0.2, kr: 0.02 },
      { kf: 0.5, kr: 0.05 },
    ]) {
      const v = fitOk(c, { initialParams: ip });
      expect(v.quality.status).toBe('ok');
      expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(1e-4);
      expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(1e-4);
    }
  });

  it('never silently trusts a bad local result from an extreme guess', () => {
    const c = card('f1-forward-dense');
    const res = fitModel(datasetOf(c), {
      modelId: M6,
      initialState: initial(c),
      optimizer: { initialParams: { kf: 0.01, kr: 0.001 }, multiStart: 1, seed: 42 },
    });
    if (res.ok) {
      expect(res.value.quality.status).not.toBe('ok');
      expect(res.value.quality.trustworthy).toBe(false);
    } else {
      expect(res.error.code).toBe('FIT_NOT_CONVERGED');
    }
    // Seeded multi-start from the same extreme guess recovers the optimum.
    const v = fitOk(c, { initialParams: { kf: 0.01, kr: 0.001 }, multiStart: 3 });
    expect(v.quality.status).toBe('ok');
    expect(relErr(v.params.kf, truth(c).kf)).toBeLessThanOrEqual(1e-5);
    expect(relErr(v.params.kr, truth(c).kr)).toBeLessThanOrEqual(1e-5);
  });

  it('same seed reproduces bit-identical estimates (multiStart=3)', () => {
    const c = card('f3-reverse-dominated');
    const a = fitOk(c, { multiStart: 3, seedOpt: 42 });
    const b = fitOk(c, { multiStart: 3, seedOpt: 42 });
    expect(a.params.kf).toBe(b.params.kf);
    expect(a.params.kr).toBe(b.params.kr);
    expect(a.objectiveValue).toBe(b.objectiveValue);
    expect(a.converged).toBe(true);
    expect(b.converged).toBe(true);
  });
});

describe('C3-2.1 deterministic noisy recovery', () => {
  it('f1 at sd=0.002 recovers within the noise (seeds 7/11/23)', () => {
    const c = card('f1-forward-dense');
    const t = truth(c);
    for (const seed of [7, 11, 23]) {
      const v = fitOk(c, { noiseSd: 0.002, seed });
      expect(v.converged).toBe(true);
      expect(v.quality.status).toBe('ok');
      expect(v.uncertainty.rank).toBe(2);
      const seKf = seOf(v, 'kf');
      const seKr = seOf(v, 'kr');
      expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(0.01);
      expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(0.03);
      expect(Math.abs(v.params.kf - t.kf)).toBeLessThanOrEqual(4 * seKf);
      expect(Math.abs(v.params.kr - t.kr)).toBeLessThanOrEqual(4 * seKr);
      expect(v.metrics.rmse).toBeGreaterThanOrEqual(0.5 * 0.002);
      expect(v.metrics.rmse).toBeLessThanOrEqual(1.5 * 0.002);
      expect(Math.abs(v.diagnostics.overall.mean)).toBeLessThanOrEqual(
        4 * 0.002 / Math.sqrt(v.metrics.n),
      );
      const ac = num(v.diagnostics.overall.autocorrelationLag1, 'autocorrelationLag1');
      expect(Math.abs(ac)).toBeLessThanOrEqual(0.4);
    }
  });

  it('same noisy seed reproduces bit-identical estimates', () => {
    const c = card('f1-forward-dense');
    const a = fitOk(c, { noiseSd: 0.002, seed: 7 });
    const b = fitOk(c, { noiseSd: 0.002, seed: 7 });
    expect(a.params.kf).toBe(b.params.kf);
    expect(a.params.kr).toBe(b.params.kr);
  });

  it('weakly conditioned f4 reports honest errors consistent with its SE', () => {
    const c = card('f4-differing-ratio');
    const t = truth(c);
    const v = fitOk(c, { noiseSd: 0.002, seed: 7 });
    expect(v.converged).toBe(true);
    expect(v.quality.status).toBe('ok');
    expect(v.uncertainty.rank).toBe(2);
    const seKf = seOf(v, 'kf');
    const seKr = seOf(v, 'kr');
    expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(0.15);
    expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(v.params.kf - t.kf)).toBeLessThanOrEqual(3 * seKf);
    expect(Math.abs(v.params.kr - t.kr)).toBeLessThanOrEqual(3 * seKr);
    // The data are genuinely weak for kr: the reported relative SE says so.
    expect(seKr / v.params.kr).toBeGreaterThanOrEqual(0.05);
  });

  it('reverse-dominated f3 recovers under noise with honest SE', () => {
    const c = card('f3-reverse-dominated');
    const t = truth(c);
    const v = fitOk(c, { noiseSd: 0.002, seed: 7 });
    expect(v.converged).toBe(true);
    expect(v.quality.status).toBe('ok');
    const seKf = seOf(v, 'kf');
    const seKr = seOf(v, 'kr');
    expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(0.06);
    expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(v.params.kf - t.kf)).toBeLessThanOrEqual(3 * seKf);
    expect(Math.abs(v.params.kr - t.kr)).toBeLessThanOrEqual(3 * seKr);
  });
});

describe('C3-2.1 non-identifiable data are rejected, never forced', () => {
  it('f6 exact equilibrium at its own IC is rejected (flat objective)', () => {
    const c = card('f6-exact-equilibrium');
    const res = fitModel(datasetOf(c), { modelId: M6, initialState: initial(c) });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    const details = res.error.details as { objectiveStart?: number; observationScale?: number };
    expect(num(details.objectiveStart ?? null, 'objectiveStart')).toBeLessThanOrEqual(
      1e-12 * num(details.observationScale ?? null, 'observationScale'),
    );
  });

  it('f7 zero initial A and C is rejected (no prediction sensitivity)', () => {
    const res = fitModel(datasetOf(card('f7-zero-initial')), {
      modelId: M6,
      initialState: initial(card('f7-zero-initial')),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('FIT_NOT_IDENTIFIABLE');
    const details = res.error.details as { parameter?: string };
    expect(['kf', 'kr']).toContain(details.parameter);
  });
});

describe('C3-2.1 model Jacobian contract vs independent fixture', () => {
  it('rows A,B,C with columns [kf,kr], physical derivatives, rel ≤ 1e-12', () => {
    const got = getModel(M6);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    const jac = modelJacobian(got.value);
    for (const id of [
      'f1-forward-dense',
      'f3-reverse-dominated',
      'f5-near-equilibrium',
      'f6-exact-equilibrium',
      'f8-dilute',
      'f9-fast-near-upper',
    ]) {
      const c = card(id);
      const kf = Number(c.kf);
      const kr = Number(c.kr);
      const y0 = [Number(c.A0), Number(c.B0), Number(c.C0)];
      for (const r of c.rows) {
        const t = Number(r.t);
        const j = jac(t, y0, [kf, kr]);
        expect(j).toHaveLength(3);
        for (const row of j) expect(row).toHaveLength(2);
        const sf = Number(r.Sf);
        const sr = Number(r.Sr);
        const ref: number[][] = [
          [-sf, -sr],
          [-sf, -sr],
          [sf, sr],
        ];
        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < 2; col++) {
            const scale = Math.max(Math.abs(ref[row][col]), 1e-300);
            expect(
              Math.abs(j[row][col] - ref[row][col]) / scale,
              `${id} t=${r.t} row=${row} col=${col}`,
            ).toBeLessThanOrEqual(1e-12);
          }
        }
      }
    }
  });
});

describe('C3-2.1 boundary handling', () => {
  it('honours a user bound box containing the optimum and stays inside it', () => {
    const c = card('f9-fast-near-upper');
    const t = truth(c);
    const bounds: Record<string, [number, number]> = { kf: [50, 500], kr: [0.01, 0.2] };
    const v = fitOk(c, { bounds, initialParams: { kf: 400, kr: 0.15 } });
    expect(v.boundsUsed).toEqual(bounds);
    expect(v.params.kf).toBeLessThanOrEqual(500);
    expect(v.params.kf).toBeGreaterThanOrEqual(50);
    expect(v.params.kr).toBeLessThanOrEqual(0.2);
    expect(v.params.kr).toBeGreaterThanOrEqual(0.01);
    expect(v.converged).toBe(true);
    expect(v.quality.status).toBe('ok');
    expect(relErr(v.params.kf, t.kf)).toBeLessThanOrEqual(1e-6);
    expect(relErr(v.params.kr, t.kr)).toBeLessThanOrEqual(1e-6);
  });

  it('rejects an initial guess outside the user bound box instead of clamping', () => {
    const c = card('f9-fast-near-upper');
    const res = fitModel(datasetOf(c), {
      modelId: M6,
      initialState: initial(c),
      bounds: { kf: [50, 500], kr: [0.01, 0.2] },
      optimizer: { initialParams: { kf: 0.1, kr: 0.05 }, multiStart: 1 },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('PARAM_OUT_OF_BOUNDS');
  });
});