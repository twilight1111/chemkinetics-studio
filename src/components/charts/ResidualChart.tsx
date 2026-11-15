import { useMemo } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import type { ResidualPoint } from '@/engine';
import { residualAxisBound } from './residualAxis';

interface Props {
  residuals: ResidualPoint[];
  height?: number;
}

const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666'];

export default function ResidualChart({ residuals, height = 280 }: Props) {
  const option = useMemo<EChartsOption>(() => {
    const speciesList = [...new Set(residuals.map((r) => r.species))];
    const series: SeriesOption[] = speciesList.map((sp, j) => ({
      name: `${sp} 残差`,
      type: 'scatter',
      data: residuals.filter((r) => r.species === sp).map((r) => [r.t, r.residual]),
      symbolSize: 6,
      itemStyle: { color: PALETTE[j % PALETTE.length] },
    }));
    const tMin = residuals.length ? Math.min(...residuals.map((r) => r.t)) : 0;
    const tMax = residuals.length ? Math.max(...residuals.map((r) => r.t)) : 1;
    const axisBound = residualAxisBound(residuals.map((r) => r.residual));
    series.push({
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
      legend: { top: 0 },
      grid: { left: 16, right: 24, top: 36, bottom: 32, containLabel: true },
      xAxis: { type: 'value', name: '时间 t (s)', nameLocation: 'middle', nameGap: 26 },
      yAxis: { type: 'value', name: '残差 (mol/L)', ...(axisBound ?? {}) },
      series,
    };
  }, [residuals]);

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}