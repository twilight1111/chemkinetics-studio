import { useMemo } from 'react';
import type { EChartsOption, SeriesOption } from 'echarts';
import { useECharts } from '@/hooks/useECharts';
import type { ExperimentDataset, SpeciesId } from '@/engine';

export interface CurveOverlay {
  t: number[];
  /** y[timeIndex][speciesIndex], species order given below */
  y: number[][];
  species: SpeciesId[];
  label: string;
}

interface Props {
  dataset: ExperimentDataset;
  overlay?: CurveOverlay | null;
  height?: number;
}

const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666', '#73c0de', '#3ba272'];

export default function ConcentrationChart({ dataset, overlay, height = 380 }: Props) {
  const option = useMemo<EChartsOption>(() => {
    const speciesOrder = [...dataset.species];
    if (overlay) {
      for (const sp of overlay.species) {
        if (!speciesOrder.includes(sp)) speciesOrder.push(sp);
      }
    }
    const colorOf = (sp: string) => PALETTE[speciesOrder.indexOf(sp) % PALETTE.length];

    const series: SeriesOption[] = [];
    for (const sp of dataset.species) {
      const data = dataset.points
        .filter((p) => p.concentrations[sp] !== undefined)
        .map((p) => [p.t, p.concentrations[sp] as number]);
      series.push({
        name: `${sp} 观测`,
        type: 'scatter',
        data,
        symbolSize: 7,
        itemStyle: { color: colorOf(sp) },
      });
    }
    if (overlay) {
      overlay.species.forEach((sp, j) => {
        series.push({
          name: `${sp} ${overlay.label}`,
          type: 'line',
          data: overlay.t.map((t, i) => [t, overlay.y[i][j]]),
          showSymbol: false,
          lineStyle: { width: 2, color: colorOf(sp) },
          itemStyle: { color: colorOf(sp) },
        });
      });
    }

    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0 },
      grid: { left: 16, right: 24, top: 40, bottom: 64, containLabel: true },
      xAxis: { type: 'value', name: '时间 t (s)', nameLocation: 'middle', nameGap: 28 },
      yAxis: { type: 'value', name: '浓度 (mol/L)' },
      dataZoom: [
        { type: 'inside', xAxisIndex: 0 },
        { type: 'slider', xAxisIndex: 0, bottom: 8 },
      ],
      series,
    };
  }, [dataset, overlay]);

  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height }} />;
}