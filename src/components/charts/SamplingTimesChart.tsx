import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import { samplingTimesChartOption, type SamplingTimesChartInput } from './samplingChartOptions';

interface Props {
  input: SamplingTimesChartInput;
  height?: number;
}

export default function SamplingTimesChart({ input, height = 380 }: Props) {
  const option = useMemo<EChartsOption>(() => samplingTimesChartOption(input), [input]);
  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}