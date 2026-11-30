import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import {
  buildPredictionBandChartOption,
  type PredictionBandChartInput,
} from './predictionBandChartOptions';

interface Props {
  input: PredictionBandChartInput;
  height?: number;
}

export default function PredictionBandChart({ input, height = 380 }: Props) {
  const option = useMemo<EChartsOption>(
    () => buildPredictionBandChartOption(input),
    [input],
  );
  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}
