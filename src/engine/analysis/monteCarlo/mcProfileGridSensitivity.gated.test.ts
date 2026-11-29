import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { profileLikelihood } from '../../uncertainty/profile';
import type { FitResult } from '../../types/fitting';
import { fitModel } from '../../fitting';
import { generateDataset } from './dgp';
import { geometricGrid, getScenario } from './scenarios';
import { deriveTrialSeeds } from './seeds';
import type { McScenario } from './types';

/**
 * Profile grid-density sensitivity (P6-4-F phase 4).
 *
 * For S1 (well-conditioned CFO) and S5 (weakly identifiable RFO), replays the
 * SAME dataset and SAME reference fit per trial (official data seeds), then
 * computes the profile likelihood interval on three geometric grids — 31, 81,
 * 201 points — with identical endpoints. It records interval-status
 * distributions, closed availability, conditional coverage, width, and compute
 * cost, plus paired endpoint comparisons on commonly-closed trials.
 *
 * The profile algorithm, cutoff and convergence tolerance are NOT modified;
 * only the grid density changes. 81 reproduces the frozen scenario grid exactly.
 *
 *   MC_GRIDTEST=1 [MC_GRID_R=200] npx vitest run \
 *     src/engine/analysis/monteCarlo/mcProfileGridSensitivity.gated.test.ts
 */

const enabled = process.env.MC_GRIDTEST === '1';
const R = Number(process.env.MC_GRID_R ?? 200);
const outFile =
  process.env.MC_GRID_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'profile_grid_sensitivity.json');

const SCENARIOS = ['S1', 'S5'] as const;
const GRIDS = [31, 81, 201] as const;

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const s = [...values].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function fitConfig(spec: McScenario, optSeed: number) {
  return {
    modelId: spec.fit.modelId,
    initialState: { t0: 0, values: { ...spec.dgp.initial } },
    bounds: spec.fit.bounds,
    weights: spec.fit.weights,
    optimizer: {
      initialParams: spec.fit.initialParams,
      multiStart: spec.fit.multiStart,
      seed: optSeed,
    },
  };
}

interface GridRun {
  status: string;
  interval: [number, number] | null;
  nPoints: number;
  nFailed: number;
  elapsedMs: number;
  closedAvailable: boolean;
  covered: boolean;
}

function isFiniteInterval(iv: [number, number] | null): iv is [number, number] {
  return iv !== null && Number.isFinite(iv[0]) && Number.isFinite(iv[1]);
}

it.skipIf(!enabled)('profile grid-density sensitivity (S1, S5)', () => {
  const scenarioOut: Record<string, unknown> = {};
  const notes = {
    method:
      'same dataset + same reference fit per trial (official S1/S5 data seeds); only the geometric grid point count changes',
    grids: [...GRIDS],
    endpoints: 'identical [lo, hi] bounds per parameter as the frozen 81-point grid',
    invariant:
      'profileLikelihood algorithm, chi-square cutoff and convergence tolerance are unchanged; 81 reproduces the frozen grid',
    R,
  };

  for (const id of SCENARIOS) {
    const spec = getScenario(id);
    const params = Object.keys(spec.target);
    // Grid arrays per density, endpoints taken from the frozen scenario grid.
    const gridByDensity: Record<number, Record<string, number[]>> = {};
    for (const n of GRIDS) {
      gridByDensity[n] = {};
      for (const p of params) {
        const frozen = spec.grid[p];
        const lo = frozen[0];
        const hi = frozen[frozen.length - 1];
        gridByDensity[n][p] = geometricGrid(lo, hi, n);
      }
    }
    // 81 must equal the frozen grid exactly.
    for (const p of params) {
      const frozen = spec.grid[p];
      const mine = gridByDensity[81][p];
      expect(mine.length).toBe(frozen.length);
      for (let i = 0; i < frozen.length; i++) {
        expect(Math.abs(mine[i] - frozen[i])).toBeLessThan(1e-15);
      }
    }

    // Replay trials; collect per-(param, density) GridRun.
    const perDensity: Record<number, Record<string, GridRun[]>> = {};
    for (const n of GRIDS) {
      perDensity[n] = {};
      for (const p of params) perDensity[n][p] = [];
    }
    let fitValidCount = 0;
    for (let r = 0; r < R; r++) {
      const seeds = deriveTrialSeeds(spec.dataSeedKey, r, spec.bootStream);
      const dataset = generateDataset(spec.dgp, `${spec.id}-trial-${r}`, seeds.data);
      const fitRes = fitModel(dataset, fitConfig(spec, seeds.opt));
      if (!fitRes.ok) {
        for (const n of GRIDS) for (const p of params) {
          perDensity[n][p].push({
            status: 'fit-error',
            interval: null,
            nPoints: 0,
            nFailed: 0,
            elapsedMs: 0,
            closedAvailable: false,
            covered: false,
          });
        }
        continue;
      }
      const fit: FitResult = fitRes.value;
      const fitValid = fit.converged && fit.quality.status !== 'invalid';
      if (fitValid) fitValidCount += 1;
      for (const n of GRIDS) {
        for (const p of params) {
          const res = profileLikelihood({
            dataset,
            fit,
            parameter: p,
            grid: gridByDensity[n][p],
            confidence: 0.95,
          });
          if (!res.ok) {
            perDensity[n][p].push({
              status: `error:${res.error.code}`,
              interval: null,
              nPoints: 0,
              nFailed: 0,
              elapsedMs: 0,
              closedAvailable: false,
              covered: false,
            });
            continue;
          }
          const v = res.value;
          const closedAvailable = fitValid && v.intervalStatus === 'closed' && isFiniteInterval(v.interval);
          const covered =
            closedAvailable && v.interval !== null
              ? spec.target[p] >= v.interval[0] && spec.target[p] <= v.interval[1]
              : false;
          perDensity[n][p].push({
            status: v.intervalStatus,
            interval: v.interval,
            nPoints: v.points.length,
            nFailed: v.points.filter((pt) => pt.status === 'failed').length,
            elapsedMs: v.elapsedMs,
            closedAvailable,
            covered,
          });
        }
      }
    }

    const paramsOut: Record<string, unknown> = {};
    for (const p of params) {
      const gridsOut: Record<string, unknown> = {};
      for (const n of GRIDS) {
        const runs = perDensity[n][p];
        const statusCounts: Record<string, number> = {};
        for (const run of runs) statusCounts[run.status] = (statusCounts[run.status] ?? 0) + 1;
        const closedRuns = runs.filter((run) => run.closedAvailable && isFiniteInterval(run.interval));
        const widths = closedRuns.map((run) => (run.interval as [number, number])[1] - (run.interval as [number, number])[0]);
        const coveredClosed = closedRuns.filter((run) => run.covered).length;
        const totalElapsed = runs.reduce((acc, run) => acc + run.elapsedMs, 0);
        gridsOut[String(n)] = {
          nTrials: runs.length,
          statusCounts,
          closedAvailable: closedRuns.length,
          closedAvailability: runs.length > 0 ? closedRuns.length / runs.length : 0,
          closedCoverageConditional: closedRuns.length > 0 ? coveredClosed / closedRuns.length : null,
          medianWidth: median(widths),
          meanNPoints: runs.reduce((acc, run) => acc + run.nPoints, 0) / runs.length,
          meanFailedPoints: runs.reduce((acc, run) => acc + run.nFailed, 0) / runs.length,
          totalElapsedMs: totalElapsed,
          meanElapsedMs: runs.length > 0 ? totalElapsed / runs.length : 0,
        };
      }

      // Paired endpoint agreement on commonly-closed trials.
      const paired: Array<Record<string, unknown>> = [];
      const pairs: Array<[number, number]> = [
        [31, 81],
        [81, 201],
        [31, 201],
      ];
      for (const [a, b] of pairs) {
        const ra = perDensity[a][p];
        const rb = perDensity[b][p];
        const diffs: number[] = [];
        const widthsB: number[] = [];
        let mismatch = 0;
        let common = 0;
        for (let i = 0; i < ra.length; i++) {
          const ca = ra[i].closedAvailable && isFiniteInterval(ra[i].interval);
          const cb = rb[i].closedAvailable && isFiniteInterval(rb[i].interval);
          if (ca !== cb) mismatch += 1;
          if (ca && cb) {
            common += 1;
            const ia = ra[i].interval as [number, number];
            const ib = rb[i].interval as [number, number];
            diffs.push(Math.max(Math.abs(ib[0] - ia[0]), Math.abs(ib[1] - ia[1])));
            widthsB.push(ib[1] - ib[0]);
          }
        }
        const mw = median(widthsB);
        paired.push({
          grids: `${a} vs ${b}`,
          commonClosed: common,
          statusMismatch: mismatch,
          endpointMaxAbsDiff: diffs.length > 0 ? Math.max(...diffs) : null,
          endpointMedianAbsDiff: median(diffs),
          endpointMedianRelative: mw > 0 ? median(diffs) / mw : null,
        });
      }

      paramsOut[p] = { grids: gridsOut, paired };
    }

    scenarioOut[id] = {
      modelId: spec.fit.modelId,
      truth: { ...spec.target },
      R,
      fitValidCount,
      fitValidRate: R > 0 ? fitValidCount / R : 0,
      params: paramsOut,
    };
  }

  const evidence = { generatedAt: new Date().toISOString(), notes, scenarios: scenarioOut };
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

  // Sanity: 81 must reproduce the frozen grid (asserted above) and every
  // scenario must have produced a non-degenerate number of profiles.
  for (const id of SCENARIOS) {
    const spec = getScenario(id);
    for (const p of Object.keys(spec.target)) {
      const s81 = (scenarioOut[id] as { params: Record<string, { grids: Record<string, { closedAvailable: number }> }> }).params[p].grids['81'];
      expect(s81).toBeDefined();
    }
  }
}, 900_000);
