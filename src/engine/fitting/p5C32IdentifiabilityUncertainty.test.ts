/**
 * P5-2 C3-2.2 — M6 (A + B ⇌ C) identifiability and uncertainty integration.
 *
 * Sensitivity evidence is INDEPENDENT of the production model: every reference
 * Fisher matrix below is assembled from the fixture's Sf = ∂ξ/∂kf, Sr = ∂ξ/∂kr
 * columns, which were computed OUTSIDE the repo from the frozen C2 mpmath
 * reference (see p5C32BimolecularFitting.test.ts). The production Jacobian is
 * only compared against those columns; it is never the sole proof.
 *
 * Pre-registered gates (fixed before first execution, never loosened):
 * - Working-space Fisher (default parameterIds ['kf','kr'], all species
 *   observed, weights w_s = 1/σ_s²):
 *     F = Σ_t Σ_s w_s [kf·(±Sf), kr·(±Sr)]ᵀ[kf·(±Sf), kr·(±Sr)]
 *   (rows A,B = (−Sf,−Sr), C = (+Sf,+Sr); every species term adds +SfSr to the
 *   cross entry). Production fisherInformation must match this independent
 *   formula at rel ≤ 1e-12 for f1/f3/f8/f9 with unit weights and for f1 with
 *   declared σ. The chain rule is applied exactly ONCE at the Fisher layer:
 *   F_work = diag(kf,kr)·F_physical·diag(kf,kr) (not diag²). The model layer
 *   returns physical derivatives (row C, col kf = +Sf, no kf factor).
 * - Normal full rank (f1 at truth, σ = 1, weightedSse = 1 so s² = 1/31):
 *   rank 2, identifiable, cond equals the analytic 2×2 cond of the independent
 *   F at rel ≤ 1e-9; SE_p = p·√(s²·inv(F)_kk) rel ≤ 1e-9; log-space
 *   CI = p·exp(∓t·√(s²·inv(F)_kk)) with t(ν=31) = 1.96+2.373/31 (Cornish-
 *   Fisher); ρ = −F01/√(F00·F11) abs ≤ 1e-12. This simultaneously proves the
 *   chain is applied once (the CI width encodes the log-space SE, not p·SE).
 * - Exact equilibrium (f6, M = 0 exactly, constant concentration trace):
 *   sensitivities are NONZERO and proportional (Sf/(−Sr)=A0B0/C0), so F is
 *   nonzero but exactly rank 1: F = 3kf²ΣSf²·[[1,−1],[−1,1]] rel ≤ 1e-12,
 *   cond = Infinity, logDet = −Infinity, logDeterminantValid = false,
 *   identifiable = false. computeFitUncertainty must report rank 1 with SE,
 *   CI and correlation NULL (never a fabricated finite value, never zero).
 *   The human-readable warning must say SE/CI are not reported (null).
 * - Zero initial concentration (f7): all sensitivities zero → F = 0, rank 0,
 *   no information warning; uncertainty SE null.
 * - Highly correlated but full rank (f6 rows with y0 = [0.5,0.5,1]): rank 2,
 *   cond ≈ 171 (< 1e8) so identifiable, |ρ| ≥ 0.98, finite SE and finite CI
 *   strictly bracketing the estimate. Strong correlation alone is not treated
 *   as rank deficiency.
 * - Ill-conditioned full rank (f1 sensitivities at t = 1e-4,1e-3,1e-2):
 *   rank 2 with cond ≥ 1e8 → identifiable = false; SE stays finite (this is
 *   not rank deficiency) and is flagged by the condition-number and
 *   relative-SE cautions. Fisher keeps logDeterminantValid = true and a finite
 *   (very negative) logDet; the design is not regularized into a fake result.
 * - End-to-end consistency (noisy f4, sd = 0.002 seed 7, 27 obs, dof = 25):
 *   fit SE/CI at the optimum must equal s²·inv(F) with the Fisher matrix
 *   computed by the public fisherInformation at the SAME fitted parameters,
 *   using t(ν=25) = 2.06: SE rel ≤ 1e-9, CI endpoints rel ≤ 1e-9,
 *   ρ abs ≤ 1e-12. Uncertainty produces no cautions for this well-posed fit.
 * - End-to-end rank deficiency (constant f6 rows, initial A off the data by
 *   1e-6): the LM converges to a near-perfect fit (rmse ≤ 1e-5) yet the fit
 *   must be converged AND rejected as scientifically invalid, rank 1, with
 *   null SE/CI/correlation — the C3-2-P1-01 gating proven end to end.
 *
 * Issue Ledger:
 * - C3-2-P1-01 (fixed in fitting/uncertainty.ts): rank < nFree no longer
 *   yields finite SE/CI from a numerically singular JᵀWJ. This file locks the
 *   behavior for M6 and checks the warning text.
 * - C3-2-P2 (observed, not changed): a full-rank but uninformative logScale
 *   direction can make the log-space 95% CI endpoints underflow/overflow to
 *   0/Infinity (honest unbounded interval, still flagged by cond ≥ 1e8). Not
 *   M6-specific; no finite value is fabricated and the SE remains finite.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeFitUncertainty,
  fisherInformation,
  fitModel,
  gaussian,
  getModel,
  modelJacobian,
  mulberry32,
  uncertaintyWarnings,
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
  rows: Row[];
}
interface Fixture {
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

type Mat = number[][];

function card(id: string): Card {
  const c = fixture.cards.find((x) => x.id === id);
  if (!c) throw new Error(`missing fixture card ${id}`);
  return c;
}

function initial(c: Card): InitialState {
  return { t0: 0, values: { A: Number(c.A0), B: Number(c.B0), C: Number(c.C0) } };
}

function timesOf(c: Card): number[] {
  return c.rows.map((r) => Number(r.t));
}

function datasetOf(
  c: Card,
  opts: { noiseSd?: number; seed?: number } = {},
): ExperimentDataset {
  const sd = opts.noiseSd ?? 0;
  const rng = sd > 0 ? mulberry32(opts.seed ?? 0) : null;
  return {
    id: `c322-${c.id}`,
    name: c.id,
    source: 'preset',
    synthetic: true,
    species: [...SPECIES],
    points: c.rows.map((r) => {
      const concentrations: Record<string, number> = {};
      for (const sp of SPECIES) {
        concentrations[sp] = Number(r[sp]) + (rng ? gaussian(rng) * sd : 0);
      }
      return { t: Number(r.t), concentrations };
    }),
    units: { time: 's', concentration: 'mol/L' },
    meta: { noiseSd: sd, dataSeed: opts.seed ?? 0 },
  };
}

function relDiff(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);
}

/**
 * Independent working-space Fisher from fixture sensitivities only.
 * `wA,wB,wC` are measurement weights 1/σ² per species. Sign layout:
 * A,B rows (−Sf,−Sr), C row (+Sf,+Sr), so every species adds +SfSr.
 */
function independentFisher(c: Card, wA = 1, wB = 1, wC = 1): Mat {
  const kf = Number(c.kf);
  const kr = Number(c.kr);
  const wSum = wA + wB + wC;
  let sumSf2 = 0;
  let sumSr2 = 0;
  let sumSfSr = 0;
  for (const r of c.rows) {
    const sf = Number(r.Sf);
    const sr = Number(r.Sr);
    sumSf2 += sf * sf;
    sumSr2 += sr * sr;
    sumSfSr += sf * sr;
  }
  return [
    [kf * kf * wSum * sumSf2, kf * kr * wSum * sumSfSr],
    [kf * kr * wSum * sumSfSr, kr * kr * wSum * sumSr2],
  ];
}

function eigen2(m: Mat): { lambdaMin: number; lambdaMax: number; condition: number } {
  const tr = m[0][0] + m[1][1];
  const det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
  const disc = Math.sqrt(Math.max(tr * tr - 4 * det, 0));
  const lambdaMax = (tr + disc) / 2;
  const lambdaMin = (tr - disc) / 2;
  return { lambdaMin, lambdaMax, condition: lambdaMax / lambdaMin };
}

function inv2(m: Mat): Mat {
  const det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
  return [
    [m[1][1] / det, -m[0][1] / det],
    [-m[1][0] / det, m[0][0] / det],
  ];
}

function fisherOf(
  c: Card,
  times: number[],
  params: Record<string, number>,
  opts: { parameterIds?: string[]; sigma?: Record<string, number> } = {},
) {
  const res = fisherInformation({
    modelId: M6,
    initialState: initial(c),
    params,
    times,
    observedSpecies: [...SPECIES],
    parameterIds: opts.parameterIds,
    sigma: opts.sigma,
  });
  expect(res.ok, res.ok ? '' : `fisher failed: ${res.error.code}`).toBe(true);
  if (!res.ok) throw new Error(res.error.code);
  return res.value;
}

function uncertaintyOf(
  y0: number[],
  params: number[],
  times: number[],
  weightedSse: number,
) {
  const model = getModel(M6);
  expect(model.ok).toBe(true);
  if (!model.ok) throw new Error('model missing');
  return computeFitUncertainty({
    model: model.value,
    t0: 0,
    y0,
    params,
    freeIdx: [0, 1],
    observations: times.flatMap((t) =>
      SPECIES.map((_, col) => ({ t, col, weight: 1 })),
    ),
    weightedSse,
  });
}

function num(x: number | null, label: string): number {
  if (x === null) throw new Error(`${label} is null`);
  return x;
}

describe('C3-2.2 Fisher matrix vs the independent fixture calculation', () => {
  for (const id of ['f1-forward-dense', 'f3-reverse-dominated', 'f8-dilute', 'f9-fast-near-upper']) {
    it(`matches the fixture formula at rel <= 1e-12, order [kf,kr] (${id})`, () => {
      const c = card(id);
      const f = fisherOf(c, timesOf(c), { kf: Number(c.kf), kr: Number(c.kr) });
      const ind = independentFisher(c);
      expect(f.parameterIds).toEqual(['kf', 'kr']);
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          expect(
            relDiff(f.matrix[i][j], ind[i][j]),
            `${id} F[${i}][${j}]`,
          ).toBeLessThanOrEqual(1e-12);
        }
      }
      expect(f.rank).toBe(2);
      expect(f.identifiable).toBe(true);
      // Diagnostic scalars follow the same independent matrix.
      const { condition } = eigen2(ind);
      expect(relDiff(f.conditionNumber, condition)).toBeLessThanOrEqual(1e-9);
      const logDet = Math.log(ind[0][0] * ind[1][1] - ind[0][1] * ind[1][0]);
      expect(f.logDeterminantValid).toBe(true);
      expect(Math.abs(f.logDeterminant - logDet)).toBeLessThanOrEqual(
        1e-9 * Math.max(1, Math.abs(logDet)),
      );
    });
  }

  it('permuting parameterIds permutes the matrix exactly', () => {
    const c = card('f1-forward-dense');
    const base = fisherOf(c, timesOf(c), { kf: Number(c.kf), kr: Number(c.kr) });
    const perm = fisherOf(c, timesOf(c), { kf: Number(c.kf), kr: Number(c.kr) }, {
      parameterIds: ['kr', 'kf'],
    });
    expect(perm.parameterIds).toEqual(['kr', 'kf']);
    expect(relDiff(perm.matrix[0][0], base.matrix[1][1])).toBeLessThanOrEqual(1e-15);
    expect(relDiff(perm.matrix[1][1], base.matrix[0][0])).toBeLessThanOrEqual(1e-15);
    expect(relDiff(perm.matrix[0][1], base.matrix[0][1])).toBeLessThanOrEqual(1e-15);
  });

  it('declared per-species sigma enters exactly once (weighted F)', () => {
    const c = card('f1-forward-dense');
    const sigma = { A: 0.01, B: 0.02, C: 0.05 };
    const f = fisherOf(c, timesOf(c), { kf: Number(c.kf), kr: Number(c.kr) }, { sigma });
    const ind = independentFisher(c, 1 / sigma.A ** 2, 1 / sigma.B ** 2, 1 / sigma.C ** 2);
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        expect(relDiff(f.matrix[i][j], ind[i][j]), `weighted F[${i}][${j}]`).toBeLessThanOrEqual(
          1e-12,
        );
      }
    }
  });

  it('applies the logScale chain exactly once at the Fisher layer (diag, not diag²)', () => {
    const c = card('f1-forward-dense');
    const kf = Number(c.kf);
    const kr = Number(c.kr);
    const f = fisherOf(c, timesOf(c), { kf, kr });
    // Physical Fisher from fixture (no chain factors at all).
    let s11 = 0;
    let s12 = 0;
    let s22 = 0;
    for (const r of c.rows) {
      const sf = Number(r.Sf);
      const sr = Number(r.Sr);
      s11 += 3 * sf * sf;
      s12 += 3 * sf * sr;
      s22 += 3 * sr * sr;
    }
    const phys: Mat = [
      [s11, s12],
      [s12, s22],
    ];
    // F_work = diag(kf,kr) F_phys diag(kf,kr)
    expect(relDiff(f.matrix[0][0], kf * kf * phys[0][0])).toBeLessThanOrEqual(1e-12);
    expect(relDiff(f.matrix[0][1], kf * kr * phys[0][1])).toBeLessThanOrEqual(1e-12);
    expect(relDiff(f.matrix[1][1], kr * kr * phys[1][1])).toBeLessThanOrEqual(1e-12);
    // Would be kf² vs kf⁴ if the chain were applied twice; kf = 0.5 separates them.
    expect(relDiff(f.matrix[0][0] / phys[0][0], kf * kf)).toBeLessThanOrEqual(1e-12);
    expect(relDiff(f.matrix[0][0] / phys[0][0], kf ** 4)).toBeGreaterThanOrEqual(0.1);
    // Model layer exposes physical derivatives: row C, col kf = +Sf (no kf·Sf).
    const model = getModel(M6);
    if (!model.ok) throw new Error('model missing');
    const jac = modelJacobian(model.value);
    const row = c.rows[c.rows.length - 1];
    const j = jac(Number(row.t), [Number(c.A0), Number(c.B0), Number(c.C0)], [kf, kr]);
    expect(relDiff(j[2][0], Number(row.Sf))).toBeLessThanOrEqual(1e-12);
    expect(relDiff(j[0][0], -Number(row.Sf))).toBeLessThanOrEqual(1e-12);
  });
});

describe('C3-2.2 uncertainty from the independent Fisher (normal full rank, f1)', () => {
  it('matches s²·inv(F): SE, log-space Student-t CI, correlation; chain once', () => {
    const c = card('f1-forward-dense');
    const times = timesOf(c);
    const nObs = times.length * 3;
    const dof = nObs - 2;
    expect(nObs).toBe(33);
    expect(dof).toBe(31);
    const weightedSse = 1;
    const s2 = weightedSse / dof;
    const u = uncertaintyOf([1, 0.8, 0], [0.5, 0.02], times, weightedSse);
    const f = independentFisher(c);
    const inv = inv2(f);
    const { condition } = eigen2(f);

    expect(u.rank).toBe(2);
    expect(u.nFree).toBe(2);
    expect(u.identifiable).toBe(true);
    expect(relDiff(num(u.residualVariance, 's2'), s2)).toBeLessThanOrEqual(1e-15);
    expect(relDiff(u.conditionNumber, condition)).toBeLessThanOrEqual(1e-9);

    // t(ν=31 > 30) via the frozen Cornish-Fisher expansion.
    const tCrit = 1.96 + 2.373 / dof;
    const params = [0.5, 0.02];
    const ids = ['kf', 'kr'];
    for (let k = 0; k < 2; k++) {
      const seZ = Math.sqrt(s2 * inv[k][k]);
      const seExpected = params[k] * seZ;
      const ciExpected: [number, number] = [
        params[k] * Math.exp(-tCrit * seZ),
        params[k] * Math.exp(tCrit * seZ),
      ];
      const pu = u.params[ids[k]];
      expect(relDiff(num(pu.standardError, `SE(${ids[k]})`), seExpected)).toBeLessThanOrEqual(1e-9);
      const ci = pu.ci95;
      if (ci === null) throw new Error(`CI(${ids[k]}) is null`);
      expect(relDiff(ci[0]!, ciExpected[0])).toBeLessThanOrEqual(1e-9);
      expect(relDiff(ci[1]!, ciExpected[1])).toBeLessThanOrEqual(1e-9);
      // The log-space CI is asymmetric and centered at p (chain applied once).
      expect(Math.abs(Math.sqrt(ci[0]! * ci[1]!) - params[k])).toBeLessThanOrEqual(1e-12);
    }

    const rhoExpected = -f[0][1] / Math.sqrt(f[0][0] * f[1][1]);
    expect(Math.abs(num(u.correlation.kf.kr, 'rho') - rhoExpected)).toBeLessThanOrEqual(1e-12);
    expect(u.correlation.kf.kf).toBe(1);
  });
});

describe('C3-2.2 exact equilibrium M = 0: constant trace, nonzero sensitivities, rank 1', () => {
  const c = card('f6-exact-equilibrium');

  it('fixture sensitivities are nonzero and proportional (A0B0/C0)', () => {
    const ratio = (Number(c.A0) * Number(c.B0)) / Number(c.C0);
    for (const r of c.rows) {
      if (Number(r.t) === 0) continue;
      expect(Number(r.Sf)).not.toBe(0);
      expect(Number(r.Sr)).not.toBe(0);
      expect(Math.abs(Number(r.Sf) / -Number(r.Sr) - ratio)).toBeLessThanOrEqual(1e-12);
    }
  });

  it('Fisher is nonzero but exactly rank 1 (independent rank-1 formula)', () => {
    const kf = Number(c.kf);
    let sumSf2 = 0;
    for (const r of c.rows) sumSf2 += Number(r.Sf) ** 2;
    const scale = 3 * kf * kf * sumSf2;
    expect(scale).toBeGreaterThan(0);
    const f = fisherOf(c, timesOf(c), { kf, kr: Number(c.kr) });
    expect(f.rank).toBe(1);
    expect(f.identifiable).toBe(false);
    expect(f.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(f.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(f.logDeterminantValid).toBe(false);
    expect(relDiff(f.matrix[0][0], scale)).toBeLessThanOrEqual(1e-12);
    expect(relDiff(f.matrix[0][1], -scale)).toBeLessThanOrEqual(1e-12);
    expect(relDiff(f.matrix[1][1], scale)).toBeLessThanOrEqual(1e-12);
  });

  it('uncertainty reports null SE/CI/correlation and says so (never 0 or finite)', () => {
    const u = uncertaintyOf([0.5, 0.5, 0.5], [0.2, 0.1], timesOf(c), 1);
    expect(u.rank).toBe(1);
    expect(u.identifiable).toBe(false);
    expect(u.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    for (const id of ['kf', 'kr']) {
      expect(u.params[id].standardError).toBeNull();
      expect(u.params[id].ci95).toBeNull();
      expect(u.correlation[id][id]).toBeNull();
    }
    expect(u.correlation.kf.kr).toBeNull();
    // residual variance is still estimable (n=18, dof=16); it is the rank that blocks SE.
    expect(u.residualVariance).not.toBeNull();

    const warnings = uncertaintyWarnings(u, { kf: 0.2, kr: 0.1 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('秩 1 < 自由参数数 2');
    expect(warnings[0]).toContain('不予报告（null）');
    expect(warnings[0]).toContain('不提供任何有限数值');
    expect(warnings[0]).not.toContain('仅供参考');
  });
});

describe('C3-2.2 zero initial concentration (f7): no information at all', () => {
  const c = card('f7-zero-initial');

  it('Fisher is the zero matrix with rank 0 and no valid log-det', () => {
    const f = fisherOf(c, timesOf(c), { kf: Number(c.kf), kr: Number(c.kr) });
    expect(f.matrix.flat().every((v) => v === 0)).toBe(true);
    expect(f.rank).toBe(0);
    expect(f.conditionNumber).toBe(Number.POSITIVE_INFINITY);
    expect(f.logDeterminant).toBe(Number.NEGATIVE_INFINITY);
    expect(f.logDeterminantValid).toBe(false);
    expect(f.identifiable).toBe(false);
    expect(f.warnings.some((w) => w.includes('所有采样时刻的灵敏度为零'))).toBe(true);
  });

  it('uncertainty reports rank 0 with null SE/CI', () => {
    const u = uncertaintyOf([0, 0.5, 0], [1, 0.4], timesOf(c), 1);
    expect(u.rank).toBe(0);
    expect(u.identifiable).toBe(false);
    expect(u.params.kf.standardError).toBeNull();
    expect(u.params.kr.standardError).toBeNull();
  });
});

describe('C3-2.2 strongly correlated sensitivities without rank deficiency', () => {
  it('y0 = [0.5,0.5,1] gives rank 2, cond ~ 171, |rho| > 0.98, finite SE and CI', () => {
    const c = card('f6-exact-equilibrium');
    const u = uncertaintyOf([0.5, 0.5, 1.0], [0.2, 0.1], timesOf(c), 1);
    expect(u.rank).toBe(2);
    expect(u.conditionNumber).toBeGreaterThan(100);
    expect(u.conditionNumber).toBeLessThan(1000);
    expect(u.identifiable).toBe(true);
    expect(Math.abs(num(u.correlation.kf.kr, 'rho'))).toBeGreaterThanOrEqual(0.98);
    for (const [id, p] of [['kf', 0.2], ['kr', 0.1]] as const) {
      const se = num(u.params[id].standardError, `SE(${id})`);
      expect(se).toBeGreaterThan(0);
      const ci = u.params[id].ci95;
      if (ci === null) throw new Error(`CI(${id}) is null`);
      expect(Number.isFinite(ci[0])).toBe(true);
      expect(Number.isFinite(ci[1])).toBe(true);
      expect(ci[0]).toBeLessThan(p);
      expect(ci[1]).toBeGreaterThan(p);
    }
  });
});

describe('C3-2.2 ill-conditioned but full rank (cond >= 1e8)', () => {
  const c = card('f1-forward-dense');
  const times = [1e-4, 1e-3, 1e-2];

  it('Fisher keeps a finite, valid log-det but is not identifiable', () => {
    const f = fisherOf(c, times, { kf: 0.5, kr: 0.02 });
    expect(f.rank).toBe(2);
    expect(f.conditionNumber).toBeGreaterThanOrEqual(1e8);
    expect(f.identifiable).toBe(false);
    expect(f.logDeterminantValid).toBe(true);
    expect(Number.isFinite(f.logDeterminant)).toBe(true);
    expect(f.warnings.some((w) => w.includes('条件数 κ='))).toBe(true);
  });

  it('uncertainty keeps finite SE (flagged), never rank-deficient null', () => {
    const dof = 3 * 3 - 2;
    const u = uncertaintyOf([1, 0.8, 0], [0.5, 0.02], times, 4e-6 * dof);
    expect(u.rank).toBe(2);
    expect(u.conditionNumber).toBeGreaterThanOrEqual(1e8);
    expect(u.identifiable).toBe(false);
    expect(num(u.params.kf.standardError, 'SE(kf)')).toBeGreaterThan(0);
    expect(num(u.params.kr.standardError, 'SE(kr)')).toBeGreaterThan(0);
    expect(Math.abs(num(u.correlation.kf.kr, 'rho'))).toBeGreaterThan(0.99);

    const warnings = uncertaintyWarnings(u, { kf: 0.5, kr: 0.02 });
    expect(warnings.some((w) => w.includes('条件数 κ='))).toBe(true);
    expect(warnings.some((w) => w.includes('相对标准误'))).toBe(true);
  });
});

describe('C3-2.2 end-to-end: noisy f4 fit is consistent with Fisher at the optimum', () => {
  it('SE/CI/correlation equal s²·inv(fisherInformation(fitted)) with t(25)=2.06', () => {
    const c = card('f4-differing-ratio');
    const res = fitModel(datasetOf(c, { noiseSd: 0.002, seed: 7 }), {
      modelId: M6,
      initialState: initial(c),
      optimizer: { multiStart: 1, seed: 42 },
    });
    expect(res.ok, res.ok ? '' : `fit failed: ${res.error.code}`).toBe(true);
    if (!res.ok) throw new Error(res.error.code);
    const v: FitResult = res.value;

    expect(v.converged).toBe(true);
    expect(v.quality.status).toBe('ok');
    expect(v.uncertainty.rank).toBe(2);
    expect(v.uncertainty.identifiable).toBe(true);
    expect(v.metrics.n).toBe(27);
    const dof = 27 - 2;
    expect(dof).toBe(25);

    const s2 = num(v.uncertainty.residualVariance, 's2');
    expect(relDiff(s2, v.metrics.sse / dof)).toBeLessThanOrEqual(1e-12);

    const f = fisherOf(c, timesOf(c), { kf: v.params.kf, kr: v.params.kr });
    const inv = inv2(f.matrix);
    const tCrit = 2.06; // Student-t 0.975, dof 25 (frozen table entry)
    const estimates = [v.params.kf, v.params.kr];
    const ids = ['kf', 'kr'];
    for (let k = 0; k < 2; k++) {
      const seZ = Math.sqrt(s2 * inv[k][k]);
      const se = estimates[k] * seZ;
      const ci: [number, number] = [
        estimates[k] * Math.exp(-tCrit * seZ),
        estimates[k] * Math.exp(tCrit * seZ),
      ];
      const pu = v.uncertainty.params[ids[k]];
      expect(relDiff(num(pu.standardError, `SE(${ids[k]})`), se)).toBeLessThanOrEqual(1e-9);
      const gotCi = pu.ci95;
      if (gotCi === null) throw new Error(`CI(${ids[k]}) is null`);
      expect(relDiff(gotCi[0]!, ci[0])).toBeLessThanOrEqual(1e-9);
      expect(relDiff(gotCi[1]!, ci[1])).toBeLessThanOrEqual(1e-9);
    }
    const rhoExpected = -f.matrix[0][1] / Math.sqrt(f.matrix[0][0] * f.matrix[1][1]);
    expect(Math.abs(num(v.uncertainty.correlation.kf.kr, 'rho') - rhoExpected)).toBeLessThanOrEqual(
      1e-12,
    );
    // Well-posed fit → no uncertainty cautions.
    expect(uncertaintyWarnings(v.uncertainty, v.params)).toEqual([]);

    // Parameter identity/order/units are [kf,kr] throughout the result.
    expect(Object.keys(v.params)).toEqual(['kf', 'kr']);
    expect(Object.keys(v.paramUnits)).toEqual(['kf', 'kr']);
    expect(v.paramUnits.kf).toBe('L·mol⁻¹·s⁻¹');
    expect(v.paramUnits.kr).toBe('s⁻¹');
  });
});

describe('C3-2.2 end-to-end: converged rank-deficient fit is rejected, not faked (P1-01)', () => {
  it('near-perfect fit from a 1e-6 off-manifold start still has null SE/CI', () => {
    const c = card('f6-exact-equilibrium');
    const res = fitModel(datasetOf(c), {
      modelId: M6,
      initialState: { t0: 0, values: { A: 0.5 + 1e-6, B: 0.5, C: 0.5 } },
      optimizer: { multiStart: 3, seed: 42 },
    });
    expect(res.ok, res.ok ? '' : `fit failed: ${res.error.code}`).toBe(true);
    if (!res.ok) throw new Error(res.error.code);
    const v: FitResult = res.value;

    expect(v.converged).toBe(true);
    expect(v.metrics.rmse).toBeLessThanOrEqual(1e-5);
    expect(v.uncertainty.rank).toBe(1);
    expect(v.uncertainty.identifiable).toBe(false);
    expect(v.quality.status).not.toBe('ok');
    expect(v.quality.trustworthy).toBe(false);

    for (const id of ['kf', 'kr']) {
      expect(v.uncertainty.params[id].standardError).toBeNull();
      expect(v.uncertainty.params[id].ci95).toBeNull();
      expect(v.uncertainty.correlation[id][id]).toBeNull();
      expect(Number.isFinite(v.params[id])).toBe(true);
    }
    expect(v.warnings.some((w) => w.includes('不予报告（null）'))).toBe(true);
  });
});