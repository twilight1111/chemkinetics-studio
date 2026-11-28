import { describe, expect, it } from 'vitest';
import type { ExperimentDataset } from '@/engine';
import { buildConcentrationChartOption, type CurveOverlay } from './concentrationChartOptions';

interface SeriesLike {
  name: string;
  type: string;
  itemStyle?: { color?: string };
  lineStyle?: { color?: string; type?: string | number[] };
}

function dataset(species: ('A' | 'B')[]): ExperimentDataset {
  return {
    id: 'd',
    name: 'd',
    source: 'preset',
    synthetic: true,
    species,
    points: [
      { t: 0, concentrations: Object.fromEntries(species.map((s) => [s, 1])) },
      { t: 10, concentrations: Object.fromEntries(species.map((s) => [s, 0.5])) },
    ],
    units: { time: 's', concentration: 'mol/L' },
  };
}

function lines(option: ReturnType<typeof buildConcentrationChartOption>): SeriesLike[] {
  if (!Array.isArray(option.series)) throw new Error('no series');
  return (option.series as SeriesLike[]).filter((s) => s.type === 'line');
}

function scatters(option: ReturnType<typeof buildConcentrationChartOption>): SeriesLike[] {
  if (!Array.isArray(option.series)) throw new Error('no series');
  return (option.series as SeriesLike[]).filter((s) => s.type === 'scatter');
}

const overlayAB: CurveOverlay = {
  t: [0, 10],
  y: [
    [1, 0],
    [0.5, 0.5],
  ],
  species: ['A', 'B'],
  label: '拟合',
};

describe('ConcentrationChart option: single overlay (legacy P5-2)', () => {
  it('keeps species-colored lines and the original legend naming', () => {
    const opt = buildConcentrationChartOption(dataset(['A', 'B']), { overlay: overlayAB });
    const ls = lines(opt);
    expect(ls.map((s) => s.name)).toEqual(['A 拟合', 'B 拟合']);
    // A and B use the species palette; observations share that color.
    expect(ls[0].lineStyle?.color).toBe('#5470c6');
    expect(ls[1].lineStyle?.color).toBe('#91cc75');
    const obs = scatters(opt);
    expect(obs.map((s) => s.name)).toEqual(['A 观测', 'B 观测']);
    expect(obs[0].itemStyle?.color).toBe(ls[0].lineStyle?.color);
  });
});

describe('ConcentrationChart option: multiple overlays (P6-1)', () => {
  const m1: CurveOverlay = { t: [0, 10], y: [[1], [0.4]], species: ['A'], label: 'M1' };
  const m2: CurveOverlay = { t: [0, 10], y: [[1], [0.55]], species: ['A'], label: 'M2' };

  it('renders one line series per model·species with a distinct model identity', () => {
    const opt = buildConcentrationChartOption(dataset(['A', 'B']), { overlays: [m1, m2] });
    const ls = lines(opt);
    expect(ls.map((s) => s.name)).toEqual(['M1 · A', 'M2 · A']);
    // Model identity is encoded by color AND dash pattern (not by species).
    expect(ls[0].lineStyle?.color).not.toBe(ls[1].lineStyle?.color);
    expect(ls[0].lineStyle?.type).not.toBe(ls[1].lineStyle?.type);
  });

  it('takes precedence over a (legacy) single overlay prop', () => {
    const opt = buildConcentrationChartOption(dataset(['A', 'B']), {
      overlay: overlayAB,
      overlays: [m1, m2],
    });
    expect(lines(opt).map((s) => s.name)).toEqual(['M1 · A', 'M2 · A']);
  });

  it('adds overlay-only species to the observation color order without crashing', () => {
    const withB: CurveOverlay = {
      t: [0, 10],
      y: [
        [1, 0],
        [0.4, 0.6],
      ],
      species: ['A', 'B'],
      label: 'M3',
    };
    const opt = buildConcentrationChartOption(dataset(['A']), { overlays: [withB] });
    expect(lines(opt).map((s) => s.name)).toEqual(['M3 · A', 'M3 · B']);
  });
});
