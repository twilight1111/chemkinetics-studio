import type { CoverageMethod, MCAggregate } from './types';

/**
 * Deterministic SVG rendering for the P6-4 coverage study. No chart library
 * and no randomness: the same aggregates always produce byte-identical files,
 * so figures can be regenerated and diffed against the committed copies.
 *
 * Coverage and width panels plot CONDITIONAL (available-only) statistics plus
 * the Clopper-Pearson 95% interval; availability itself is never folded into
 * the coverage axis. Unavailable cells are drawn as explicit "n/a" marks and
 * are also counted in the availability panel, so no method disappears.
 */

const METHOD_ORDER: CoverageMethod[] = [
  'wald',
  'percentile',
  'bca',
  'profile-closed',
  'profile-bound-limited',
];

export const METHOD_LABEL: Record<CoverageMethod, string> = {
  wald: 'Wald',
  percentile: 'Percentile',
  bca: 'BCa',
  'profile-closed': 'Profile (closed)',
  'profile-bound-limited': 'Profile (bound-limited)',
};

const METHOD_COLOR: Record<CoverageMethod, string> = {
  wald: '#1f77b4',
  percentile: '#2ca02c',
  bca: '#d62728',
  'profile-closed': '#9467bd',
  'profile-bound-limited': '#8c564b',
};

const FONT = 'font-family="Consolas,Menlo,monospace"';

export interface Column {
  key: string;
  scenarioId: string;
  parameter: string;
  label: string;
}

/** One column per (scenario, parameter), in aggregate order. */
export function columnsOf(aggregates: readonly MCAggregate[]): Column[] {
  const out: Column[] = [];
  for (const agg of aggregates) {
    const params: string[] = [];
    for (const cell of agg.coverage) {
      if (!params.includes(cell.parameter)) params.push(cell.parameter);
    }
    for (const parameter of params) {
      out.push({
        key: `${agg.scenarioId}|${parameter}`,
        scenarioId: agg.scenarioId,
        parameter,
        label: `${agg.scenarioId} ${parameter}`,
      });
    }
  }
  return out;
}

function methodsOf(aggregates: readonly MCAggregate[]): CoverageMethod[] {
  const seen = new Set<CoverageMethod>();
  for (const agg of aggregates) for (const cell of agg.coverage) seen.add(cell.method);
  return METHOD_ORDER.filter((m) => seen.has(m));
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(x: number, digits = 4): string {
  if (!Number.isFinite(x)) return 'n/a';
  return x.toFixed(digits);
}

interface Frame {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function frame(cols: number, groups: number): Frame {
  const groupW = 30 * groups + 22;
  return {
    width: Math.max(900, 90 + cols * groupW + 30),
    height: 600,
    left: 78,
    right: 24,
    top: 84,
    bottom: 110,
  };
}

function xFor(index: number, group: number, groups: number, cols: number, f: Frame): number {
  const plotW = f.width - f.left - f.right;
  const groupW = plotW / Math.max(cols, 1);
  const barW = (groupW - 14) / groups;
  return f.left + index * groupW + 7 + group * barW + barW / 2;
}

function yAxis(
  yMin: number,
  yMax: number,
  ticks: number[],
  f: Frame,
  label: string,
): { scale: (v: number) => number; parts: string[] } {
  const plotH = f.height - f.top - f.bottom;
  const scale = (v: number): number => f.top + plotH * (1 - (v - yMin) / (yMax - yMin));
  const parts: string[] = [];
  for (const t of ticks) {
    const y = scale(t);
    parts.push(
      `<line x1="${f.left}" y1="${y}" x2="${f.width - f.right}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`,
      `<text x="${f.left - 10}" y="${y + 4}" text-anchor="end" font-size="11" ${FONT} fill="#374151">${esc(fmt(t, t >= 10 ? 0 : 2))}</text>`,
    );
  }
  parts.push(
    `<text x="20" y="${(f.top + f.height - f.bottom) / 2}" transform="rotate(-90 20 ${(f.top + f.height - f.bottom) / 2})" text-anchor="middle" font-size="12" ${FONT} fill="#111827">${esc(label)}</text>`,
  );
  return { scale, parts };
}

function xLabels(cols: Column[], f: Frame): string[] {
  const plotW = f.width - f.left - f.right;
  const groupW = plotW / Math.max(cols.length, 1);
  return cols.map((c, i) => {
    const x = f.left + i * groupW + groupW / 2;
    return `<text x="${x}" y="${f.height - f.bottom + 20}" text-anchor="middle" font-size="11" ${FONT} fill="#111827">${esc(c.label)}</text>`;
  });
}

function legend(methods: CoverageMethod[], y: number): string[] {
  const out: string[] = [];
  let x = 90;
  for (const m of methods) {
    out.push(
      `<rect x="${x}" y="${y - 9}" width="12" height="12" fill="${METHOD_COLOR[m]}"/>`,
      `<text x="${x + 17}" y="${y + 1}" font-size="11" ${FONT} fill="#111827">${esc(METHOD_LABEL[m])}</text>`,
    );
    x += 24 + METHOD_LABEL[m].length * 7;
  }
  return out;
}

function cellOf(
  agg: MCAggregate,
  parameter: string,
  method: CoverageMethod,
): MCAggregate['coverage'][number] | undefined {
  return agg.coverage.find((c) => c.parameter === parameter && c.method === method);
}

/** Conditional coverage with Clopper-Pearson 95% error bars, nominal 0.95 line. */
export function coverageSvg(aggregates: readonly MCAggregate[]): string {
  const cols = columnsOf(aggregates);
  const methods = methodsOf(aggregates);
  const f = frame(cols.length, methods.length);

  let lo = 0.95;
  let hi = 0.95;
  for (const agg of aggregates) {
    for (const cell of agg.coverage) {
      if (cell.coverageConditional !== null) {
        lo = Math.min(lo, cell.coverageConditional);
        hi = Math.max(hi, cell.coverageConditional);
      }
      if (cell.cpConditional) {
        lo = Math.min(lo, cell.cpConditional[0]);
        hi = Math.max(hi, cell.cpConditional[1]);
      }
    }
  }
  const yMin = Math.max(0, Math.floor((lo - 0.02) * 20) / 20);
  const yMax = Math.min(1, Math.ceil((hi + 0.02) * 20) / 20);
  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + 1e-12; v += 0.05) ticks.push(v);

  const axis = yAxis(yMin, yMax, ticks, f, 'conditional coverage');
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f.width}" height="${f.height}" viewBox="0 0 ${f.width} ${f.height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="${f.left}" y="26" font-size="16" ${FONT} fill="#111827">P6-4 coverage: conditional coverage with Clopper-Pearson 95% CI</text>`,
    `<text x="${f.left}" y="46" font-size="11" ${FONT} fill="#4b5563">Denominator: available intervals only. Unavailable cells are marked n/a and counted in the availability figure.</text>`,
    ...legend(methods, 66),
    ...axis.parts,
  ];

  const yNominal = axis.scale(0.95);
  parts.push(
    `<line x1="${f.left}" y1="${yNominal}" x2="${f.width - f.right}" y2="${yNominal}" stroke="#111827" stroke-width="1.2" stroke-dasharray="6 4"/>`,
    `<text x="${f.width - f.right - 4}" y="${yNominal - 6}" text-anchor="end" font-size="11" ${FONT} fill="#111827">nominal 0.95</text>`,
  );

  let naCount = 0;
  cols.forEach((c, ci) => {
    const agg = aggregates.find((a) => a.scenarioId === c.scenarioId);
    if (!agg) return;
    methods.forEach((method, mi) => {
      const cell = cellOf(agg, c.parameter, method);
      if (!cell) return;
      const x = xFor(ci, mi, methods.length, cols.length, f);
      if (cell.coverageConditional === null) {
        naCount++;
        parts.push(
          `<rect x="${x - 3}" y="${axis.scale(yMin) - 6}" width="6" height="6" fill="#9ca3af"/>`,
          `<text x="${x}" y="${axis.scale(yMin) - 10}" text-anchor="middle" font-size="9" ${FONT} fill="#6b7280">n/a</text>`,
        );
        return;
      }
      const y = axis.scale(cell.coverageConditional);
      if (cell.cpConditional) {
        const yLo = axis.scale(cell.cpConditional[0]);
        const yHi = axis.scale(cell.cpConditional[1]);
        parts.push(
          `<line x1="${x}" y1="${yHi}" x2="${x}" y2="${yLo}" stroke="${METHOD_COLOR[method]}" stroke-width="1.4"/>`,
          `<line x1="${x - 4}" y1="${yHi}" x2="${x + 4}" y2="${yHi}" stroke="${METHOD_COLOR[method]}" stroke-width="1.4"/>`,
          `<line x1="${x - 4}" y1="${yLo}" x2="${x + 4}" y2="${yLo}" stroke="${METHOD_COLOR[method]}" stroke-width="1.4"/>`,
        );
      }
      parts.push(
        `<circle cx="${x}" cy="${y}" r="3" fill="${METHOD_COLOR[method]}"/>`,
        `<title>${esc(`${c.label} ${METHOD_LABEL[method]}: ${fmt(cell.coverageConditional)} (${cell.coveredAvailable}/${cell.available})`)}</title>`,
      );
    });
  });
  parts.push(
    `<text x="${f.left}" y="${f.height - 12}" font-size="10" ${FONT} fill="#6b7280">n/a marks: ${naCount} (interval unavailable; conditional coverage undefined).</text>`,
  );
  parts.push(...xLabels(cols, f), '</svg>');
  return parts.join('\n');
}

/** Median interval width (conditional), same grouping as the coverage chart. */
export function widthSvg(aggregates: readonly MCAggregate[]): string {
  const cols = columnsOf(aggregates);
  const methods = methodsOf(aggregates);
  const f = frame(cols.length, methods.length);

  let hi = 0;
  for (const agg of aggregates) {
    for (const cell of agg.coverage) {
      if (cell.medianWidth !== null && Number.isFinite(cell.medianWidth)) {
        hi = Math.max(hi, cell.medianWidth);
      }
    }
  }
  const yMax = hi > 0 ? hi * 1.08 : 1;
  const ticks: number[] = [];
  for (let i = 0; i <= 5; i++) ticks.push((yMax * i) / 5);
  const axis = yAxis(0, yMax, ticks, f, 'median interval width');

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f.width}" height="${f.height}" viewBox="0 0 ${f.width} ${f.height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="${f.left}" y="26" font-size="16" ${FONT} fill="#111827">P6-4 width: median interval width among available intervals</text>`,
    `<text x="${f.left}" y="46" font-size="11" ${FONT} fill="#4b5563">Parameters have different units and magnitudes; compare methods within a column, not columns against each other.</text>`,
    ...legend(methods, 66),
    ...axis.parts,
  ];

  const barW = (f.width - f.left - f.right) / Math.max(cols.length, 1);
  cols.forEach((c, ci) => {
    const agg = aggregates.find((a) => a.scenarioId === c.scenarioId);
    if (!agg) return;
    methods.forEach((method, mi) => {
      const cell = cellOf(agg, c.parameter, method);
      if (!cell || cell.medianWidth === null) return;
      const x = xFor(ci, mi, methods.length, cols.length, f);
      const y = axis.scale(cell.medianWidth);
      const baseline = axis.scale(0);
      const w = Math.max(2, (barW - 14) / methods.length - 3);
      parts.push(
        `<rect x="${x - w / 2}" y="${y}" width="${w}" height="${Math.max(0.5, baseline - y)}" fill="${METHOD_COLOR[method]}" opacity="0.85"/>`,
        `<title>${esc(`${c.label} ${METHOD_LABEL[method]}: median width ${fmt(cell.medianWidth)} (n=${cell.widthCount})`)}</title>`,
      );
    });
  });
  parts.push(...xLabels(cols, f), '</svg>');
  return parts.join('\n');
}

interface AvailabilitySeries {
  label: string;
  color: string;
  rate: (agg: MCAggregate) => number;
}

const SERIES: AvailabilitySeries[] = [
  {
    label: 'Fit valid',
    color: '#374151',
    rate: (a) => a.fit.validRate,
  },
  {
    label: 'Bootstrap executed',
    color: '#1f77b4',
    rate: (a) => (a.nTrials > 0 ? a.bootstrap.completed / a.nTrials : 0),
  },
  {
    label: 'BCa accepted',
    color: '#d62728',
    rate: (a) => (a.nTrials > 0 ? a.bca.ok / a.nTrials : 0),
  },
  {
    label: 'Profile closed',
    color: '#9467bd',
    rate: (a) => (a.nTrials > 0 ? (a.profile.statusCounts.closed ?? 0) / a.nTrials : 0),
  },
];

/** Per-scenario method availability / acceptance rates (never hidden). */
export function availabilitySvg(aggregates: readonly MCAggregate[]): string {
  const n = aggregates.length;
  const groupW = 30 * SERIES.length + 26;
  const f: Frame = {
    width: Math.max(900, 110 + n * groupW + 30),
    height: 560,
    left: 78,
    right: 24,
    top: 84,
    bottom: 96,
  };
  const ticks: number[] = [];
  for (let i = 0; i <= 10; i++) ticks.push(i / 10);
  const axis = yAxis(0, 1, ticks, f, 'rate');

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f.width}" height="${f.height}" viewBox="0 0 ${f.width} ${f.height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="${f.left}" y="26" font-size="16" ${FONT} fill="#111827">P6-4 availability: method availability per scenario (denominator = all R datasets)</text>`,
    `<text x="${f.left}" y="46" font-size="11" ${FONT} fill="#4b5563">BCa accepted = unconditional BCa availability. Rejections are counted, never dropped or re-weighted.</text>`,
  ];
  let lx = 90;
  for (const s of SERIES) {
    parts.push(
      `<rect x="${lx}" y="57" width="12" height="12" fill="${s.color}"/>`,
      `<text x="${lx + 17}" y="67" font-size="11" ${FONT} fill="#111827">${esc(s.label)}</text>`,
    );
    lx += 24 + s.label.length * 7;
  }
  parts.push(...axis.parts);

  aggregates.forEach((agg, ai) => {
    SERIES.forEach((s, si) => {
      const x = xFor(ai, si, SERIES.length, n, f);
      const rate = Math.max(0, Math.min(1, s.rate(agg)));
      const y = axis.scale(rate);
      const baseline = axis.scale(0);
      const barW = Math.max(2, ((f.width - f.left - f.right) / n - 14) / SERIES.length - 3);
      parts.push(
        `<rect x="${x - barW / 2}" y="${y}" width="${barW}" height="${Math.max(0, baseline - y)}" fill="${s.color}" opacity="0.9"/>`,
        `<title>${esc(`${agg.scenarioId} ${s.label}: ${fmt(rate, 4)}`)}</title>`,
      );
      if (si === 0) {
        parts.push(
          `<text x="${x}" y="${baseline + 16}" text-anchor="middle" font-size="11" ${FONT} fill="#111827">${esc(`${agg.scenarioId} (R=${agg.nTrials})`)}</text>`,
        );
      }
    });
    const failNote = `fit ${agg.fit.error + agg.fit.notConverged + agg.fit.invalidQuality} | bca rej ${agg.bca.rejected} | prof bound ${agg.profile.statusCounts['bound-limited'] ?? 0}`;
    parts.push(
      `<text x="${xFor(ai, 0, SERIES.length, n, f) - 10}" y="${f.height - 52}" font-size="9" ${FONT} fill="#6b7280">${esc(failNote)}</text>`,
    );
  });
  parts.push('</svg>');
  return parts.join('\n');
}
