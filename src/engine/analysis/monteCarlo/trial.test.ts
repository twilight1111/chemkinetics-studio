import { describe, expect, it } from 'vitest';
import type { FitResult } from '../../types/fitting';
import type { ExperimentDataset } from '../../types/data';
import type {
  BootstrapInput,
  BootstrapResult,
  ProfileLikelihoodConfig,
  ProfileLikelihoodResult,
} from '../../types/uncertainty';
import { err, ok } from '../../types/errors';
import { fitModel } from '../../fitting';
import { bootstrapUncertainty } from '../../uncertainty/bootstrap';
import { profileLikelihood } from '../../uncertainty/profile';
import { generateDataset, datasetFingerprint } from './dgp';
import { deriveTrialSeeds } from './seeds';
import { geometricGrid } from './scenarios';
import { runTrial, type TrialDeps } from './trial';
import type { McScenario } from './types';

const TIMES = [0, 2, 4, 6, 8, 10, 12, 16, 20];

const SCENARIO: McScenario = {
  id: 'T-FO',
  arm: 'T-FO',
  description: 'unit test FO',
  dataSeedKey: 'T-FO',
  R: 4,
  B: 40,
  includeBca: true,
  runProfile: true,
  bootStream: 'boot',
  dgp: {
    kind: 'fo',
    truth: { k: 0.1 },
    initial: { A: 1, B: 0 },
    times: TIMES,
    observedSpecies: ['A', 'B'],
    noise: { kind: 'absolute', sigma: 0.005 },
    truncate: false,
  },
  fit: { modelId: 'first-order-decay', initialParams: { k: 0.15 }, multiStart: 1 },
  grid: { k: geometricGrid(0.05, 0.2, 21) },
  target: { k: 0.1 },
};

function stripTimings(record: ReturnType<typeof runTrial>): unknown {
  const { timingsMs: _timingsMs, ...rest } = record;
  return rest;
}

describe('MC-I1 one dataset, one fit, four methods', () => {
  it('shares the identical dataset and fit object across all methods', () => {
    const fitCalls: { dataset: ExperimentDataset; result: unknown }[] = [];
    const bootCalls: BootstrapInput[] = [];
    const profileCalls: ProfileLikelihoodConfig[] = [];
    const deps: TrialDeps = {
      fit: (dataset, config) => {
        const result = fitModel(dataset, config);
        fitCalls.push({ dataset, result: result.ok ? result.value : null });
        return result;
      },
      bootstrap: (input) => {
        bootCalls.push(input);
        return bootstrapUncertainty(input);
      },
      profile: (config) => {
        profileCalls.push(config);
        return profileLikelihood(config);
      },
    };

    const record = runTrial(SCENARIO, 3, deps);

    expect(fitCalls).toHaveLength(1);
    expect(bootCalls).toHaveLength(1);
    expect(profileCalls).toHaveLength(1);

    const ds = fitCalls[0].dataset;
    expect(bootCalls[0].dataset).toBe(ds);
    expect(profileCalls[0].dataset).toBe(ds);
    expect(bootCalls[0].fit).toBe(fitCalls[0].result);
    expect(profileCalls[0].fit).toBe(fitCalls[0].result);

    expect(record.fit.status).toBe('ok');
    expect(record.datasetHash).toBe(datasetFingerprint(ds));
    expect(record.bootstrap.status).toBe('completed');
    expect(record.profile.status).toBe('run');
  });

  it('replays identically for the same index (timings excluded)', () => {
    const a = runTrial(SCENARIO, 1);
    const b = runTrial(SCENARIO, 1);
    expect(stripTimings(a)).toEqual(stripTimings(b));
    expect(a.timingsMs.total).toBeGreaterThanOrEqual(0);
  });

  it('datasetHash equals regenerating the trial dataset from its seeds', () => {
    const record = runTrial(SCENARIO, 2);
    const seeds = deriveTrialSeeds(SCENARIO.dataSeedKey, 2, SCENARIO.bootStream);
    expect(record.seeds).toEqual(seeds);
    const ds = generateDataset(SCENARIO.dgp, `${SCENARIO.id}-trial-2`, seeds.data);
    expect(record.datasetHash).toBe(datasetFingerprint(ds));
    expect(record.datasetSummary.nPoints).toBe(TIMES.length);
    expect(record.datasetSummary.nObservations).toBe(TIMES.length * 2);
  });
});

describe('MC-I2 failure propagation', () => {
  it('records a fit engine error and does not run downstream methods', () => {
    let bootCalled = false;
    let profileCalled = false;
    const deps: TrialDeps = {
      fit: () => err('FIT_NO_VALID_OBSERVATIONS', 'no valid observations'),
      bootstrap: (input) => {
        bootCalled = true;
        return bootstrapUncertainty(input);
      },
      profile: (config) => {
        profileCalled = true;
        return profileLikelihood(config);
      },
    };
    const record = runTrial(SCENARIO, 0, deps);
    expect(record.fit.status).toBe('error');
    expect(record.fit.code).toBe('FIT_NO_VALID_OBSERVATIONS');
    expect(record.wald.status).toBe('not-run');
    expect(record.bootstrap.status).toBe('not-run');
    expect(record.bca.status).toBe('not-run');
    expect(record.profile.status).toBe('not-run');
    expect(bootCalled).toBe(false);
    expect(profileCalled).toBe(false);
  });

  it('keeps raw Wald CI but marks it unavailable when the fit is invalid-quality', () => {
    const fit: FitResult = {
      modelId: 'first-order-decay',
      params: { k: 0.1 },
      paramUnits: { k: 's^-1' },
      initialState: { t0: 0, values: { A: 1, B: 0 } },
      boundsUsed: { k: [1e-6, 1e3] },
      residuals: [],
      fittedCurve: { t: [], y: [[], []] },
      metrics: {} as FitResult['metrics'],
      diagnostics: {} as FitResult['diagnostics'],
      uncertainty: {
        params: { k: { standardError: 0.01, ci95: [0.05, 0.15] } },
        conditionNumber: 1,
        rank: 1,
        nFree: 1,
        correlation: { k: { k: 1 } },
        identifiable: true,
        residualVariance: 1e-4,
        assumptions: 'test',
      },
      observations: { used: TIMES.length * 2, excludedMissing: 0 },
      evaluations: 10,
      converged: true,
      quality: { status: 'invalid', trustworthy: false, reasons: ['synthetic'] },
      weightMode: 'ols',
      weightsUsed: [],
      objectiveValue: 1,
      optimization: { method: 'brent', iterations: 0, starts: 1, termination: 'converged' },
      warnings: [],
    };
    const deps: TrialDeps = {
      fit: () => ok(fit),
      bootstrap: () =>
        ok({
          status: 'not-executed',
          notExecutedReason: 'fit-invalid-quality',
          method: 'parametric',
          confidence: 0.95,
          seed: 1,
          nResamples: 0,
          nAttempted: 0,
          nSuccessful: 0,
          nFailed: 0,
          successRate: 0,
          failureCounts: {},
          replicates: [],
          parameters: [],
          correlation: {},
          intervalsReliable: false,
          reliability: { status: 'not-executed', reasons: [] },
        } as unknown as BootstrapResult),
      profile: () =>
        ok({
          parameter: 'k',
          unit: 's^-1',
          estimate: 0.1,
          method: 'ols',
          confidence: 0.95,
          likelihoodRatioCutoff: 3.84,
          intervalStatus: 'closed',
          interval: [0.06, 0.14],
          intervals: [[0.06, 0.14]],
          boundaryLimited: { lower: false, upper: false },
          points: [],
          grid: [],
          profileSse: [],
          likelihoodRatio: [],
          nObservations: 18,
          nuisanceParameterCount: 0,
          baselineObjectiveValue: 1,
          assumptions: 'test',
          warnings: [],
          elapsedMs: 0,
        } as unknown as ProfileLikelihoodResult),
    };

    const record = runTrial(SCENARIO, 0, deps);
    expect(record.fit.status).toBe('invalid-quality');
    const wald = record.wald.params.k;
    expect(wald.ci).not.toBeNull();
    expect(wald.ci).toEqual([0.05, 0.15]);
    expect(wald.available).toBe(false);
    const profile = record.profile.params.k;
    expect(profile.status).toBe('closed');
    expect(profile.interval).toEqual([0.06, 0.14]);
    expect(profile.available).toBe(false);
    expect(profile.boundLimitedCovered).toBeNull();
  });
});

describe('MC-I3 joint records', () => {
  it('produces a Wald chi-2 ellipse and a simultaneous-marginal rectangle', () => {
    const rfo: McScenario = {
      id: 'T-RFO',
      arm: 'T-RFO',
      description: 'unit test RFO joint',
      dataSeedKey: 'T-RFO',
      R: 2,
      B: 30,
      includeBca: false,
      runProfile: false,
      bootStream: 'boot',
      dgp: {
        kind: 'rfo',
        truth: { kf: 0.5, kr: 0.05 },
        initial: { A: 1, B: 0 },
        times: [0, 1, 2, 5, 10, 20, 40],
        observedSpecies: ['A', 'B'],
        noise: { kind: 'absolute', sigma: 0.01 },
        truncate: false,
      },
      fit: {
        modelId: 'reversible-first-order',
        initialParams: { kf: 0.3, kr: 0.1 },
        multiStart: 1,
        weights: {
          mode: 'wls',
          bySpecies: {
            A: { kind: 'absolute', sigma: 0.01 },
            B: { kind: 'absolute', sigma: 0.01 },
          },
        },
      },
      grid: {},
      target: { kf: 0.5, kr: 0.05 },
      jointParams: ['kf', 'kr'],
    };
    const record = runTrial(rfo, 0);
    expect(record.fit.status).toBe('ok');
    expect(record.wald.joint).not.toBeNull();
    expect(record.wald.joint!.cutoff).toBeCloseTo(5.991464547107979, 12);
    expect(typeof record.wald.joint!.quadratic).toBe('number');
    expect(record.jointRectangle).not.toBeNull();
    expect(record.jointRectangle!.available).toBe(true);
    expect(record.profile.status).toBe('not-run');
  });
});
