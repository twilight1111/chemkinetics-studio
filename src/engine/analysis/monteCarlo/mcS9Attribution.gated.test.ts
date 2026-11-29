import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { fitModel } from '../../fitting';
import { runJackknife } from '../../uncertainty/jackknife';
import { getModel } from '../../models/registry';
import type { FitConfig, FitResult } from '../../types/fitting';
import type { ExperimentDataset } from '../../types/data';
import { datasetFingerprint, generateDataset } from './dgp';
import { getScenario } from './scenarios';
import { deriveTrialSeeds } from './seeds';

/**
 * Gated S9-A/S9-B attribution audit. Resolves the EFFECTIVE optimizer config
 * from the stored configs plus model defaults, then deterministically replays
 * the main fit and jackknife of every availability-flip trial. The replay must
 * reproduce the archived dataset hash, fit estimates and jackknife counts
 * before any attribution is accepted. Only analysis: frozen algorithms and raw
 * evidence are never modified.
 *
 *   MC_S9AUDIT=1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcS9Attribution.gated.test.ts
 */

const enabled = process.env.MC_S9AUDIT === '1';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const outFile =
  process.env.MC_S9AUDIT_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', 'S9B_attribution.json');

interface RawJackknife {
  valid: boolean;
  nFailed: number;
  nObservations: number;
}

interface RawTrial {
  trialIndex: number;
  datasetHash: string;
  seeds: { data: number; boot: number; opt: number };
  fit: { status: string; params: Record<string, number> | null };
  bca: {
    jackknife: RawJackknife | null;
    params: Record<string, { available: boolean }>;
  };
}

interface StoredConfig {
  configHash: string;
  masterSeed: number;
  scenarioId: string;
  studyConfig: {
    scenario: {
      dataSeedKey: string;
      R: number;
      B: number;
      bootStream: string;
      fit: {
        modelId: string;
        initialParams?: Record<string, number>;
        bounds?: Record<string, [number, number]>;
        multiStart: number;
      };
    };
  };
}

function loadTrials(arm: string): RawTrial[] {
  const text = readFileSync(join(rawRoot, arm, 'trials.jsonl'), 'utf8');
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as RawTrial);
}

function loadConfig(arm: string): StoredConfig {
  return JSON.parse(readFileSync(join(rawRoot, arm, 'config.json'), 'utf8')) as StoredConfig;
}

function modelDefaults() {
  const res = getModel('consecutive-first-order');
  if (!res.ok) throw new Error('model registry missing consecutive-first-order');
  const initial: Record<string, number> = {};
  const bounds: Record<string, [number, number]> = {};
  for (const p of res.value.parameters) {
    initial[p.id] = p.initial;
    bounds[p.id] = [p.lower, p.upper];
  }
  return { initial, bounds };
}

function replay(arm: string, trialIndex: number): {
  dataset: ExperimentDataset;
  fit: FitResult;
  jk: ReturnType<typeof runJackknife>;
} {
  const spec = getScenario(arm);
  const seeds = deriveTrialSeeds(spec.dataSeedKey, trialIndex, spec.bootStream);
  const dataset = generateDataset(spec.dgp, `${spec.id}-trial-${trialIndex}`, seeds.data);
  const config: FitConfig = {
    modelId: spec.fit.modelId,
    initialState: { t0: 0, values: { ...spec.dgp.initial } },
    bounds: spec.fit.bounds,
    weights: spec.fit.weights,
    optimizer: {
      method: 'lm',
      initialParams: spec.fit.initialParams,
      multiStart: spec.fit.multiStart,
      seed: seeds.opt,
    },
  };
  const fitRes = fitModel(dataset, config);
  if (!fitRes.ok) throw new Error(`${arm} trial ${trialIndex} replay fit failed: ${fitRes.error.code}`);
  const jk = runJackknife(dataset, fitRes.value, fitModel);
  return { dataset, fit: fitRes.value, jk };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function diffBins(diffs: number[]) {
  const bins = {
    equal: 0,
    gt0_le1e15: 0,
    gt1e15_le1e12: 0,
    gt1e12_le1e10: 0,
    gt1e10: 0,
  };
  for (const d of diffs) {
    if (d === 0) bins.equal++;
    else if (d <= 1e-15) bins.gt0_le1e15++;
    else if (d <= 1e-12) bins.gt1e15_le1e12++;
    else if (d <= 1e-10) bins.gt1e12_le1e10++;
    else bins.gt1e10++;
  }
  const nonzero = diffs.filter((d) => d > 0).sort((a, b) => a - b);
  return {
    bins,
    nNonzero: nonzero.length,
    minNonzero: nonzero[0] ?? 0,
    medianNonzero: quantile(nonzero, 0.5),
    p95Nonzero: quantile(nonzero, 0.95),
    maxNonzero: nonzero[nonzero.length - 1] ?? 0,
  };
}

it.skipIf(!enabled)(
  'S9-A/B: effective-config attribution and jackknife replay of availability flips',
  () => {
    const A = loadTrials('S9-A');
    const B = loadTrials('S9-B');
    expect(A.length).toBe(B.length);
    const N = A.length;
    const cfgA = loadConfig('S9-A');
    const cfgB = loadConfig('S9-B');
    const defaults = modelDefaults();

    // --- pairing ---
    let datasetMismatch = 0;
    let seedMismatch = 0;
    for (let i = 0; i < N; i++) {
      if (A[i].datasetHash !== B[i].datasetHash) datasetMismatch++;
      if (JSON.stringify(A[i].seeds) !== JSON.stringify(B[i].seeds)) seedMismatch++;
    }

    // --- effective config resolution ---
    const fitA = cfgA.studyConfig.scenario.fit;
    const fitB = cfgB.studyConfig.scenario.fit;
    const resolveInitial = (explicit?: Record<string, number>) => ({
      k1: explicit?.k1 ?? defaults.initial.k1,
      k2: explicit?.k2 ?? defaults.initial.k2,
    });
    const resolveBounds = (explicit?: Record<string, [number, number]>) => ({
      k1: explicit?.k1 ?? defaults.bounds.k1,
      k2: explicit?.k2 ?? defaults.bounds.k2,
    });
    const effA = {
      modelId: fitA.modelId,
      explicitInitialParams: fitA.initialParams ?? null,
      resolvedInitialParams: resolveInitial(fitA.initialParams),
      explicitBounds: fitA.bounds ?? null,
      resolvedBounds: resolveBounds(fitA.bounds),
      multiStart: fitA.multiStart,
    };
    const effB = {
      modelId: fitB.modelId,
      explicitInitialParams: fitB.initialParams ?? null,
      resolvedInitialParams: resolveInitial(fitB.initialParams),
      explicitBounds: fitB.bounds ?? null,
      resolvedBounds: resolveBounds(fitB.bounds),
      multiStart: fitB.multiStart,
    };
    const initialEqual =
      effA.resolvedInitialParams.k1 === effB.resolvedInitialParams.k1 &&
      effA.resolvedInitialParams.k2 === effB.resolvedInitialParams.k2;
    const boundsEqual = JSON.stringify(effA.resolvedBounds) === JSON.stringify(effB.resolvedBounds);

    // --- fit-difference distribution (all trials, no replay) ---
    const params = ['k1', 'k2'];
    const fitDiff: Record<string, ReturnType<typeof diffBins>> = {};
    for (const p of params) {
      const diffs: number[] = [];
      for (let i = 0; i < N; i++) {
        const fa = A[i].fit.params?.[p];
        const fb = B[i].fit.params?.[p];
        if (fa !== undefined && fb !== undefined) diffs.push(Math.abs(fa - fb));
      }
      fitDiff[p] = diffBins(diffs);
    }

    // --- availability flips (trial-level; both params agree) ---
    const flipIndices: number[] = [];
    for (let i = 0; i < N; i++) {
      const aAvail = !!A[i].bca.params.k1?.available;
      const bAvail = !!B[i].bca.params.k1?.available;
      expect(!!A[i].bca.params.k2?.available).toBe(aAvail);
      expect(!!B[i].bca.params.k2?.available).toBe(bAvail);
      if (aAvail !== bAvail) flipIndices.push(i);
    }

    // --- control: jackknife failure deltas vs main-fit changes (all trials) ---
    const control = {
      fitEqualTrials: 0,
      fitEqualJkFailDiff: 0,
      fitChangedTrials: 0,
      fitChangedJkFailDiff: 0,
      fitChangedValidFlip: 0,
    };
    for (let i = 0; i < N; i++) {
      const fa = A[i].fit.params;
      const fb = B[i].fit.params;
      const jkA = A[i].bca.jackknife;
      const jkB = B[i].bca.jackknife;
      if (!fa || !fb || !jkA || !jkB) continue;
      const same =
        fa.k1 === fb.k1 && fa.k2 === fb.k2;
      if (same) {
        control.fitEqualTrials++;
        if (jkA.nFailed !== jkB.nFailed) control.fitEqualJkFailDiff++;
      } else {
        control.fitChangedTrials++;
        if (jkA.nFailed !== jkB.nFailed) control.fitChangedJkFailDiff++;
        if (jkA.valid !== jkB.valid) control.fitChangedValidFlip++;
      }
    }

    // --- deterministic replay of every flip trial ---
    const perTrial: Array<Record<string, unknown>> = [];
    let datasetHashMismatch = 0;
    let fitExactMismatch = 0;
    let fitMaxAbsMismatch = 0;
    let jkFailedMismatch = 0;
    let jkValidMismatch = 0;
    let reproducedFlips = 0;

    for (const i of flipIndices) {
      expect(A[i].seeds).toEqual(B[i].seeds);
      const ra = replay('S9-A', i);
      const rb = replay('S9-B', i);
      const hashA = datasetFingerprint(ra.dataset);
      const hashB = datasetFingerprint(rb.dataset);
      if (hashA !== A[i].datasetHash || hashB !== B[i].datasetHash) datasetHashMismatch++;
      const fitAReplay = ra.fit.params;
      const fitBReplay = rb.fit.params;
      const storedA = A[i].fit.params;
      const storedB = B[i].fit.params;
      if (!storedA || !storedB) continue;
      for (const p of params) {
        if (fitAReplay[p] !== storedA[p] || fitBReplay[p] !== storedB[p]) fitExactMismatch++;
        fitMaxAbsMismatch = Math.max(
          fitMaxAbsMismatch,
          Math.abs(fitAReplay[p] - storedA[p]),
          Math.abs(fitBReplay[p] - storedB[p]),
        );
      }
      const jkA = ra.jk;
      const jkB = rb.jk;
      if (!jkA.ok || !jkB.ok) throw new Error(`trial ${i}: replay jackknife structural error`);
      const jkAValue = jkA.value;
      const jkBValue = jkB.value;
      const storedJkA = A[i].bca.jackknife;
      const storedJkB = B[i].bca.jackknife;
      if (!storedJkA || !storedJkB) continue;
      if (jkAValue.nFailed !== storedJkA.nFailed || jkBValue.nFailed !== storedJkB.nFailed) {
        jkFailedMismatch++;
      }
      if (jkAValue.valid !== storedJkA.valid || jkBValue.valid !== storedJkB.valid) jkValidMismatch++;
      if (
        jkAValue.valid === !!A[i].bca.params.k1?.available &&
        jkBValue.valid === !!B[i].bca.params.k1?.available
      ) {
        reproducedFlips++;
      }

      const failuresOf = (recs: typeof jkAValue.records) =>
        recs
          .filter((r) => r.status !== 'success')
          .map((r) => ({
            observationIndex: r.index,
            t: r.t,
            species: r.species,
            reason: r.failureReason,
            code: r.failureCode,
            boundHit: r.boundHit,
          }));
      const failA = failuresOf(jkAValue.records);
      const failB = failuresOf(jkBValue.records);
      const key = (f: { t: number; species: string }) => `${f.t}|${f.species}`;
      const setA = new Set(failA.map(key));
      const setB = new Set(failB.map(key));
      perTrial.push({
        trialIndex: i,
        direction:
          jkAValue.valid && !jkBValue.valid
            ? 'A-only-available'
            : !jkAValue.valid && jkBValue.valid
              ? 'B-only-available'
              : 'unchanged',
        fitDiff: {
          k1: Math.abs((storedA.k1 ?? NaN) - (storedB.k1 ?? NaN)),
          k2: Math.abs((storedA.k2 ?? NaN) - (storedB.k2 ?? NaN)),
        },
        jackknife: {
          A: { nFailed: jkAValue.nFailed, valid: jkAValue.valid, failures: failA },
          B: { nFailed: jkBValue.nFailed, valid: jkBValue.valid, failures: failB },
          failuresOnlyInA: failA.filter((f) => !setB.has(key(f))),
          failuresOnlyInB: failB.filter((f) => !setA.has(key(f))),
        },
      });
    }

    const out = {
      generatedAt: new Date().toISOString(),
      arms: ['S9-A', 'S9-B'],
      N,
      pairing: { datasetMismatch, seedMismatch },
      storedConfigs: {
        A: { configHash: cfgA.configHash, masterSeed: cfgA.masterSeed },
        B: { configHash: cfgB.configHash, masterSeed: cfgB.masterSeed },
      },
      modelDefaults: defaults,
      effectiveConfig: {
        A: effA,
        B: effB,
        initialParamsNumericallyEqual: initialEqual,
        boundsEqual,
        multiStartDiffers: effA.multiStart !== effB.multiStart,
        conclusion: initialEqual
          ? 'Explicit S9-A initialParams equal the consecutive-first-order model defaults, so the only effective optimizer difference is multiStart (1 vs 3). multiStart also adds two seeded starts and splits the per-start evaluation budget.'
          : 'Initial values differ in addition to multiStart.',
      },
      fitDiffDistribution: fitDiff,
      jackknifeControl: control,
      flips: {
        n: flipIndices.length,
        indices: flipIndices,
        aOnly: flipIndices.filter((i) => !!A[i].bca.params.k1?.available),
        bOnly: flipIndices.filter((i) => !A[i].bca.params.k1?.available),
      },
      replayReproducibility: {
        replayedTrials: flipIndices.length,
        datasetHashMismatch,
        fitExactMismatch,
        fitMaxAbsMismatch,
        jackknifeFailedMismatch: jkFailedMismatch,
        jackknifeValidMismatch: jkValidMismatch,
        reproducedFlips,
      },
      perTrial,
    };
    writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`, 'utf8');

    expect(datasetHashMismatch).toBe(0);
    expect(fitExactMismatch).toBe(0);
    expect(jkFailedMismatch).toBe(0);
    expect(jkValidMismatch).toBe(0);
    expect(reproducedFlips).toBe(flipIndices.length);
    expect(initialEqual).toBe(true);
    expect(boundsEqual).toBe(true);
    expect(control.fitEqualJkFailDiff).toBe(0);
  },
  120_000,
);
