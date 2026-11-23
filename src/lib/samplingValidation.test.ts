/**
 * P4-3 Stage C (plan §7 row #9): UI precheck boundary validation + grid-capacity
 * mirror consistency against the AUTHORITATIVE engine verdicts. Consistency is
 * asserted on code+message (the verdict); details additionally carry the UI
 * `field` hint by design. Capacity families probe actual floating-point grids
 * where a closed-form estimate would diverge from the engine's leftmost
 * greedy packing. The final block wires the real precheck into startSampling
 * gate ⑦ and proves illegal input is rejected BEFORE any worker is created.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fitModel,
  optimizeSampling,
  type EngineError,
  type FitResult,
  type SamplingDesignConfig,
} from '@/engine';
import { buildCandidateGrid } from '@/engine/design/sampling';
import {
  countSeparationFeasible,
  validateSamplingDesign,
  SAMPLING_LIMITS,
} from './samplingValidation';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { useDatasetStore } from '@/stores/datasetStore';
import { useResultsStore } from '@/stores/resultsStore';
import { DEFAULT_SAMPLING_CONFIG, useSamplingStore } from '@/stores/samplingStore';
import { SamplingFakeWorker } from '@/workers/samplingFakeWorker';
import { cancelSampling, disposeSampling, startSampling } from '@/workers/samplingManager';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;

function baseConfig(overrides: Partial<SamplingDesignConfig> = {}): SamplingDesignConfig {
  return {
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    params: { k: 0.1 },
    observedSpecies: ['A'],
    sigma: { A: 0.01 },
    tRange: [0, 60],
    budget: 6,
    candidateCount: 101,
    minTimeSeparation: 0,
    maxIterations: 100,
    ...overrides,
  };
}

/** Precheck verdict must equal the engine verdict (accept/reject + code + message). */
function expectEngineConsistency(config: SamplingDesignConfig): EngineError | null {
  const pre = validateSamplingDesign(config);
  const eng = optimizeSampling(config);
  if (pre === null) {
    expect(eng.ok).toBe(true);
    return null;
  }
  expect(eng.ok).toBe(false);
  if (!eng.ok) {
    expect(pre.code).toBe(eng.error.code);
    expect(pre.message).toBe(eng.error.message);
  }
  return pre;
}

function expectRejected(config: SamplingDesignConfig, code: EngineError['code'], message: string) {
  const pre = expectEngineConsistency(config);
  expect(pre).not.toBeNull();
  expect(pre?.code).toBe(code);
  expect(pre?.message).toBe(message);
  return pre as EngineError;
}

describe('validateSamplingDesign: valid inputs', () => {
  it('accepts the base config and the engine agrees', () => {
    expectEngineConsistency(baseConfig());
  });

  it('accepts both observed species with per-species sigma', () => {
    expectEngineConsistency(baseConfig({ observedSpecies: ['A', 'B'], sigma: { A: 0.02, B: 0.01 } }));
  });

  it('applies engine defaults when optional fields are omitted', () => {
    const config = baseConfig();
    delete config.candidateCount;
    delete config.minTimeSeparation;
    delete config.maxIterations;
    expect(validateSamplingDesign(config)).toBeNull();
  });
});

describe('validateSamplingDesign: numeric boundaries', () => {
  it('accepts budget 1 and 64 (inclusive bounds)', () => {
    expect(validateSamplingDesign(baseConfig({ budget: 1 }))).toBeNull();
    expect(validateSamplingDesign(baseConfig({ budget: 64, candidateCount: 65 }))).toBeNull();
  });

  it('rejects budget 0 / 65 / fractional / non-finite with the engine message', () => {
    for (const budget of [0, 65, 1.5, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      const e = expectRejected(
        baseConfig({ budget }),
        'FIT_CONFIG_INVALID',
        'budget must be a positive integer in [1, 64]',
      );
      expect(e.details?.field).toBe('budget');
    }
  });

  it('rejects budget > candidateCount with the engine message', () => {
    expectRejected(
      baseConfig({ budget: 3, candidateCount: 2 }),
      'FIT_CONFIG_INVALID',
      'budget exceeds the number of candidate times',
    );
  });

  it('accepts candidateCount 2 and 501; rejects 1 / 502 / fractional', () => {
    expect(validateSamplingDesign(baseConfig({ candidateCount: 2, budget: 2 }))).toBeNull();
    expect(validateSamplingDesign(baseConfig({ candidateCount: 501 }))).toBeNull();
    for (const candidateCount of [1, 502, 2.5, Number.NaN]) {
      const e = expectRejected(
        baseConfig({ candidateCount }),
        'FIT_CONFIG_INVALID',
        'candidateCount must be an integer in [2, 501]',
      );
      expect(e.details?.field).toBe('candidateCount');
    }
  });

  it('accepts maxIterations 1 and 500; rejects 0 / 501 / fractional', () => {
    expect(validateSamplingDesign(baseConfig({ maxIterations: 1 }))).toBeNull();
    expect(validateSamplingDesign(baseConfig({ maxIterations: 500 }))).toBeNull();
    for (const maxIterations of [0, 501, 1.5]) {
      const e = expectRejected(
        baseConfig({ maxIterations }),
        'FIT_CONFIG_INVALID',
        'maxIterations must be an integer in [1, 500]',
      );
      expect(e.details?.field).toBe('maxIterations');
    }
  });

  it('accepts minTimeSeparation 0; rejects negative / non-finite', () => {
    expect(validateSamplingDesign(baseConfig({ minTimeSeparation: 0 }))).toBeNull();
    for (const minTimeSeparation of [-0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const e = expectRejected(
        baseConfig({ minTimeSeparation }),
        'FIT_CONFIG_INVALID',
        'minTimeSeparation must be finite and >= 0',
      );
      expect(e.details?.field).toBe('minTimeSeparation');
    }
  });

  it('rejects unsupported criterion with the engine message', () => {
    const config = baseConfig();
    (config as { criterion?: string }).criterion = 'A-optimal';
    expectRejected(config, 'FIT_CONFIG_INVALID', "Only criterion 'D-optimal' is supported");
  });

  it('exposes the engine limits for UI bounds', () => {
    expect(SAMPLING_LIMITS.budget).toEqual({ min: 1, max: 64 });
    expect(SAMPLING_LIMITS.candidateCount).toEqual({ min: 2, max: 501, default: 101 });
    expect(SAMPLING_LIMITS.maxIterations).toEqual({ min: 1, max: 500, default: 100 });
  });
});

describe('validateSamplingDesign: tRange and t0', () => {
  it('rejects tMin >= tMax and non-finite ranges with the engine message', () => {
    const ranges: [number, number][] = [
      [60, 60],
      [60, 0],
      [Number.NaN, 60],
      [0, Number.POSITIVE_INFINITY],
    ];
    for (const tRange of ranges) {
      const e = expectRejected(
        baseConfig({ tRange }),
        'FIT_CONFIG_INVALID',
        'tRange must be finite with tMin < tMax (absolute seconds)',
      );
      expect(e.details?.field).toBe('tRange');
    }
  });

  it('rejects a grid that is not strictly increasing at floating-point resolution', () => {
    // Span 1e-15 around t=1: node spacing 2e-18 is far below ulp(1) ≈ 2.2e-16,
    // so consecutive nodes collapse to equal doubles.
    expectRejected(
      baseConfig({ tRange: [1, 1 + 1e-15], candidateCount: 501 }),
      'FIT_CONFIG_INVALID',
      'Candidate grid nodes are not strictly increasing: time range too small for candidateCount at floating-point resolution',
    );
  });

  it('rejects tMin < initialState.t0 with the engine DATA_TIME_BEFORE_T0 verdict', () => {
    const e = expectRejected(
      baseConfig({ initialState: { t0: 5, values: { A: 1, B: 0 } } }),
      'DATA_TIME_BEFORE_T0',
      'Sampling time 0 precedes t0=5',
    );
    expect(e.details?.field).toBe('tRange');
  });

  it('accepts tMin === t0', () => {
    expect(
      validateSamplingDesign(
        baseConfig({ tRange: [5, 60], initialState: { t0: 5, values: { A: 1, B: 0 } } }),
      ),
    ).toBeNull();
  });
});

describe('validateSamplingDesign: species and sigma', () => {
  it('rejects empty / duplicate / foreign observed species with engine messages', () => {
    expectRejected(
      baseConfig({ observedSpecies: [] }),
      'FIT_CONFIG_INVALID',
      'observedSpecies must not be empty',
    );
    expectRejected(
      baseConfig({ observedSpecies: ['A', 'A'], sigma: { A: 0.01 } }),
      'FIT_CONFIG_INVALID',
      'observedSpecies must be unique',
    );
    const e = expectRejected(
      baseConfig({ observedSpecies: ['X'], sigma: { X: 0.01 } }),
      'FIT_CONFIG_INVALID',
      'Species X does not belong to model first-order-decay',
    );
    expect(e.details?.field).toBe('observedSpecies');
  });

  it('rejects undefined observedSpecies with the P4-2 engine message', () => {
    const config = baseConfig();
    (config as { observedSpecies?: string[] }).observedSpecies = undefined;
    expectRejected(
      config,
      'FIT_CONFIG_INVALID',
      'observedSpecies must be explicitly provided for P4-2',
    );
  });

  it('rejects undefined sigma (no unit-weights default for design)', () => {
    const config = baseConfig();
    (config as { sigma?: Record<string, number> }).sigma = undefined;
    expectRejected(
      config,
      'FIT_WEIGHTS_INVALID',
      'P4-2 requires explicit per-species sigma; the P4-1 unit-weights default is not allowed for design optimization',
    );
  });

  it('rejects missing / zero / negative / non-finite sigma per observed species', () => {
    expectRejected(
      baseConfig({ observedSpecies: ['A', 'B'], sigma: { A: 0.01 } }),
      'FIT_WEIGHTS_INVALID',
      'Measurement sigma for species B must be finite and > 0',
    );
    for (const s of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const e = expectRejected(
        baseConfig({ sigma: { A: s } }),
        'FIT_WEIGHTS_INVALID',
        'Measurement sigma for species A must be finite and > 0',
      );
      expect(e.details?.field).toBe('sigma');
    }
  });

  it('rejects sigma declared for a species outside the model', () => {
    expectRejected(
      baseConfig({ sigma: { A: 0.01, X: 0.01 } }),
      'FIT_CONFIG_INVALID',
      'sigma declared for unknown species X',
    );
  });
});

describe('validateSamplingDesign: model / initial state / params', () => {
  it('rejects an unknown model with the engine verdict', () => {
    expectRejected(baseConfig({ modelId: 'nope' }), 'MODEL_UNKNOWN', 'Unknown model id: nope');
  });

  it('rejects incomplete / negative / non-finite initial states', () => {
    expectRejected(
      baseConfig({ initialState: { t0: 0, values: { A: 1 } } }),
      'INITIAL_STATE_INVALID',
      'Initial concentration for species B must be a finite number >= 0',
    );
    expectRejected(
      baseConfig({ initialState: { t0: 0, values: { A: -1, B: 0 } } }),
      'INITIAL_STATE_INVALID',
      'Initial concentration for species A must be a finite number >= 0',
    );
    expectRejected(
      baseConfig({ initialState: { t0: -1, values: { A: 1, B: 0 } } }),
      'INITIAL_STATE_INVALID',
      't0 must be a finite number >= 0',
    );
  });

  it('rejects missing / out-of-bounds / logScale-nonpositive / unknown params', () => {
    expectRejected(
      baseConfig({ params: {} }),
      'PARAM_COUNT_MISMATCH',
      'Missing value for model parameter k',
    );
    expectRejected(
      baseConfig({ params: { k: 0 } }),
      'PARAM_OUT_OF_BOUNDS',
      'Value for k must be finite and within [0.000001, 1000] and > 0 (logScale)',
    );
    expectRejected(
      baseConfig({ params: { k: 1e4 } }),
      'PARAM_OUT_OF_BOUNDS',
      'Value for k must be finite and within [0.000001, 1000] and > 0 (logScale)',
    );
    expectRejected(
      baseConfig({ params: { k: Number.NaN } }),
      'PARAM_OUT_OF_BOUNDS',
      'Value for k must be finite and within [0.000001, 1000] and > 0 (logScale)',
    );
    expectRejected(
      baseConfig({ params: { k: 0.1, z: 1 } }),
      'FIT_CONFIG_INVALID',
      'Unknown parameter id z for model first-order-decay',
    );
  });

  it('rejects invalid explicit parameterIds like the engine', () => {
    expectRejected(
      baseConfig({ parameterIds: [] }),
      'FIT_CONFIG_INVALID',
      'parameterIds must not be empty',
    );
    expectRejected(
      baseConfig({ parameterIds: ['k', 'k'] }),
      'FIT_CONFIG_INVALID',
      'parameterIds must be unique',
    );
    expectRejected(
      baseConfig({ parameterIds: ['z'] }),
      'FIT_CONFIG_INVALID',
      'Unknown parameter id z for model first-order-decay',
    );
    expect(validateSamplingDesign(baseConfig({ parameterIds: ['k'] }))).toBeNull();
  });
});

describe('countSeparationFeasible: leftmost packing on the actual grid', () => {
  it('handles empty grids, zero separation and exact-equality acceptance', () => {
    expect(countSeparationFeasible([], 1)).toBe(0);
    expect(countSeparationFeasible([0, 1, 2, 3], 0)).toBe(4);
    expect(countSeparationFeasible([0, 1, 2, 3], 2)).toBe(2);
    expect(countSeparationFeasible([0, 0.5, 1], 0.5)).toBe(3);
    expect(countSeparationFeasible([5], 100)).toBe(1);
  });

  it('packs the floating-point grid [0,1] N=11 minSep=0.1 to 7, not the closed-form 11', () => {
    const gridRes = buildCandidateGrid([0, 1], 11);
    expect(gridRes.ok).toBe(true);
    if (!gridRes.ok) return;
    // Nodes j/10: gaps like 0.3-0.2 = 0.09999999999999998 < 0.1 skip every
    // second node after 0.2 (0.1-0 and 0.2-0.1 are exactly 0.1 and accepted).
    // Packing: 0, 0.1, 0.2, 0.4, 0.6, 0.8, 1 = 7; closed-form would say 11.
    expect(countSeparationFeasible(gridRes.value, 0.1)).toBe(7);
    // The engine is the authority: budget 8 must be rejected, budget 7 accepted.
    const over = optimizeSampling(baseConfig({ tRange: [0, 1], candidateCount: 11, minTimeSeparation: 0.1, budget: 8 }));
    expect(over.ok).toBe(false);
    const at = optimizeSampling(baseConfig({ tRange: [0, 1], candidateCount: 11, minTimeSeparation: 0.1, budget: 7 }));
    expect(at.ok).toBe(true);
  });
});

describe('capacity mirror vs engine verdicts: boundary families', () => {
  const families: { tRange: [number, number]; n: number; minSep: number }[] = [
    { tRange: [0, 1], n: 11, minSep: 0.1 },
    { tRange: [0, 0.3], n: 4, minSep: 0.1 },
    { tRange: [0, 10], n: 11, minSep: 1 },
    { tRange: [0, 10], n: 11, minSep: 1.0000000001 },
    { tRange: [0, 10], n: 11, minSep: 0.9999999999 },
    { tRange: [0, 60], n: 101, minSep: 6 },
    { tRange: [0, 60], n: 101, minSep: 6.000000001 },
    { tRange: [0, 10], n: 11, minSep: 0 },
    { tRange: [0, 10], n: 11, minSep: 100 },
  ];

  for (const { tRange, n, minSep } of families) {
    it(`matches the engine at capacity and capacity+1 for [${tRange}] N=${n} minSep=${minSep}`, () => {
      const gridRes = buildCandidateGrid(tRange, n);
      expect(gridRes.ok).toBe(true);
      if (!gridRes.ok) return;
      const cap = countSeparationFeasible(gridRes.value, minSep);
      expect(cap).toBeLessThanOrEqual(64);

      const atCap = baseConfig({ tRange, candidateCount: n, minTimeSeparation: minSep, budget: Math.max(1, cap) });
      if (cap >= 1) {
        expect(validateSamplingDesign(atCap)).toBeNull();
        expect(optimizeSampling(atCap).ok).toBe(true);
      }

      const overCap = baseConfig({ tRange, candidateCount: n, minTimeSeparation: minSep, budget: cap + 1 });
      const pre = validateSamplingDesign(overCap);
      const eng = optimizeSampling(overCap);
      expect(pre).not.toBeNull();
      expect(eng.ok).toBe(false);
      if (!eng.ok && pre) {
        expect(pre.code).toBe(eng.error.code);
        expect(pre.message).toBe(eng.error.message);
      }
    });
  }

  it('capacity rejection carries the engine message and the minTimeSeparation field', () => {
    const e = expectRejected(
      baseConfig({ tRange: [0, 10], candidateCount: 11, minTimeSeparation: 100, budget: 2 }),
      'FIT_CONFIG_INVALID',
      'Candidate grid cannot accommodate the budget under minTimeSeparation; no feasible design exists',
    );
    expect(e.details?.field).toBe('minTimeSeparation');
    expect(e.details?.budget).toBe(2);
    expect(e.details?.candidateCount).toBe(11);
  });
});

describe('gate ⑦ integration: real precheck in startSampling', () => {
  let workers: SamplingFakeWorker[] = [];
  const factory = () => {
    const w = new SamplingFakeWorker();
    workers.push(w);
    return w;
  };

  function realFit(): FitResult {
    const res = fitModel(cleanPreset.dataset, {
      modelId: 'first-order-decay',
      initialState: DEMO_INITIAL_STATE,
    });
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  }

  beforeEach(() => {
    workers = [];
    useSamplingStore.setState({
      status: 'idle',
      taskId: null,
      phase: null,
      result: null,
      error: null,
      source: null,
      config: { ...DEFAULT_SAMPLING_CONFIG },
      suspectAcknowledgedForFit: null,
      startedAt: null,
      finishedAt: null,
    });
    useDatasetStore.getState().clear();
    useResultsStore.getState().clear();
  });

  afterEach(() => {
    disposeSampling();
  });

  function seedFitAndConfig(patch: Partial<typeof DEFAULT_SAMPLING_CONFIG> = {}): void {
    const dataset = cleanPreset.dataset;
    useDatasetStore.getState().setDataset(dataset);
    useResultsStore.getState().setFitResult(realFit(), null, dataset);
    const st = useSamplingStore.getState();
    st.setConfig({
      observedSpecies: ['A'],
      sigma: { A: 0.01 },
      tRange: [0, 60],
      budget: 6,
      candidateCount: 101,
      minTimeSeparation: 0,
      maxIterations: 100,
      ...patch,
    });
    st.setConfig({ sigmaConfirmed: { A: true } });
  }

  it('rejects an infeasible separation BEFORE any worker is created', () => {
    seedFitAndConfig({ minTimeSeparation: 100 });
    const res = startSampling(validateSamplingDesign, factory);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FIT_CONFIG_INVALID');
      expect(res.error.message).toBe(
        'Candidate grid cannot accommodate the budget under minTimeSeparation; no feasible design exists',
      );
    }
    expect(workers).toHaveLength(0);
    expect(useSamplingStore.getState().status).toBe('idle');
    expect(useSamplingStore.getState().source).toBeNull();
  });

  it('rejects an out-of-bounds budget BEFORE any worker is created', () => {
    seedFitAndConfig({ budget: 65 });
    const res = startSampling(validateSamplingDesign, factory);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toBe('budget must be a positive integer in [1, 64]');
    }
    expect(workers).toHaveLength(0);
  });

  it('starts a valid design with the real precheck and posts the anchored input', () => {
    seedFitAndConfig();
    const res = startSampling(validateSamplingDesign, factory);
    expect(res.ok).toBe(true);
    expect(workers).toHaveLength(1);
    const input = workers[0]?.posted[0]?.input;
    expect(input?.modelId).toBe('first-order-decay');
    expect(input?.initialState).toBe(useResultsStore.getState().fitResult?.initialState);
    expect(useSamplingStore.getState().status).toBe('running');
    cancelSampling();
    expect(useSamplingStore.getState().status).toBe('cancelled');
    expect(workers[0]?.terminateCalls).toBeGreaterThanOrEqual(1);
  });
});