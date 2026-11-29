import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import type { MCAggregate } from './types';
import {
  jointAvailabilityCoverageSvg,
  jointPointTitle,
  jointPoints,
  profileGridSvg,
  s5ProfileStatusSvg,
  s5WaldWidthsSvg,
  s8JackknifeTimeSvg,
  s9PairedSvg,
  type GridCell,
  type ProfileGridInput,
  type S5ProfileStatusInput,
  type S5WaldWidthsInput,
  type S8TimePoint,
  type S9PairInput,
} from './figuresFinal';

/**
 * Gated P6-4-F final figure renderer. Reads only committed summary artifacts,
 * renders the six final SVGs deterministically, and asserts that every plotted
 * value is mirrored by a <title>/label string derived from the same artifact.
 * If a source artifact is missing or a number cannot be traced, the test fails
 * rather than emitting a figure with unattributed data.
 *
 *   MC_FINALFIG=1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcFinalFigures.gated.test.ts
 */

const enabled = process.env.MC_FINALFIG === '1';
const summaryDir =
  process.env.MC_FINALFIG_SUMMARY ?? join(process.cwd(), 'artifacts', 'p6-4', 'summary');
const outDir =
  process.env.MC_FINALFIG_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'figures');

function load<T>(file: string): T {
  return JSON.parse(readFileSync(join(summaryDir, file), 'utf8')) as T;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface S9Bca {
  availabilityA: number;
  availabilityB: number;
  nAvailableA: number;
  nAvailableB: number;
  flips: { aOnly: number; bOnly: number };
  mcnemar: {
    both: number;
    neither: number;
    exact_p_two_sided: number;
    paired_diff: { diff: number; ci95: [number, number] };
  };
}

interface S9Paired {
  N: number;
  perParam: Record<string, { bca: S9Bca }>;
}

interface S5Deep {
  S5: { scenario: string; R: number; parameters: Record<string, { statusCounts: Record<string, number> }> };
}

interface GridRaw {
  scenarios: Record<
    string,
    { params: Record<string, { grids: Record<string, { closedAvailable: number; closedCoverageConditional: number | null; medianWidth: number | null }> }> }
  >;
}

function assertSvg(svg: string): void {
  expect(svg.startsWith('<svg')).toBe(true);
  expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  expect(svg).not.toContain('NaN');
  expect(svg).not.toContain('undefined');
}

it.skipIf(!enabled)('render six P6-4-F final figures with full traceability', () => {
  mkdirSync(outDir, { recursive: true });
  const written: Record<string, number> = {};

  // ---------- Figure 1: joint availability vs conditional coverage ----------
  const aggregates = load<MCAggregate[]>('aggregates.json');
  const points = jointPoints(aggregates);
  const figJoint = jointAvailabilityCoverageSvg(points);
  assertSvg(figJoint);
  for (const p of points) expect(figJoint).toContain(jointPointTitle(p));
  const naCount = points.filter((p) => p.coverageConditional === null).length;
  expect(figJoint).toContain(`n/a 单元：${naCount}`);
  expect(jointAvailabilityCoverageSvg(points)).toBe(figJoint);
  written['fig_joint_availability_coverage.svg'] = points.length;

  // ---------- Figure 2: S9-A vs S9-B paired BCa availability ----------
  const s9 = load<S9Paired>('S9B_paired.json');
  const bca = s9.perParam.k1.bca;
  const pair: S9PairInput = {
    n: s9.N,
    availabilityA: bca.availabilityA,
    availabilityB: bca.availabilityB,
    nAvailableA: bca.nAvailableA,
    nAvailableB: bca.nAvailableB,
    aOnly: bca.flips.aOnly,
    bOnly: bca.flips.bOnly,
    both: bca.mcnemar.both,
    neither: bca.mcnemar.neither,
    exactP: bca.mcnemar.exact_p_two_sided,
    diff: bca.mcnemar.paired_diff.diff,
    diffCi: bca.mcnemar.paired_diff.ci95,
  };
  const figS9 = s9PairedSvg(pair);
  assertSvg(figS9);
  expect(figS9).toContain(`S9-A: BCa available ${pair.nAvailableA}/${pair.n}`);
  expect(figS9).toContain(`S9-B: BCa available ${pair.nAvailableB}/${pair.n}`);
  expect(figS9).toContain(`both ${pair.both}`);
  expect(figS9).toContain(`仅 A 可用 ${pair.aOnly}`);
  expect(figS9).toContain(`仅 B 可用 ${pair.bOnly}`);
  expect(figS9).toContain(`两者皆不可用 ${pair.neither}`);
  expect(figS9).toContain(`净变化 A−B：${pair.aOnly - pair.bOnly} 个 trial`);
  expect(s9PairedSvg(pair)).toBe(figS9);
  written['fig_s9_pair.svg'] = 2;

  // ---------- Figure 3: S8 Jackknife LOO failures over time ----------
  const s8 = load<{ times: S8TimePoint[] }>('S8_jk_concentration.json');
  const figS8 = s8JackknifeTimeSvg(s8.times);
  assertSvg(figS8);
  for (const x of s8.times) {
    expect(figS8).toContain(`t=${x.t} LOO failures: ${x.failures}`);
    expect(figS8).toContain(`q=${x.q.toFixed(2)}`);
  }
  expect(s8JackknifeTimeSvg(s8.times)).toBe(figS8);
  written['fig_s8_jk_time.svg'] = s8.times.length;

  // ---------- Figure 4: S5 Profile interval status ----------
  const deep = load<S5Deep>('S5_S8_deep.json');
  const profileInput: S5ProfileStatusInput = { r: deep.S5.R, parameters: {} };
  for (const [param, v] of Object.entries(deep.S5.parameters)) {
    profileInput.parameters[param] = {
      closed: v.statusCounts.closed ?? 0,
      unbracketed: v.statusCounts.unbracketed ?? 0,
      error: v.statusCounts.error ?? 0,
    };
  }
  const figProfile = s5ProfileStatusSvg(profileInput);
  assertSvg(figProfile);
  for (const [param, counts] of Object.entries(profileInput.parameters)) {
    for (const [status, value] of Object.entries(counts)) {
      expect(figProfile).toContain(`${param} ${status}: ${value}`);
    }
  }
  expect(s5ProfileStatusSvg(profileInput)).toBe(figProfile);
  written['fig_s5_profile_status.svg'] = Object.keys(profileInput.parameters).length;

  // ---------- Figure 5: S5 Wald width distribution ----------
  const wald = load<S5WaldWidthsInput>('S5_wald_widths.json');
  const figWald = s5WaldWidthsSvg(wald);
  assertSvg(figWald);
  const cats = ['<1e-2', '1e-2..1', '1..1e3', '1e3..1e6', '>1e6', 'null/unavail'];
  const pick = (p: S5WaldWidthsInput['parameters'][string]): number[] => [
    p.bins.lt1e2,
    p.bins.mid,
    p.bins.large,
    p.bins.veryLarge,
    p.bins.extreme,
    p.nullEndpointTrials + p.unavailableOther,
  ];
  for (const [param, p] of Object.entries(wald.parameters)) {
    const values = pick(p);
    cats.forEach((cat, i) => expect(figWald).toContain(`${esc(cat)} ${param}: ${values[i]}`));
    expect(figWald).toContain(
      `中位 ${p.medianWidthAvailable.toFixed(3)} / 最大 ${
        p.maxFiniteWidth === null ? 'n/a' : p.maxFiniteWidth.toExponential(2)
      }`,
    );
  }
  expect(s5WaldWidthsSvg(wald)).toBe(figWald);
  written['fig_s5_wald_widths.svg'] = Object.keys(wald.parameters).length;

  // ---------- Figure 6: Profile grid-density sensitivity ----------
  const gridRaw = load<GridRaw>('profile_grid_sensitivity.json');
  const gridInput: ProfileGridInput = { scenarios: {} };
  for (const [scenario, sc] of Object.entries(gridRaw.scenarios)) {
    const params: Record<string, { grids: Record<string, GridCell> }> = {};
    for (const [param, pv] of Object.entries(sc.params)) {
      const g: Record<string, GridCell> = {};
      for (const [density, cell] of Object.entries(pv.grids)) {
        g[density] = {
          available: cell.closedAvailable,
          coverageConditional: cell.closedCoverageConditional,
          medianWidth: cell.medianWidth,
        };
      }
      params[param] = { grids: g };
    }
    gridInput.scenarios[scenario] = { params };
  }
  const figGrid = profileGridSvg(gridInput);
  assertSvg(figGrid);
  for (const [scenario, sc] of Object.entries(gridInput.scenarios)) {
    for (const [param, pv] of Object.entries(sc.params)) {
      const cat = `${scenario} ${param}`;
      for (const density of ['31', '81', '201']) {
        const cell = pv.grids[density];
        expect(figGrid).toContain(`${cat} ${density} points: ${cell.coverageConditional ?? 0}`);
      }
      expect(figGrid).toContain(`avail ${pv.grids['81'].available}`);
    }
  }
  expect(profileGridSvg(gridInput)).toBe(figGrid);
  written['fig_profile_grid.svg'] = Object.keys(gridInput.scenarios).length * 2;

  // ---------- persist ----------
  const names = [
    'fig_joint_availability_coverage.svg',
    'fig_s9_pair.svg',
    'fig_s8_jk_time.svg',
    'fig_s5_profile_status.svg',
    'fig_s5_wald_widths.svg',
    'fig_profile_grid.svg',
  ] as const;
  const svgs: Record<string, string> = {
    'fig_joint_availability_coverage.svg': figJoint,
    'fig_s9_pair.svg': figS9,
    'fig_s8_jk_time.svg': figS8,
    'fig_s5_profile_status.svg': figProfile,
    'fig_s5_wald_widths.svg': figWald,
    'fig_profile_grid.svg': figGrid,
  };
  for (const name of names) writeFileSync(join(outDir, name), `${svgs[name]}\n`, 'utf8');
  writeFileSync(join(outDir, 'figures_manifest.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: 'artifacts/p6-4/summary/*',
    figures: names.map((name) => ({ name, plottedCells: written[name] })),
  }, null, 2)}\n`, 'utf8');

  expect(Object.keys(svgs)).toHaveLength(6);
  for (const name of names) expect(svgs[name].length).toBeGreaterThan(500);
}, 60_000);
