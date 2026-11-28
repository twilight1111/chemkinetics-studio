import { useMemo } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import type { ResidualPoint } from '@/engine';
import { residualAxisBound } from './residualAxis';

export interface ResidualSeries {
  label: string;
  residuals: ResidualPoint[];
}

interface Props {
  series: ResidualSeries[];
  height?: number;
}

const PALETTE = ['#5470c6', '#ee6666', '#3ba272', '#fc8452', '#9a60b4', '#73c0de', '#fac858'];
const SYMBOLS = ['circle', 'triangle', 'rect', 'diamond', 'pin', 'arrow', 'roundRect'] as const;

/**
 * Multi-model residual comparison. One scatter series per model (color + marker
 * shape encode the model), with a shared zero line. This deliberately does NOT
 * reuse the single-model ResidualChart, whose species-colored series would make
 * different models indistinguishable.
 */
export default function ComparisonResidualChart({ series, height = 300 }: Props) {
  const option = useMemo<EChartsOption>(() => {
    const all = series.flatMap((s) => s.residuals);
    const tMin = all.length ? Math.min(...all.map((r) => r.t)) : 0;
    const tMax = all.length ? Math.max(...all.map((r) => r.t)) : 1;
    const axisBound = residualAxisBound(all.map((r) => r.residual));

    const chartSeries: SeriesOption[] = series.map((s, i) => ({
      name: `${s.label} 残差`,
      type: 'scatter',
      data: s.residuals.map((r) => [r.t, r.residual]),
      symbol: SYMBOLS[i % SYMBOLS.length],
      symbolSize: 7,
      itemStyle: { color: PALETTE[i % PALETTE.length] },
    }));
    chartSeries.push({
      name: '零线',
      type: 'line',
      data: [
        [tMin, 0],
        [tMax, 0],
      ],
      showSymbol: false,
      lineStyle: { type: 'dashed', color: '#999', width: 1 },
      silent: true,
    });

    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, type: 'scroll' },
      grid: { left: 16, right: 24, top: 36, bottom: 32, containLabel: true },
      xAxis: { type: 'value', name: '时间 t (s)', nameLocation: 'middle', nameGap: 26 },
      yAxis: { type: 'value', name: '残差 (mol/L)', ...(axisBound ?? {}) },
      series: chartSeries,
    };
  }, [series]);

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}
