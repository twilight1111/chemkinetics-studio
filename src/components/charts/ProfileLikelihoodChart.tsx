import { useMemo } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import type { ProfileLikelihoodResult } from '@/engine';
import { useECharts } from '@/hooks/useECharts';

interface Props {
  result: ProfileLikelihoodResult;
  height?: number;
}

export default function ProfileLikelihoodChart({ result, height = 320 }: Props) {
  const option = useMemo<EChartsOption>(() => {
    const values = result.grid;
    const xMin = values.length ? Math.min(...values) : result.estimate;
    const xMax = values.length ? Math.max(...values) : result.estimate + 1;
    const profile: SeriesOption = {
      name: 'Profile likelihood ratio',
      type: 'line',
      data: result.points.map((point) => [point.value, point.likelihoodRatio]),
      showSymbol: true,
      symbolSize: 5,
      connectNulls: false,
      lineStyle: { width: 2 },
    };
    const threshold: SeriesOption = {
      name: `${(result.confidence * 100).toFixed(0)}% threshold`,
      type: 'line',
      data: [
        [xMin, result.likelihoodRatioCutoff],
        [xMax, result.likelihoodRatioCutoff],
      ],
      showSymbol: false,
      silent: true,
      lineStyle: { type: 'dashed', width: 1.5, color: '#d97706' },
    };
    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0 },
      grid: { left: 18, right: 24, top: 38, bottom: 44, containLabel: true },
      xAxis: {
        type: 'value',
        name: `${result.parameter} (${result.unit})`,
        nameLocation: 'middle',
        nameGap: 28,
      },
      yAxis: { type: 'value', name: 'Likelihood-ratio statistic' },
      series: [profile, threshold],
    };
  }, [result]);

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}
