import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { generateSyntheticDataset } from '../data/synthetic';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { fitModel } from '../fitting';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, FitResult } from '../types/fitting';
import type { ProfileLikelihoodPoint } from '../types/uncertainty';
import { extractIntervals, profileLikelihood } from './profile';

/**
 * Deterministic bound-limited verification (P6-4-F phase 5).
 *
 * The frozen profile classifier (`extractIntervals`) is exercised directly on
 * hand-built profile points so every interval status — closed, one-sided and
 * two-sided bound-limited, unbracketed, disconnected, unavailable, incomplete —
 * is pinned exactly, including which boundary flag fires. A real fit+profile
 * then triggers a ONE-SIDED bound-limited interval (a branch that no P6-4 arm
 * reached) to confirm the engine wiring and that such an interval is NOT a
 * two-sided closed interval (so it cannot enter closed coverage).
 *
 *   MC_BOUNDTEST=1 npx vitest run \
 *     src/engine/uncertainty/profileBoundLimited.gated.test.ts
 */

const enabled = process.env.MC_BOUNDTEST === '1';
const outFile =
  process.env.MC_BOUNDTEST_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'bound_limited_verification.json');

const CUT = 4;

function pt(value: number, lr: number | null): ProfileLikelihoodPoint {
  return {
    value,
    objectiveValue: null,
    likelihoodRatio: lr,
    status: lr === null ? 'failed' : 'success',
    converged: lr !== null,
    iterations: null,
    termination: null,
    failureCode: null,
  };
}

function grid(lower: number, upper: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => lower + ((upper - lower) * i) / (n - 1));
}

describe.skipIf(!enabled)('extractIntervals status matrix (deterministic)', () => {
  const g = grid(0.05, 0.11, 7); // [0.05 .. 0.11]

  it('closed: both crossings interior', () => {
    const lr = [10, 6, 3, 0.5, 3, 6, 10];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.05, 0.2, false);
    expect(r.status).toBe('closed');
    expect(r.intervals).toHaveLength(1);
    expect(r.boundaryLimited).toEqual({ lower: false, upper: false });
    expect(r.intervals[0][0]).toBeGreaterThan(0.06);
    expect(r.intervals[0][0]).toBeLessThan(0.07);
    expect(r.intervals[0][1]).toBeGreaterThan(0.09);
    expect(r.intervals[0][1]).toBeLessThan(0.1);
  });

  it('bound-limited lower only: run starts at lower bound', () => {
    const lr = [3, 0.5, 3, 6, 10, 12, 14];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.05, 0.2, false);
    expect(r.status).toBe('bound-limited');
    expect(r.boundaryLimited).toEqual({ lower: true, upper: false });
    expect(r.intervals).toHaveLength(1);
    expect(r.intervals[0][0]).toBe(0.05);
    expect(r.intervals[0][1]).toBeGreaterThan(0.07);
    expect(r.intervals[0][1]).toBeLessThan(0.08);
  });

  it('bound-limited upper only: run ends at upper bound', () => {
    const lr = [14, 12, 10, 6, 3, 0.5, 3];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.01, 0.11, false);
    expect(r.status).toBe('bound-limited');
    expect(r.boundaryLimited).toEqual({ lower: false, upper: true });
    expect(r.intervals).toHaveLength(1);
    expect(r.intervals[0][1]).toBe(0.11);
    expect(r.intervals[0][0]).toBeGreaterThan(0.08);
    expect(r.intervals[0][0]).toBeLessThan(0.09);
  });

  it('bound-limited both sides', () => {
    const lr = [3, 0.5, 3, 1, 3, 0.5, 3];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.05, 0.11, false);
    expect(r.status).toBe('bound-limited');
    expect(r.boundaryLimited).toEqual({ lower: true, upper: true });
    expect(r.intervals).toHaveLength(1);
    expect(r.intervals[0]).toEqual([0.05, 0.11]);
  });

  it('unbracketed: low-LR run touches a grid edge that is NOT the bound', () => {
    const lr = [3, 2, 3, 6, 10, 12, 14];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.01, 0.2, false);
    expect(r.status).toBe('unbracketed');
    expect(r.intervals).toHaveLength(0);
    expect(r.boundaryLimited).toEqual({ lower: false, upper: false });
  });

  it('disconnected: two separate low-LR runs', () => {
    const lr = [6, 3, 1, 6, 3, 1, 6];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.05, 0.2, false);
    expect(r.status).toBe('disconnected');
    expect(r.intervals).toHaveLength(2);
  });

  it('unavailable: every point failed', () => {
    const r = extractIntervals(g, g.map((v) => pt(v, null)), CUT, 0.05, 0.2, false);
    expect(r.status).toBe('unavailable');
    expect(r.intervals).toHaveLength(0);
  });

  it('incomplete: LR above cutoff everywhere, none null', () => {
    const lr = [10, 12, 14, 16, 18, 20, 22];
    const r = extractIntervals(g, lr.map((v, i) => pt(g[i], v)), CUT, 0.05, 0.2, false);
    expect(r.status).toBe('incomplete');
    expect(r.intervals).toHaveLength(0);
  });
});

// --- Real fit + profile: trigger a one-sided bound-limited interval ---------

const singleIc: InitialState = { t0: 0, values: { A: 1, B: 0 } };
const times = Array.from({ length: 21 }, (_, i) => i * 2);

function logGridIn(bounds: [number, number], count: number): number[] {
  const lo = Math.log(bounds[0]);
  const hi = Math.log(bounds[1]);
  return Array.from({ length: count }, (_, i) => Math.exp(lo + ((hi - lo) * i) / (count - 1)));
}

function dataset(): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, singleIc, [0.08], {
    name: 'bound-limited-one-sided',
    tGrid: times,
    noiseSd: 0.02,
    relativeNoise: true,
    seed: 71,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function fit(ds: ExperimentDataset, cfg: FitConfig): FitResult {
  const res = fitModel(ds, cfg);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

it.skipIf(!enabled)('one-sided bound-limited real fit and closed-coverage exclusion', () => {
  const ds = dataset();
  const base = fit(ds, { modelId: 'first-order-decay', initialState: singleIc });
  const est0 = base.params.k;
  const closedProfile = profileLikelihood({
    dataset: ds,
    fit: base,
    parameter: 'k',
    grid: logGridIn(base.boundsUsed.k, 41),
  });
  expect(closedProfile.ok).toBe(true);
  if (!closedProfile.ok) return;
  expect(closedProfile.value.intervalStatus).toBe('closed');
  const [L, U] = closedProfile.value.interval as [number, number];

  // Truncate ONLY the lower side: new lower bound sits inside the closed CI,
  // upper bound stays the model default (far above U) so the upper crossing is
  // still bracketed. Expect bound-limited with lower=true, upper=false.
  const lo2 = (est0 + L) / 2;
  const tight = fit(ds, {
    modelId: 'first-order-decay',
    initialState: singleIc,
    bounds: { k: [lo2, base.boundsUsed.k[1]] },
  });
  expect(tight.converged).toBe(true);
  const oneSided = profileLikelihood({
    dataset: ds,
    fit: tight,
    parameter: 'k',
    grid: logGridIn(tight.boundsUsed.k, 41),
  });
  expect(oneSided.ok).toBe(true);
  if (!oneSided.ok) return;
  const r = oneSided.value;
  expect(r.intervalStatus).toBe('bound-limited');
  expect(r.boundaryLimited).toEqual({ lower: true, upper: false });
  expect(r.intervals).toHaveLength(1);
  expect(r.intervals[0][0]).toBe(lo2);
  expect(r.intervals[0][1]).toBeGreaterThan(0.08);
  // A bound-limited interval is NOT a two-sided closed interval, so the frozen
  // availability rule (fitValid && status==='closed') excludes it from closed
  // coverage. boundLimitedCovered is a separate, non-denominator statistic.
  const wouldCountAsClosed = tight.converged && tight.quality.status !== 'invalid' && r.intervalStatus === 'closed';
  expect(wouldCountAsClosed).toBe(false);

  const evidence = {
    generatedAt: new Date().toISOString(),
    extractIntervalsMatrix: {
      closed: 'both crossings interior',
      'bound-limited:lower': 'run starts at lower bound; lower=true,upper=false',
      'bound-limited:upper': 'run ends at upper bound; lower=false,upper=true',
      'bound-limited:both': 'both edges at bounds',
      unbracketed: 'low-LR run touches a grid edge that is not the parameter bound; no interval',
      disconnected: 'two separate low-LR runs',
      unavailable: 'all likelihood ratios null',
      incomplete: 'LR above cutoff everywhere, none null',
    },
    oneSided: {
      lowerBound: lo2,
      upperBound: base.boundsUsed.k[1],
      estimate: est0,
      closedCI: [L, U],
      status: r.intervalStatus,
      boundaryLimited: r.boundaryLimited,
      interval: r.intervals[0],
      wouldCountAsClosed,
      note:
        'bound-limited is excluded from closed (two-sided) coverage by trial.ts profileParam: available = fitValid && status===closed && finite; boundLimitedCovered is tracked separately (aggregate MC-D2, audit reject test)',
    },
  };
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
}, 60_000);
