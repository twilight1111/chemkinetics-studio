import { useMemo } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import type { ResidualPoint } from '@/engine';

interface Props {
  residuals: ResidualPoint[];
  height?: number;
}

const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666'];

export default function ResidualVsPredictedChart({ residuals, height = 280 }: Props) {
  const option = useMemo<EChartsOption>(() => {
    const speciesList = [...new Set(residuals.map((r) => r.species))];
    const series: SeriesOption[] = speciesList.map((sp, j) => ({
      name: `${sp} 残差`,
      type: 'scatter',
      data: residuals.filter((r) => r.species === sp).map((r) => [r.predicted, r.residual]),
      symbolSize: 6,
      itemStyle: { color: PALETTE[j % PALETTE.length] },
    }));
    const pMin = residuals.length ? Math.min(...residuals.map((r) => r.predicted)) : 0;
    const pMax = residuals.length ? Math.max(...residuals.map((r) => r.predicted)) : 1;
    series.push({
      name: '零线',
      type: 'line',
      data: [
        [pMin, 0],
        [pMax, 0],
      ],
      showSymbol: false,
      lineStyle: { type: 'dashed', color: '#999', width: 1 },
      silent: true,
    });
    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0 },
      grid: { left: 16, right: 24, top: 36, bottom: 32, containLabel: true },
      xAxis: {
        type: 'value',
        name: '预测浓度 (mol/L)',
        nameLocation: 'middle',
        nameGap: 26,
      },
      yAxis: { type: 'value', name: '残差 (mol/L)' },
      series,
    };
  }, [residuals]);

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}