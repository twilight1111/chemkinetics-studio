/**
 * P4-3 Stage C (plan §7 row #11): node tests for the pure sampling chart
 * builders — markLine coverage of BOTH designs, canonical-seconds → display
 * unit conversion, axis union coverage, strict no-extrapolation of the
 * prediction curve, explicit out-of-domain marks, and input immutability.
 */
import { describe, expect, it } from 'vitest';
import type { LineSeriesOption } from 'echarts/charts';
import type { EChartsOption } from 'echarts';
import {
  clampCurveToDomain,
  samplingMarkLines,
  samplingTimesChartOption,
  type SamplingCurveOverlay,
  type SamplingTimesChartInput,
} from './samplingChartOptions';

interface MarkEntry {
  xAxis: number;
  name: string;
  lineStyle: { color: string; type: string; width: number };
  label: { formatter: string };
}

function baseInput(overrides: Partial<SamplingTimesChartInput> = {}): SamplingTimesChartInput {
  return {
    optimizedTimes: [0, 10, 60],
    baselineTimes: [0, 20, 40, 60],
    dataDomain: [0, 60],
    curve: null,
    timeUnit: 's',
    ...overrides,
  };
}

const curve: SamplingCurveOverlay = {
  t: [0, 30, 60],
  y: [
    [1, 0],
    [0.05, 0.95],
    [0.0025, 0.9975],
  ],
  species: ['A', 'B'],
  label: '拟合曲线',
};

function markEntries(option: EChartsOption): MarkEntry[] {
  const series = option.series as LineSeriesOption[];
  return (series[0]?.markLine?.data ?? []) as unknown as MarkEntry[];
}

function lineSeries(option: EChartsOption): LineSeriesOption[] {
  return (option.series as LineSeriesOption[]).filter((s) => s.type === 'line');
}

describe('samplingMarkLines: both designs marked', () => {
  it('marks every optimized and baseline time with distinct styles', () => {
    const entries = markEntries(samplingTimesChartOption(baseInput()));
    expect(entries).toHaveLength(7);
    const optimized = entries.filter((e) => e.name.startsWith('优化'));
    const baseline = entries.filter((e) => e.name.startsWith('基准'));
    expect(optimized).toHaveLength(3);
    expect(baseline).toHaveLength(4);
    expect(optimized.map((e) => e.xAxis)).toEqual([0, 10, 60]);
    expect(baseline.map((e) => e.xAxis)).toEqual([0, 20, 40, 60]);
    for (const e of optimized) {
      expect(e.lineStyle.color).toBe('#3ba272');
      expect(e.lineStyle.type).toBe('solid');
    }
    for (const e of baseline) {
      expect(e.lineStyle.color).toBe('#999');
      expect(e.lineStyle.type).toBe('dashed');
    }
  });

  it('skips non-finite times instead of drawing them', () => {
    const entries = samplingMarkLines(
      baseInput({ optimizedTimes: [Number.NaN, 10], baselineTimes: [] }),
    ) as unknown as MarkEntry[];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.xAxis).toBe(10);
  });
});

describe('unit conversion: canonical seconds to display unit', () => {
  it('converts markLine positions and axis name for minutes', () => {
    const option = samplingTimesChartOption(
      baseInput({
        optimizedTimes: [0, 60, 120],
        baselineTimes: [],
        dataDomain: [0, 120],
        timeUnit: 'min',
        curve,
      }),
    );
    const entries = markEntries(option);
    expect(entries.map((e) => e.xAxis)).toEqual([0, 1, 2]);
    const xAxis = option.xAxis as { name: string };
    expect(xAxis.name).toBe('时间 t (min)');
    const aSeries = lineSeries(option).find((s) => s.name === 'A 拟合曲线');
    expect((aSeries?.data as [number, number][]).map(([x]) => x)).toEqual([0, 0.5, 1]);
  });

  it('converts to hours consistently', () => {
    const entries = samplingMarkLines(
      baseInput({ optimizedTimes: [3600], baselineTimes: [], timeUnit: 'h' }),
    ) as unknown as MarkEntry[];
    expect(entries[0]?.xAxis).toBe(1);
  });
});

describe('out-of-domain sampling times are explicitly marked', () => {
  it('marks times beyond the data domain with a warning style and label', () => {
    const entries = markEntries(
      samplingTimesChartOption(baseInput({ optimizedTimes: [0, 70], baselineTimes: [] })),
    );
    const out = entries.find((e) => e.xAxis === 70);
    expect(out?.name).toContain('超域');
    expect(out?.lineStyle.color).toBe('#fa8c16');
    expect(out?.lineStyle.type).toBe('dotted');
    const within = entries.find((e) => e.xAxis === 0);
    expect(within?.name).not.toContain('超域');
  });

  it('marks times before the domain start as out-of-domain', () => {
    const entries = markEntries(
      samplingTimesChartOption(
        baseInput({ optimizedTimes: [5], baselineTimes: [], dataDomain: [10, 60] }),
      ),
    );
    expect(entries[0]?.name).toContain('超域');
  });

  it('with no data domain nothing is marked out-of-domain', () => {
    const entries = markEntries(
      samplingTimesChartOption(baseInput({ optimizedTimes: [1000], baselineTimes: [], dataDomain: null })),
    );
    expect(entries[0]?.name).not.toContain('超域');
  });
});

describe('axis union coverage', () => {
  it('covers curve points, both designs and domain endpoints (incl. out-of-domain times)', () => {
    const option = samplingTimesChartOption(
      baseInput({ optimizedTimes: [90], baselineTimes: [0, 30], curve }),
    );
    const xAxis = option.xAxis as { min: number; max: number };
    expect(xAxis.min).toBeLessThanOrEqual(0);
    expect(xAxis.max).toBeGreaterThanOrEqual(90);
  });

  it('covers the domain even when the curve stops earlier', () => {
    const short: SamplingCurveOverlay = { ...curve, t: [0, 30], y: curve.y.slice(0, 2) };
    const option = samplingTimesChartOption(
      baseInput({ optimizedTimes: [], baselineTimes: [], curve: short }),
    );
    const xAxis = option.xAxis as { min: number; max: number };
    expect(xAxis.max).toBeGreaterThanOrEqual(60);
  });
});

describe('no extrapolation of the prediction curve', () => {
  it('drops curve points outside the data domain and never adds points', () => {
    const extended: SamplingCurveOverlay = {
      ...curve,
      t: [0, 30, 60, 90],
      y: [...curve.y, [0.0001, 0.9999]],
    };
    const option = samplingTimesChartOption(baseInput({ curve: extended }));
    for (const s of lineSeries(option).filter((x) => String(x.name ?? '').endsWith('拟合曲线'))) {
      const data = s.data as [number, number][];
      expect(data).toHaveLength(3);
      expect(Math.max(...data.map(([x]) => x))).toBe(60);
    }
  });

  it('never extends a short curve to the domain boundary', () => {
    const short: SamplingCurveOverlay = { ...curve, t: [0, 30], y: curve.y.slice(0, 2) };
    const option = samplingTimesChartOption(baseInput({ curve: short }));
    const aSeries = lineSeries(option).find((s) => s.name === 'A 拟合曲线');
    const data = aSeries?.data as [number, number][];
    expect(data.map(([x]) => x)).toEqual([0, 30]);
  });

  it('clampCurveToDomain keeps the input untouched and returns a subset', () => {
    const snapshot = structuredClone(curve);
    const clamped = clampCurveToDomain({ ...curve, t: [0, 60, 90], y: [...curve.y, [0, 1]] }, [0, 60]);
    expect(clamped.t).toEqual([0, 60]);
    expect(clamped.y).toEqual([curve.y[0], curve.y[1]]);
    expect(curve).toEqual(snapshot);
  });

  it('filters non-finite curve values per species without shifting other species', () => {
    const withNaN: SamplingCurveOverlay = {
      t: [0, 30],
      y: [
        [Number.NaN, 0.1],
        [0.5, 0.5],
      ],
      species: ['A', 'B'],
      label: '拟合曲线',
    };
    const option = samplingTimesChartOption(baseInput({ curve: withNaN }));
    const a = lineSeries(option).find((s) => s.name === 'A 拟合曲线')?.data as [number, number][];
    const b = lineSeries(option).find((s) => s.name === 'B 拟合曲线')?.data as [number, number][];
    expect(a).toEqual([[30, 0.5]]);
    expect(b).toEqual([
      [0, 0.1],
      [30, 0.5],
    ]);
  });
});

describe('structural cases', () => {
  it('hosts markLines on an empty series when there is no curve', () => {
    const option = samplingTimesChartOption(baseInput());
    const series = option.series as LineSeriesOption[];
    expect(series).toHaveLength(1);
    expect(series[0]?.name).toBe('采样时刻');
    expect(markEntries(option)).toHaveLength(7);
  });

  it('returns a text fallback when there is nothing to draw', () => {
    const option = samplingTimesChartOption(
      baseInput({ optimizedTimes: [], baselineTimes: [], curve: null }),
    );
    expect(option.series).toBeUndefined();
    expect(option.graphic).toBeDefined();
  });

  it('does not mutate the input object', () => {
    const input = baseInput({ curve });
    const snapshot = structuredClone(input);
    samplingTimesChartOption(input);
    expect(input).toEqual(snapshot);
  });
});