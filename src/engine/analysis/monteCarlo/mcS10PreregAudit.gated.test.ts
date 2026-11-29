import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { replicateSeed } from '../../uncertainty/resample';
import { getScenario } from './scenarios';
import { readTrialFile } from './runner';
import type { MCTrialRecord } from './types';

/**
 * Gated preregistration-consistency audit for S10 (G8, B=1000 sufficiency).
 *
 * Reads the four frozen S10 arms and checks, directly against the bytes:
 *   1. data pairing   — same dataSeed/datasetHash for every trial across arms;
 *   2. boot nesting   — B=1000 and B=2000 share one boot master per stream, so
 *                       B=1000 replicate seeds are a strict prefix of B=2000;
 *   3. stream independence — the two boot substreams differ per trial;
 *   4. G8 coverage    — recomputes the unconditional-coverage difference and
 *                       asserts it against 0.005 in exact integer arithmetic;
 *   5. endpoint metric sensitivity — records the endpoint sub-criterion under
 *                       three plausible readings because the frozen wording
 *                       ("endpoint median diff <= 0.01 x median width") does not
 *                       fix which endpoint statistic to use. This is disclosed,
 *                       NOT used to overturn the registered G8 verdict.
 *
 *   MC_S10AUDIT=1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcS10PreregAudit.gated.test.ts
 */

const enabled = process.env.MC_S10AUDIT === '1';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const outFile =
  process.env.MC_S10AUDIT_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'S10_prereg_audit.json');

const ARMS = ['S10-1000-a', 'S10-1000-b', 'S10-2000-a', 'S10-2000-b'] as const;

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function uncondCount(
  records: MCTrialRecord[],
  method: 'wald' | 'percentile',
  param: string,
): number {
  let covered = 0;
  for (const r of records) {
    const p = method === 'wald' ? r.wald.params[param] : r.bootstrap.params[param];
    if (p && p.available && p.covered) covered += 1;
  }
  return covered;
}

/**
 * |c_hi - c_lo| / n <= threshold, in exact integer arithmetic.
 * A 1/200 difference is exactly 0.005 and must pass "<= 0.005"; float division
 * yields 0.0050000000000000044 and would falsely fail the boundary.
 */
function withinThreshold(cLo: number, cHi: number, nTrials: number, threshold: number): boolean {
  const denom = 1000; // 0.005 => 5/1000
  return Math.abs(cHi - cLo) * denom <= Math.round(threshold * denom) * nTrials;
}

interface EndpointSensitivity {
  parameter: string;
  pairs: number;
  medianWidth2000: number;
  // (A) median of per-trial max(|dLower|,|dUpper|) / median width — strictest.
  relativeMaxPerTrial: number;
  // (B) median of pooled |dLower|,|dUpper| / median width — middle.
  relativePooledPerTrial: number;
  // (C) |median(lower_2000)-median(lower_1000)| and |median(upper ...)| / width.
  relativeMedianLevelLower: number;
  relativeMedianLevelUpper: number;
}

function endpointSensitivity(
  lo: MCTrialRecord[],
  hi: MCTrialRecord[],
  parameter: string,
): EndpointSensitivity {
  const dLower: number[] = [];
  const dUpper: number[] = [];
  const dMaxPerTrial: number[] = [];
  const widths: number[] = [];
  const lowerLo: number[] = [];
  const lowerHi: number[] = [];
  const upperLo: number[] = [];
  const upperHi: number[] = [];
  for (let i = 0; i < lo.length; i++) {
    const a = lo[i].bootstrap.params[parameter];
    const b = hi[i].bootstrap.params[parameter];
    if (!a?.available || !b?.available || !a.ci || !b.ci) continue;
    if (a.ci[0] === null || a.ci[1] === null || b.ci[0] === null || b.ci[1] === null) continue;
    const dl = Math.abs(b.ci[0] - a.ci[0]);
    const du = Math.abs(b.ci[1] - a.ci[1]);
    dLower.push(dl);
    dUpper.push(du);
    dMaxPerTrial.push(Math.max(dl, du));
    widths.push(b.ci[1] - b.ci[0]);
    lowerLo.push(a.ci[0]);
    lowerHi.push(b.ci[0]);
    upperLo.push(a.ci[1]);
    upperHi.push(b.ci[1]);
  }
  const mw = median(widths);
  return {
    parameter,
    pairs: widths.length,
    medianWidth2000: mw,
    relativeMaxPerTrial: mw > 0 ? median(dMaxPerTrial) / mw : Number.NaN,
    relativePooledPerTrial: mw > 0 ? median([...dLower, ...dUpper]) / mw : Number.NaN,
    relativeMedianLevelLower: mw > 0 ? Math.abs(median(lowerHi) - median(lowerLo)) / mw : Number.NaN,
    relativeMedianLevelUpper: mw > 0 ? Math.abs(median(upperHi) - median(upperLo)) / mw : Number.NaN,
  };
}

it.skipIf(!enabled)('S10 preregistration consistency and G8 recomputation', () => {
  for (const arm of ARMS) {
    const file = join(rawRoot, arm, 'trials.jsonl');
    expect(existsSync(file), `missing ${file}`).toBe(true);
  }

  const spec = getScenario('S10-1000-a');
  // Frozen preregistration §4 lists exactly these four arms on S1 data.
  expect(spec.dataSeedKey).toBe('S1');
  expect(spec.R).toBe(200);
  expect(spec.includeBca).toBe(false);
  expect(spec.runProfile).toBe(false);
  expect(getScenario('S10-2000-b').bootStream).toBe('boot-alt');

  const records: Record<string, MCTrialRecord[]> = {};
  for (const arm of ARMS) records[arm] = readTrialFile(join(rawRoot, arm, 'trials.jsonl'));
  for (const arm of ARMS) expect(records[arm].length, `${arm} count`).toBe(200);

  // 1. Data pairing: identical dataSeed and datasetHash per trial across all arms.
  let dataMismatch = 0;
  for (let r = 0; r < 200; r++) {
    const ref = records['S10-1000-a'][r];
    for (const arm of ARMS) {
      const rec = records[arm][r];
      if (
        rec.seeds.data !== ref.seeds.data ||
        rec.datasetHash !== ref.datasetHash ||
        rec.trialIndex !== r
      ) {
        dataMismatch += 1;
      }
    }
  }
  expect(dataMismatch, 'data pairing must be exact').toBe(0);

  // 2. Boot nesting within a stream; 3. stream independence across a/b.
  let nestingMismatch = 0;
  let streamCollision = 0;
  let prefixMismatch = 0;
  for (let r = 0; r < 200; r++) {
    const bootA1000 = records['S10-1000-a'][r].seeds.boot;
    const bootA2000 = records['S10-2000-a'][r].seeds.boot;
    const bootB1000 = records['S10-1000-b'][r].seeds.boot;
    const bootB2000 = records['S10-2000-b'][r].seeds.boot;
    if (bootA1000 !== bootA2000 || bootB1000 !== bootB2000) nestingMismatch += 1;
    if (bootA1000 === bootB1000) streamCollision += 1;
    for (let b = 0; b < 1000; b++) {
      if (replicateSeed(bootA1000, b) !== replicateSeed(bootA2000, b)) prefixMismatch += 1;
      if (replicateSeed(bootB1000, b) !== replicateSeed(bootB2000, b)) prefixMismatch += 1;
    }
  }
  expect(nestingMismatch, 'within-stream boot master must match across B').toBe(0);
  expect(streamCollision, 'streams a/b must be independent').toBe(0);
  expect(prefixMismatch, 'B=1000 replicate seeds must be a B=2000 prefix').toBe(0);

  // 4. G8 coverage sub-criterion (unambiguous) + 5. endpoint sensitivity.
  const n = 200;
  const g8: Array<{
    stream: 'a' | 'b';
    parameter: string;
    waldCovered1000: number;
    waldCovered2000: number;
    pctCovered1000: number;
    pctCovered2000: number;
    waldDeltaUncond: number;
    pctDeltaUncond: number;
    coveragePass: boolean;
    atCoverageBoundary: boolean;
    endpoint: EndpointSensitivity;
  }> = [];
  let coveragePassAll = true;
  for (const stream of ['a', 'b'] as const) {
    const lo = records[`S10-1000-${stream}`];
    const hi = records[`S10-2000-${stream}`];
    for (const parameter of Object.keys(spec.target)) {
      const waldLo = uncondCount(lo, 'wald', parameter);
      const waldHi = uncondCount(hi, 'wald', parameter);
      const pctLo = uncondCount(lo, 'percentile', parameter);
      const pctHi = uncondCount(hi, 'percentile', parameter);
      const coveragePass =
        withinThreshold(waldLo, waldHi, n, 0.005) && withinThreshold(pctLo, pctHi, n, 0.005);
      if (!coveragePass) coveragePassAll = false;
      g8.push({
        stream,
        parameter,
        waldCovered1000: waldLo,
        waldCovered2000: waldHi,
        pctCovered1000: pctLo,
        pctCovered2000: pctHi,
        waldDeltaUncond: Math.abs(waldHi - waldLo) / n,
        pctDeltaUncond: Math.abs(pctHi - pctLo) / n,
        coveragePass,
        atCoverageBoundary: Math.abs(pctHi - pctLo) / n === 0.005,
        endpoint: endpointSensitivity(lo, hi, parameter),
      });
    }
  }
  expect(coveragePassAll, 'G8 coverage sub-criterion must pass').toBe(true);

  // Endpoint sub-criterion under three readings. The strict per-trial-max
  // reading exceeds 0.01 in every cell; this is DISCLOSED, not adjudicated.
  const endpointStrictFailures = g8.filter((row) => row.endpoint.relativeMaxPerTrial > 0.01).length;

  const evidence = {
    generatedAt: new Date().toISOString(),
    arms: [...ARMS],
    N: n,
    preregistrationQuote: {
      design:
        'S10-1000-a/b = B=1000 on boot streams boot/boot-alt; S10-2000-a/b = B=2000 on the same streams; K=S1, r=0..199; fit + percentile only',
      G8:
        'same data, same master stream: |uncond(B=1000)-uncond(B=2000)| <= 0.005 and endpoint median diff <= 0.01 x median width',
      backlogSuperseded:
        'P6-4-07 literal wording "2 master seed" is superseded by the frozen preregistration (one master seed, two boot substreams); statistically equivalent because data and B are fixed',
    },
    configMatch: {
      dataSeedKey: spec.dataSeedKey,
      R: spec.R,
      includeBca: spec.includeBca,
      runProfile: spec.runProfile,
      bootStreams: {
        'S10-1000-a': getScenario('S10-1000-a').bootStream,
        'S10-1000-b': getScenario('S10-1000-b').bootStream,
        'S10-2000-a': getScenario('S10-2000-a').bootStream,
        'S10-2000-b': getScenario('S10-2000-b').bootStream,
      },
    },
    seedChecks: {
      dataMismatch,
      withinStreamBootMismatch: nestingMismatch,
      crossStreamCollisions: streamCollision,
      b1000PrefixMismatches: prefixMismatch,
    },
    estimableVarianceSources: {
      withinStreamB1000vs2000:
        'finite-B truncation: B=1000 is a strict prefix of B=2000, so the delta measures the effect of adding 1000 tail replicates, NOT an independent redraw',
      acrossStreams:
        'bootstrap RNG realization variability at fixed data/B: only two independent substreams (df=1), a coarse stability check rather than a variance estimate',
      notEstimated:
        'independent B=1000-vs-B=1000 redraw variability would need disjoint replicate seeds or multiple masters; it is outside the frozen G8 criterion',
    },
    coverageSubcriterion: { pass: coveragePassAll, rows: g8 },
    endpointSubcriterion: {
      definitionSensitive: true,
      explain:
        'The frozen G8 wording "endpoint median diff <= 0.01 x median width" does not fix the endpoint statistic. Three plausible readings are recorded per cell: (A) median per-trial max(|dLower|,|dUpper|)/width; (B) median of pooled |dLower|,|dUpper|/width; (C) |median(endpoint_2000)-median(endpoint_1000)|/width. Reading (A) exceeds 0.01 in every cell.',
      strictReadingFailures: endpointStrictFailures,
      registeredReportValues:
        'the published P6-4-D §8.2 endpoint column (4.02e-3, 1.83e-3, 3.99e-4, 3.18e-3) cannot be byte-reproduced from raw JSONL without the original metric; treat as unverified if its definition is not documented',
    },
    registeredVerdict:
      'G8 PASS (boundary): coverage sub-criterion passes (stream b has 1/200 = 0.005 exactly); endpoint sub-criterion is pass under readings B/C but fail under strict reading A. Registered verdict is preserved; endpoint definition must be adjudicated by the user before final sign-off.',
  };

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
}, 30_000);
