import { describe, expect, it } from 'vitest';
import { aggregateScenario } from './aggregate';
import { auditScenario, crossCheckAggregate } from './audit';
import { datasetFingerprint, generateDataset } from './dgp';
import { deriveTrialSeeds } from './seeds';
import type { McScenario, MCTrialRecord } from './types';

const spec: McScenario = {
  id: 'T1',
  arm: 'T1',
  description: 'audit fixture',
  dataSeedKey: 'T1',
  R: 2,
  B: 10,
  includeBca: true,
  runProfile: true,
  bootStream: 'boot',
  dgp: {
    kind: 'fo',
    truth: { k: 0.1 },
    initial: { A: 1, B: 0 },
    times: [0, 3, 6],
    observedSpecies: ['A', 'B'],
    noise: { kind: 'absolute', sigma: 0.01 },
    truncate: false,
  },
  fit: { modelId: 'first-order-decay', initialParams: { k: 0.15 }, multiStart: 1 },
  grid: { k: [0.05, 0.1, 0.2] },
  target: { k: 0.1 },
};

function record(index: number): MCTrialRecord {
  const seeds = deriveTrialSeeds(spec.dataSeedKey, index, spec.bootStream);
  const dataset = generateDataset(spec.dgp, `${spec.id}-trial-${index}`, seeds.data);
  let min = Infinity;
  let max = -Infinity;
  let nObs = 0;
  for (const pt of dataset.points) {
    for (const sp of dataset.species) {
      const v = pt.concentrations[sp];
      if (v === undefined) continue;
      nObs++;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  }
  return {
    trialIndex: index,
    scenarioId: spec.id,
    arm: spec.arm,
    dataSeedKey: spec.dataSeedKey,
    seeds,
    datasetHash: datasetFingerprint(dataset),
    datasetSummary: {
      nPoints: dataset.points.length,
      nObservations: nObs,
      minObserved: min,
      maxObserved: max,
      anyNegative: min < 0,
      truncated: false,
    },
    fit: {
      status: 'ok',
      code: null,
      converged: true,
      termination: 'converged',
      iterations: 6,
      evaluations: 24,
      starts: 1,
      qualityStatus: 'ok',
      identifiable: true,
      conditionNumber: 5,
      rank: 1,
      nFree: 1,
      residualVariance: 1e-4,
      params: { k: 0.1 },
      objectiveValue: 1e-3,
    },
    wald: {
      status: 'available',
      params: {
        k: {
          available: true,
          ci: [0.08, 0.12],
          se: 0.01,
          covered: true,
          nullLower: false,
          nullUpper: false,
          exitsBounds: false,
        },
      },
      joint: null,
    },
    bootstrap: {
      status: 'completed',
      reason: null,
      code: null,
      nAttempted: 10,
      nSuccessful: 10,
      nFailed: 0,
      successRate: 1,
      failureCounts: {},
      intervalsReliable: true,
      reliabilityStatus: 'reliable',
      reliabilityReasons: [],
      maxBoundHitRate: 0,
      params: {
        k: { available: true, ci: [0.08, 0.12], se: 0.01, bias: 0, boundHitRate: 0, covered: true },
      },
    },
    bca: {
      status: 'ok',
      params: {
        k: {
          status: 'ok',
          available: true,
          ci: [0.08, 0.12],
          z0: 0,
          acceleration: 0,
          rejectionReasons: [],
          covered: true,
        },
      },
      jackknife: { available: true, valid: true, nObservations: nObs, nFailed: 0, boundHitObservations: 0 },
    },
    profile: {
      status: 'run',
      code: null,
      params: {
        k: {
          status: 'closed',
          code: null,
          interval: [0.08, 0.12],
          boundaryLower: false,
          boundaryUpper: false,
          covered: true,
          available: true,
          boundLimitedCovered: null,
          nPoints: 11,
          nFailedPoints: 0,
        },
      },
    },
    jointRectangle: null,
    timingsMs: { fit: 1.5, bootstrap: 2 },
  };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe('MC independent audit', () => {
  it('accepts a clean scenario and agrees with the aggregate', () => {
    const records = [record(0), record(1)];
    const audit = auditScenario(spec, records);
    expect(audit.issues).toEqual([]);
    expect(audit.ok).toBe(true);
    expect(audit.checks['A-trial-ids']).toBe(true);
    expect(audit.checks['C-dataset-and-params']).toBe(true);
    expect(audit.checks['E-bca-rejections-separate']).toBe(true);
    expect(audit.checks['F-profile-statuses-separate']).toBe(true);

    const agg = aggregateScenario(spec, records);
    expect(crossCheckAggregate(spec, records, agg)).toEqual([]);
    for (const cell of agg.coverage) {
      if (cell.coverageConditional !== null) {
        expect(cell.coverageUnconditional).toBeCloseTo(
          cell.availability * cell.coverageConditional,
          12,
        );
      }
    }
  });

  it('detects a tampered dataset hash', () => {
    const records = [record(0), record(1)];
    records[1].datasetHash = 'deadbeefdeadbeef';
    const audit = auditScenario(spec, records);
    expect(audit.checks['C-dataset-and-params']).toBe(false);
    expect(audit.issues.some((i) => i.code === 'dataset-mismatch')).toBe(true);
  });

  it('detects duplicate or reordered trial identities', () => {
    const records = [record(0), record(1)];
    const swapped = [records[1], records[0]];
    const audit = auditScenario(spec, swapped);
    expect(audit.checks['A-trial-ids']).toBe(false);
  });

  it('detects an incomplete run against the pre-registered R', () => {
    const audit = auditScenario(spec, [record(0)]);
    expect(audit.checks['B-complete-R']).toBe(false);
    expect(audit.issues.some((i) => i.code === 'incomplete')).toBe(true);
  });

  it('rejects a BCa rejection marked available', () => {
    const records = [record(0), record(1)];
    records[0].bca.params.k.status = 'rejected';
    records[0].bca.params.k.rejectionReasons = ['jackknife-failure'];
    records[0].bca.params.k.available = true;
    records[0].bca.params.k.ci = null;
    const audit = auditScenario(spec, records);
    expect(audit.checks['E-bca-rejections-separate']).toBe(false);
  });

  it('rejects a bound-limited profile marked as closed', () => {
    const records = [record(0), record(1)];
    records[0].profile.params.k.boundLimitedCovered = true;
    const audit = auditScenario(spec, records);
    expect(audit.checks['F-profile-statuses-separate']).toBe(false);
  });

  it('flags NaN/Infinity anywhere in a record', () => {
    const records = [record(0), record(1)];
    records[0].fit.params!.k = Number.NaN;
    const audit = auditScenario(spec, records);
    expect(audit.checks['G-finite-numbers']).toBe(false);
    expect(audit.issues.some((i) => i.code === 'non-finite')).toBe(true);
  });

  it('detects an aggregate identity or denominator violation', () => {
    const records = [record(0), record(1)];
    const agg = aggregateScenario(spec, records);
    const broken = clone(agg);
    broken.coverage[0].coverageUnconditional += 0.01;
    const issues = crossCheckAggregate(spec, records, broken);
    expect(issues.some((i) => i.code === 'identity')).toBe(true);

    const broken2 = clone(agg);
    broken2.coverage[0].available += 1;
    const issues2 = crossCheckAggregate(spec, records, broken2);
    expect(issues2.some((i) => i.code === 'cell-available')).toBe(true);

    const broken3 = clone(agg);
    broken3.coverage[0].availability += 0.1;
    const issues3 = crossCheckAggregate(spec, records, broken3);
    expect(issues3.some((i) => i.code === 'cell-availability')).toBe(true);
  });

  it('counts unavailable intervals in the unconditional denominator', () => {
    const records = [record(0), record(1)];
    records[1].wald.params.k.available = false;
    records[1].wald.params.k.covered = false;
    records[1].wald.params.k.ci = null;
    records[1].wald.params.k.nullLower = true;
    const agg = aggregateScenario(spec, records);
    const cell = agg.coverage.find((c) => c.method === 'wald' && c.parameter === 'k')!;
    expect(cell.nTrials).toBe(2);
    expect(cell.available).toBe(1);
    expect(cell.coverageConditional).toBe(1);
    expect(cell.coverageUnconditional).toBe(0.5);
    expect(cell.coverageUnconditional).toBeCloseTo(
      cell.availability * (cell.coverageConditional ?? Number.NaN),
      12,
    );
    expect(crossCheckAggregate(spec, records, agg)).toEqual([]);
  });
});
