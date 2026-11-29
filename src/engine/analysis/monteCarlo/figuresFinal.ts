import type { CoverageMethod, MCAggregate } from './types';

/**
 * P6-4-F final figures. Deterministic SVG only: the same committed JSON/CSV
 * inputs always produce byte-identical output, so the figures can be
 * regenerated and diffed. Titles are English (Times New Roman); Chinese
 * annotations are rendered with an explicit CJK font stack.
 *
 * No method is hidden: unavailable / n/a cells are drawn or counted, and every
 * plotted number is mirrored in a <title> string that is asserted against the
 * source artifact by mcFinalFigures.gated.test.ts.
 */

const TITLE_FONT = "font-family=\"'Times New Roman', Times, serif\"";
const CJK_FONT =
  "font-family=\"'Microsoft YaHei','SimSun','Noto Sans CJK SC',sans-serif\"";

const METHOD_LABEL: Record<CoverageMethod, string> = {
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

const METHOD_ORDER: CoverageMethod[] = [
  'wald',
  'percentile',
  'bca',
  'profile-closed',
  'profile-bound-limited',
];

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fixed(x: number, digits = 4): string {
  return Number.isFinite(x) ? x.toFixed(digits) : 'n/a';
}

function open(width: number, height: number): string[] {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ];
}

function titleBlock(title: string, subtitle: readonly string[], left: number): string[] {
  const out = [`<text x="${left}" y="28" font-size="17" ${TITLE_FONT} fill="#111827">${esc(title)}</text>`];
  subtitle.forEach((line, i) => {
    out.push(
      `<text x="${left}" y="${48 + i * 16}" font-size="11" ${CJK_FONT} fill="#4b5563">${esc(line)}</text>`,
    );
  });
  return out;
}

interface ChartFrame {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function frame(categories: number, series: number): ChartFrame {
  return {
    width: Math.max(760, 110 + categories * (34 * series + 24) + 20),
    height: 500,
    left: 74,
    right: 24,
    top: 112,
    bottom: 96,
  };
}

function yScale(v: number, yMax: number, f: ChartFrame): number {
  const plotH = f.height - f.top - f.bottom;
  return f.top + plotH * (1 - v / yMax);
}

function yAxis(yMax: number, ticks: readonly number[], f: ChartFrame, label: string): string[] {
  const out: string[] = [];
  for (const t of ticks) {
    const y = yScale(t, yMax, f);
    out.push(
      `<line x1="${f.left}" y1="${y}" x2="${f.width - f.right}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`,
      `<text x="${f.left - 9}" y="${y + 4}" text-anchor="end" font-size="11" ${TITLE_FONT} fill="#374151">${esc(
        t >= 10 || Number.isInteger(t) ? String(t) : t.toFixed(2),
      )}</text>`,
    );
  }
  const mid = (f.top + f.height - f.bottom) / 2;
  out.push(
    `<text x="20" y="${mid}" transform="rotate(-90 20 ${mid})" text-anchor="middle" font-size="12" ${TITLE_FONT} fill="#111827">${esc(label)}</text>`,
  );
  return out;
}

function legend(items: readonly { label: string; color: string }[], y: number): string[] {
  const out: string[] = [];
  let x = 90;
  for (const it of items) {
    out.push(
      `<rect x="${x}" y="${y - 9}" width="12" height="12" fill="${it.color}"/>`,
      `<text x="${x + 17}" y="${y + 1}" font-size="11" ${TITLE_FONT} fill="#111827">${esc(it.label)}</text>`,
    );
    x += 26 + it.label.length * 7;
  }
  return out;
}

interface GroupedBarsInput {
  title: string;
  subtitle: readonly string[];
  categories: readonly string[];
  series: readonly { label: string; color: string; values: readonly number[] }[];
  yMax: number;
  yTicks: readonly number[];
  yLabel: string;
  /** Per-category annotation drawn under the axis label. */
  notes?: readonly string[];
  footer?: string;
}

function groupedBars(input: GroupedBarsInput): string {
  const f = frame(input.categories.length, input.series.length);
  const parts = open(f.width, f.height);
  parts.push(...titleBlock(input.title, input.subtitle, f.left));
  parts.push(...legend(input.series.map((s) => ({ label: s.label, color: s.color })), 92));
  parts.push(...yAxis(input.yMax, input.yTicks, f, input.yLabel));

  const plotW = f.width - f.left - f.right;
  const groupW = plotW / Math.max(input.categories.length, 1);
  const barW = Math.max(3, (groupW - 16) / input.series.length - 3);
  input.categories.forEach((cat, ci) => {
    input.series.forEach((s, si) => {
      const v = s.values[ci] ?? 0;
      const x = f.left + ci * groupW + 8 + si * (barW + 3) + barW / 2;
      const y = yScale(Math.max(0, v), input.yMax, f);
      const base = yScale(0, input.yMax, f);
      parts.push(
        `<rect x="${x - barW / 2}" y="${y}" width="${barW}" height="${Math.max(0.5, base - y)}" fill="${s.color}" opacity="0.9"><title>${esc(
          `${cat} ${s.label}: ${v}`,
        )}</title></rect>`,
      );
    });
    const cx = f.left + ci * groupW + groupW / 2;
    parts.push(
      `<text x="${cx}" y="${f.height - f.bottom + 18}" text-anchor="middle" font-size="11" ${TITLE_FONT} fill="#111827">${esc(cat)}</text>`,
    );
    if (input.notes?.[ci]) {
      parts.push(
        `<text x="${cx}" y="${f.height - f.bottom + 34}" text-anchor="middle" font-size="9" ${CJK_FONT} fill="#6b7280">${esc(input.notes[ci])}</text>`,
      );
    }
  });
  if (input.footer) {
    parts.push(
      `<text x="${f.left}" y="${f.height - 14}" font-size="10" ${CJK_FONT} fill="#6b7280">${esc(input.footer)}</text>`,
    );
  }
  parts.push('</svg>');
  return parts.join('\n');
}

/** Figure 1: availability (x) vs conditional coverage (y) for every cell. */
export interface JointPoint {
  scenarioId: string;
  parameter: string;
  method: CoverageMethod;
  availability: number;
  coverageConditional: number | null;
  available: number;
  covered: number;
}

export function jointPoints(aggregates: readonly MCAggregate[]): JointPoint[] {
  const out: JointPoint[] = [];
  for (const agg of aggregates) {
    const seen = new Set<CoverageMethod>();
    for (const cell of agg.coverage) {
      if (!seen.has(cell.method)) seen.add(cell.method);
    }
    for (const method of METHOD_ORDER) {
      if (!seen.has(method)) continue;
      const params: string[] = [];
      for (const cell of agg.coverage) {
        if (cell.method === method && !params.includes(cell.parameter)) params.push(cell.parameter);
      }
      for (const parameter of params) {
        const cell = agg.coverage.find((c) => c.method === method && c.parameter === parameter)!;
        out.push({
          scenarioId: agg.scenarioId,
          parameter,
          method,
          availability: cell.availability,
          coverageConditional: cell.coverageConditional,
          available: cell.available,
          covered: cell.coveredAvailable,
        });
      }
    }
  }
  return out;
}

export function jointPointTitle(p: JointPoint): string {
  const cond = p.coverageConditional === null ? 'n/a' : fixed(p.coverageConditional);
  return `${p.scenarioId} ${p.parameter} ${METHOD_LABEL[p.method]}: availability ${fixed(
    p.availability,
  )}, conditional ${cond} (${p.covered}/${p.available})`;
}

export function jointAvailabilityCoverageSvg(points: readonly JointPoint[]): string {
  const coords = points.filter((p) => p.coverageConditional !== null);
  const lo = Math.min(0.95, ...coords.map((p) => p.coverageConditional!));
  const hi = Math.max(0.95, ...coords.map((p) => p.coverageConditional!));
  const yMin = Math.max(0.8, Math.floor((lo - 0.02) * 20) / 20);
  const yMax = Math.min(1, Math.ceil((hi + 0.02) * 20) / 20);
  const f: ChartFrame = { width: 980, height: 620, left: 84, right: 30, top: 112, bottom: 90 };
  const x = (v: number): number => f.left + (f.width - f.left - f.right) * v;
  const y = (v: number): number => yScale(v, yMax, f);

  const parts = open(f.width, f.height);
  parts.push(
    ...titleBlock(
      'P6-4-F: joint availability and conditional coverage by method',
      [
        '横轴：可用率（可用区间 / 全部 R）；纵轴：条件覆盖率（仅可用区间，n/a 不计入纵轴）。',
        '每个点为一个 (场景, 参数, 方法) 单元；n/a 单元在底部以灰色叉号标出并计数。',
      ],
      f.left,
    ),
  );
  parts.push(...legend(METHOD_ORDER.map((m) => ({ label: METHOD_LABEL[m], color: METHOD_COLOR[m] })), 92));

  for (let i = 0; i <= 10; i++) {
    const v = i / 10;
    parts.push(
      `<line x1="${x(v)}" y1="${f.top}" x2="${x(v)}" y2="${f.height - f.bottom}" stroke="#f3f4f6" stroke-width="1"/>`,
      `<text x="${x(v)}" y="${f.height - f.bottom + 18}" text-anchor="middle" font-size="11" ${TITLE_FONT} fill="#374151">${v.toFixed(1)}</text>`,
    );
  }
  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + 1e-12; v += 0.05) ticks.push(v);
  parts.push(...yAxis(yMax, ticks, f, 'conditional coverage'));
  const yNom = y(0.95);
  parts.push(
    `<line x1="${f.left}" y1="${yNom}" x2="${f.width - f.right}" y2="${yNom}" stroke="#111827" stroke-width="1.2" stroke-dasharray="6 4"/>`,
    `<text x="${f.width - f.right - 4}" y="${yNom - 6}" text-anchor="end" font-size="11" ${TITLE_FONT} fill="#111827">nominal 0.95</text>`,
    `<text x="${(f.left + f.width - f.right) / 2}" y="${f.height - 26}" text-anchor="middle" font-size="12" ${TITLE_FONT} fill="#111827">availability = available / R</text>`,
  );

  let na = 0;
  for (const p of points) {
    const cx = x(p.availability);
    const tx = `<title>${esc(jointPointTitle(p))}</title>`;
    if (p.coverageConditional === null) {
      na++;
      const cy = f.height - f.bottom - 4;
      parts.push(
        `<line x1="${cx - 4}" y1="${cy - 4}" x2="${cx + 4}" y2="${cy + 4}" stroke="#9ca3af" stroke-width="1.4"/>`,
        `<line x1="${cx - 4}" y1="${cy + 4}" x2="${cx + 4}" y2="${cy - 4}" stroke="#9ca3af" stroke-width="1.4"/>`,
        tx,
      );
      continue;
    }
    parts.push(
      `<circle cx="${cx}" cy="${y(p.coverageConditional)}" r="3.2" fill="${METHOD_COLOR[p.method]}" opacity="0.85"/>`,
      tx,
    );
  }
  parts.push(
    `<text x="${f.left}" y="${f.height - 10}" font-size="10" ${CJK_FONT} fill="#6b7280">n/a 单元：${na}（条件覆盖无定义，已在底部标出，未从图中隐藏）。</text>`,
    '</svg>',
  );
  return parts.join('\n');
}

/** Figure 2: S9-A vs S9-B paired BCa availability. */
export interface S9PairInput {
  n: number;
  availabilityA: number;
  availabilityB: number;
  nAvailableA: number;
  nAvailableB: number;
  aOnly: number;
  bOnly: number;
  both: number;
  neither: number;
  exactP: number;
  diffCi: [number, number];
  diff: number;
}

export function s9PairTitle(arm: 'S9-A' | 'S9-B', nAvail: number, n: number): string {
  return `${arm}: BCa available ${nAvail}/${n}`;
}

export function s9PairedSvg(p: S9PairInput): string {
  const f = frame(2, 2);
  const parts = open(f.width, f.height);
  parts.push(
    ...titleBlock(
      'P6-4-F: paired BCa availability change, S9-A vs S9-B',
      [
        'S9-A：multiStart=1；S9-B：multiStart=3。两组有效初值与 bounds 相同，仅 multiStart 不同。',
        `同数据配对：both ${p.both}；仅 A 可用 ${p.aOnly}；仅 B 可用 ${p.bOnly}；两者皆不可用 ${p.neither}。`,
      ],
      f.left,
    ),
  );
  parts.push(
    ...legend(
      [
        { label: 'BCa available', color: '#2ca02c' },
        { label: 'BCa rejected', color: '#d62728' },
      ],
      92,
    ),
  );
  parts.push(...yAxis(p.n, [0, Math.round(p.n / 2), p.n], f, 'trials (n)'));
  const avail = [p.nAvailableA, p.nAvailableB];
  const rej = [p.n - p.nAvailableA, p.n - p.nAvailableB];
  const cats = ['S9-A', 'S9-B'];
  const plotW = f.width - f.left - f.right;
  const groupW = plotW / 2;
  const barW = Math.min(90, (groupW - 40) / 2);
  cats.forEach((cat, ci) => {
    const gx = f.left + ci * groupW + groupW / 2;
    const cxA = gx - barW / 2 - 3;
    const cxB = gx + barW / 2 + 3;
    const base = yScale(0, p.n, f);
    const yA = yScale(avail[ci], p.n, f);
    const yR = yScale(rej[ci], p.n, f);
    parts.push(
      `<rect x="${cxA - barW / 2}" y="${yA}" width="${barW}" height="${base - yA}" fill="#2ca02c" opacity="0.9"><title>${esc(
        s9PairTitle(cat as 'S9-A' | 'S9-B', avail[ci], p.n),
      )}</title></rect>`,
      `<rect x="${cxB - barW / 2}" y="${yR}" width="${barW}" height="${base - yR}" fill="#d62728" opacity="0.9"><title>${esc(
        `${cat}: BCa rejected ${rej[ci]}/${p.n}`,
      )}</title></rect>`,
      `<text x="${cxA}" y="${yA - 6}" text-anchor="middle" font-size="11" ${TITLE_FONT} fill="#111827">${avail[ci]}</text>`,
      `<text x="${cxB}" y="${yR - 6}" text-anchor="middle" font-size="11" ${TITLE_FONT} fill="#111827">${rej[ci]}</text>`,
      `<text x="${gx}" y="${f.height - f.bottom + 20}" text-anchor="middle" font-size="13" ${TITLE_FONT} fill="#111827">${cat}</text>`,
      `<text x="${gx}" y="${f.height - f.bottom + 38}" text-anchor="middle" font-size="10" ${TITLE_FONT} fill="#374151">availability ${fixed(
        ci === 0 ? p.availabilityA : p.availabilityB,
      )}</text>`,
    );
  });
  const yDisc = yScale(p.n * 0.92, p.n, f);
  parts.push(
    `<text x="${f.left + 8}" y="${yDisc}" font-size="11" ${CJK_FONT} fill="#111827">净变化 A−B：${p.aOnly - p.bOnly} 个 trial（配对差 ${fixed(
      p.diff,
    )}，95% CI [${fixed(p.diffCi[0])}, ${fixed(p.diffCi[1])}]，McNemar 精确 p=${fixed(p.exactP, 4)}）</text>`,
    `<text x="${f.left}" y="${f.height - 12}" font-size="10" ${CJK_FONT} fill="#6b7280">可用性翻转不代表优化器更优；41 次翻转已逐位复现（见 S9B_attribution.json）。</text>`,
    '</svg>',
  );
  return parts.join('\n');
}

/** Figure 3: S8 Jackknife LOO failures by sampling time. */
export interface S8TimePoint {
  t: number;
  attempts: number;
  failures: number;
  q: number;
}

export function s8JackknifeTimeSvg(times: readonly S8TimePoint[]): string {
  const maxF = Math.max(...times.map((x) => x.failures), 1);
  const yMax = Math.ceil(maxF / 100) * 100;
  const ticks: number[] = [];
  for (let i = 0; i <= 5; i++) ticks.push(Math.round((yMax * i) / 5));
  return groupedBars({
    title: 'P6-4-F: S8 Jackknife LOO failures over sampling time',
    subtitle: [
      'S8：CFO 生成、仅观测 A/B、FO 拟合（模型错设）。柱高为逐删除点失败次数，注释为该时间点的失败率 q。',
      '每个时间点有 1,990 次 LOO 尝试（995 trial × 2 物种）；D8 要求零失败，故任一失败即拒绝 BCa。',
    ],
    categories: times.map((x) => `t=${x.t}`),
    series: [{ label: 'LOO failures', color: '#d62728', values: times.map((x) => x.failures) }],
    yMax,
    yTicks: ticks,
    yLabel: 'LOO refit failures',
    notes: times.map((x) => `q=${x.q.toFixed(2)}`),
    footer: '失败原因：invalid-quality 6,347 与 not-converged 634（独立重放，S8_jackknife_diag.json）。',
  });
}

/** Figure 4: S5 Profile interval status by parameter. */
export interface S5ProfileStatusInput {
  r: number;
  parameters: Record<string, Record<string, number>>;
}

export function s5ProfileStatusSvg(input: S5ProfileStatusInput): string {
  const params = Object.keys(input.parameters);
  const statuses = ['closed', 'unbracketed', 'error'] as const;
  const colors: Record<string, string> = {
    closed: '#9467bd',
    unbracketed: '#f59e0b',
    error: '#6b7280',
  };
  return groupedBars({
    title: 'P6-4-F: S5 Profile interval status distribution by parameter',
    subtitle: [
      `S5 弱可辨识（RFO，WLS，R=${input.r}）。closed（双侧）才进入主覆盖分母；unbracketed / error 均计为不可用。`,
      'bound-limited / disconnected / unavailable / incomplete 在本场景均为 0，未从图中省略（见 S5_S8_deep.json）。',
    ],
    categories: params,
    series: statuses.map((s) => ({
      label: s,
      color: colors[s],
      values: params.map((p) => input.parameters[p][s] ?? 0),
    })),
    yMax: input.r,
    yTicks: [0, Math.round(input.r / 2), input.r],
    yLabel: 'trials',
    notes: params.map((p) => {
      const c = input.parameters[p];
      return `closed ${c.closed ?? 0} / unbracketed ${c.unbracketed ?? 0}`;
    }),
    footer: 'Profile 在弱可辨识下大量无法括根；网格 31/81/201 配对显示这不是网格假象（见 profile_grid_sensitivity.json）。',
  });
}

/** Figure 5: S5 Wald interval width distribution (including tail / null endpoints). */
export interface S5WaldParam {
  nTrials: number;
  available: number;
  bins: { lt1e2: number; mid: number; large: number; veryLarge: number; extreme: number };
  nullEndpointTrials: number;
  unavailableOther: number;
  exitsBounds: number;
  medianWidthAvailable: number;
  maxFiniteWidth: number | null;
}

export interface S5WaldWidthsInput {
  parameters: Record<string, S5WaldParam>;
}

export function s5WaldWidthsSvg(input: S5WaldWidthsInput): string {
  const params = Object.keys(input.parameters);
  const cats = ['<1e-2', '1e-2..1', '1..1e3', '1e3..1e6', '>1e6', 'null/unavail'];
  const pick = (p: S5WaldParam): number[] => [
    p.bins.lt1e2,
    p.bins.mid,
    p.bins.large,
    p.bins.veryLarge,
    p.bins.extreme,
    p.nullEndpointTrials + p.unavailableOther,
  ];
  const maxV = Math.max(...params.flatMap((p) => pick(input.parameters[p])), 1);
  const yMax = Math.ceil(maxV / 500) * 500;
  const ticks: number[] = [];
  for (let i = 0; i <= 4; i++) ticks.push(Math.round((yMax * i) / 4));
  return groupedBars({
    title: 'P6-4-F: S5 Wald interval width distribution (extreme tails shown)',
    subtitle: [
      'S5 弱可辨识：Wald 可用率高，但少数区间极宽或端点不可表示；按宽度分箱计数（可用且有限宽度）。',
      'null/unavail：端点不可表示或拟合失败的 trial（不计入中位宽度）；极端尾被单独展示，不用均值掩盖。',
    ],
    categories: cats,
    series: params.map((p, i) => ({
      label: p,
      color: i === 0 ? '#1f77b4' : '#ff7f0e',
      values: pick(input.parameters[p]),
    })),
    yMax,
    yTicks: ticks,
    yLabel: 'trials',
    notes: params.map((p) => {
      const v = input.parameters[p];
      return `中位 ${fixed(v.medianWidthAvailable, 3)} / 最大 ${v.maxFiniteWidth === null ? 'n/a' : v.maxFiniteWidth.toExponential(2)}`;
    }),
    footer: 'kr 的 38 个 null 端点全部落在 40 个不可用 trial 内；10 个可用区间宽 >1e6（最大 2.8e303）。来源：S5_wald_widths.json。',
  });
}

/** Figure 6: Profile grid-density sensitivity (31/81/201 points). */
export interface GridCell {
  available: number;
  coverageConditional: number | null;
  medianWidth: number | null;
}

export interface ProfileGridInput {
  scenarios: Record<string, { params: Record<string, { grids: Record<string, GridCell> }> }>;
}

export function profileGridSvg(input: ProfileGridInput): string {
  const grids = ['31', '81', '201'];
  const cats: string[] = [];
  const cells: Record<string, GridCell> = {};
  for (const [scenario, s] of Object.entries(input.scenarios)) {
    for (const [param, p] of Object.entries(s.params)) {
      const key = `${scenario} ${param}`;
      cats.push(key);
      cells[key] = p.grids['81'];
    }
  }
  const values = grids.map((g) => ({
    label: `${g} points`,
    color: g === '81' ? '#9467bd' : g === '31' ? '#c4b5fd' : '#6d28d9',
    values: cats.map((c) => {
      const [scenario, param] = c.split(' ');
      return input.scenarios[scenario].params[param].grids[g].coverageConditional ?? 0;
    }),
  }));
  return groupedBars({
    title: 'P6-4-F: Profile grid-density sensitivity (31 / 81 / 201 points)',
    subtitle: [
      '同一数据集、同一引用拟合、同一 [lo,hi] 端点，仅改变几何网格点数；Profile 算法、χ² 截断与容差不变。',
      '纵轴为 closed 条件覆盖；81 点与冻结场景网格逐点一致。状态与宽度逐 trial 完全一致（见 profile_grid_sensitivity.json）。',
    ],
    categories: cats,
    series: values,
    yMax: 1,
    yTicks: [0, 0.25, 0.5, 0.75, 1],
    yLabel: 'conditional coverage (closed)',
    notes: cats.map((c) => `avail ${cells[c].available}`),
    footer: 'S5 的 unbracketed 在三种密度下数量相同：括根失败是似然面本征，不是网格假象。',
  });
}
