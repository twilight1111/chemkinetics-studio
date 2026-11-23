/**
 * P4-3 Stage C (plan §6.3, D13): pure ECharts option builders for the sampling
 * design chart, free of React so the scientific display rules are node-testable.
 * Rules: all times are converted from canonical seconds to the display unit;
 * the prediction curve is NEVER extrapolated — points outside the data domain
 * are dropped and no new points are synthesized; the time axis covers the
 * union of curve points, both designs' sampling times and the domain endpoints;
 * optimized and baseline times are both marked, and out-of-domain sampling
 * times carry an explicit warning mark. Inputs are never mutated.
 */
import type { EChartsOption, SeriesOption } from 'echarts';
import type { LineSeriesOption } from 'echarts/charts';
import { secondsToTime, type TimeUnit } from '@/engine';
import { paddedAxis } from './bootstrapAxis';

export interface SamplingCurveOverlay {
  /** Canonical seconds. */
  t: number[];
  /** y[timeIndex][speciesIndex], species order given below (mol/L). */
  y: number[][];
  species: string[];
  label: string;
}

export interface SamplingTimesChartInput {
  /** Canonical seconds. */
  optimizedTimes: number[];
  baselineTimes: number[];
  /** Observed data domain in canonical seconds; null = no domain to compare. */
  dataDomain: [number, number] | null;
  curve?: SamplingCurveOverlay | null;
  timeUnit: TimeUnit;
}

type MarkLineData = NonNullable<NonNullable<LineSeriesOption['markLine']>['data']>;

const OPTIMIZED_COLOR = '#3ba272';
const BASELINE_COLOR = '#999';
const OUT_OF_DOMAIN_COLOR = '#fa8c16';
const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666', '#73c0de', '#3ba272'];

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

function outOfDomain(t: number, domain: [number, number] | null): boolean {
  return domain !== null && (t < domain[0] || t > domain[1]);
}

/**
 * Drops curve points outside the data domain (and non-finite rows). Never
 * extends the curve: the output time set is a subset of the input time set.
 */
export function clampCurveToDomain(
  curve: SamplingCurveOverlay,
  domain: [number, number] | null,
): SamplingCurveOverlay {
  if (domain === null) return curve;
  const t: number[] = [];
  const y: number[][] = [];
  for (let i = 0; i < curve.t.length; i++) {
    const ti = curve.t[i];
    const row = curve.y[i];
    if (ti === undefined || row === undefined) continue;
    if (!Number.isFinite(ti) || ti < domain[0] || ti > domain[1]) continue;
    t.push(ti);
    y.push(row);
  }
  return { ...curve, t, y };
}

/** markLine entries for both designs; out-of-domain times get a warning mark. */
export function samplingMarkLines(input: SamplingTimesChartInput): MarkLineData {
  const entries: MarkLineData = [];
  const push = (t: number, kind: 'optimized' | 'baseline') => {
    if (!Number.isFinite(t)) return;
    const x = secondsToTime(t, input.timeUnit);
    const out = outOfDomain(t, input.dataDomain);
    const name = `${kind === 'optimized' ? '优化' : '基准'} t=${x.toPrecision(6)}${out ? '（超域）' : ''}`;
    entries.push({
      xAxis: x,
      name,
      lineStyle: out
        ? { color: OUT_OF_DOMAIN_COLOR, type: 'dotted', width: 2 }
        : kind === 'optimized'
          ? { color: OPTIMIZED_COLOR, type: 'solid', width: 2 }
          : { color: BASELINE_COLOR, type: 'dashed', width: 1.5 },
      label: { formatter: name, position: 'insideEndTop' },
    });
  };
  for (const t of input.optimizedTimes) push(t, 'optimized');
  for (const t of input.baselineTimes) push(t, 'baseline');
  return entries;
}

export function samplingTimesChartOption(input: SamplingTimesChartInput): EChartsOption {
  const { timeUnit } = input;
  const curve = input.curve ? clampCurveToDomain(input.curve, input.dataDomain) : null;
  const markData = samplingMarkLines(input);
  const hasCurve = curve !== null && curve.t.length > 0;
  if (markData.length === 0 && !hasCurve) {
    return emptyOption('无采样时间与预测曲线可展示');
  }

  const series: SeriesOption[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  if (curve) {
    curve.species.forEach((sp, j) => {
      const data: [number, number][] = [];
      for (let i = 0; i < curve.t.length; i++) {
        const ti = curve.t[i];
        const v = curve.y[i]?.[j];
        if (ti === undefined || v === undefined || !Number.isFinite(v)) continue;
        const x = secondsToTime(ti, timeUnit);
        data.push([x, v]);
        xs.push(x);
        ys.push(v);
      }
      series.push({
        name: `${sp} ${curve.label}`,
        type: 'line',
        data,
        showSymbol: false,
        lineStyle: { width: 2, color: PALETTE[j % PALETTE.length] },
        itemStyle: { color: PALETTE[j % PALETTE.length] },
      });
    });
  }
  for (const t of [...input.optimizedTimes, ...input.baselineTimes]) {
    if (Number.isFinite(t)) xs.push(secondsToTime(t, timeUnit));
  }
  if (input.dataDomain) {
    xs.push(secondsToTime(input.dataDomain[0], timeUnit));
    xs.push(secondsToTime(input.dataDomain[1], timeUnit));
  }

  // markLine needs a host series; without a curve, an empty line series hosts it.
  if (series.length === 0) {
    series.push({ name: '采样时刻', type: 'line', data: [] });
  }
  const host = series[0] as LineSeriesOption;
  host.markLine = { symbol: 'none', silent: true, data: markData };

  const xAxisBounds = paddedAxis(xs);
  const yAxisBounds = ys.length > 0 ? paddedAxis(ys) : {};

  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
    legend: { top: 0 },
    grid: { left: 16, right: 24, top: 40, bottom: 64, containLabel: true },
    xAxis: {
      type: 'value',
      name: `时间 t (${timeUnit})`,
      nameLocation: 'middle',
      nameGap: 28,
      ...xAxisBounds,
    },
    yAxis: { type: 'value', name: '浓度 (mol/L)', ...yAxisBounds },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0 },
      { type: 'slider', xAxisIndex: 0, bottom: 8 },
    ],
    series,
  };
}