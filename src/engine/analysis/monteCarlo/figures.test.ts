import { describe, expect, it } from 'vitest';
import { availabilitySvg, columnsOf, coverageSvg, widthSvg } from './figures';
import type { CoverageCell, CoverageMethod, MCAggregate } from './types';

function cell(method: CoverageMethod, parameter: string, available: number): CoverageCell {
  const covered = available > 0 ? available - 1 : 0;
  return {
    scenarioId: 'S1',
    method,
    parameter,
    nTrials: 4,
    available,
    availability: available / 4,
    coveredAvailable: covered,
    coverageConditional: available > 0 ? covered / available : null,
    cpConditional: available > 0 ? [0.6, 0.98] : null,
    mcseConditional: available > 0 ? Math.sqrt((covered / available) * (1 - covered / available) / available) : null,
    coveredUnconditional: covered,
    coverageUnconditional: covered / 4,
    cpUnconditional: [0.1, 0.8],
    mcseUnconditional: Math.sqrt((covered / 4) * (1 - covered / 4) / 4),
    meanWidth: available > 0 ? 0.2 : null,
    medianWidth: available > 0 ? 0.19 : null,
    widthCount: available,
    nullEndpointCount: 0,
  };
}

function aggregate(): MCAggregate {
  return {
    scenarioId: 'S1',
    arm: 'S1',
    nTrials: 4,
    targets: { k: 0.1 },
    fit: {
      valid: 4,
      error: 0,
      notConverged: 0,
      invalidQuality: 0,
      notIdentifiable: 0,
      validRate: 1,
      errorCodes: {},
    },
    bootstrap: {
      completed: 4,
      notExecuted: 0,
      error: 0,
      notRun: 0,
      meanSuccessRate: 0.99,
      failureCounts: {},
      reliability: {},
    },
    bca: {
      ok: 2,
      rejected: 1,
      notAttempted: 1,
      notRun: 0,
      rejectionReasons: { 'jackknife-failure': 1 },
      jackknifeInvalid: 1,
      meanZ0: 0,
      meanAcceleration: 0,
      medianZ0: 0,
      medianAcceleration: 0,
    },
    profile: { statusCounts: { closed: 3, 'bound-limited': 1 }, closedCovered: 3, boundLimitedCovered: 0 },
    coverage: [
      cell('wald', 'k', 4),
      cell('percentile', 'k', 4),
      cell('bca', 'k', 2),
      cell('profile-closed', 'k', 3),
      cell('profile-bound-limited', 'k', 1),
    ],
    joint: [],
    seRatio: {},
    accounting: { ok: true, violations: [] },
  };
}

describe('MC figures', () => {
  it('builds one column per scenario parameter', () => {
    expect(columnsOf([aggregate()]).map((c) => c.label)).toEqual(['S1 k']);
  });

  it('coverage SVG is deterministic and marks unavailable cells explicitly', () => {
    const a = coverageSvg([aggregate()]);
    expect(coverageSvg([aggregate()])).toBe(a);
    expect(a.startsWith('<svg')).toBe(true);
    expect(a.endsWith('</svg>')).toBe(true);
    expect(a).toContain('nominal 0.95');
    expect(a).toContain('Wald');
    expect(a).toContain('BCa');
    // bca available=2 -> 0.5 with CI 0.6..0.98; cell with available=0 would be n/a.
    expect(a).toContain('n/a marks: 0');
  });

  it('width SVG renders bars and keeps units caveat', () => {
    const s = widthSvg([aggregate()]);
    expect(s).toContain('median interval width');
    expect(s).toContain('<rect');
    expect(s).toContain('compare methods within a column');
  });

  it('availability SVG reports BCa acceptance against all datasets', () => {
    const s = availabilitySvg([aggregate()]);
    expect(s).toContain('S1 BCa accepted: 0.5000');
    expect(s).toContain('BCa accepted = unconditional BCa availability');
  });

  it('escapes XML in labels', () => {
    const a = aggregate();
    a.coverage = a.coverage.map((c) => ({ ...c, parameter: 'k<1' }));
    expect(coverageSvg([a])).toContain('S1 k&lt;1');
  });
});
