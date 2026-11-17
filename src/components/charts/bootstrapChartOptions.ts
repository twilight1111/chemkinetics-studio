/**
 * Pure ECharts option builders for bootstrap distributions. Kept free of React
 * so the precision/edge-case behavior is unit-testable in node. Histograms use
 * a category axis (bin labels) which cannot hit the interval-scale precision
 * collapse; the joint scatter uses explicit paddedAxis bounds. Unreliable CIs
 * are drawn in warning colors with explicit labels, never as normal intervals;
 * suppressed (null) CIs are not drawn at all.
 */
import type { EChartsOption } from 'echarts';
import type { BarSeriesOption } from 'echarts/charts';
import type {
  BootstrapParameterStats,
  BootstrapReliabilityStatus,
  BootstrapResult,
} from '@/engine';
import { paddedAxis } from './bootstrapAxis';

const CI_COLOR: Record<BootstrapReliabilityStatus, string> = {
  reliable: '#5470c6',
  caution: '#fa8c16',
  unreliable: '#ee6666',
  'not-executed': '#999',
};

function emptyOption(text: string): EChartsOption {
  return {
    graphic: {
      type: 'text',
      left: 'center',
      top: 'middle',
      style: { text, fill: '#999', fontSize: 14 },
    },
  };
}

/** Finite estimates of one parameter from SUCCESSFUL replicates only. */
export function successfulValues(result: BootstrapResult, paramId: string): number[] {
  const out: number[] = [];
  for (const r of result.replicates) {
    if (r.status !== 'success' || r.params === null) continue;
    const v = r.params[paramId];
    if (v !== undefined && Number.isFinite(v)) out.push(v);
  }
  return out;
}

/** Finite (x, y) pairs from replicates successful in BOTH parameters. */
export function successfulPairs(
  result: BootstrapResult,
  xId: string,
  yId: string,
): [number, number][] {
  const out: [number, number][] = [];
  for (const r of result.replicates) {
    if (r.status !== 'success' || r.params === null) continue;
    const x = r.params[xId];
    const y = r.params[yId];
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
      out.push([x, y]);
    }
  }
  return out;
}

export function bootstrapHistogramOption(
  stats: BootstrapParameterStats,
  values: number[],
  reliability: BootstrapReliabilityStatus,
): EChartsOption {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return emptyOption('无成功抽样，无法绘制分布');

  const refs = [stats.estimate, ...(stats.ci ?? [])].filter((v) => Number.isFinite(v));
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of [...finite, ...refs]) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) {
    // Zero-variance / boundary pile-up: give the single point a visible slot.
    const pad = Math.max(Math.abs(lo), 1) * 1e-9;
    lo -= pad;
    hi += pad;
  }
  const binCount = Math.min(40, Math.max(1, Math.ceil(Math.sqrt(finite.length))));
  const width = (hi - lo) / binCount;
  const counts = new Array<number>(binCount).fill(0);
  for (const v of finite) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((v - lo) / width)));
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  const labels = counts.map((_, i) => (lo + (i + 0.5) * width).toPrecision(3));
  const binIndexOf = (v: number) =>
    Math.min(binCount - 1, Math.max(0, Math.floor((v - lo) / width)));

  const ciColor = CI_COLOR[reliability];
  const ciSuffix =
    reliability === 'unreliable' ? '（不可靠）' : reliability === 'caution' ? '（存疑）' : '';
  type MarkLineData = NonNullable<NonNullable<BarSeriesOption['markLine']>['data']>;
  const markLineData: MarkLineData = [
    {
      xAxis: binIndexOf(stats.estimate),
      name: '原始估计',
      lineStyle: { color: '#333', type: 'solid', width: 1.5 },
      label: { formatter: '原始估计', position: 'insideEndTop' },
    },
  ];
  if (stats.ci) {
    markLineData.push(
      {
        xAxis: binIndexOf(stats.ci[0]),
        name: 'CI 下限',
        lineStyle: { color: ciColor, type: 'dashed', width: 1.5 },
        label: { formatter: `CI 下限${ciSuffix}`, position: 'insideEndTop' },
      },
      {
        xAxis: binIndexOf(stats.ci[1]),
        name: 'CI 上限',
        lineStyle: { color: ciColor, type: 'dashed', width: 1.5 },
        label: { formatter: `CI 上限${ciSuffix}`, position: 'insideEndTop' },
      },
    );
  }

  return {
    tooltip: { trigger: 'axis' },
    grid: { left: 16, right: 24, top: 36, bottom: 40, containLabel: true },
    xAxis: {
      type: 'category',
      data: labels,
      name: `${stats.id} (${stats.unit})`,
      nameLocation: 'middle',
      nameGap: 30,
      axisLabel: { rotate: binCount > 12 ? 45 : 0 },
    },
    yAxis: { type: 'value', name: '频数', minInterval: 1 },
    series: [
      {
        name: '成功抽样分布',
        type: 'bar',
        data: counts,
        itemStyle: { color: '#5470c6' },
        markLine: {
          symbol: 'none',
          silent: true,
          data: markLineData,
        },
      },
    ],
  };
}

export function bootstrapScatterOption(
  x: BootstrapParameterStats,
  y: BootstrapParameterStats,
  pairs: [number, number][],
): EChartsOption {
  const finite = pairs.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (finite.length === 0) return emptyOption('成功抽样不足，无法绘制联合散点图');
  const xAxis = paddedAxis(
    finite.map(([a]) => a),
    [x.estimate],
  );
  const yAxis = paddedAxis(
    finite.map(([, b]) => b),
    [y.estimate],
  );
  return {
    tooltip: { trigger: 'item' },
    grid: { left: 16, right: 24, top: 36, bottom: 40, containLabel: true },
    xAxis: {
      type: 'value',
      name: `${x.id} (${x.unit})`,
      nameLocation: 'middle',
      nameGap: 28,
      ...xAxis,
    },
    yAxis: {
      type: 'value',
      name: `${y.id} (${y.unit})`,
      nameLocation: 'middle',
      nameGap: 48,
      ...yAxis,
    },
    series: [
      {
        name: '成功抽样',
        type: 'scatter',
        data: finite,
        symbolSize: 5,
        itemStyle: { color: '#5470c6', opacity: 0.7 },
        markPoint: {
          silent: true,
          data: [
            {
              name: '原始估计',
              coord: [x.estimate, y.estimate],
              symbol: 'circle',
              symbolSize: 10,
              itemStyle: { color: '#333' },
              label: { show: true, formatter: '原始估计', position: 'top' },
            },
          ],
        },
      },
    ],
  };
}