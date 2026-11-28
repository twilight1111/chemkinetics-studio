import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import type { ExperimentDataset } from '@/engine';
import {
  buildConcentrationChartOption,
  type CurveOverlay,
} from './concentrationChartOptions';

export type { CurveOverlay };

interface Props {
  dataset: ExperimentDataset;
  /** Single overlay (legacy P5-2 behavior: line color follows the species). */
  overlay?: CurveOverlay | null;
  /**
   * Multiple overlays (P6-1 multi-model comparison). Takes precedence over
   * `overlay`; each model gets its own color / line style.
   */
  overlays?: CurveOverlay[] | null;
  height?: number;
}

export default function ConcentrationChart({ dataset, overlay, overlays, height = 380 }: Props) {
  const option = useMemo<EChartsOption>(
    () => buildConcentrationChartOption(dataset, { overlay, overlays }),
    [dataset, overlay, overlays],
  );

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}
