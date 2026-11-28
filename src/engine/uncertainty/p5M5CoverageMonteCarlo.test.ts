/**
 * P5-2 Batch C, C1.1 WP6: Monte Carlo coverage study of the EXISTING M5
 * reversible-first-order model through the generic statistical stack
 * (fitModel WLS + fit.uncertainty local Fisher CI + bootstrapUncertainty
 * percentile CI). No production model / fitting / Fisher / bootstrap core is
 * modified — this file only adds an offline acceptance study.
 *
 * Independence discipline (mandatory):
 *  - Synthetic data are generated from a SEPARATE scalar-linear-ODE closed form
 *    (A(t) = a∞ + (A0 − a∞)·e^(−λt), B = T − A) plus seeded Gaussian noise. The
 *    model's own analytical()/jacobian() is NEVER used to produce the reference
 *    concentrations or the expected coverage.
 *  - The "actual" side is always the production engine output: fit.uncertainty
 *    for the local normal-approximation CI and bootstrapUncertainty for the
 *    percentile CI.
 *
 * Three frozen scenarios (design pre-registered BEFORE running; ratios are from
 * the independent closed-form Fisher, so they do not depend on the engine):
 *  - A good identifiability : kf=0.5, kr=0.05, A0=1, B0=0, taut, |ρ|≈0.56, κ≈18.
 *  - B moderate correlation  : kf=0.3, kr=0.1, A0=1, B0=0,  |ρ|≈0.79, κ≈29.
 *  - C near-degenerate      : kf=0.1, kr=0.2, A0=0.33, B0=0.13 (near a∞), |ρ|≈0.999, κ≈1.7e3, full rank.
 *
 * Coverage is the frequency that the FROZEN true (kf, kr) lies inside the 95%
 * interval/region. Percentages use the Clopper-Pearson exact binomial interval.
 * Failures are never silently dropped: every trial is counted (fit error,
 * non-convergence, unidentifiability, bootstrap refusal) and each coverage rate
 * reports its own explicit denominator ("valid interval" count).
 *
 * The near-degenerate scenario C is NOT gated on a coverage-quality threshold:
 * it exists precisely to expose where the local normal approximation and the
 * global bootstrap diverge, and any deviation is reported, not tuned away.
 */
import { describe, expect, it } from 'vitest';
import {
  bootstrapUncertainty,
  fitModel,
  gaussian,
  mulberry32,
  type BootstrapResult,
  type DataPoint,
  type ExperimentDataset,
  type FitQualityStatus,
  type FitResult,
  type SpeciesId,
} from '@/engine';

const M5 = 'reversible-first-order';

// Frozen experimental constants (pre-registered).
const N_TRIALS = 100;
const N_RESAMPLES = 36;
const MIN_SUCCESSFUL = 10;
const CONFIDENCE = 0.95;
/** χ²(2, 0.95) = −2·ln(0.05): the 95% joint (elliptical) threshold on d². */
const CHI2_2_95 = -2 * Math.log(0.05);

interface RatePair {
  kf: number;
  kr: number;
}

interface Scenario {
  id: string;
  label: string;
  truth: RatePair;
  a0: number;
  b0: number;
  times: number[];
  sigma: number;
  baseSeed: number;
}

const SCENARIOS: Scenario[] = [
  {
    id: 'A-good',
    label: '良好可辨识（低相关）',
    truth: { kf: 0.5, kr: 0.05 },
    a0: 1,
    b0: 0,
    times: [0, 1, 2, 5, 10, 20, 40],
    sigma: 0.01,
    baseSeed: 100003,
  },
  {
    id: 'B-moderate',
    label: '中等相关（满秩）',
    truth: { kf: 0.3, kr: 0.1 },
    a0: 1,
    b0: 0,
    times: [0, 0.5, 1, 2, 4, 8],
    sigma: 0.01,
    baseSeed: 200003,
  },
  {
    id: 'C-near-degenerate',
    label: '近退化（高相关，满秩病态）',
    truth: { kf: 0.1, kr: 0.2 },
    a0: 0.33,
    b0: 0.13,
    times: [0, 0.5, 1, 2, 4, 8],
    sigma: 0.005,
    baseSeed: 300003,
  },
];

// ---------------------------------------------------------------------------
// Independent reference (NOT the model under test).
// ---------------------------------------------------------------------------

function refConc(t: number, p: RatePair, a0: number, b0: number): [number, number] {
  const lam = p.kf + p.kr;
  const total = a0 + b0;
  const aInf = (p.kr * total) / lam;
  const a = aInf + (a0 - aInf) * Math.exp(-lam * t);
  return [a, total - a];
}

function refSensA(t: number, p: RatePair, a0: number, b0: number): [number, number] {
  const lam = p.kf + p.kr;
  const total = a0 + b0;
  const E = Math.exp(-lam * t);
  const phi = (1 - E) / lam;
  const aInf = (p.kr * total) / lam;
  const bInf = (p.kf * total) / lam;
  const transient = t * (a0 - aInf) * E;
  return [-aInf * phi - transient, bInf * phi - transient];
}

/** Independent working-space 2×2 Fisher; returns the estimate correlation −F12/√(F11F22). */
function indepFisherCorr(scn: Scenario): { rho: number; rank2: boolean; cond: number } {
  const F = [
    [0, 0],
    [0, 0],
  ];
  for (const t of scn.times) {
    for (const sp of ['A', 'B'] as SpeciesId[]) {
      const s = refSensA(t, scn.truth, scn.a0, scn.b0);
      const row = sp === 'A' ? s : ([-s[0], -s[1]] as [number, number]);
      const g = [row[0] * scn.truth.kf, row[1] * scn.truth.kr];
      const w = 1 / (scn.sigma * scn.sigma);
      for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) F[u][v] += w * g[u] * g[v];
    }
  }
  const det = F[0][0] * F[1][1] - F[0][1] * F[1][0];
  const tr = F[0][0] + F[1][1];
  const disc = Math.sqrt(Math.max(0, tr * tr - 4 * det));
  const lmin = (tr - disc) / 2;
  const lmax = (tr + disc) / 2;
  return {
    rho: -F[0][1] / Math.sqrt(F[0][0] * F[1][1]),
    rank2: lmin > 1e-12 * lmax,
    cond: lmax / lmin,
  };
}

/** Synthetic dataset from the independent closed form + seeded Gaussian noise. */
function makeDataset(
  id: string,
  scn: Scenario,
  seed: number,
): ExperimentDataset {
  const rng = mulberry32(seed >>> 0);
  const points: DataPoint[] = scn.times.map((t) => {
    const [a, b] = refConc(t, scn.truth, scn.a0, scn.b0);
    return {
      t,
      concentrations: {
        A: Math.max(0, a + gaussian(rng) * scn.sigma),
        B: Math.max(0, b + gaussian(rng) * scn.sigma),
      },
    };
  });
  return {
    id,
    name: id,
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: { generator: 'independent-closed-form', noise: 'additive-gaussian' },
  };
}

// ---------------------------------------------------------------------------
// Clopper-Pearson exact binomial interval (independent implementation).
// ---------------------------------------------------------------------------

/** Lanczos log-gamma (g=7, n=9). */
function lgamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Binomial CDF P(X <= k; n, p), by summing the pmf computed via log-gamma. */
function binomCDF(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  const lp = Math.log(p);
  const lq = Math.log1p(-p);
  let s = 0;
  for (let i = 0; i <= k; i++) {
    const lpmf = lgamma(n + 1) - lgamma(i + 1) - lgamma(n - i + 1) + i * lp + (n - i) * lq;
    s += Math.exp(lpmf);
  }
  return s;
}

/**
 * Clopper-Pearson exact [lower, upper] binomial interval for k/n, computed
 * directly from the binomial CDF (not the incomplete beta):
 *   lower solves P(X <= k-1; n, p) = 1 - alpha/2,
 *   upper solves P(X <= k;   n, p) = alpha/2,
 * each by bisection on the (monotonically decreasing) CDF in p.
 * Both tails were cross-checked against independent pmf-recurrence and
 * incomplete-beta evaluations (agreement ~1e-13).
 */
function clopperPearson(k: number, n: number, alpha = 1 - CONFIDENCE): [number, number] {
  const a2 = alpha / 2;
  let lower = 0;
  if (k > 0) {
    let a = 0;
    let b = 1;
    for (let i = 0; i < 200; i++) {
      const mid = (a + b) / 2;
      if (binomCDF(k - 1, n, mid) > 1 - a2) a = mid;
      else b = mid;
    }
    lower = (a + b) / 2;
  }
  let upper = 1;
  if (k < n) {
    let a = 0;
    let b = 1;
    for (let i = 0; i < 200; i++) {
      const mid = (a + b) / 2;
      if (binomCDF(k, n, mid) > a2) a = mid;
      else b = mid;
    }
    upper = (a + b) / 2;
  }
  return [lower, upper];
}

// ---------------------------------------------------------------------------
// Small 2×2 helpers.
// ---------------------------------------------------------------------------

function inv2(m: number[][]): number[][] | null {
  const det = m[0][0] * m[1][1] - m[0][1] * m[1][0];
  if (!Number.isFinite(det) || det === 0) return null;
  return [
    [m[1][1] / det, -m[0][1] / det],
    [-m[1][0] / det, m[0][0] / det],
  ];
}

function mahalanobis2(d: number[], Ci: number[][]): number {
  return d[0] * (Ci[0][0] * d[0] + Ci[0][1] * d[1]) + d[1] * (Ci[1][0] * d[0] + Ci[1][1] * d[1]);
}

// ---------------------------------------------------------------------------
// Per-trial evaluation.
// ---------------------------------------------------------------------------

type BootStatus = 'completed' | 'not-executed' | 'error';

interface TrialRecord {
  fitOk: boolean;
  converged: boolean;
  identifiable: boolean;
  quality: FitQualityStatus | null;
  boundHit: boolean;
  fisherKf: [number | null, number | null] | null;
  fisherKr: [number | null, number | null] | null;
  fisherJoint: boolean | null;
  bootStatus: BootStatus;
  bootSuccess: number;
  bootFail: number;
  bootKf: [number, number] | null;
  bootKr: [number, number] | null;
  bootJoint: boolean | null;
}

function onBound(value: number, bounds: [number, number]): boolean {
  const z = Math.log(value);
  const lo = Math.log(bounds[0]);
  const hi = Math.log(bounds[1]);
  const tol = 1e-9;
  return z <= lo + tol || z >= hi - tol;
}

function inCI(ci: readonly [number | null, number | null] | null, truth: number): boolean {
  if (ci === null) return false;
  const [lo, hi] = ci;
  // A null endpoint means the true limit lies beyond the double range on that
  // side, so the corresponding inequality is still known to hold.
  return (lo === null || truth >= lo) && (hi === null || truth <= hi);
}

function fisherJointCovered(fit: FitResult, truth: RatePair): boolean | null {
  const u = fit.uncertainty;
  const seK = u.params.kf?.standardError ?? null;
  const seR = u.params.kr?.standardError ?? null;
  const rho = u.correlation.kf?.kr ?? null;
  if (seK === null || seR === null || rho === null) return null;
  const kfHat = fit.params.kf;
  const krHat = fit.params.kr;
  if (!(kfHat > 0 && krHat > 0 && seK >= 0 && seR >= 0)) return null;
  const zk = seK / kfHat;
  const zr = seR / krHat;
  const C = [
    [zk * zk, rho * zk * zr],
    [rho * zk * zr, zr * zr],
  ];
  const Ci = inv2(C);
  if (Ci === null) return null;
  const d = [Math.log(truth.kf) - Math.log(kfHat), Math.log(truth.kr) - Math.log(krHat)];
  return mahalanobis2(d, Ci) <= CHI2_2_95;
}

function bootJointCovered(boot: BootstrapResult, truth: RatePair): boolean | null {
  const zs: number[][] = [];
  for (const r of boot.replicates) {
    if (r.status === 'success' && r.params) zs.push([Math.log(r.params.kf), Math.log(r.params.kr)]);
  }
  const n = zs.length;
  if (n < 6) return null;
  const mk = zs.reduce((s, z) => s + z[0], 0) / n;
  const mr = zs.reduce((s, z) => s + z[1], 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const z of zs) {
    const dx = z[0] - mk;
    const dy = z[1] - mr;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const cov = [
    [sxx / (n - 1), sxy / (n - 1)],
    [sxy / (n - 1), syy / (n - 1)],
  ];
  const Ci = inv2(cov);
  if (Ci === null) return null;
  const d = [Math.log(truth.kf) - mk, Math.log(truth.kr) - mr];
  return mahalanobis2(d, Ci) <= CHI2_2_95;
}

function runTrial(scn: Scenario, i: number): TrialRecord {
  const ds = makeDataset(`${scn.id}-${i}`, scn, scn.baseSeed + i * 7919);
  const fitRes = fitModel(ds, {
    modelId: M5,
    initialState: { t0: 0, values: { A: scn.a0, B: scn.b0 } },
    weights: {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: scn.sigma },
        B: { kind: 'absolute', sigma: scn.sigma },
      },
    },
    optimizer: {
      initialParams: { kf: scn.truth.kf, kr: scn.truth.kr },
      multiStart: 1,
      seed: 42,
    },
  });
  if (!fitRes.ok) {
    return {
      fitOk: false,
      converged: false,
      identifiable: false,
      quality: null,
      boundHit: false,
      fisherKf: null,
      fisherKr: null,
      fisherJoint: null,
      bootStatus: 'error',
      bootSuccess: 0,
      bootFail: 0,
      bootKf: null,
      bootKr: null,
      bootJoint: null,
    };
  }
  const fit = fitRes.value;
  const u = fit.uncertainty;
  const fisherKf = u.params.kf?.ci95 ?? null;
  const fisherKr = u.params.kr?.ci95 ?? null;
  const boundHit =
    onBound(fit.params.kf, fit.boundsUsed.kf) || onBound(fit.params.kr, fit.boundsUsed.kr);

  const bootRes = bootstrapUncertainty({
    dataset: ds,
    fit,
    config: {
      method: 'parametric',
      nResamples: N_RESAMPLES,
      seed: (scn.baseSeed * 31 + i * 104729) >>> 0,
      minSuccessful: MIN_SUCCESSFUL,
      confidence: CONFIDENCE,
    },
  });

  let bootStatus: BootStatus = 'error';
  let bootSuccess = 0;
  let bootFail = 0;
  let bootKf: [number, number] | null = null;
  let bootKr: [number, number] | null = null;
  let bootJoint: boolean | null = null;
  if (bootRes.ok) {
    const boot = bootRes.value;
    if (boot.status === 'not-executed') {
      bootStatus = 'not-executed';
    } else {
      bootStatus = 'completed';
      bootSuccess = boot.nSuccessful;
      bootFail = boot.nFailed;
      bootKf = boot.parameters.find((p) => p.id === 'kf')?.ci ?? null;
      bootKr = boot.parameters.find((p) => p.id === 'kr')?.ci ?? null;
      bootJoint = bootJointCovered(boot, scn.truth);
    }
  }

  return {
    fitOk: true,
    converged: fit.converged,
    identifiable: u.identifiable,
    quality: fit.quality.status,
    boundHit,
    fisherKf,
    fisherKr,
    fisherJoint: fisherJointCovered(fit, scn.truth),
    bootStatus,
    bootSuccess,
    bootFail,
    bootKf,
    bootKr,
    bootJoint,
  };
}

// ---------------------------------------------------------------------------
// Aggregation.
// ---------------------------------------------------------------------------

interface ProportionReport {
  covered: number;
  denom: number;
  rate: number;
  cp: [number, number];
}

interface ScenarioReport {
  id: string;
  label: string;
  total: number;
  fitOk: number;
  fitError: number;
  converged: number;
  unidentifiable: number;
  bootNotExecuted: number;
  bootCompleted: number;
  boundHit: number;
  fisherKf: ProportionReport;
  fisherKr: ProportionReport;
  fisherJoint: ProportionReport;
  bootKf: ProportionReport;
  bootKr: ProportionReport;
  bootJoint: ProportionReport;
}

function proportion(covered: number, denom: number): ProportionReport {
  const rate = denom > 0 ? covered / denom : Number.NaN;
  const cp: [number, number] = denom > 0 ? clopperPearson(covered, denom) : [Number.NaN, Number.NaN];
  return { covered, denom, rate, cp };
}

function aggregate(scn: Scenario, trials: TrialRecord[]): ScenarioReport {
  const total = trials.length;
  const ok = trials.filter((t) => t.fitOk);
  const converged = ok.filter((t) => t.converged).length;
  const unidentifiable = ok.filter((t) => !t.identifiable).length;
  const boundHit = ok.filter((t) => t.boundHit).length;
  const bootNotExecuted = ok.filter((t) => t.bootStatus === 'not-executed').length;
  const bootCompleted = ok.filter((t) => t.bootStatus === 'completed').length;

  const fisherKfDen = ok.filter((t) => t.fisherKf !== null);
  const fisherKrDen = ok.filter((t) => t.fisherKr !== null);
  const fisherJointDen = ok.filter((t) => t.fisherJoint !== null);
  const bootKfDen = ok.filter((t) => t.bootKf !== null);
  const bootKrDen = ok.filter((t) => t.bootKr !== null);
  const bootJointDen = ok.filter((t) => t.bootJoint !== null);

  return {
    id: scn.id,
    label: scn.label,
    total,
    fitOk: ok.length,
    fitError: total - ok.length,
    converged,
    unidentifiable,
    bootNotExecuted,
    bootCompleted,
    boundHit,
    fisherKf: proportion(fisherKfDen.filter((t) => inCI(t.fisherKf, scn.truth.kf)).length, fisherKfDen.length),
    fisherKr: proportion(fisherKrDen.filter((t) => inCI(t.fisherKr, scn.truth.kr)).length, fisherKrDen.length),
    fisherJoint: proportion(fisherJointDen.filter((t) => t.fisherJoint === true).length, fisherJointDen.length),
    bootKf: proportion(bootKfDen.filter((t) => inCI(t.bootKf, scn.truth.kf)).length, bootKfDen.length),
    bootKr: proportion(bootKrDen.filter((t) => inCI(t.bootKr, scn.truth.kr)).length, bootKrDen.length),
    bootJoint: proportion(bootJointDen.filter((t) => t.bootJoint === true).length, bootJointDen.length),
  };
}

// ---------------------------------------------------------------------------
// Correlation study (larger resample on representative scenarios).
// ---------------------------------------------------------------------------

interface CorrStudy {
  id: string;
  fisherRho: number;
  bootRho: number | null;
  bootRhoCI: [number, number] | null;
  nSuccessful: number;
  diff: number | null;
}

function corrStudy(scn: Scenario, nResamples: number): CorrStudy {
  const ds = makeDataset(`${scn.id}-corr`, scn, scn.baseSeed + 999983);
  const fitRes = fitModel(ds, {
    modelId: M5,
    initialState: { t0: 0, values: { A: scn.a0, B: scn.b0 } },
    weights: {
      mode: 'wls',
      bySpecies: {
        A: { kind: 'absolute', sigma: scn.sigma },
        B: { kind: 'absolute', sigma: scn.sigma },
      },
    },
    optimizer: { initialParams: { kf: scn.truth.kf, kr: scn.truth.kr }, multiStart: 1, seed: 42 },
  });
  if (!fitRes.ok) {
    return { id: scn.id, fisherRho: Number.NaN, bootRho: null, bootRhoCI: null, nSuccessful: 0, diff: null };
  }
  const fit = fitRes.value;
  const fisherRho = fit.uncertainty.correlation.kf?.kr ?? Number.NaN;
  const bootRes = bootstrapUncertainty({
    dataset: ds,
    fit,
    config: {
      method: 'parametric',
      nResamples,
      seed: (scn.baseSeed + 7) >>> 0,
      minSuccessful: MIN_SUCCESSFUL,
      confidence: CONFIDENCE,
    },
  });
  if (!bootRes.ok || bootRes.value.status !== 'completed') {
    return { id: scn.id, fisherRho, bootRho: null, bootRhoCI: null, nSuccessful: 0, diff: null };
  }
  const boot = bootRes.value;
  const bootRho = boot.correlation.kf?.kr ?? null;
  let bootRhoCI: [number, number] | null = null;
  if (bootRho !== null && boot.nSuccessful > 3) {
    // Fisher z-transform uncertainty of a sample correlation from nSuccessful draws.
    const z = Math.atanh(bootRho);
    const sez = 1 / Math.sqrt(boot.nSuccessful - 3);
    const zc = 1.959963984540054;
    bootRhoCI = [Math.tanh(z - zc * sez), Math.tanh(z + zc * sez)];
  }
  return {
    id: scn.id,
    fisherRho,
    bootRho,
    bootRhoCI,
    nSuccessful: boot.nSuccessful,
    diff: bootRho !== null && Number.isFinite(fisherRho) ? bootRho - fisherRho : null,
  };
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('C1.1 WP6 M5 Monte Carlo coverage (independent data, Clopper-Pearson)', () => {
  it('Clopper-Pearson implementation matches an independently triangulated value (95/100)', () => {
    const [lo, hi] = clopperPearson(95, 100);
    // CP(95,100,0.05) = [0.8871650888945384, 0.9835681208179479]. This value was
    // triangulated by three independent numeric methods (log-gamma direct pmf,
    // linear-space pmf recurrence, and incomplete-beta quantile) that agree to
    // ~1e-13, so the tight tolerance checks the implementation, not a threshold.
    expect(Math.abs(lo - 0.8871650888945384)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(hi - 0.9835681208179479)).toBeLessThanOrEqual(1e-9);
    // Defining-tail cross-check: at the returned bounds the binomial tail
    // probabilities equal alpha/2 (this exercises binomCDF independently of the
    // quantile bisection direction).
    expect(Math.abs(binomCDF(95, 100, hi) - 0.025)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(binomCDF(94, 100, lo) - 0.975)).toBeLessThanOrEqual(1e-9);
    // Boundary cases.
    const [lo0, hi0] = clopperPearson(0, 20);
    expect(lo0).toBe(0);
    expect(hi0).toBeGreaterThan(0);
    const [loN, hiN] = clopperPearson(20, 20);
    expect(hiN).toBe(1);
    expect(loN).toBeLessThan(1);
  });

  it('independent Fisher correlations are full rank and ordered A < B < C', () => {
    const a = indepFisherCorr(SCENARIOS[0]);
    const b = indepFisherCorr(SCENARIOS[1]);
    const c = indepFisherCorr(SCENARIOS[2]);
    expect(a.rank2 && b.rank2 && c.rank2).toBe(true);
    expect(Math.abs(a.rho)).toBeLessThan(Math.abs(b.rho));
    expect(Math.abs(b.rho)).toBeLessThan(Math.abs(c.rho));
    expect(Math.abs(a.rho)).toBeLessThan(0.7);
    expect(Math.abs(c.rho)).toBeGreaterThan(0.99);
  });

  for (const scn of SCENARIOS) {
    it(`coverage accounting and rates: ${scn.id}`, () => {
      const trials: TrialRecord[] = [];
      for (let i = 0; i < N_TRIALS; i++) trials.push(runTrial(scn, i));
      const r = aggregate(scn, trials);

      // Hard accounting invariants — nothing is silently dropped.
      expect(r.total).toBe(N_TRIALS);
      expect(r.fitOk + r.fitError).toBe(N_TRIALS);
      expect(r.converged).toBeLessThanOrEqual(r.fitOk);
      expect(r.unidentifiable).toBeLessThanOrEqual(r.fitOk);
      expect(r.bootCompleted + r.bootNotExecuted).toBeLessThanOrEqual(r.fitOk);
      expect(r.boundHit).toBeLessThanOrEqual(r.fitOk);

      // At least some usable fits (the study actually ran).
      expect(r.fitOk).toBeGreaterThan(N_TRIALS / 2);

      // Every proportion is well-formed: 0 <= covered <= denom and the exact
      // interval brackets the point estimate inside [0,1].
      for (const p of [r.fisherKf, r.fisherKr, r.fisherJoint, r.bootKf, r.bootKr, r.bootJoint]) {
        expect(p.covered).toBeGreaterThanOrEqual(0);
        expect(p.covered).toBeLessThanOrEqual(p.denom);
        if (p.denom > 0) {
          expect(p.rate).toBeGreaterThanOrEqual(0);
          expect(p.rate).toBeLessThanOrEqual(1);
          expect(p.cp[0]).toBeGreaterThanOrEqual(0);
          expect(p.cp[1]).toBeLessThanOrEqual(1);
          expect(p.cp[0]).toBeLessThanOrEqual(p.rate + 1e-12);
          expect(p.rate).toBeLessThanOrEqual(p.cp[1] + 1e-12);
        }
      }

      if (scn.id === 'A-good') {
        // A well-identified, well-conditioned design: the LOCAL normal-
        // approximation (Fisher) marginal CI should achieve near-nominal
        // coverage; assert a conservative floor only (the exact rate is
        // reported, not tuned).
        expect(r.fisherKf.cp[0]).toBeGreaterThanOrEqual(0.85);
        expect(r.fisherKr.cp[0]).toBeGreaterThanOrEqual(0.85);
        // The percentile bootstrap is REPORTED, not gated to nominal. At the
        // frozen B=36 resamples the 2.5%/97.5% percentile quantiles are coarse,
        // which produces mild marginal undercoverage on this design (a genuine
        // small-B percentile-bootstrap effect documented in the C1.1 report,
        // deliberately NOT tuned away by widening a floor). We only assert the
        // pipeline emitted intervals for the majority of trials.
        expect(r.bootKf.denom).toBeGreaterThan(N_TRIALS / 2);
        expect(r.bootKr.denom).toBeGreaterThan(N_TRIALS / 2);
      }
    });
  }

  it('correlation study: empirical vs Fisher local (representative A, B, C)', () => {
    const studies = [corrStudy(SCENARIOS[0], 400), corrStudy(SCENARIOS[1], 400), corrStudy(SCENARIOS[2], 400)];
    for (const s of studies) {
      expect(Number.isFinite(s.fisherRho)).toBe(true);
      expect(Math.abs(s.fisherRho)).toBeLessThan(1);
      expect(s.bootRho).not.toBeNull();
      if (s.bootRho !== null) {
        expect(Number.isFinite(s.bootRho)).toBe(true);
        expect(Math.abs(s.bootRho)).toBeLessThan(1);
        // Same sign (structural trade-off); magnitude difference is reported.
        expect(Math.sign(s.bootRho)).toBe(Math.sign(s.fisherRho));
      }
      expect(s.bootRhoCI).not.toBeNull();
      if (s.bootRhoCI !== null) {
        expect(s.bootRhoCI[0]).toBeLessThan(s.bootRhoCI[1]);
      }
    }
  });
});