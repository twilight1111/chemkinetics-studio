import type { EChartsOption, SeriesOption } from 'echarts';
import type { SpeciesId } from '@/engine';
import type { PredictionBandPoint } from '@/lib/predictionBand';

export interface PredictionBandObservation {
  t: number;
  value: number;
}

export interface PredictionBandChartInput {
  species: SpeciesId;
  /** Observed points of this species (already filtered to non-missing values). */
  observations: PredictionBandObservation[];
  /** Pointwise 95% band, restricted by the caller to the observed time range. */
  band: PredictionBandPoint[];
}

const SERIES_COLOR = '#5470c6';
const BAND_FILL = 'rgba(84,112,198,0.18)';

interface TooltipItem {
  seriesName?: string;
  value?: unknown;
}

function yOf(value: unknown): number | null {
  if (Array.isArray(value)) {
    const y = value[1];
    return typeof y === 'number' && Number.isFinite(y) ? y : null;
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function xOf(value: unknown): number | null {
  if (Array.isArray(value)) {
    const x = value[0];
    return typeof x === 'number' && Number.isFinite(x) ? x : null;
  }
  return null;
}

function fmt(v: number): string {
  return v.toPrecision(4);
}

/**
 * Pointwise 95% prediction band chart: observed scatter, fitted mean curve and
 * a semi-transparent band between the lower/upper bounds. The band is filled by
 * stacking an invisible lower baseline with the (upper−lower) width; no
 * extrapolation is drawn because the caller restricts `band` to observed times.
 */
export function buildPredictionBandChartOption(input: PredictionBandChartInput): EChartsOption {
  const { species, observations, band } = input;
  const obsName = `${species} 观测`;
  const meanName = `${species} 拟合均值`;
  const lowerName = `${species} 预测下限（填充基线）`;
  const bandName = '95% 逐点预测区间（Pointwise Prediction Interval）';

  const series: SeriesOption[] = [
    {
      name: obsName,
      type: 'scatter',
      data: observations.map((o) => [o.t, o.value]),
      symbolSize: 7,
      itemStyle: { color: SERIES_COLOR },
    },
    {
      name: meanName,
      type: 'line',
      data: band.map((p) => [p.t, p.mean]),
      showSymbol: false,
      lineStyle: { width: 2, color: SERIES_COLOR },
      itemStyle: { color: SERIES_COLOR },
    },
    {
      name: lowerName,
      type: 'line',
      stack: 'prediction-band',
      data: band.map((p) => [p.t, p.lower]),
      showSymbol: false,
      symbol: 'none',
      lineStyle: { opacity: 0 },
      areaStyle: { opacity: 0 },
      silent: true,
    },
    {
      name: bandName,
      type: 'line',
      stack: 'prediction-band',
      data: band.map((p) => [p.t, Math.max(0, p.upper - p.lower)]),
      showSymbol: false,
      symbol: 'none',
      lineStyle: { opacity: 0 },
      areaStyle: { color: BAND_FILL },
      silent: true,
    },
  ];

  const tooltip = (raw: unknown): string => {
    const items = Array.isArray(raw) ? (raw as TooltipItem[]) : [];
    const find = (name: string) => items.find((i) => i.seriesName === name);
    const t = items.length > 0 ? xOf(items[0].value) : null;
    const rows: string[] = [];
    if (t !== null) rows.push(`t = ${fmt(t)} s`);
    const obs = find(obsName);
    const obsY = obs ? yOf(obs.value) : null;
    if (obsY !== null) rows.push(`观测：${fmt(obsY)} mol/L`);
    const meanY = yOf(find(meanName)?.value);
    if (meanY !== null) rows.push(`拟合均值：${fmt(meanY)} mol/L`);
    const lowerY = yOf(find(lowerName)?.value);
    const widthY = yOf(find(bandName)?.value);
    if (lowerY !== null && widthY !== null) {
      rows.push(`95% 预测区间：[${fmt(lowerY)}, ${fmt(lowerY + widthY)}] mol/L`);
    }
    return rows.join('<br/>');
  };

  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' }, formatter: tooltip },
    legend: { top: 0, type: 'scroll', data: [obsName, meanName, bandName] },
    grid: { left: 16, right: 24, top: 40, bottom: 64, containLabel: true },
    xAxis: { type: 'value', name: '时间 t (s)', nameLocation: 'middle', nameGap: 28 },
    yAxis: { type: 'value', name: '浓度 (mol/L)' },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0 },
      { type: 'slider', xAxisIndex: 0, bottom: 8 },
    ],
    series,
  };
}
