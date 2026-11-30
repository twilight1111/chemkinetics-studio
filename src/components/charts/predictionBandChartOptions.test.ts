import { describe, expect, it } from 'vitest';
import { buildPredictionBandChartOption } from './predictionBandChartOptions';
import type { PredictionBandPoint } from '@/lib/predictionBand';

const BAND: PredictionBandPoint[] = [
  { t: 0, mean: 1, lower: 0.9, upper: 1.1 },
  { t: 5, mean: 0.6, lower: 0.45, upper: 0.75 },
  { t: 10, mean: 0.4, lower: 0.25, upper: 0.55 },
];

function build() {
  return buildPredictionBandChartOption({
    species: 'A',
    observations: [
      { t: 0, value: 0.98 },
      { t: 5, value: 0.62 },
    ],
    band: BAND,
  });
}

describe('buildPredictionBandChartOption', () => {
  it('draws observations, fitted mean and the prediction band from stacked bounds', () => {
    const opt = build();
    const series = opt.series as Array<{ name?: string; type?: string; data?: unknown[] }>;
    expect(series).toHaveLength(4);

    const scatter = series.find((s) => s.name === 'A 观测');
    expect(scatter?.type).toBe('scatter');
    expect(scatter?.data).toEqual([
      [0, 0.98],
      [5, 0.62],
    ]);

    const mean = series.find((s) => s.name === 'A 拟合均值');
    expect(mean?.data).toEqual(BAND.map((p) => [p.t, p.mean]));

    const lower = series.find((s) => s.name === 'A 预测下限（填充基线）');
    expect(lower?.data).toEqual(BAND.map((p) => [p.t, p.lower]));

    const width = series.find(
      (s) => s.name === '95% 逐点预测区间（Pointwise Prediction Interval）',
    );
    expect(width?.data).toEqual(BAND.map((p) => [p.t, p.upper - p.lower]));
  });

  it('labels the band explicitly as a pointwise prediction interval', () => {
    const opt = build();
    const legend = opt.legend as { data?: string[] };
    expect(legend.data).toContain('95% 逐点预测区间（Pointwise Prediction Interval）');
    expect(legend.data).toContain('A 观测');
    expect(legend.data).toContain('A 拟合均值');
    // The fill-baseline series must not appear as its own legend entry.
    expect(legend.data).not.toContain('A 预测下限（填充基线）');
  });

  it('renders lower/upper bounds in the tooltip without showing raw stacked widths', () => {
    const opt = build();
    const tooltip = opt.tooltip as { formatter: (raw: unknown) => string };
    const html = tooltip.formatter([
      { seriesName: 'A 观测', value: [5, 0.62] },
      { seriesName: 'A 拟合均值', value: [5, 0.6] },
      { seriesName: 'A 预测下限（填充基线）', value: [5, 0.45] },
      { seriesName: '95% 逐点预测区间（Pointwise Prediction Interval）', value: [5, 0.3] },
    ]);
    expect(html).toContain('0.7500'); // upper = lower + width = 0.45 + 0.30
    expect(html).toContain('0.4500');
    expect(html).toContain('拟合均值');
    expect(html).toContain('t = 5.000 s');
  });
});
