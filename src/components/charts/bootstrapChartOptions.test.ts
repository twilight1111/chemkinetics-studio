/**
 * Pure option-builder tests: successful-samples-only data selection, failure
 * disclosure stays in the result (not the chart), zero-variance / extremely
 * narrow / boundary-pile-up / non-finite handling, and reliability-aware CI
 * reference lines (unreliable CIs never drawn as normal intervals).
 */
import { describe, expect, it } from 'vitest';
import type { BootstrapParameterStats, BootstrapReplicate, BootstrapResult } from '@/engine';
import { MIN_RENDERABLE_INTERVAL } from './bootstrapAxis';
import {
  bootstrapHistogramOption,
  bootstrapScatterOption,
  successfulPairs,
  successfulValues,
} from './bootstrapChartOptions';

function stats(over: Partial<BootstrapParameterStats> = {}): BootstrapParameterStats {
  return {
    id: 'k1',
    unit: '1/s',
    estimate: 0.08,
    n: 50,
    mean: 0.081,
    standardError: 0.002,
    ci: [0.077, 0.085],
    bias: 0.001,
    min: 0.076,
    max: 0.086,
    boundHitRate: 0,
    ...over,
  };
}

function replicate(over: Partial<BootstrapReplicate> = {}): BootstrapReplicate {
  return {
    index: 0,
    seed: 1,
    status: 'success',
    params: { k1: 0.08, k2: 0.025 },
    converged: true,
    termination: 'converged',
    boundHit: false,
    boundHitParams: [],
    qualityStatus: 'ok',
    objectiveValue: 1e-4,
    failureReason: null,
    failureCode: null,
    ...over,
  };
}

function resultWith(replicates: BootstrapReplicate[]): BootstrapResult {
  return { replicates } as BootstrapResult;
}

interface MarkLineItem {
  name?: string;
  xAxis?: number | string;
  lineStyle?: { color?: string; type?: string };
  label?: { formatter?: string };
}

function barOf(option: ReturnType<typeof bootstrapHistogramOption>) {
  const series = option.series as { type?: string; data?: unknown; markLine?: { data?: MarkLineItem[] } }[];
  const bar = series?.[0];
  if (bar?.type !== 'bar') throw new Error('expected bar series');
  return bar as { data: number[]; markLine?: { data: MarkLineItem[] } };
}

function axisOf(axis: unknown): { min: number; max: number; interval: number } {
  return axis as { min: number; max: number; interval: number };
}

describe('successfulValues / successfulPairs: only successful finite samples', () => {
  it('drops failed replicates, null params and non-finite values', () => {
    const result = resultWith([
      replicate({ index: 0, params: { k1: 0.08, k2: 0.025 } }),
      replicate({ index: 1, status: 'failed', params: { k1: 999, k2: 999 }, failureReason: 'not-converged' }),
      replicate({ index: 2, params: null, failureReason: 'fit-error' }),
      replicate({ index: 3, params: { k1: NaN, k2: 0.025 } }),
      replicate({ index: 4, params: { k1: 0.09, k2: Infinity } }),
    ]);
    expect(successfulValues(result, 'k1')).toEqual([0.08, 0.09]);
    expect(successfulPairs(result, 'k1', 'k2')).toEqual([[0.08, 0.025]]);
  });
});

describe('bootstrapHistogramOption', () => {
  const values = Array.from({ length: 50 }, (_, i) => 0.076 + i * 0.0002);

  it('bins all successful values and draws estimate + CI reference lines', () => {
    const opt = bootstrapHistogramOption(stats(), values, 'reliable');
    const bar = barOf(opt);
    expect(bar.data.reduce((a, b) => a + b, 0)).toBe(50);
    expect(bar.data.length).toBe(Math.ceil(Math.sqrt(50)));
    const lines = bar.markLine?.data ?? [];
    expect(lines.map((l) => l.name)).toEqual(['原始估计', 'CI 下限', 'CI 上限']);
    expect(lines[1]?.lineStyle?.type).toBe('dashed');
  });

  it('null CI (suppressed) draws no CI lines — never a fabricated interval', () => {
    const opt = bootstrapHistogramOption(stats({ ci: null }), values, 'unreliable');
    const lines = barOf(opt).markLine?.data ?? [];
    expect(lines.map((l) => l.name)).toEqual(['原始估计']);
  });

  it('unreliable CI lines are red and explicitly labeled 不可靠', () => {
    const opt = bootstrapHistogramOption(stats(), values, 'unreliable');
    const lines = barOf(opt).markLine?.data ?? [];
    expect(lines[1]?.lineStyle?.color).toBe('#ee6666');
    expect(lines[1]?.label?.formatter).toContain('不可靠');
    expect(lines[2]?.label?.formatter).toContain('不可靠');
  });

  it('caution CI lines are orange and labeled 存疑', () => {
    const opt = bootstrapHistogramOption(stats(), values, 'caution');
    const lines = barOf(opt).markLine?.data ?? [];
    expect(lines[1]?.lineStyle?.color).toBe('#fa8c16');
    expect(lines[1]?.label?.formatter).toContain('存疑');
  });

  it('zero-variance pile-up produces a valid single-slot histogram', () => {
    const opt = bootstrapHistogramOption(stats({ ci: null }), new Array(40).fill(0.08), 'reliable');
    const bar = barOf(opt);
    expect(bar.data.reduce((a, b) => a + b, 0)).toBe(40);
    expect(bar.data.length).toBeGreaterThanOrEqual(1);
  });

  it('extremely narrow distribution does not throw and keeps all samples', () => {
    const narrow = Array.from({ length: 60 }, (_, i) => 0.08 + (i - 30) * 1e-14);
    const opt = bootstrapHistogramOption(stats({ ci: null }), narrow, 'reliable');
    expect(barOf(opt).data.reduce((a, b) => a + b, 0)).toBe(60);
  });

  it('boundary pile-up (most samples exactly at a bound) is handled', () => {
    const piled = [...new Array(45).fill(1e-6), 2e-6, 3e-6, 4e-6, 5e-6, 6e-6];
    const opt = bootstrapHistogramOption(
      stats({ estimate: 1e-6, ci: null, boundHitRate: 0.9 }),
      piled,
      'unreliable',
    );
    expect(barOf(opt).data.reduce((a, b) => a + b, 0)).toBe(50);
  });

  it('empty / all-non-finite samples render an explicit empty notice, not a crash', () => {
    for (const vals of [[], [NaN, Infinity]]) {
      const opt = bootstrapHistogramOption(stats(), vals, 'reliable');
      expect(opt.series).toBeUndefined();
      expect(opt.graphic).toBeDefined();
    }
  });

  it('non-finite samples are filtered but finite ones kept', () => {
    const opt = bootstrapHistogramOption(stats(), [0.08, NaN, 0.081, Infinity], 'reliable');
    expect(barOf(opt).data.reduce((a, b) => a + b, 0)).toBe(2);
  });
});

describe('bootstrapScatterOption', () => {
  const pairs: [number, number][] = Array.from({ length: 40 }, (_, i) => [
    0.076 + i * 0.0002,
    0.024 + i * 0.00005,
  ]);
  const x = stats();
  const y = stats({ id: 'k2', estimate: 0.025, ci: [0.024, 0.026] });

  it('uses explicit representable axes covering samples and the estimate', () => {
    const opt = bootstrapScatterOption(x, y, pairs);
    const xa = axisOf(opt.xAxis);
    const ya = axisOf(opt.yAxis);
    for (const [axis, vals, est] of [
      [xa, pairs.map(([a]) => a), x.estimate],
      [ya, pairs.map(([, b]) => b), y.estimate],
    ] as const) {
      expect(axis.interval).toBeGreaterThanOrEqual(MIN_RENDERABLE_INTERVAL);
      expect(axis.max).toBeGreaterThan(axis.min);
      expect(axis.min).toBeLessThanOrEqual(Math.min(...vals, est));
      expect(axis.max).toBeGreaterThanOrEqual(Math.max(...vals, est));
    }
    const series = opt.series as { type?: string; data?: unknown; markPoint?: unknown }[];
    expect(series?.[0]?.type).toBe('scatter');
    expect(series?.[0]?.markPoint).toBeDefined();
  });

  it('extremely narrow joint distribution stays renderable (no precision collapse)', () => {
    const narrow: [number, number][] = Array.from({ length: 30 }, (_, i) => [
      0.08 + (i - 15) * 1e-15,
      0.025 + (i - 15) * 1e-16,
    ]);
    const opt = bootstrapScatterOption(x, y, narrow);
    const xa = axisOf(opt.xAxis);
    const ya = axisOf(opt.yAxis);
    expect(xa.interval).toBeGreaterThanOrEqual(MIN_RENDERABLE_INTERVAL);
    expect(ya.interval).toBeGreaterThanOrEqual(MIN_RENDERABLE_INTERVAL);
    expect(xa.max).toBeGreaterThan(xa.min);
    expect(ya.max).toBeGreaterThan(ya.min);
  });

  it('zero-variance pairs (all identical) do not crash', () => {
    const opt = bootstrapScatterOption(x, y, new Array(20).fill([0.08, 0.025]));
    expect(axisOf(opt.xAxis).max).toBeGreaterThan(axisOf(opt.xAxis).min);
  });

  it('empty pairs render an explicit notice', () => {
    const opt = bootstrapScatterOption(x, y, []);
    expect(opt.series).toBeUndefined();
    expect(opt.graphic).toBeDefined();
  });

  it('non-finite pairs are filtered', () => {
    const opt = bootstrapScatterOption(x, y, [
      [0.08, 0.025],
      [NaN, 0.025],
      [0.08, Infinity],
    ]);
    const series = opt.series as { data?: [number, number][] }[];
    expect(series?.[0]?.data).toEqual([[0.08, 0.025]]);
  });
});