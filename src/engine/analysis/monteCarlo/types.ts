import type { SpeciesId } from '../../types/data';
import type { WeightConfig } from '../../types/fitting';
import type { ProfileIntervalStatus } from '../../types/uncertainty';
import type { SeedStream } from './seeds';

/**
 * Monte Carlo coverage study types. This module is offline research code: it
 * never feeds the UI or production fitting paths. All randomness is derived
 * from explicit seeds (see seeds.ts); trial records are deterministic except
 * for the timingsMs block.
 */

export type DgpKind = 'fo' | 'cfo' | 'rfo';

export type NoiseSpec =
  | { kind: 'absolute'; sigma: number }
  | { kind: 'relative'; relSigma: number };

/** Independent closed-form data-generating process (not the engine model). */
export interface DgpSpec {
  kind: DgpKind;
  /** True kinetic parameters, keyed by model parameter id. */
  truth: Record<string, number>;
  /** True initial concentrations, keyed by species id (all model species). */
  initial: Record<SpeciesId, number>;
  /** Observation times in seconds (absolute, ascending). */
  times: number[];
  /** Species that are observed; other model species stay unobserved. */
  observedSpecies: SpeciesId[];
  noise: NoiseSpec;
  /** true = clamp noisy values at zero (S11 only); main experiments keep negatives. */
  truncate: boolean;
}

/** Fit setup shared by every trial of a scenario. */
export interface McFitSpec {
  modelId: string;
  /** Data-independent starting values; omitted = engine/model defaults. */
  initialParams?: Record<string, number>;
  bounds?: Record<string, [number, number]>;
  weights?: WeightConfig;
  multiStart: number;
}

export interface McScenario {
  id: string;
  /** Arm identifier for reporting (equals id unless a sensitivity arm shares data). */
  arm: string;
  description: string;
  /** Seed-key used for the data stream; S9/S10/S11 reuse 'S1' datasets. */
  dataSeedKey: string;
  /** Number of independent datasets. */
  R: number;
  /** Bootstrap replicates per dataset. */
  B: number;
  includeBca: boolean;
  runProfile: boolean;
  bootStream: SeedStream;
  dgp: DgpSpec;
  fit: McFitSpec;
  /** Profile grid per free parameter (fixed, data-independent, within bounds). */
  grid: Record<string, number[]>;
  /** Coverage targets per parameter (equal to dgp.truth except the S8 pseudo-truth). */
  target: Record<string, number>;
  /** Two-parameter scenarios request the secondary joint analysis. */
  jointParams?: [string, string];
  /** S8 only: deterministic pseudo-true value and its independent grid check. */
  pseudoTruth?: {
    parameter: string;
    value: number;
    method: string;
    gridBest: number;
    relativeGridGap: number;
    engineFitOk: boolean;
  };
}

export interface SeedTriple {
  data: number;
  boot: number;
  opt: number;
}

export type FitStatus = 'ok' | 'error' | 'not-converged' | 'invalid-quality';

export interface WaldParamRecord {
  available: boolean;
  ci: [number | null, number | null] | null;
  se: number | null;
  covered: boolean;
  nullLower: boolean;
  nullUpper: boolean;
  exitsBounds: boolean;
}

export interface JointWaldRecord {
  available: boolean;
  covered: boolean;
  quadratic: number | null;
  cutoff: number;
}

export interface BootstrapParamRecord {
  available: boolean;
  ci: [number, number] | null;
  se: number | null;
  bias: number | null;
  boundHitRate: number;
  covered: boolean;
}

export interface BcaParamRecord {
  status: 'ok' | 'rejected' | 'not-attempted';
  available: boolean;
  ci: [number, number] | null;
  z0: number | null;
  acceleration: number | null;
  rejectionReasons: string[];
  covered: boolean;
}

export interface ProfileParamRecord {
  status: ProfileIntervalStatus | 'error' | 'not-run';
  code: string | null;
  interval: [number, number] | null;
  boundaryLower: boolean;
  boundaryUpper: boolean;
  /** Two-sided coverage; only defined for status 'closed'. */
  covered: boolean;
  available: boolean;
  /** Coverage of a bound-limited interval (secondary, never in the primary denominator). */
  boundLimitedCovered: boolean | null;
  nPoints: number;
  nFailedPoints: number;
}

export interface MCFitRecord {
  status: FitStatus;
  code: string | null;
  converged: boolean;
  termination: string | null;
  iterations: number | null;
  evaluations: number | null;
  starts: number | null;
  qualityStatus: string | null;
  identifiable: boolean | null;
  conditionNumber: number | null;
  rank: number | null;
  nFree: number | null;
  residualVariance: number | null;
  params: Record<string, number> | null;
  objectiveValue: number | null;
}

export interface MCBootstrapRecord {
  status: 'completed' | 'not-executed' | 'error' | 'not-run';
  reason: string | null;
  code: string | null;
  nAttempted: number;
  nSuccessful: number;
  nFailed: number;
  successRate: number | null;
  failureCounts: Record<string, number>;
  intervalsReliable: boolean | null;
  reliabilityStatus: string | null;
  reliabilityReasons: string[];
  maxBoundHitRate: number | null;
  params: Record<string, BootstrapParamRecord>;
}

export interface MCBcaRecord {
  status: 'ok' | 'rejected' | 'not-attempted' | 'not-run';
  params: Record<string, BcaParamRecord>;
  jackknife: {
    available: boolean;
    valid: boolean | null;
    nObservations: number | null;
    nFailed: number | null;
    boundHitObservations: number | null;
  } | null;
}

export interface MCProfileRecord {
  status: 'run' | 'not-run' | 'error';
  code: string | null;
  params: Record<string, ProfileParamRecord>;
}

export interface MCTrialRecord {
  trialIndex: number;
  scenarioId: string;
  arm: string;
  dataSeedKey: string;
  seeds: SeedTriple;
  datasetHash: string;
  datasetSummary: {
    nPoints: number;
    nObservations: number;
    minObserved: number;
    maxObserved: number;
    anyNegative: boolean;
    truncated: boolean;
  };
  fit: MCFitRecord;
  wald: {
    status: 'available' | 'unavailable' | 'not-run';
    params: Record<string, WaldParamRecord>;
    joint: JointWaldRecord | null;
  };
  bootstrap: MCBootstrapRecord;
  bca: MCBcaRecord;
  profile: MCProfileRecord;
  jointRectangle: { available: boolean; covered: boolean } | null;
  /** Metadata only; excluded from determinism comparisons. */
  timingsMs: Record<string, number>;
}

export type CoverageMethod =
  | 'wald'
  | 'percentile'
  | 'bca'
  | 'profile-closed'
  | 'profile-bound-limited';

export interface CoverageCell {
  scenarioId: string;
  method: CoverageMethod;
  parameter: string;
  nTrials: number;
  available: number;
  availability: number;
  coveredAvailable: number;
  coverageConditional: number | null;
  cpConditional: [number, number] | null;
  mcseConditional: number | null;
  coveredUnconditional: number;
  coverageUnconditional: number;
  cpUnconditional: [number, number] | null;
  mcseUnconditional: number;
  meanWidth: number | null;
  medianWidth: number | null;
  widthCount: number;
  nullEndpointCount: number;
}

export interface JointCell {
  kind: 'wald-chi2-ellipse' | 'simultaneous-marginal-rectangle';
  nTrials: number;
  available: number;
  availability: number;
  coveredAvailable: number;
  coverageConditional: number | null;
  cpConditional: [number, number] | null;
  coveredUnconditional: number;
  coverageUnconditional: number;
  cpUnconditional: [number, number] | null;
}

export interface FitCounts {
  valid: number;
  error: number;
  notConverged: number;
  invalidQuality: number;
  notIdentifiable: number;
  validRate: number;
  errorCodes: Record<string, number>;
}

export interface BootstrapCounts {
  completed: number;
  notExecuted: number;
  error: number;
  notRun: number;
  meanSuccessRate: number | null;
  failureCounts: Record<string, number>;
  reliability: Record<string, number>;
}

export interface BcaCounts {
  ok: number;
  rejected: number;
  notAttempted: number;
  notRun: number;
  rejectionReasons: Record<string, number>;
  jackknifeInvalid: number;
  meanZ0: number | null;
  meanAcceleration: number | null;
  medianZ0: number | null;
  medianAcceleration: number | null;
}

export interface ProfileCounts {
  statusCounts: Record<string, number>;
  closedCovered: number;
  boundLimitedCovered: number;
}

export interface MCAggregate {
  scenarioId: string;
  arm: string;
  nTrials: number;
  targets: Record<string, number>;
  fit: FitCounts;
  bootstrap: BootstrapCounts;
  bca: BcaCounts;
  profile: ProfileCounts;
  coverage: CoverageCell[];
  joint: JointCell[];
  seRatio: Record<string, { median: number | null; count: number }>;
  accounting: { ok: boolean; violations: string[] };
}

export interface FailureRow {
  scenarioId: string;
  trialIndex: number;
  layer: 'fit' | 'bootstrap' | 'bca' | 'profile';
  method: string;
  parameter: string;
  reason: string;
}
