import { describe, expect, it } from 'vitest';
import {
  coverageAssociation,
  independenceDiagnostic,
  summarizeJackknife,
  type CoverageAssociationRow,
  type JackknifeTrialDetail,
} from './jackknifeDiag';

function detail(
  trialIndex: number,
  failures: JackknifeTrialDetail['failures'],
  attempts = 4,
): JackknifeTrialDetail {
  return {
    trialIndex,
    attempts,
    failed: failures.length,
    boundHitObservations: failures.filter((f) => f.boundHit).length,
    failures,
    bcaStatus: failures.length === 0 ? 'ok' : 'rejected',
  };
}

function failure(
  index: number,
  t: number,
  species: string,
  reason = 'not-converged',
): JackknifeTrialDetail['failures'][number] {
  return {
    index,
    t,
    species,
    reason,
    converged: reason !== 'not-converged',
    qualityStatus: null,
    boundHit: false,
    boundHitParams: [],
  };
}

describe('summarizeJackknife', () => {
  it('counts attempts, failures, distribution, reasons and deletion points', () => {
    const summary = summarizeJackknife(
      [
        detail(0, []),
        detail(1, [failure(1, 3, 'A')]),
        detail(2, [failure(1, 3, 'A'), failure(3, 6, 'B', 'bound-hit')]),
      ],
      4,
    );
    expect(summary.nTrials).toBe(3);
    expect(summary.nObservations).toBe(4);
    expect(summary.attemptsTotal).toBe(12);
    expect(summary.failuresTotal).toBe(3);
    expect(summary.q).toBeCloseTo(0.25, 12);
    expect(summary.distribution).toEqual({ zero: 1, one: 1, two: 1, threePlus: 0 });
    expect(summary.failureReasons).toEqual({ 'not-converged': 2, 'bound-hit': 1 });
    expect(summary.distinctFailedPoints).toBe(2);
    expect(summary.maxPointFailures).toBe(2);
    expect(summary.maxPointKey).toBe('A@3');
    const a3 = summary.deletionPoints.find((p) => p.key === 'A@3');
    expect(a3).toMatchObject({ attempts: 3, failures: 2, trialsAffected: 2 });
  });

  it('buckets three or more failures together', () => {
    const summary = summarizeJackknife(
      [
        detail(0, [
          failure(0, 0, 'A'),
          failure(1, 1, 'A'),
          failure(2, 2, 'A'),
          failure(3, 3, 'A'),
        ]),
      ],
      4,
    );
    expect(summary.distribution.threePlus).toBe(1);
    expect(summary.failuresTotal).toBe(4);
  });

  it('reports an empty failure set safely', () => {
    const summary = summarizeJackknife([detail(0, []), detail(1, [])], 4);
    expect(summary.failuresTotal).toBe(0);
    expect(summary.q).toBe(0);
    expect(summary.distinctFailedPoints).toBe(0);
    expect(summary.maxPointKey).toBeNull();
  });
});

describe('independenceDiagnostic', () => {
  it('compares (1-q)^n with the observed Clopper-Pearson interval', () => {
    const diag = independenceDiagnostic({
      nTrials: 100,
      nObservations: 4,
      failuresTotal: 40,
      available: 66,
    });
    expect(diag.attemptsTotal).toBe(400);
    expect(diag.q).toBeCloseTo(0.1, 12);
    expect(diag.predictedAvailability).toBeCloseTo(0.9 ** 4, 12);
    expect(diag.observedAvailability).toBeCloseTo(0.66, 12);
    expect(diag.observedCp).not.toBeNull();
    expect(diag.predictedInsideCp).toBe(true);
    expect(diag.observedMinusPredicted).toBeCloseTo(0.66 - 0.6561, 12);
    expect(diag.expectedDistribution.zero).toBeCloseTo(65.61, 9);
    expect(diag.expectedDistribution.one).toBeCloseTo(29.16, 9);
    expect(diag.expectedDistribution.two).toBeCloseTo(4.86, 9);
    expect(diag.expectedDistribution.threePlus).toBeCloseTo(0.37, 9);
  });

  it('flags a predicted value outside the observed interval', () => {
    const diag = independenceDiagnostic({
      nTrials: 200,
      nObservations: 42,
      failuresTotal: 0,
      available: 60,
    });
    expect(diag.q).toBe(0);
    expect(diag.predictedAvailability).toBe(1);
    expect(diag.predictedInsideCp).toBe(false);
  });

  it('handles zero attempts without NaN', () => {
    const diag = independenceDiagnostic({
      nTrials: 0,
      nObservations: 0,
      failuresTotal: 0,
      available: 0,
    });
    expect(diag.q).toBe(0);
    expect(diag.predictedAvailability).toBe(1);
    expect(diag.observedAvailability).toBe(0);
    expect(diag.observedCp).toBeNull();
  });
});

describe('coverageAssociation', () => {
  const rows: CoverageAssociationRow[] = [
    {
      bcaAvailable: true,
      bcaCovered: true,
      percentileCovered: true,
      absEstimateError: 0.001,
      waldSe: 0.002,
      conditionNumber: 10,
      residualVariance: 1e-4,
      objectiveValue: 0.02,
    },
    {
      bcaAvailable: true,
      bcaCovered: false,
      percentileCovered: false,
      absEstimateError: 0.004,
      waldSe: 0.003,
      conditionNumber: 30,
      residualVariance: 2e-4,
      objectiveValue: 0.04,
    },
    {
      bcaAvailable: false,
      bcaCovered: false,
      percentileCovered: true,
      absEstimateError: 0.009,
      waldSe: 0.005,
      conditionNumber: 90,
      residualVariance: 5e-4,
      objectiveValue: 0.1,
    },
    {
      bcaAvailable: false,
      bcaCovered: false,
      percentileCovered: false,
      absEstimateError: null,
      waldSe: null,
      conditionNumber: null,
      residualVariance: null,
      objectiveValue: null,
    },
  ];

  it('keeps the unconditional denominator at all trials', () => {
    const result = coverageAssociation(rows);
    expect(result.bca.available).toBe(2);
    expect(result.bca.coveredAvailable).toBe(1);
    expect(result.bca.conditional).toBeCloseTo(0.5, 12);
    expect(result.bca.unconditional).toBeCloseTo(0.25, 12);
  });

  it('splits percentile coverage by BCa availability', () => {
    const result = coverageAssociation(rows);
    expect(result.percentile.overall).toBeCloseTo(0.5, 12);
    expect(result.percentile.onBcaAvailable).toEqual({ n: 2, covered: 1, rate: 0.5 });
    expect(result.percentile.onBcaUnavailable).toEqual({ n: 2, covered: 1, rate: 0.5 });
  });

  it('summarizes difficulty metrics and skips non-finite values', () => {
    const result = coverageAssociation(rows);
    expect(result.difficulty.bcaAvailable.medianAbsError).toBeCloseTo(0.0025, 12);
    expect(result.difficulty.bcaUnavailable.medianAbsError).toBeCloseTo(0.009, 12);
    expect(result.difficulty.bcaUnavailable.medianConditionNumber).toBeCloseTo(90, 12);
    expect(result.difficulty.bcaUnavailable.n).toBe(2);
  });

  it('handles all-unavailable rows without NaN', () => {
    const result = coverageAssociation(rows.map((r) => ({ ...r, bcaAvailable: false })));
    expect(result.bca.conditional).toBeNull();
    expect(result.bca.unconditional).toBe(0);
    expect(result.percentile.onBcaAvailable.rate).toBeNull();
  });
});
