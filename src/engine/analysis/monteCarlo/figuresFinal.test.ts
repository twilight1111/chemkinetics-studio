import { describe, expect, it } from 'vitest';
import {
  jointAvailabilityCoverageSvg,
  jointPointTitle,
  profileGridSvg,
  s5ProfileStatusSvg,
  s5WaldWidthsSvg,
  s8JackknifeTimeSvg,
  s9PairTitle,
  s9PairedSvg,
  type JointPoint,
} from './figuresFinal';

const joint: JointPoint[] = [
  {
    scenarioId: 'S1',
    parameter: 'k1',
    method: 'wald',
    availability: 1,
    coverageConditional: 0.952,
    available: 2000,
    covered: 1904,
  },
  {
    scenarioId: 'S1',
    parameter: 'k1',
    method: 'bca',
    availability: 0.597,
    coverageConditional: 0.9514,
    available: 1194,
    covered: 1136,
  },
  {
    scenarioId: 'S8',
    parameter: 'k',
    method: 'bca',
    availability: 0,
    coverageConditional: null,
    available: 0,
    covered: 0,
  },
];

describe('P6-4-F final figures (deterministic SVG)', () => {
  it('joint availability/coverage: marks n/a and is deterministic', () => {
    const a = jointAvailabilityCoverageSvg(joint);
    expect(a).toBe(jointAvailabilityCoverageSvg(joint));
    expect(a.startsWith('<svg')).toBe(true);
    expect(a.endsWith('</svg>')).toBe(true);
    expect(a).toContain('joint availability and conditional coverage');
    expect(a).toContain('n/a 单元：1');
    expect(a).toContain(jointPointTitle(joint[1]));
    expect(a).not.toMatch(/NaN|undefined/);
  });

  it('S9 pair: shows both arms, flips and McNemar, deterministic', () => {
    const svg = s9PairedSvg({
      n: 300,
      availabilityA: 0.64,
      availabilityB: 0.57,
      nAvailableA: 192,
      nAvailableB: 171,
      aOnly: 31,
      bOnly: 10,
      both: 161,
      neither: 98,
      exactP: 0.00145,
      diffCi: [0.0289, 0.1111],
      diff: 0.07,
    });
    expect(svg).toBe(
      s9PairedSvg({
        n: 300,
        availabilityA: 0.64,
        availabilityB: 0.57,
        nAvailableA: 192,
        nAvailableB: 171,
        aOnly: 31,
        bOnly: 10,
        both: 161,
        neither: 98,
        exactP: 0.00145,
        diffCi: [0.0289, 0.1111],
        diff: 0.07,
      }),
    );
    expect(svg).toContain(s9PairTitle('S9-A', 192, 300));
    expect(svg).toContain(s9PairTitle('S9-B', 171, 300));
    expect(svg).toContain('McNemar');
    expect(svg).toContain('净变化 A−B：21');
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('S8 timing: one bar per sampling time with q annotations', () => {
    const svg = s8JackknifeTimeSvg([
      { t: 0, attempts: 1990, failures: 1294, q: 0.650251256281407 },
      { t: 3, attempts: 1990, failures: 44, q: 0.022110552763819097 },
      { t: 60, attempts: 1990, failures: 215, q: 0.10804020100502512 },
    ]);
    expect(svg).toContain('S8 Jackknife LOO failures over sampling time');
    expect(svg).toContain('t=0');
    expect(svg).toContain('q=0.65');
    expect(svg).toContain('q=0.11');
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('S5 profile status: draws every nonzero status', () => {
    const svg = s5ProfileStatusSvg({
      r: 2000,
      parameters: {
        kf: { closed: 503, unbracketed: 1457, error: 40 },
        kr: { closed: 226, unbracketed: 1734, error: 40 },
      },
    });
    expect(svg).toContain('S5 Profile interval status distribution');
    expect(svg).toContain('closed 503 / unbracketed 1457');
    expect(svg).toContain('closed 226 / unbracketed 1734');
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('S5 Wald widths: exposes extreme tail and null endpoints', () => {
    const svg = s5WaldWidthsSvg({
      parameters: {
        kf: {
          nTrials: 2000,
          available: 1960,
          bins: { lt1e2: 0, mid: 1859, large: 100, veryLarge: 1, extreme: 0 },
          nullEndpointTrials: 0,
          unavailableOther: 40,
          exitsBounds: 2,
          medianWidthAvailable: 0.3410917127134025,
          maxFiniteWidth: 1234.5,
        },
        kr: {
          nTrials: 2000,
          available: 1960,
          bins: { lt1e2: 0, mid: 1249, large: 691, veryLarge: 10, extreme: 10 },
          nullEndpointTrials: 38,
          unavailableOther: 2,
          exitsBounds: 22,
          medianWidthAvailable: 0.8170239368761414,
          maxFiniteWidth: 2.8e303,
        },
      },
    });
    expect(svg).toContain('S5 Wald interval width distribution');
    expect(svg).toContain('null/unavail');
    expect(svg).toContain('中位 0.817');
    expect(svg).toContain('2.80e+303');
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('profile grid sensitivity: three densities per cell', () => {
    const svg = profileGridSvg({
      scenarios: {
        S1: {
          params: {
            k1: {
              grids: {
                '31': { available: 199, coverageConditional: 0.9296, medianWidth: 2.33e-3 },
                '81': { available: 199, coverageConditional: 0.9296, medianWidth: 2.33e-3 },
                '201': { available: 199, coverageConditional: 0.9296, medianWidth: 2.33e-3 },
              },
            },
          },
        },
      },
    });
    expect(svg).toContain('Profile grid-density sensitivity (31 / 81 / 201 points)');
    expect(svg).toContain('S1 k1');
    expect(svg).toContain('avail 199');
    expect(svg).not.toMatch(/NaN|undefined/);
  });
});
