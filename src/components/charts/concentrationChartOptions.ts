import type { EChartsOption, SeriesOption } from 'echarts';
import type { ExperimentDataset, SpeciesId } from '@/engine';

export interface CurveOverlay {
  t: number[];
  /** y[timeIndex][speciesIndex], species order given below */
  y: number[][];
  species: SpeciesId[];
  label: string;
}

/** Species palette (observations + legacy single-overlay lines). */
const PALETTE = ['#5470c6', '#91cc75', '#fac858', '#ee6666', '#73c0de', '#3ba272'];
/** Per-model palette / dash pattern for multi-overlay comparison. */
const MODEL_PALETTE = ['#5470c6', '#ee6666', '#3ba272', '#fc8452', '#9a60b4', '#73c0de', '#fac858'];
type LineType = 'solid' | 'dashed' | 'dotted' | number[];
const MODEL_LINE_TYPES: LineType[] = ['solid', 'dashed', 'dotted', [8, 4, 2, 4], [12, 4], [2, 3]];

/**
 * Builds the concentration chart option. Two rendering modes are kept
 * intentionally distinct:
 *  - single `overlay` (legacy P5-2): line color follows the SPECIES, identical
 *    to the original component;
 *  - multiple `overlays` (P6-1): color + dash pattern encode the MODEL so the
 *    multi-model comparison curves are distinguishable, with the species named
 *    in each legend entry. Providing `overlays` takes precedence over `overlay`.
 */
export function buildConcentrationChartOption(
  dataset: ExperimentDataset,
  opts: { overlay?: CurveOverlay | null; overlays?: CurveOverlay[] | null },
): EChartsOption {
  const multi = Array.isArray(opts.overlays) && opts.overlays.length > 0 ? opts.overlays : null;
  const single = !multi && opts.overlay ? opts.overlay : null;
  const curves: CurveOverlay[] = multi ?? (single ? [single] : []);

  const speciesOrder = [...dataset.species];
  for (const c of curves) {
    for (const sp of c.species) {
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

  if (single) {
    // Legacy single-overlay rendering: line color follows the species.
    single.species.forEach((sp, j) => {
      series.push({
        name: `${sp} ${single.label}`,
        type: 'line',
        data: single.t.map((t, i) => [t, single.y[i][j]]),
        showSymbol: false,
        lineStyle: { width: 2, color: colorOf(sp) },
        itemStyle: { color: colorOf(sp) },
      });
    });
  } else if (multi) {
    // Multi-model rendering: color + dash pattern encode the MODEL.
    multi.forEach((c, mi) => {
      const color = MODEL_PALETTE[mi % MODEL_PALETTE.length];
      const lineType = MODEL_LINE_TYPES[mi % MODEL_LINE_TYPES.length];
      c.species.forEach((sp, j) => {
        series.push({
          name: `${c.label} · ${sp}`,
          type: 'line',
          data: c.t.map((t, i) => [t, c.y[i][j]]),
          showSymbol: false,
          lineStyle: { width: 2.4, color, type: lineType },
          itemStyle: { color },
          emphasis: { focus: 'series' },
        });
      });
    });
  }

  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
    legend: { top: 0, type: 'scroll' },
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
