import type { ExperimentDataset } from '../../types/data';
import { fitModel } from '../../fitting';
import type { McScenario } from './types';
import { cfoMean, foMean } from './dgp';

/**
 * Frozen scenario matrix from P6-4_Preregistration.md §4. Every numeric choice
 * (truth, IC, times, noise, initial guesses, bounds, grids, R, B) is fixed here
 * and must not be tuned after seeing results.
 */

export function geometricGrid(lo: number, hi: number, n: number): number[] {
  if (!(lo > 0) || !(hi > lo) || !Number.isInteger(n) || n < 3) {
    throw new Error(`Invalid geometric grid: [${lo}, ${hi}] x ${n}`);
  }
  const logLo = Math.log(lo);
  const logHi = Math.log(hi);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(Math.exp(logLo + ((logHi - logLo) * i) / (n - 1)));
  }
  return out;
}

export const TIMES_MAIN = Array.from({ length: 21 }, (_, i) => i * 3);
export const TIMES_SMALL = [0, 4, 8, 12, 16, 20, 24];
export const TIMES_WLS = [0, 1, 2, 5, 10, 20, 40];
export const TIMES_WEAK = [0, 0.5, 1, 2, 4, 8];

const GRID_POINTS = 81;

const PROFILES_CFO = {
  k1: geometricGrid(0.04, 0.2, GRID_POINTS),
  k2: geometricGrid(0.012, 0.06, GRID_POINTS),
};

const CFO_OLS_FIT = {
  modelId: 'consecutive-first-order',
  initialParams: { k1: 0.1, k2: 0.05 },
  multiStart: 1,
} as const;

const CFO_DGP = {
  kind: 'cfo' as const,
  truth: { k1: 0.08, k2: 0.025 },
  initial: { A: 1, B: 0, C: 0 },
  times: TIMES_MAIN,
  observedSpecies: ['A', 'B', 'C'],
  noise: { kind: 'absolute' as const, sigma: 0.01 },
  truncate: false,
};

/**
 * S8 pseudo-true theta. The fit model is FO while data are CFO means; the
 * target is the minimizer of the OLS objective in expectation, which equals
 * the minimizer of the noiseless residual sum of squares. Computed once from
 * data-independent quantities (not from MC samples):
 *   1. engine FO fit on the noiseless CFO means starting at k=0.2 (primary);
 *   2. independent 2001-point geometric grid scan of the same objective.
 * A relative gap above 1e-3 marks the verification as failed (descriptive
 * analysis only, per the preregistration).
 */
export function computeS8PseudoTruth(times: number[]): {
  value: number;
  gridBest: number;
  relativeGridGap: number;
  engineFitOk: boolean;
} {
  const truth = { k1: 0.3, k2: 0.02 };
  const ic = { A: 1, B: 0, C: 0 };
  const means = times.map((t) => cfoMean(t, truth, ic));
  const dataset: ExperimentDataset = {
    id: 's8-pseudo-truth',
    name: 's8-pseudo-truth',
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points: times.map((t, i) => ({ t, concentrations: { A: means[i].A, B: means[i].B } })),
    units: { time: 's', concentration: 'mol/L' },
  };

  const fit = fitModel(dataset, {
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: ic },
    optimizer: { initialParams: { k: 0.2 }, multiStart: 1 },
  });
  const engineFitOk = fit.ok;
  const engineValue = fit.ok ? fit.value.params.k : Number.NaN;

  let bestK = Number.NaN;
  let bestSse = Number.POSITIVE_INFINITY;
  const N_SCAN = 2001;
  for (let i = 0; i < N_SCAN; i++) {
    const k = Math.exp(Math.log(0.02) + ((Math.log(1.0) - Math.log(0.02)) * i) / (N_SCAN - 1));
    let sse = 0;
    for (let j = 0; j < times.length; j++) {
      const pred = foMean(times[j], { k }, ic);
      const dA = pred.A - means[j].A;
      const dB = pred.B - means[j].B;
      sse += dA * dA + dB * dB;
    }
    if (sse < bestSse) {
      bestSse = sse;
      bestK = k;
    }
  }

  const value = engineFitOk ? engineValue : bestK;
  const relativeGridGap = Math.abs(bestK - value) / value;
  return { value, gridBest: bestK, relativeGridGap, engineFitOk };
}

function buildMainScenarios(): McScenario[] {
  const scenarios: McScenario[] = [
    {
      id: 'S0',
      arm: 'S0',
      description: 'Smoke: FO Brent, high SNR, all four methods',
      dataSeedKey: 'S0',
      R: 200,
      B: 200,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: {
        kind: 'fo',
        truth: { k: 0.1 },
        initial: { A: 1, B: 0 },
        times: TIMES_MAIN,
        observedSpecies: ['A', 'B'],
        noise: { kind: 'absolute', sigma: 0.01 },
        truncate: false,
      },
      fit: {
        modelId: 'first-order-decay',
        initialParams: { k: 0.15 },
        multiStart: 1,
      },
      grid: { k: geometricGrid(0.05, 0.2, GRID_POINTS) },
      target: { k: 0.1 },
    },
    {
      id: 'S1',
      arm: 'S1',
      description: 'CFO high SNR benchmark',
      dataSeedKey: 'S1',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: { ...CFO_DGP },
      fit: { ...CFO_OLS_FIT },
      grid: { ...PROFILES_CFO },
      target: { k1: 0.08, k2: 0.025 },
    },
    {
      id: 'S2',
      arm: 'S2',
      description: 'CFO low SNR (sigma=0.05)',
      dataSeedKey: 'S2',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: { ...CFO_DGP, noise: { kind: 'absolute', sigma: 0.05 } },
      fit: { ...CFO_OLS_FIT },
      grid: { ...PROFILES_CFO },
      target: { k1: 0.08, k2: 0.025 },
    },
    {
      id: 'S3',
      arm: 'S3',
      description: 'CFO small sample (7 time points)',
      dataSeedKey: 'S3',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: { ...CFO_DGP, times: TIMES_SMALL },
      fit: { ...CFO_OLS_FIT },
      grid: { ...PROFILES_CFO },
      target: { k1: 0.08, k2: 0.025 },
    },
    {
      id: 'S4',
      arm: 'S4',
      description: 'RFO WLS well identified',
      dataSeedKey: 'S4',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: {
        kind: 'rfo',
        truth: { kf: 0.5, kr: 0.05 },
        initial: { A: 1, B: 0 },
        times: TIMES_WLS,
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
      grid: {
        kf: geometricGrid(0.15, 1.0, GRID_POINTS),
        kr: geometricGrid(0.02, 0.15, GRID_POINTS),
      },
      target: { kf: 0.5, kr: 0.05 },
      jointParams: ['kf', 'kr'],
    },
    {
      id: 'S5',
      arm: 'S5',
      description: 'RFO WLS weakly identified',
      dataSeedKey: 'S5',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: {
        kind: 'rfo',
        truth: { kf: 0.1, kr: 0.2 },
        initial: { A: 0.33, B: 0.13 },
        times: TIMES_WEAK,
        observedSpecies: ['A', 'B'],
        noise: { kind: 'absolute', sigma: 0.005 },
        truncate: false,
      },
      fit: {
        modelId: 'reversible-first-order',
        initialParams: { kf: 0.2, kr: 0.1 },
        multiStart: 1,
        weights: {
          mode: 'wls',
          bySpecies: {
            A: { kind: 'absolute', sigma: 0.005 },
            B: { kind: 'absolute', sigma: 0.005 },
          },
        },
      },
      grid: {
        kf: geometricGrid(0.03, 0.6, GRID_POINTS),
        kr: geometricGrid(0.05, 0.8, GRID_POINTS),
      },
      target: { kf: 0.1, kr: 0.2 },
      jointParams: ['kf', 'kr'],
    },
    {
      id: 'S6',
      arm: 'S6',
      description: 'CFO near bounds',
      dataSeedKey: 'S6',
      R: 2000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: {
        ...CFO_DGP,
        truth: { k1: 0.08, k2: 0.021 },
      },
      fit: {
        modelId: 'consecutive-first-order',
        initialParams: { k1: 0.1, k2: 0.03 },
        multiStart: 1,
        bounds: { k1: [0.05, 0.15], k2: [0.02, 0.05] },
      },
      grid: {
        k1: geometricGrid(0.0505, 0.1495, GRID_POINTS),
        k2: geometricGrid(0.0202, 0.0498, GRID_POINTS),
      },
      target: { k1: 0.08, k2: 0.021 },
    },
    {
      id: 'S7',
      arm: 'S7',
      description: 'CFO heteroscedastic 5% noise fitted by OLS (misspecified)',
      dataSeedKey: 'S7',
      R: 1000,
      B: 1000,
      includeBca: true,
      runProfile: true,
      bootStream: 'boot',
      dgp: { ...CFO_DGP, noise: { kind: 'relative', relSigma: 0.05 } },
      fit: { ...CFO_OLS_FIT },
      grid: { ...PROFILES_CFO },
      target: { k1: 0.08, k2: 0.025 },
    },
  ];
  return scenarios;
}

function buildS8(): McScenario {
  const times = TIMES_MAIN;
  const pseudo = computeS8PseudoTruth(times);
  return {
    id: 'S8',
    arm: 'S8',
    description: 'Model mismatch: CFO data (A,B only), FO fit, pseudo-true k',
    dataSeedKey: 'S8',
    R: 1000,
    B: 1000,
    includeBca: true,
    runProfile: true,
    bootStream: 'boot',
    dgp: {
      kind: 'cfo',
      truth: { k1: 0.3, k2: 0.02 },
      initial: { A: 1, B: 0, C: 0 },
      times,
      observedSpecies: ['A', 'B'],
      noise: { kind: 'absolute', sigma: 0.01 },
      truncate: false,
    },
    fit: {
      modelId: 'first-order-decay',
      initialParams: { k: 0.2 },
      multiStart: 1,
    },
    grid: { k: geometricGrid(0.02, 1.0, GRID_POINTS) },
    target: { k: pseudo.value },
    pseudoTruth: {
      parameter: 'k',
      value: pseudo.value,
      method: 'noiseless-CFO means -> engine FO fit (Brent), 2001-point independent grid check',
      gridBest: pseudo.gridBest,
      relativeGridGap: pseudo.relativeGridGap,
      engineFitOk: pseudo.engineFitOk,
    },
  };
}

function buildSensitivity(): McScenario[] {
  const s1 = getScenarioBase('S1');
  const arms: McScenario[] = [
    {
      ...s1,
      id: 'S9-A',
      arm: 'S9-A',
      description: 'Optimizer sensitivity: fixed init, multiStart=1 (S1 config) on S1 data',
      dataSeedKey: 'S1',
      R: 300,
    },
    {
      ...s1,
      id: 'S9-B',
      arm: 'S9-B',
      description: 'Optimizer sensitivity: model default init, multiStart=3',
      dataSeedKey: 'S1',
      R: 300,
      fit: {
        modelId: 'consecutive-first-order',
        multiStart: 3,
      },
    },
    {
      ...s1,
      id: 'S10-1000-a',
      arm: 'S10-1000-a',
      description: 'B audit: B=1000, boot stream a, S1 data (fit + percentile)',
      dataSeedKey: 'S1',
      R: 200,
      B: 1000,
      includeBca: false,
      runProfile: false,
      bootStream: 'boot',
    },
    {
      ...s1,
      id: 'S10-1000-b',
      arm: 'S10-1000-b',
      description: 'B audit: B=1000, boot stream b, S1 data (fit + percentile)',
      dataSeedKey: 'S1',
      R: 200,
      B: 1000,
      includeBca: false,
      runProfile: false,
      bootStream: 'boot-alt',
    },
    {
      ...s1,
      id: 'S10-2000-a',
      arm: 'S10-2000-a',
      description: 'B audit: B=2000, boot stream a, S1 data (fit + percentile)',
      dataSeedKey: 'S1',
      R: 200,
      B: 2000,
      includeBca: false,
      runProfile: false,
      bootStream: 'boot',
    },
    {
      ...s1,
      id: 'S10-2000-b',
      arm: 'S10-2000-b',
      description: 'B audit: B=2000, boot stream b, S1 data (fit + percentile)',
      dataSeedKey: 'S1',
      R: 200,
      B: 2000,
      includeBca: false,
      runProfile: false,
      bootStream: 'boot-alt',
    },
    {
      ...s1,
      id: 'S11',
      arm: 'S11',
      description: 'Truncation sensitivity: S1 data with max(0, y) generation',
      dataSeedKey: 'S1',
      R: 500,
      dgp: { ...s1.dgp, truncate: true },
    },
  ];
  return arms;
}

let cachedMain: McScenario[] | null = null;

function getScenarioBase(id: string): McScenario {
  if (!cachedMain) cachedMain = buildMainScenarios();
  const found = cachedMain.find((s) => s.id === id);
  if (!found) throw new Error(`Unknown scenario ${id}`);
  return found;
}

let cachedAll: McScenario[] | null = null;

/** All frozen arms, in a stable order. */
export function listScenarios(): McScenario[] {
  if (!cachedAll) {
    cachedAll = [...buildMainScenarios(), buildS8(), ...buildSensitivity()];
  }
  return cachedAll;
}

export function getScenario(id: string): McScenario {
  const found = listScenarios().find((s) => s.id === id);
  if (!found) throw new Error(`Unknown scenario ${id}`);
  return found;
}

export const MAIN_SCENARIO_IDS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'];
