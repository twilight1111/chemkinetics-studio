import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';

/**
 * Gated S5 Wald width-distribution extractor. Reads the archived S5 raw trials
 * and partitions every (parameter, trial) cell into exactly one bucket:
 * a finite-width bin when available, a null-endpoint bucket, or an
 * unavailable-other bucket. Aborts if the partition does not reconcile with R
 * (accounting identity), so the figure can never silently drop a trial.
 *
 *   MC_WALDAUDIT=1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcS5WaldWidths.gated.test.ts
 */

const enabled = process.env.MC_WALDAUDIT === '1';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const outJson =
  process.env.MC_WALDAUDIT_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'S5_wald_widths.json');
const outCsv = join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'S5_wald_widths.csv');

interface RawWaldParam {
  available: boolean;
  ci: [number, number] | null;
  se: number | null;
  covered: boolean | null;
  nullLower: boolean;
  nullUpper: boolean;
  exitsBounds: boolean;
}

interface RawTrial {
  trialIndex: number;
  wald: { status: string; params: Record<string, RawWaldParam> };
}

function binned(width: number): 'lt1e2' | 'mid' | 'large' | 'veryLarge' | 'extreme' {
  if (width < 1e-2) return 'lt1e2';
  if (width < 1) return 'mid';
  if (width < 1e3) return 'large';
  if (width < 1e6) return 'veryLarge';
  return 'extreme';
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return NaN;
  const mid = (sorted.length - 1) / 2;
  const lo = Math.floor(mid);
  const hi = Math.ceil(mid);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (mid - lo);
}

it.skipIf(!enabled)('S5 Wald width distribution: reconcile and persist', () => {
  const text = readFileSync(join(rawRoot, 'S5', 'trials.jsonl'), 'utf8');
  const trials = text
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as RawTrial);
  const n = trials.length;
  expect(n).toBe(2000);

  const parameters: Record<string, unknown> = {};
  const csvRows: string[] = ['parameter,n,available,bins_lt1e2,bins_mid,bins_large,bins_veryLarge,bins_extreme,nullEndpoint,unavailableOther,nonfiniteAvailable,exitsBounds,medianWidth,maxFiniteWidth'];

  for (const param of ['kf', 'kr']) {
    let available = 0;
    let nullEndpoint = 0;
    let unavailableOther = 0;
    let nonfiniteAvailable = 0;
    let exitsBounds = 0;
    const bins = { lt1e2: 0, mid: 0, large: 0, veryLarge: 0, extreme: 0 };
    const widths: number[] = [];

    for (const t of trials) {
      const w = t.wald.params[param];
      if (!w) throw new Error(`trial ${t.trialIndex} missing wald.${param}`);
      if (w.exitsBounds) exitsBounds++;
      if (w.nullLower || w.nullUpper) {
        nullEndpoint++;
        continue;
      }
      if (!w.available) {
        unavailableOther++;
        continue;
      }
      if (w.ci === null) {
        nonfiniteAvailable++;
        continue;
      }
      const width = w.ci[1] - w.ci[0];
      if (!Number.isFinite(width)) {
        nonfiniteAvailable++;
        continue;
      }
      available++;
      widths.push(width);
      bins[binned(width)]++;
    }

    widths.sort((a, b) => a - b);
    const medianWidth = median(widths);
    const maxFiniteWidth = widths.length > 0 ? widths[widths.length - 1] : null;

    // Accounting identity: every trial lands in exactly one bucket.
    expect(available + nullEndpoint + unavailableOther + nonfiniteAvailable).toBe(n);
    expect(
      bins.lt1e2 + bins.mid + bins.large + bins.veryLarge + bins.extreme,
    ).toBe(available);

    parameters[param] = {
      nTrials: n,
      available,
      bins,
      nullEndpointTrials: nullEndpoint,
      unavailableOther,
      nonfiniteAvailable,
      exitsBounds,
      medianWidthAvailable: medianWidth,
      maxFiniteWidth,
    };
    csvRows.push(
      [
        param,
        n,
        available,
        bins.lt1e2,
        bins.mid,
        bins.large,
        bins.veryLarge,
        bins.extreme,
        nullEndpoint,
        unavailableOther,
        nonfiniteAvailable,
        exitsBounds,
        Number.isFinite(medianWidth) ? medianWidth.toPrecision(12) : 'NaN',
        maxFiniteWidth === null ? 'NA' : maxFiniteWidth.toPrecision(12),
      ].join(','),
    );
  }

  const out = {
    generatedAt: new Date().toISOString(),
    scenarioId: 'S5',
    r: n,
    binEdges: ['<1e-2', '1e-2..1', '1..1e3', '1e3..1e6', '>1e6'],
    note:
      'Partition per (parameter, trial): finite-width available bin, OR null-endpoint, OR unavailable-other, OR available-but-non-finite (none observed). Buckets sum to R.',
    parameters,
  };
  writeFileSync(outJson, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  writeFileSync(outCsv, `${csvRows.join('\n')}\n`, 'utf8');

  // Frozen facts already verified against raw and cited in the reports.
  const kf = parameters.kf as { bins: Record<string, number>; nullEndpointTrials: number; unavailableOther: number };
  const kr = parameters.kr as { bins: Record<string, number>; nullEndpointTrials: number; unavailableOther: number };
  expect(kf.bins).toEqual({ lt1e2: 0, mid: 1859, large: 100, veryLarge: 1, extreme: 0 });
  expect(kf.nullEndpointTrials).toBe(0);
  expect(kf.unavailableOther).toBe(40);
  expect(kr.bins).toEqual({ lt1e2: 0, mid: 1249, large: 691, veryLarge: 10, extreme: 10 });
  expect(kr.nullEndpointTrials).toBe(38);
  expect(kr.unavailableOther).toBe(2);
}, 60_000);
