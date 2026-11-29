import { fitModel } from '../../fitting';
import { bootstrapUncertainty } from '../../uncertainty/bootstrap';
import { profileLikelihood } from '../../uncertainty/profile';
import { getModel } from '../../models/registry';
import type { ExperimentDataset, InitialState } from '../../types/data';
import type { FitConfig, FitResult } from '../../types/fitting';
import type { ProfileLikelihoodResult } from '../../types/uncertainty';
import { datasetFingerprint, generateDataset } from './dgp';
import { deriveTrialSeeds } from './seeds';
import type {
  BcaParamRecord,
  BootstrapParamRecord,
  JointWaldRecord,
  MCBcaRecord,
  MCBootstrapRecord,
  MCProfileRecord,
  MCTrialRecord,
  McScenario,
  ProfileParamRecord,
  WaldParamRecord,
} from './types';

/** Chi-square(2) 95% cutoff: -2 ln(0.05). */
export const CHI2_2_95 = -2 * Math.log(0.05);

export interface TrialDeps {
  fit: typeof fitModel;
  bootstrap: typeof bootstrapUncertainty;
  profile: typeof profileLikelihood;
}

const DEFAULT_DEPS: TrialDeps = {
  fit: fitModel,
  bootstrap: bootstrapUncertainty,
  profile: profileLikelihood,
};

type NumericInterval = [number | null, number | null];

function coversEndpointInterval(ci: NumericInterval, truth: number): boolean {
  return (ci[0] === null || truth >= ci[0]) && (ci[1] === null || truth <= ci[1]);
}

function coversFiniteInterval(ci: [number, number], truth: number): boolean {
  return truth >= ci[0] && truth <= ci[1];
}

function isFiniteInterval(ci: [number, number] | null): ci is [number, number] {
  return ci !== null && Number.isFinite(ci[0]) && Number.isFinite(ci[1]);
}

function initialStates(spec: McScenario): InitialState {
  return { t0: 0, values: { ...spec.dgp.initial } };
}

function fitConfig(spec: McScenario, optSeed: number): FitConfig {
  return {
    modelId: spec.fit.modelId,
    initialState: initialStates(spec),
    bounds: spec.fit.bounds,
    weights: spec.fit.weights,
    optimizer: {
      initialParams: spec.fit.initialParams,
      multiStart: spec.fit.multiStart,
      seed: optSeed,
    },
  };
}

function waldParam(
  fit: FitResult,
  parameter: string,
  truth: number,
  fitValid: boolean,
): WaldParamRecord {
  const u = fit.uncertainty.params[parameter];
  const ci = u?.ci95 ?? null;
  if (!ci || !fitValid) {
    if (ci) {
      // A CI exists numerically but the reference fit is not scientifically
      // valid: it is not offered as an available interval (availability layers
      // are nested under Fit-valid), while the raw CI is still recorded.
      const bounds = fit.boundsUsed[parameter];
      return {
        available: false,
        ci,
        se: u?.standardError ?? null,
        covered: coversEndpointInterval(ci, truth),
        nullLower: ci[0] === null,
        nullUpper: ci[1] === null,
        exitsBounds:
          (ci[0] !== null && ci[0] < bounds[0]) || (ci[1] !== null && ci[1] > bounds[1]),
      };
    }
    return {
      available: false,
      ci: null,
      se: null,
      covered: false,
      nullLower: false,
      nullUpper: false,
      exitsBounds: false,
    };
  }
  const bounds = fit.boundsUsed[parameter];
  const nullLower = ci[0] === null;
  const nullUpper = ci[1] === null;
  const exitsBounds =
    (ci[0] !== null && ci[0] < bounds[0]) || (ci[1] !== null && ci[1] > bounds[1]);
  return {
    available: true,
    ci,
    se: u.standardError,
    covered: coversEndpointInterval(ci, truth),
    nullLower,
    nullUpper,
    exitsBounds,
  };
}

function waldJoint(
  fit: FitResult,
  spec: McScenario,
): JointWaldRecord | null {
  if (!spec.jointParams) return null;
  const [u, v] = spec.jointParams;
  const modelRes = getModel(fit.modelId);
  if (!modelRes.ok) {
    return { available: false, covered: false, quadratic: null, cutoff: CHI2_2_95 };
  }
  const logScale = new Map(modelRes.value.parameters.map((p) => [p.id, p.logScale === true]));
  const pu = fit.uncertainty.params[u];
  const pv = fit.uncertainty.params[v];
  const rho = fit.uncertainty.correlation[u]?.[v] ?? null;
  if (
    !pu ||
    !pv ||
    pu.standardError === null ||
    pv.standardError === null ||
    rho === null ||
    !Number.isFinite(rho)
  ) {
    return { available: false, covered: false, quadratic: null, cutoff: CHI2_2_95 };
  }
  const estU = fit.params[u];
  const estV = fit.params[v];
  const trueU = spec.target[u];
  const trueV = spec.target[v];
  const seU = logScale.get(u) ? pu.standardError / estU : pu.standardError;
  const seV = logScale.get(v) ? pv.standardError / estV : pv.standardError;
  const dU = logScale.get(u) ? Math.log(trueU) - Math.log(estU) : trueU - estU;
  const dV = logScale.get(v) ? Math.log(trueV) - Math.log(estV) : trueV - estV;
  const cuu = seU * seU;
  const cvv = seV * seV;
  const cuv = rho * seU * seV;
  const det = cuu * cvv - cuv * cuv;
  if (!(det > 0) || !Number.isFinite(det)) {
    return { available: false, covered: false, quadratic: null, cutoff: CHI2_2_95 };
  }
  const quadratic = (cvv * dU * dU - 2 * cuv * dU * dV + cuu * dV * dV) / det;
  return {
    available: Number.isFinite(quadratic),
    covered: Number.isFinite(quadratic) && quadratic <= CHI2_2_95,
    quadratic: Number.isFinite(quadratic) ? quadratic : null,
    cutoff: CHI2_2_95,
  };
}

function bootstrapRecord(
  boot: ReturnType<TrialDeps['bootstrap']>,
  spec: McScenario,
): MCBootstrapRecord {
  if (!boot.ok) {
    return {
      status: 'error',
      reason: null,
      code: boot.error.code,
      nAttempted: 0,
      nSuccessful: 0,
      nFailed: 0,
      successRate: null,
      failureCounts: {},
      intervalsReliable: null,
      reliabilityStatus: null,
      reliabilityReasons: [],
      maxBoundHitRate: null,
      params: {},
    };
  }
  const result = boot.value;
  if (result.status === 'not-executed') {
    return {
      status: 'not-executed',
      reason: result.notExecutedReason ?? null,
      code: null,
      nAttempted: 0,
      nSuccessful: 0,
      nFailed: 0,
      successRate: null,
      failureCounts: {},
      intervalsReliable: null,
      reliabilityStatus: result.reliability.status,
      reliabilityReasons: result.reliability.reasons,
      maxBoundHitRate: null,
      params: {},
    };
  }
  const params: Record<string, BootstrapParamRecord> = {};
  let maxBoundHitRate = 0;
  for (const parameter of Object.keys(spec.target)) {
    const stats = result.parameters.find((p) => p.id === parameter);
    if (!stats) continue;
    const ci = stats.ci;
    const available = isFiniteInterval(ci);
    maxBoundHitRate = Math.max(maxBoundHitRate, stats.boundHitRate);
    params[parameter] = {
      available,
      ci: available && ci ? ci : null,
      se: stats.standardError,
      bias: stats.bias,
      boundHitRate: stats.boundHitRate,
      covered: available && ci ? coversFiniteInterval(ci, spec.target[parameter]) : false,
    };
  }
  return {
    status: 'completed',
    reason: null,
    code: null,
    nAttempted: result.nAttempted,
    nSuccessful: result.nSuccessful,
    nFailed: result.nFailed,
    successRate: result.successRate,
    failureCounts: result.failureCounts,
    intervalsReliable: result.intervalsReliable,
    reliabilityStatus: result.reliability.status,
    reliabilityReasons: result.reliability.reasons,
    maxBoundHitRate,
    params,
  };
}

function bcaRecord(
  boot: ReturnType<TrialDeps['bootstrap']>,
  spec: McScenario,
): MCBcaRecord {
  if (!spec.includeBca) {
    return { status: 'not-attempted', params: {}, jackknife: null };
  }
  if (!boot.ok || boot.value.status !== 'completed') {
    return { status: 'not-attempted', params: {}, jackknife: null };
  }
  const result = boot.value;
  const params: Record<string, BcaParamRecord> = {};
  let attempted = 0;
  let accepted = 0;
  for (const parameter of Object.keys(spec.target)) {
    const stats = result.parameters.find((p) => p.id === parameter);
    const bca = stats?.bca;
    if (!bca) continue;
    attempted++;
    const available = bca.status === 'ok' && isFiniteInterval(bca.ci);
    if (available) accepted++;
    params[parameter] = {
      status: bca.status,
      available,
      ci: available ? bca.ci : null,
      z0: bca.z0,
      acceleration: bca.acceleration,
      rejectionReasons: bca.rejectionReasons,
      covered: available && bca.ci ? coversFiniteInterval(bca.ci, spec.target[parameter]) : false,
    };
  }
  const jackknife = result.jackknife
    ? {
        available: true,
        valid: result.jackknife.valid,
        nObservations: result.jackknife.nObservations,
        nFailed: result.jackknife.nFailed,
        boundHitObservations: result.jackknife.boundHitObservations,
      }
    : null;
  const status = attempted === 0 ? 'not-attempted' : accepted === 0 ? 'rejected' : 'ok';
  return { status, params, jackknife };
}

function profileParam(
  truth: number,
  result: ProfileLikelihoodResult,
  fitValid: boolean,
): ProfileParamRecord {
  const status = result.intervalStatus;
  const interval = result.interval;
  // Profile-closed is nested under Fit-valid (prereg §5): a closed interval
  // from a scientifically invalid reference fit is recorded but not offered as
  // an available interval.
  const closed = fitValid && status === 'closed' && isFiniteInterval(interval);
  const boundLimited = fitValid && status === 'bound-limited' && isFiniteInterval(interval);
  return {
    status,
    code: null,
    interval: interval,
    boundaryLower: result.boundaryLimited.lower,
    boundaryUpper: result.boundaryLimited.upper,
    covered: closed && interval ? coversFiniteInterval(interval, truth) : false,
    available: closed,
    boundLimitedCovered: boundLimited && interval ? coversFiniteInterval(interval, truth) : null,
    nPoints: result.points.length,
    nFailedPoints: result.points.filter((p) => p.status === 'failed').length,
  };
}

/**
 * One Monte Carlo trial: one dataset, one fit, then Wald / percentile / BCa /
 * profile on exactly that fit. Deterministic given (scenario, index); only
 * timingsMs varies between runs.
 */
export function runTrial(
  spec: McScenario,
  trialIndex: number,
  deps: TrialDeps = DEFAULT_DEPS,
): MCTrialRecord {
  const seeds = deriveTrialSeeds(spec.dataSeedKey, trialIndex, spec.bootStream);
  const timings: Record<string, number> = {};
  const t0 = performance.now();

  const dataset: ExperimentDataset = generateDataset(
    spec.dgp,
    `${spec.id}-trial-${trialIndex}`,
    seeds.data,
  );
  const datasetHash = datasetFingerprint(dataset);
  const allValues: number[] = [];
  for (const p of dataset.points) {
    for (const sp of dataset.species) {
      const v = p.concentrations[sp];
      if (v !== undefined) allValues.push(v);
    }
  }
  const timingsGenerate = performance.now() - t0;
  timings.generate = timingsGenerate;

  const tFit = performance.now();
  const fit = deps.fit(dataset, fitConfig(spec, seeds.opt));
  timings.fit = performance.now() - tFit;

  // Default (non-fit) blocks for the failure path.
  let wald: MCTrialRecord['wald'] = { status: 'not-run', params: {}, joint: null };
  let bootstrap: MCBootstrapRecord = {
    status: 'not-run',
    reason: null,
    code: null,
    nAttempted: 0,
    nSuccessful: 0,
    nFailed: 0,
    successRate: null,
    failureCounts: {},
    intervalsReliable: null,
    reliabilityStatus: null,
    reliabilityReasons: [],
    maxBoundHitRate: null,
    params: {},
  };
  let bca: MCBcaRecord = { status: 'not-run', params: {}, jackknife: null };
  let profile: MCProfileRecord = { status: 'not-run', code: null, params: {} };
  let jointRectangle: MCTrialRecord['jointRectangle'] = null;

  let fitRecord: MCTrialRecord['fit'];
  if (!fit.ok) {
    fitRecord = {
      status: 'error',
      code: fit.error.code,
      converged: false,
      termination: null,
      iterations: null,
      evaluations: null,
      starts: null,
      qualityStatus: null,
      identifiable: null,
      conditionNumber: null,
      rank: null,
      nFree: null,
      residualVariance: null,
      params: null,
      objectiveValue: null,
    };
  } else {
    const value = fit.value;
    const fitStatus: MCTrialRecord['fit']['status'] =
      value.converged && value.quality.status !== 'invalid'
        ? 'ok'
        : !value.converged
          ? 'not-converged'
          : 'invalid-quality';
    fitRecord = {
      status: fitStatus,
      code: null,
      converged: value.converged,
      termination: value.optimization.termination,
      iterations: value.optimization.iterations,
      evaluations: value.evaluations,
      starts: value.optimization.starts,
      qualityStatus: value.quality.status,
      identifiable: value.uncertainty.identifiable,
      conditionNumber: value.uncertainty.conditionNumber,
      rank: value.uncertainty.rank,
      nFree: value.uncertainty.nFree,
      residualVariance: value.uncertainty.residualVariance,
      params: { ...value.params },
      objectiveValue: value.objectiveValue,
    };

    // Wald from the same fit (available only when the fit is scientifically valid).
    const fitValid = fitStatus === 'ok';
    const waldParams: Record<string, WaldParamRecord> = {};
    for (const parameter of Object.keys(spec.target)) {
      waldParams[parameter] = waldParam(value, parameter, spec.target[parameter], fitValid);
    }
    const anyWald = Object.values(waldParams).some((p) => p.available);
    wald = {
      status: anyWald ? 'available' : 'unavailable',
      params: waldParams,
      joint: waldJoint(value, spec),
    };
    if (spec.jointParams) {
      const [u, v] = spec.jointParams;
      const a = waldParams[u];
      const b = waldParams[v];
      const available = Boolean(a?.available && b?.available);
      jointRectangle = {
        available,
        covered: available ? a.covered && b.covered : false,
      };
    }

    // Bootstrap (percentile + optional BCa) on the same fit.
    const tBoot = performance.now();
    const boot = deps.bootstrap(
      {
        dataset,
        fit: value,
        config: {
          method: 'parametric',
          nResamples: spec.B,
          seed: seeds.boot,
          confidence: 0.95,
          includeBca: spec.includeBca,
        },
      },
    );
    timings.bootstrap = performance.now() - tBoot;
    bootstrap = bootstrapRecord(boot, spec);
    bca = bcaRecord(boot, spec);

    // Profile on the same fit.
    if (spec.runProfile) {
      const tProfile = performance.now();
      const profileParams: Record<string, ProfileParamRecord> = {};
      let errorCode: string | null = null;
      for (const parameter of Object.keys(spec.target)) {
        const grid = spec.grid[parameter];
        const gridRes = deps.profile({
          dataset,
          fit: value,
          parameter,
          grid,
          confidence: 0.95,
        });
        if (gridRes.ok) {
          profileParams[parameter] = profileParam(
            spec.target[parameter],
            gridRes.value,
            fitValid,
          );
        } else {
          errorCode = gridRes.error.code;
          profileParams[parameter] = {
            status: 'error',
            code: gridRes.error.code,
            interval: null,
            boundaryLower: false,
            boundaryUpper: false,
            covered: false,
            available: false,
            boundLimitedCovered: null,
            nPoints: 0,
            nFailedPoints: 0,
          };
        }
      }
      profile = {
        status: errorCode ? 'error' : 'run',
        code: errorCode,
        params: profileParams,
      };
      timings.profile = performance.now() - tProfile;
    }
  }

  timings.total = performance.now() - t0;
  for (const key of Object.keys(timings)) {
    timings[key] = Math.round(timings[key] * 1000) / 1000;
  }

  return {
    trialIndex,
    scenarioId: spec.id,
    arm: spec.arm,
    dataSeedKey: spec.dataSeedKey,
    seeds,
    datasetHash,
    datasetSummary: {
      nPoints: dataset.points.length,
      nObservations: allValues.length,
      minObserved: allValues.length > 0 ? Math.min(...allValues) : Number.NaN,
      maxObserved: allValues.length > 0 ? Math.max(...allValues) : Number.NaN,
      anyNegative: allValues.some((v) => v < 0),
      truncated: spec.dgp.truncate,
    },
    fit: fitRecord,
    wald,
    bootstrap,
    bca,
    profile,
    jointRectangle,
    timingsMs: timings,
  };
}
