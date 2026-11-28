import { describe, expect, it } from 'vitest';
import { generateSyntheticDataset } from '../data/synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { fitModel } from '../fitting';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';
import type { ProfileLikelihoodResult } from '../types/uncertainty';
import { profileLikelihood } from './profile';

const singleIc: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const multiIc: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const times = Array.from({ length: 21 }, (_, i) => i * 2);
// Editor's chi-square(1) 0.95 cutoff. The engine keeps its own inverse-normal
// approximation (~6e-9 below the textbook z_{0.975}^2), so we compare loosely.
const CUT95 = 1.959963984540054 ** 2;

function fmt(value: number | null | undefined, digits = 6): string {
  if (value === null || value === undefined) return '—';
  return Number.isFinite(value) ? value.toPrecision(digits) : String(value);
}

function ci(c: [number | null, number | null] | null): string {
  if (!c) return '—';
  return `[${fmt(c[0])}, ${fmt(c[1])}]`;
}

function logGridIn(bounds: [number, number], count: number): number[] {
  const lo = Math.log(bounds[0]);
  const hi = Math.log(bounds[1]);
  return Array.from({ length: count }, (_, i) => Math.exp(lo + ((hi - lo) * i) / (count - 1)));
}

function single(noiseSd: number, seed: number, tGrid = times): ExperimentDataset {
  const result = generateSyntheticDataset(firstOrderDecay, singleIc, [0.08], {
    name: `accept-single-${seed}`,
    tGrid,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function multi(noiseSd: number, seed: number, params = [0.12, 0.09]): ExperimentDataset {
  const result = generateSyntheticDataset(consecutiveFirstOrder, multiIc, params, {
    name: `accept-multi-${seed}`,
    tGrid: times,
    noiseSd,
    relativeNoise: true,
    seed,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function fit(dataset: ExperimentDataset, config: FitConfig): FitResult {
  const result = fitModel(dataset, config);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function logScenario(label: string, fitResult: FitResult, result: ProfileLikelihoodResult, truth?: number): void {
  const param = result.parameter;
  const wald = fitResult.uncertainty.params[param]?.ci95 ?? null;
  const profileCis =
    result.intervals.length > 0 ? result.intervals.map((c) => `[${fmt(c[0])}, ${fmt(c[1])}]`).join(' ; ') : '—';
  const minLr = Math.min(...result.likelihoodRatio.filter((v): v is number => v !== null));
  console.log(
    `\n[Batch D] ${label}\n` +
      `  method=${result.method} param=${param} estimate=${fmt(result.estimate)}` +
      (truth !== undefined ? ` truth=${truth}` : '') +
      `\n  Wald95=${ci(wald)}\n  Profile95(${result.intervalStatus})=${profileCis}` +
      `\n  cutoff=${fmt(result.likelihoodRatioCutoff, 8)} (textbook ${fmt(CUT95, 8)})` +
      ` nObs=${result.nObservations} nuisance=${result.nuisanceParameterCount}` +
      ` gridPts=${result.grid.length} minLR=${fmt(minLr)} elapsed=${result.elapsedMs}ms` +
      ` warnings=${result.warnings.length}\n  boundaryLimited=${JSON.stringify(result.boundaryLimited)}`,
  );
}

describe('profile likelihood real-application acceptance (Batch D)', () => {
  it('D1: first-order decay, single-parameter OLS', () => {
    const dataset = single(0.003, 71);
    const reference = fit(dataset, { modelId: 'first-order-decay', initialState: singleIc });
    const profiled = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGridIn(reference.boundsUsed.k, 41),
      confidence: 0.95,
    });
    expect(profiled.ok).toBe(true);
    if (!profiled.ok) return;
    const r = profiled.value;
    logScenario('D1 first-order OLS', reference, r, 0.08);
    expect(r.method).toBe('ols');
    expect(r.nuisanceParameterCount).toBe(0);
    expect(r.nObservations).toBe(2 * times.length);
    expect(r.likelihoodRatioCutoff).toBeCloseTo(CUT95, 6);
    expect(Math.abs(r.estimate - 0.08) / 0.08).toBeLessThan(0.05);
    expect(r.intervalStatus).toBe('closed');
    expect(r.interval).not.toBeNull();
    const [loCi, hiCi] = r.interval as [number, number];
    expect(Number.isFinite(loCi) && Number.isFinite(hiCi)).toBe(true);
    expect(loCi).toBeLessThan(r.estimate);
    expect(hiCi).toBeGreaterThan(r.estimate);
    expect(reference.uncertainty.params.k?.ci95).not.toBeNull();
  });

  it('D2: first-order decay, WLS with declared sigmas', () => {
    const dataset = single(0.004, 113);
    const reference = fit(dataset, {
      modelId: 'first-order-decay',
      initialState: singleIc,
      weights: {
        mode: 'wls',
        bySpecies: {
          A: { kind: 'absolute', sigma: 0.01 },
          B: { kind: 'absolute', sigma: 0.02 },
        },
      },
    });
    const profiled = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k',
      grid: logGridIn(reference.boundsUsed.k, 41),
    });
    expect(profiled.ok).toBe(true);
    if (!profiled.ok) return;
    const r = profiled.value;
    logScenario('D2 first-order WLS', reference, r, 0.08);
    expect(r.method).toBe('wls');
    expect(r.likelihoodRatioCutoff).toBeCloseTo(CUT95, 6);
    expect(r.interval).not.toBeNull();
    const [loCi, hiCi] = r.interval as [number, number];
    expect(Number.isFinite(loCi) && Number.isFinite(hiCi)).toBe(true);
    expect(loCi).toBeLessThan(r.estimate);
    expect(hiCi).toBeGreaterThan(r.estimate);
  });

  it('D3: consecutive first-order, multi-parameter OLS (nuisance re-optimization)', () => {
    const dataset = multi(0.002, 91);
    const reference = fit(dataset, { modelId: 'consecutive-first-order', initialState: multiIc });
    const profiled = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k1',
      grid: logGridIn(reference.boundsUsed.k1, 25),
      refit: { maxIterations: 250, maxEvaluations: 1200 },
    });
    expect(profiled.ok).toBe(true);
    if (!profiled.ok) return;
    const r = profiled.value;
    logScenario('D3 consecutive-first-order OLS (profile k1)', reference, r, 0.12);
    expect(r.method).toBe('ols');
    expect(r.nuisanceParameterCount).toBe(1);
    expect(r.nObservations).toBe(3 * times.length);
    expect(r.estimate).toBeCloseTo(reference.params.k1, 12);
    const anchor = r.points.find((p) => p.value === reference.params.k1);
    expect(anchor?.status).toBe('success');
    expect(Math.abs(anchor?.likelihoodRatio as number)).toBeLessThan(1e-3);
  });

  it('D4: near-bound parameter (bounds placed inside the CI truncate the interval)', () => {
    // Two-pass: profile once to obtain the statistical interval, then refit with
    // bounds strictly inside it. The profile can no longer cross the LR threshold
    // on either side and must report an honest bound-limited interval.
    const dataset = single(0.02, 71);
    const defaultFit = fit(dataset, { modelId: 'first-order-decay', initialState: singleIc });
    const est0 = defaultFit.params.k;
    const base = profileLikelihood({
      dataset,
      fit: defaultFit,
      parameter: 'k',
      grid: logGridIn(defaultFit.boundsUsed.k, 41),
    });
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    expect(base.value.intervalStatus).toBe('closed');
    const [L, U] = base.value.interval as [number, number];
    const lo2 = (est0 + L) / 2;
    const hi2 = (est0 + U) / 2;
    expect(lo2).toBeGreaterThan(0);
    expect(lo2).toBeLessThan(est0);
    expect(est0).toBeLessThan(hi2);

    const tightFit = fit(dataset, {
      modelId: 'first-order-decay',
      initialState: singleIc,
      bounds: { k: [lo2, hi2] },
    });
    expect(tightFit.converged).toBe(true);
    const profiled = profileLikelihood({
      dataset,
      fit: tightFit,
      parameter: 'k',
      grid: logGridIn(tightFit.boundsUsed.k, 41),
    });
    expect(profiled.ok).toBe(true);
    if (!profiled.ok) return;
    const r = profiled.value;
    logScenario('D4 near-bound (bounded inside CI -> truncation)', tightFit, r);
    expect(r.intervalStatus).toBe('bound-limited');
    expect(r.boundaryLimited.lower).toBe(true);
    expect(r.boundaryLimited.upper).toBe(true);
    expect(r.intervals).toHaveLength(1);
    expect(r.intervals[0][0]).toBeCloseTo(lo2, 12);
    expect(r.intervals[0][1]).toBeCloseTo(hi2, 12);
    expect(r.warnings.some((w) => w.includes('边界'))).toBe(true);
  });

  it('D5: consecutive model with correlated k1/k2 (profile remains quantitative)', () => {
    const dataset = multi(0.0015, 91, [0.12, 0.09]);
    const reference = fit(dataset, { modelId: 'consecutive-first-order', initialState: multiIc });
    const correlation = reference.uncertainty.correlation.k1?.k2 ?? null;
    const profiled = profileLikelihood({
      dataset,
      fit: reference,
      parameter: 'k1',
      grid: logGridIn(reference.boundsUsed.k1, 25),
      refit: { maxIterations: 250, maxEvaluations: 1200 },
    });
    expect(profiled.ok).toBe(true);
    if (!profiled.ok) return;
    logScenario('D5 correlated k1 (consecutive)', reference, profiled.value, 0.12);
    console.log(`\n[Batch D] D5 Wald correlation rho(k1,k2) = ${fmt(correlation)}`);
    // Record the real correlation; assert only that it is materially nonzero.
    expect(correlation).not.toBeNull();
    expect(Math.abs(correlation as number)).toBeGreaterThan(0.3);
    expect(profiled.value.nuisanceParameterCount).toBe(1);
    const anchor = profiled.value.points.find((p) => p.value === reference.params.k1);
    expect(anchor?.status).toBe('success');
    expect(Math.abs(anchor?.likelihoodRatio as number)).toBeLessThan(1e-3);
    if (profiled.value.interval) {
      const [loCi, hiCi] = profiled.value.interval;
      expect(Number.isFinite(loCi) && Number.isFinite(hiCi)).toBe(true);
      expect(loCi).toBeLessThanOrEqual(profiled.value.estimate);
      expect(hiCi).toBeGreaterThanOrEqual(profiled.value.estimate);
    }
  });
});
