import { describe, expect, it } from 'vitest';
import {
  aggregateScenario,
  collectFailures,
  failuresCsv,
  summaryCsv,
  toCsv,
} from './aggregate';
import { clopperPearson } from './stats';
import type {
  BcaParamRecord,
  BootstrapParamRecord,
  MCTrialRecord,
  McScenario,
  ProfileParamRecord,
  WaldParamRecord,
} from './types';

const SCENARIO: McScenario = {
  id: 'A1',
  arm: 'A1',
  description: 'aggregate unit test',
  dataSeedKey: 'A1',
  R: 4,
  B: 50,
  includeBca: true,
  runProfile: true,
  bootStream: 'boot',
  dgp: {
    kind: 'fo',
    truth: { k: 0.1 },
    initial: { A: 1, B: 0 },
    times: [0, 1, 2],
    observedSpecies: ['A', 'B'],
    noise: { kind: 'absolute', sigma: 0.01 },
    truncate: false,
  },
  fit: { modelId: 'first-order-decay', multiStart: 1 },
  grid: { k: [0.05, 0.1, 0.15] },
  target: { k: 0.1 },
};

function wald(
  available: boolean,
  ci: [number | null, number | null] | null,
  covered = false,
  se: number | null = available ? 0.02 : null,
  nullLower = false,
  nullUpper = false,
): WaldParamRecord {
  return { available, ci, se, covered, nullLower, nullUpper, exitsBounds: false };
}

function bootParam(
  available: boolean,
  ci: [number, number] | null,
  covered = false,
  se: number | null = available ? 0.03 : null,
  boundHitRate = 0,
): BootstrapParamRecord {
  return { available, ci, se, bias: 0, boundHitRate, covered };
}

function bcaParam(
  status: BcaParamRecord['status'],
  available: boolean,
  ci: [number, number] | null,
  covered = false,
  reasons: string[] = [],
): BcaParamRecord {
  return { status, available, ci, z0: available ? 0.01 : null, acceleration: 0, rejectionReasons: reasons, covered };
}

function profileParam(
  status: ProfileParamRecord['status'],
  available: boolean,
  interval: [number, number] | null,
  covered = false,
  boundLimitedCovered: boolean | null = null,
): ProfileParamRecord {
  return {
    status,
    code: null,
    interval,
    boundaryLower: false,
    boundaryUpper: false,
    covered,
    available,
    boundLimitedCovered,
    nPoints: 3,
    nFailedPoints: 0,
  };
}

interface RecordOverrides {
  index?: number;
  fitStatus?: MCTrialRecord['fit']['status'];
  fitCode?: string | null;
  waldParam?: WaldParamRecord;
  bootStatus?: MCTrialRecord['bootstrap']['status'];
  bootReason?: string | null;
  bootParam?: BootstrapParamRecord;
  bcaStatus?: MCTrialRecord['bca']['status'];
  bcaParam?: BcaParamRecord;
  profileStatus?: MCTrialRecord['profile']['status'];
  profileParam?: ProfileParamRecord;
}

function record(over: RecordOverrides = {}): MCTrialRecord {
  const fitStatus = over.fitStatus ?? 'ok';
  return {
    trialIndex: over.index ?? 0,
    scenarioId: SCENARIO.id,
    arm: SCENARIO.arm,
    dataSeedKey: SCENARIO.dataSeedKey,
    seeds: { data: 1, boot: 2, opt: 3 },
    datasetHash: 'abc',
    datasetSummary: {
      nPoints: 3,
      nObservations: 6,
      minObserved: 0,
      maxObserved: 1,
      anyNegative: false,
      truncated: false,
    },
    fit: {
      status: fitStatus,
      code: over.fitCode ?? null,
      converged: fitStatus === 'ok' || fitStatus === 'invalid-quality',
      termination: 'converged',
      iterations: 3,
      evaluations: 10,
      starts: 1,
      qualityStatus: fitStatus === 'invalid-quality' ? 'invalid' : 'ok',
      identifiable: fitStatus !== 'error',
      conditionNumber: 2,
      rank: 1,
      nFree: 1,
      residualVariance: 1e-4,
      params: fitStatus === 'error' ? null : { k: 0.1 },
      objectiveValue: 1,
    },
    wald: {
      status: over.waldParam?.available ? 'available' : over.waldParam ? 'unavailable' : 'not-run',
      params: over.waldParam ? { k: over.waldParam } : {},
      joint: null,
    },
    bootstrap: {
      status: over.bootStatus ?? 'completed',
      reason: over.bootReason ?? null,
      code: null,
      nAttempted: 50,
      nSuccessful: 50,
      nFailed: 0,
      successRate: 1,
      failureCounts: {},
      intervalsReliable: true,
      reliabilityStatus: 'reliable',
      reliabilityReasons: [],
      maxBoundHitRate: 0,
      params: over.bootParam ? { k: over.bootParam } : {},
    },
    bca: {
      status: over.bcaStatus ?? 'ok',
      params: over.bcaParam ? { k: over.bcaParam } : {},
      jackknife: {
        available: true,
        valid: true,
        nObservations: 6,
        nFailed: 0,
        boundHitObservations: 0,
      },
    },
    profile: {
      status: over.profileStatus ?? 'run',
      code: null,
      params: over.profileParam ? { k: over.profileParam } : {},
    },
    jointRectangle: null,
    timingsMs: { total: 1 },
  };
}

function cell(agg: ReturnType<typeof aggregateScenario>, method: string) {
  const found = agg.coverage.find((c) => c.method === method);
  if (!found) throw new Error(`no cell ${method}`);
  return found;
}

describe('MC-D1 coverage denominators and accounting', () => {
  const records: MCTrialRecord[] = [
    // r0: everything available and covered
    record({
      index: 0,
      waldParam: wald(true, [0.05, 0.15], true),
      bootParam: bootParam(true, [0.04, 0.16], true),
      bcaParam: bcaParam('ok', true, [0.04, 0.16], true),
      profileParam: profileParam('closed', true, [0.06, 0.14], true),
    }),
    // r1: available but not covered
    record({
      index: 1,
      waldParam: wald(true, [0.2, 0.3], false),
      bootParam: bootParam(true, [0.2, 0.3], false),
      bcaParam: bcaParam('rejected', false, null, false, ['z0-not-finite']),
      profileParam: profileParam('unbracketed', false, null),
    }),
    // r2: no interval (unavailable), not dropped
    record({
      index: 2,
      waldParam: wald(false, null),
      bootParam: bootParam(false, null),
      bcaParam: bcaParam('not-attempted', false, null),
      profileParam: profileParam('incomplete', false, null),
    }),
    // r3: invalid fit, raw Wald CI present but unavailable
    record({
      index: 3,
      fitStatus: 'invalid-quality',
      waldParam: wald(false, [0.05, 0.15], true, 0.02),
      bootStatus: 'not-executed',
      bootReason: 'fit-invalid-quality',
      bcaStatus: 'not-attempted',
      bcaParam: bcaParam('not-attempted', false, null),
      profileStatus: 'run',
      profileParam: profileParam('closed', false, [0.06, 0.14], false),
    }),
  ];

  const agg = aggregateScenario(SCENARIO, records);

  it('counts conditional and unconditional coverage over the full denominator', () => {
    const waldCell = cell(agg, 'wald');
    expect(waldCell.nTrials).toBe(4);
    expect(waldCell.available).toBe(2);
    expect(waldCell.availability).toBe(0.5);
    expect(waldCell.coveredAvailable).toBe(1);
    expect(waldCell.coverageConditional).toBe(0.5);
    expect(waldCell.coverageUnconditional).toBe(0.25);
    expect(waldCell.coveredUnconditional).toBe(1);
  });

  it('satisfies the accounting identity and availability nesting', () => {
    expect(agg.accounting.ok).toBe(true);
    expect(agg.accounting.violations).toEqual([]);
    for (const c of agg.coverage) {
      if (c.coverageConditional === null) continue;
      expect(c.coverageUnconditional).toBeCloseTo(c.availability * c.coverageConditional, 12);
    }
  });

  it('reports Clopper–Pearson bounds consistent with the counts', () => {
    const waldCell = cell(agg, 'wald');
    const cp = clopperPearson(1, 2)!;
    expect(waldCell.cpConditional![0]).toBeCloseTo(cp.lo, 12);
    expect(waldCell.cpConditional![1]).toBeCloseTo(cp.hi, 12);
    const unc = clopperPearson(1, 4)!;
    expect(waldCell.cpUnconditional![0]).toBeCloseTo(unc.lo, 12);
    expect(waldCell.cpUnconditional![1]).toBeCloseTo(unc.hi, 12);
  });

  it('never drops unavailable intervals from the denominator', () => {
    for (const c of agg.coverage) {
      expect(c.availability).toBeLessThanOrEqual(1);
      expect(c.coverageUnconditional).toBeLessThanOrEqual(c.availability + 1e-15);
      expect(c.nTrials).toBe(4);
    }
    const percentile = cell(agg, 'percentile');
    expect(percentile.available).toBe(2);
    expect(percentile.coverageUnconditional).toBe(0.25);
  });

  it('keeps fit, bootstrap, BCa and profile counts separate', () => {
    expect(agg.fit.valid).toBe(3);
    expect(agg.fit.invalidQuality).toBe(1);
    expect(agg.bootstrap.completed).toBe(3);
    expect(agg.bootstrap.notExecuted).toBe(1);
    expect(agg.bca.ok).toBe(1);
    expect(agg.bca.rejected).toBe(1);
    expect(agg.bca.notAttempted).toBe(2);
    expect(agg.bca.notRun).toBe(0);
    expect(agg.bca.rejectionReasons['z0-not-finite']).toBe(1);
    expect(agg.profile.statusCounts.closed).toBe(2);
    expect(agg.profile.statusCounts.unbracketed).toBe(1);
    expect(agg.profile.statusCounts.incomplete).toBe(1);
    expect(agg.profile.closedCovered).toBe(1);
  });

  it('reports the bootstrap/Wald SE ratio on available pairs', () => {
    // Two trials have both SEs (r0, r1); r0 wald 0.02/boot 0.03, r1 likewise.
    expect(agg.seRatio.k.count).toBe(2);
    expect(agg.seRatio.k.median).toBeCloseTo(1.5, 12);
  });
});

describe('MC-D2 profile bound-limited intervals stay separate', () => {
  it('counts bound-limited coverage outside the two-sided denominator', () => {
    const records = [
      record({
        index: 0,
        profileParam: profileParam('bound-limited', false, [0.05, 0.12], false, true),
      }),
      record({
        index: 1,
        profileParam: profileParam('bound-limited', false, [0.05, 0.12], false, false),
      }),
      record({
        index: 2,
        profileParam: profileParam('closed', true, [0.06, 0.14], true),
      }),
    ];
    const agg = aggregateScenario(SCENARIO, records);
    const closed = cell(agg, 'profile-closed');
    expect(closed.available).toBe(1);
    expect(closed.coveredAvailable).toBe(1);
    expect(closed.coverageUnconditional).toBeCloseTo(1 / 3, 12);
    const limited = cell(agg, 'profile-bound-limited');
    expect(limited.available).toBe(2);
    expect(limited.coveredAvailable).toBe(1);
    expect(limited.coverageConditional).toBe(0.5);
    expect(agg.profile.boundLimitedCovered).toBe(1);
  });
});

describe('MC-D3 failure accounting', () => {
  it('flags a violated nesting instead of hiding it', () => {
    const bad = record({
      index: 0,
      fitStatus: 'not-converged',
      waldParam: wald(true, [0.05, 0.15], true),
    });
    const agg = aggregateScenario(SCENARIO, [bad]);
    expect(agg.accounting.ok).toBe(false);
    expect(agg.accounting.violations.join(' ')).toMatch(/Wald without fit-valid/);
  });

  it('lists fit, bootstrap, BCa and profile failures without merging them', () => {
    const records = [
      record({ index: 0, fitStatus: 'error', fitCode: 'FIT_NOT_CONVERGED' }),
      record({
        index: 1,
        bootStatus: 'not-executed',
        bootReason: 'noise-scale-degenerate',
        bcaStatus: 'not-attempted',
        bcaParam: bcaParam('not-attempted', false, null),
      }),
      record({
        index: 2,
        bcaStatus: 'rejected',
        bcaParam: bcaParam('rejected', false, null, false, ['z0-not-finite', 'zero-width']),
        profileParam: profileParam('disconnected', false, null),
      }),
    ];
    const rows = collectFailures(records);
    expect(rows.some((r) => r.layer === 'fit' && r.reason === 'FIT_NOT_CONVERGED')).toBe(true);
    expect(
      rows.some((r) => r.layer === 'bootstrap' && r.reason === 'noise-scale-degenerate'),
    ).toBe(true);
    expect(
      rows.some((r) => r.layer === 'bca' && r.reason === 'z0-not-finite+zero-width'),
    ).toBe(true);
    expect(rows.some((r) => r.layer === 'profile' && r.reason === 'disconnected')).toBe(true);

    const csv = failuresCsv(rows);
    expect(csv.split('\n')[0]).toBe('scenario,trial_index,layer,method,parameter,reason');
    expect(csv.split('\n').filter(Boolean)).toHaveLength(rows.length + 1);
  });
});

describe('MC-D4 CSV export consistency', () => {
  it('summary CSV has one row per method and parameter with the same numbers', () => {
    const records = [record({ index: 0, waldParam: wald(true, [0.05, 0.15], true) })];
    const agg = aggregateScenario(SCENARIO, records);
    const csv = summaryCsv([agg]);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0].split(',')[0]).toBe('scenario');
    expect(lines).toHaveLength(1 + agg.coverage.length);
    const waldLine = lines.find((l) => l.startsWith('A1,wald,k,'));
    expect(waldLine).toBeDefined();
    const cols = waldLine!.split(',');
    // n_trials, available, availability, covered_conditional, coverage_conditional
    expect(cols[3]).toBe('1');
    expect(cols[4]).toBe('1');
    expect(cols[5]).toBe('1');
    expect(cols[6]).toBe('1');
    expect(cols[7]).toBe('1');
  });

  it('escapes commas, quotes and newlines in CSV fields', () => {
    const csv = toCsv(['a', 'b'], [['x,y', 'he said "no"'], ['line\nbreak', 3]]);
    expect(csv).toBe('a,b\n"x,y","he said ""no"""\n"line\nbreak",3\n');
  });
});
