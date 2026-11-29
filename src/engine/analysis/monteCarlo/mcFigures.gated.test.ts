import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { availabilitySvg, coverageSvg, widthSvg, METHOD_LABEL } from './figures';
import type { CoverageMethod, MCAggregate } from './types';

/**
 * Gated figure generation from committed aggregate JSON. Enable with:
 *
 *   MC_FIGURES=1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcFigures.gated.test.ts
 */

const enabled = process.env.MC_FIGURES === '1';
const summaryRoot =
  process.env.MC_SUMMARY ?? join(process.cwd(), 'artifacts', 'p6-4', 'summary');
const outDir = process.env.MC_FIGURES_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'figures');

interface CsvRow {
  scenario: string;
  method: CoverageMethod;
  parameter: string;
  available: number;
  covered: number;
  conditional: number | null;
  medianWidth: number | null;
  widthCount: number;
}

function readSummaryCsv(): CsvRow[] {
  const text = readFileSync(join(summaryRoot, 'summary.csv'), 'utf8').trim();
  const lines = text.split('\n');
  const header = lines[0].split(',');
  const idx = (name: string): number => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`summary.csv missing column ${name}`);
    return i;
  };
  const col = {
    scenario: idx('scenario'),
    method: idx('method'),
    parameter: idx('parameter'),
    available: idx('available'),
    covered: idx('covered_conditional'),
    conditional: idx('coverage_conditional'),
    medianWidth: idx('median_width'),
    widthCount: idx('width_count'),
  };
  return lines.slice(1).map((line) => {
    const cells = line.split(',');
    return {
      scenario: cells[col.scenario],
      method: cells[col.method] as CoverageMethod,
      parameter: cells[col.parameter],
      available: Number(cells[col.available]),
      covered: Number(cells[col.covered]),
      conditional: cells[col.conditional] === '' ? null : Number(cells[col.conditional]),
      medianWidth: cells[col.medianWidth] === '' ? null : Number(cells[col.medianWidth]),
      widthCount: Number(cells[col.widthCount]),
    };
  });
}

it.skipIf(!enabled)('render P6-4 figures from aggregates.json', () => {
  const aggregates = JSON.parse(
    readFileSync(join(summaryRoot, 'aggregates.json'), 'utf8'),
  ) as MCAggregate[];
  expect(aggregates.length).toBeGreaterThan(0);

  const coverage = coverageSvg(aggregates);
  const width = widthSvg(aggregates);

  // Every plotted number must be traceable to the committed CSV summary.
  for (const row of readSummaryCsv()) {
    if (row.conditional !== null) {
      const title = `${row.scenario} ${row.parameter} ${METHOD_LABEL[row.method]}: ${row.conditional.toFixed(4)} (${row.covered}/${row.available})`;
      expect(coverage.includes(title), `coverage SVG missing ${title}`).toBe(true);
    }
    if (row.medianWidth !== null) {
      const title = `${row.scenario} ${row.parameter} ${METHOD_LABEL[row.method]}: median width ${row.medianWidth.toFixed(4)} (n=${row.widthCount})`;
      expect(width.includes(title), `width SVG missing ${title}`).toBe(true);
    }
  }

  mkdirSync(outDir, { recursive: true });
  const files: [string, string][] = [
    ['coverage.svg', coverage],
    ['width.svg', width],
    ['availability.svg', availabilitySvg(aggregates)],
  ];
  for (const [name, svg] of files) {
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    writeFileSync(join(outDir, name), `${svg}\n`);
    console.log(`[fig] ${name}: ${Buffer.byteLength(svg)} bytes`);
  }
});

