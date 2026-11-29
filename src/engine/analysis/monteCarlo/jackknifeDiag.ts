import { clopperPearson, median } from './stats';

/**
 * Post-hoc diagnostics for BCa availability in the Monte Carlo study. These
 * functions only aggregate already-recorded facts: they never re-define the
 * frozen jackknife validity rule (D8), never drop failed deletions, and never
 * remove trials from a coverage denominator. The independence model below is a
 * diagnostic comparison, not a proof of independence.
 */

export interface JackknifeFailureDetail {
  /** Index into fit.residuals (observation enumeration order). */
  index: number;
  t: number;
  species: string;
  /** JackknifeFailureReason, or the engine error code for a fit error. */
  reason: string;
  converged: boolean;
  qualityStatus: string | null;
  boundHit: boolean;
  boundHitParams: string[];
}

export interface JackknifeTrialDetail {
  trialIndex: number;
  attempts: number;
  failed: number;
  boundHitObservations: number;
  failures: JackknifeFailureDetail[];
  /** BCa state for the (single) target parameter of this scenario. */
  bcaStatus: string;
}

export interface DeletionPoint {
  key: string;
  species: string;
  t: number;
  /** Every trial deletes this observation once, so attempts = nTrials. */
  attempts: number;
  failures: number;
  trialsAffected: number;
}

export interface JackknifeFailureSummary {
  nTrials: number;
  nObservations: number;
  attemptsTotal: number;
  failuresTotal: number;
  q: number;
  distribution: { zero: number; one: number; two: number; threePlus: number };
  failureReasons: Record<string, number>;
  deletionPoints: DeletionPoint[];
  distinctFailedPoints: number;
  maxPointFailures: number;
  maxPointKey: string | null;
  boundHitObservationsTotal: number;
}

export function summarizeJackknife(
  details: readonly JackknifeTrialDetail[],
  nObservations: number,
): JackknifeFailureSummary {
  const distribution = { zero: 0, one: 0, two: 0, threePlus: 0 };
  const failureReasons: Record<string, number> = {};
  const pointMap = new Map<
    string,
    { species: string; t: number; trials: Set<number>; failures: number }
  >();
  let attemptsTotal = 0;
  let failuresTotal = 0;
  let boundHitObservationsTotal = 0;

  for (const trial of details) {
    attemptsTotal += trial.attempts;
    failuresTotal += trial.failed;
    boundHitObservationsTotal += trial.boundHitObservations;
    if (trial.failed === 0) distribution.zero++;
    else if (trial.failed === 1) distribution.one++;
    else if (trial.failed === 2) distribution.two++;
    else distribution.threePlus++;
    for (const f of trial.failures) {
      failureReasons[f.reason] = (failureReasons[f.reason] ?? 0) + 1;
      const key = `${f.species}@${f.t}`;
      let entry = pointMap.get(key);
      if (!entry) {
        entry = { species: f.species, t: f.t, trials: new Set<number>(), failures: 0 };
        pointMap.set(key, entry);
      }
      entry.trials.add(trial.trialIndex);
      entry.failures++;
    }
  }

  const deletionPoints: DeletionPoint[] = [...pointMap.entries()].map(([key, v]) => ({
    key,
    species: v.species,
    t: v.t,
    attempts: details.length,
    failures: v.failures,
    trialsAffected: v.trials.size,
  }));
  deletionPoints.sort(
    (a, b) => b.failures - a.failures || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  const max = deletionPoints[0];
  return {
    nTrials: details.length,
    nObservations,
    attemptsTotal,
    failuresTotal,
    q: attemptsTotal > 0 ? failuresTotal / attemptsTotal : 0,
    distribution,
    failureReasons,
    deletionPoints,
    distinctFailedPoints: deletionPoints.length,
    maxPointFailures: max ? max.failures : 0,
    maxPointKey: max ? max.key : null,
    boundHitObservationsTotal,
  };
}

export interface IndependenceDiagnostic {
  nTrials: number;
  nObservations: number;
  attemptsTotal: number;
  failuresTotal: number;
  q: number;
  predictedAvailability: number;
  observedAvailable: number;
  observedAvailability: number;
  observedCp: [number, number] | null;
  predictedInsideCp: boolean;
  observedMinusPredicted: number;
  /** Trial counts by failure number expected under Binomial(nObservations, q). */
  expectedDistribution: { zero: number; one: number; two: number; threePlus: number };
}

function binomialBucketCounts(
  n: number,
  q: number,
): { zero: number; one: number; two: number; threePlus: number } {
  if (n <= 0 || q <= 0) return { zero: 1, one: 0, two: 0, threePlus: 0 };
  if (q >= 1) {
    return { zero: 0, one: n === 1 ? 1 : 0, two: n === 2 ? 1 : 0, threePlus: n >= 3 ? 1 : 0 };
  }
  const p0 = Math.pow(1 - q, n);
  const out = { zero: p0, one: 0, two: 0, threePlus: 0 };
  let p = p0;
  let cumulative = p0;
  for (let k = 0; k < 2 && k < n; k++) {
    // p_{k+1} / p_k = ((n-k)/(k+1)) * q/(1-q).
    p *= ((n - k) / (k + 1)) * (q / (1 - q));
    cumulative += p;
    if (k === 0) out.one = p;
    else out.two = p;
  }
  out.threePlus = Math.max(0, 1 - cumulative);
  return out;
}

/**
 * Independent-failure model P(BCa available) = (1-q)^n. The model is reported
 * next to the observed Clopper–Pearson interval so a mismatch can be seen, but
 * it is not evidence of independence: deletions within one trial and trials of
 * one scenario can share causes.
 */
export function independenceDiagnostic(args: {
  nTrials: number;
  nObservations: number;
  failuresTotal: number;
  available: number;
}): IndependenceDiagnostic {
  const attemptsTotal = args.nTrials * args.nObservations;
  const q = attemptsTotal > 0 ? args.failuresTotal / attemptsTotal : 0;
  const predictedAvailability = Math.pow(1 - q, args.nObservations);
  const observedAvailability = args.nTrials > 0 ? args.available / args.nTrials : 0;
  const cp = clopperPearson(args.available, args.nTrials);
  const bucket = binomialBucketCounts(args.nObservations, q);
  return {
    nTrials: args.nTrials,
    nObservations: args.nObservations,
    attemptsTotal,
    failuresTotal: args.failuresTotal,
    q,
    predictedAvailability,
    observedAvailable: args.available,
    observedAvailability,
    observedCp: cp ? [cp.lo, cp.hi] : null,
    predictedInsideCp: cp ? predictedAvailability >= cp.lo && predictedAvailability <= cp.hi : false,
    observedMinusPredicted: observedAvailability - predictedAvailability,
    expectedDistribution: {
      zero: bucket.zero * args.nTrials,
      one: bucket.one * args.nTrials,
      two: bucket.two * args.nTrials,
      threePlus: bucket.threePlus * args.nTrials,
    },
  };
}

export interface CoverageAssociationRow {
  bcaAvailable: boolean;
  bcaCovered: boolean;
  percentileCovered: boolean;
  absEstimateError: number | null;
  waldSe: number | null;
  conditionNumber: number | null;
  residualVariance: number | null;
  objectiveValue: number | null;
}

interface GroupStats {
  n: number;
  medianAbsError: number | null;
  medianWaldSe: number | null;
  medianConditionNumber: number | null;
  medianResidualVariance: number | null;
  medianObjectiveValue: number | null;
}

function groupStats(rows: readonly CoverageAssociationRow[]): GroupStats {
  const finite = (v: number | null): v is number => v !== null && Number.isFinite(v);
  return {
    n: rows.length,
    medianAbsError: median(rows.map((r) => r.absEstimateError).filter(finite)),
    medianWaldSe: median(rows.map((r) => r.waldSe).filter(finite)),
    medianConditionNumber: median(rows.map((r) => r.conditionNumber).filter(finite)),
    medianResidualVariance: median(rows.map((r) => r.residualVariance).filter(finite)),
    medianObjectiveValue: median(rows.map((r) => r.objectiveValue).filter(finite)),
  };
}

export interface CoverageAssociation {
  bca: {
    available: number;
    coveredAvailable: number;
    conditional: number | null;
    unconditional: number;
  };
  percentile: {
    overall: number | null;
    onBcaUnavailable: { n: number; covered: number; rate: number | null };
    onBcaAvailable: { n: number; covered: number; rate: number | null };
  };
  difficulty: { bcaAvailable: GroupStats; bcaUnavailable: GroupStats };
}

/** Coverage split by BCa availability; the unconditional denominator is all rows. */
export function coverageAssociation(
  rows: readonly CoverageAssociationRow[],
): CoverageAssociation {
  const n = rows.length;
  const available = rows.filter((r) => r.bcaAvailable);
  const unavailable = rows.filter((r) => !r.bcaAvailable);
  const coveredAvailable = available.filter((r) => r.bcaCovered).length;
  const coveredPercentile = (subset: readonly CoverageAssociationRow[]) =>
    subset.filter((r) => r.percentileCovered).length;
  return {
    bca: {
      available: available.length,
      coveredAvailable,
      conditional: available.length > 0 ? coveredAvailable / available.length : null,
      unconditional: n > 0 ? coveredAvailable / n : 0,
    },
    percentile: {
      overall: n > 0 ? coveredPercentile(rows) / n : null,
      onBcaUnavailable: {
        n: unavailable.length,
        covered: coveredPercentile(unavailable),
        rate: unavailable.length > 0 ? coveredPercentile(unavailable) / unavailable.length : null,
      },
      onBcaAvailable: {
        n: available.length,
        covered: coveredPercentile(available),
        rate: available.length > 0 ? coveredPercentile(available) / available.length : null,
      },
    },
    difficulty: {
      bcaAvailable: groupStats(available),
      bcaUnavailable: groupStats(unavailable),
    },
  };
}
