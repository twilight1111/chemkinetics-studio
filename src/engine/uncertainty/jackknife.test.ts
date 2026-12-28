/**
 * Observation-level jackknife (D4/D6). Structural guarantees (full time grid,
 * single deleted scalar, index-aligned WLS weights, warm start) are verified
 * with a capturing refit double; failure recording and determinism use a real
 * deterministic double / the real fitModel.
 */
import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { err, ok } from '../types/errors';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig, WeightConfig } from '../types/fitting';
import { jackknifeLooValues, runJackknife, type JackknifeRefitFn } from './jackknife';

const K1 = 0.08;
const K2 = 0.025;
const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const tGrid = Array.from({ length: 7 }, (_, i) => i * 10); // 0..60 s, 7 points

function dataset(noiseSd = 0.01, seed = 31): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [K1, K2], {
    name: 'jackknife-test',
    tGrid,
    noiseSd,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const ds = dataset();
const baseFit = (() => {
  const res = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
})();
const N_OBS = baseFit.residuals.length; // 7 points x 3 species
/** Snapshot taken BEFORE any jackknife run, to detect mutation. */
const dsSnapshot = JSON.stringify(ds);

/** Refit double that returns the original fit unchanged and captures inputs. */
function capturingDouble(): {
  refit: JackknifeRefitFn;
  datasets: ExperimentDataset[];
  configs: FitConfig[];
} {
  const datasets: ExperimentDataset[] = [];
  const configs: FitConfig[] = [];
  return {
    datasets,
    configs,
    refit: (d, c) => {
      datasets.push(d);
      configs.push(c);
      return ok(baseFit);
    },
  };
}

describe('J1/J2: deletion unit and dataset immutability', () => {
  const capture = capturingDouble();
  const res = runJackknife(ds, baseFit, capture.refit);
  if (!res.ok) throw new Error(res.error.message);
  const summary = res.value;

  it('keeps the full time grid and removes exactly the target scalar', () => {
    expect(summary.nObservations).toBe(N_OBS);
    expect(capture.datasets).toHaveLength(N_OBS);
    capture.datasets.forEach((d, i) => {
      const target = baseFit.residuals[i];
      expect(d.points).toHaveLength(ds.points.length);
      expect(d.points.map((p) => p.t)).toEqual(ds.points.map((p) => p.t));
      for (let p = 0; p < d.points.length; p++) {
        const original = ds.points[p].concentrations;
        const current = d.points[p].concentrations;
        for (const sp of Object.keys(original)) {
          if (ds.points[p].t === target.t && sp === target.species) {
            expect(current[sp]).toBeUndefined();
          } else {
            expect(current[sp]).toBe(original[sp]);
          }
        }
      }
    });
  });

  it('never mutates the original dataset or its point objects', () => {
    expect(JSON.stringify(ds)).toBe(dsSnapshot);
    expect(ds.points[0].concentrations).toHaveProperty('A');
    expect(ds.points[0].concentrations).toHaveProperty('B');
    expect(ds.points[0].concentrations).toHaveProperty('C');
  });

  it('records every deletion index and the target (t, species)', () => {
    summary.records.forEach((r, i) => {
      expect(r.index).toBe(i);
      expect(r.t).toBe(baseFit.residuals[i].t);
      expect(r.species).toBe(baseFit.residuals[i].species);
    });
  });
});

describe('J3: WLS weights stay index-aligned', () => {
  const weights: WeightConfig = {
    mode: 'wls',
    bySpecies: {
      A: { kind: 'absolute', sigma: 0.02 },
      B: { kind: 'absolute', sigma: 0.02 },
      C: { kind: 'absolute', sigma: 0.02 },
    },
  };
  const wlsFit = (() => {
    const res = fitModel(ds, {
      modelId: 'consecutive-first-order',
      initialState: ic,
      weights,
    });
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  })();

  it('drops exactly the i-th weight and keeps every other one unchanged', () => {
    expect(wlsFit.weightMode).toBe('wls');
    const capture = capturingDouble();
    const res = runJackknife(ds, wlsFit, capture.refit);
    expect(res.ok).toBe(true);
    capture.configs.forEach((cfg, i) => {
      expect(cfg.weights?.mode).toBe('wls');
      const specs = cfg.weights?.byObservation ?? [];
      expect(specs).toHaveLength(N_OBS - 1);
      let k = 0;
      for (let j = 0; j < N_OBS; j++) {
        if (j === i) continue;
        expect(specs[k]).toEqual({
          t: wlsFit.residuals[j].t,
          species: wlsFit.residuals[j].species,
          weight: wlsFit.weightsUsed[j],
        });
        k++;
      }
    });
  });

  it('leaves OLS refits unweighted', () => {
    const capture = capturingDouble();
    runJackknife(ds, baseFit, capture.refit);
    for (const cfg of capture.configs) expect(cfg.weights).toBeUndefined();
  });
});

describe('J4: warm start and failure recording', () => {
  it('warm-starts from the original optimum with unchanged bounds/IC/solver', () => {
    const capture = capturingDouble();
    runJackknife(ds, baseFit, capture.refit);
    for (const cfg of capture.configs) {
      expect(cfg.optimizer?.method).toBe('lm');
      expect(cfg.optimizer?.multiStart).toBe(1);
      expect(cfg.optimizer?.initialParams).toBe(baseFit.params);
      expect(cfg.bounds).toBe(baseFit.boundsUsed);
      expect(cfg.initialState).toBe(baseFit.initialState);
      if (baseFit.solverUsed) {
        expect(cfg.solver).toEqual({
          rtol: baseFit.solverUsed.rtol,
          atol: baseFit.solverUsed.atol,
          maxSteps: baseFit.solverUsed.maxSteps,
        });
      }
    }
  });

  it('records every failure kind and rejects BCa (valid = false)', () => {
    let call = 0;
    const refit: JackknifeRefitFn = () => {
      const i = call++;
      if (i === 0) return err('SOLVER_DIVERGED', 'double: solver failure');
      if (i === 1)
        return ok({
          ...baseFit,
          converged: false,
          optimization: { ...baseFit.optimization, termination: 'max-iterations' },
        });
      if (i === 2) return ok({ ...baseFit, quality: { ...baseFit.quality, status: 'invalid' } });
      if (i === 3)
        return ok({
          ...baseFit,
          params: { ...baseFit.params, k1: baseFit.boundsUsed.k1[0] },
        });
      return ok(baseFit);
    };
    const res = runJackknife(ds, baseFit, refit);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const s = res.value;
    expect(s.records).toHaveLength(N_OBS);
    expect(s.nFailed).toBe(4);
    expect(s.boundHitObservations).toBe(1);
    expect(s.failureCounts).toEqual({
      SOLVER_DIVERGED: 1,
      'not-converged': 1,
      'invalid-quality': 1,
      'bound-hit': 1,
    });
    expect(s.valid).toBe(false);
    expect(jackknifeLooValues(s, 'k1')).toBeNull();
    // Diagnostics are still complete for the failed records.
    expect(s.records[0].failureReason).toBe('fit-error');
    expect(s.records[0].failureCode).toBe('SOLVER_DIVERGED');
    expect(s.records[3].boundHit).toBe(true);
    expect(s.records[3].failureReason).toBe('bound-hit');
  });

  it('exposes LOO values only when every deletion succeeded', () => {
    const capture = capturingDouble();
    const res = runJackknife(ds, baseFit, capture.refit);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.valid).toBe(true);
    const loo = jackknifeLooValues(res.value, 'k1');
    expect(loo).toHaveLength(N_OBS);
    for (const v of loo ?? []) expect(v).toBe(baseFit.params.k1);
  });

  it('reports real progress ending at (n, n)', () => {
    const calls: [number, number][] = [];
    runJackknife(ds, baseFit, capturingDouble().refit, {
      onProgress: (c, t) => calls.push([c, t]),
    });
    expect(calls).toHaveLength(N_OBS);
    expect(calls[0]).toEqual([1, N_OBS]);
    expect(calls[calls.length - 1]).toEqual([N_OBS, N_OBS]);
  });
});

describe('alignment pre-check', () => {
  it('refuses a dataset whose observation no longer matches the fit', () => {
    const changed: ExperimentDataset = {
      ...ds,
      points: ds.points.map((p, i) =>
        i === 0
          ? { t: p.t, concentrations: { ...p.concentrations, A: (p.concentrations.A ?? 0) + 0.5 } }
          : p,
      ),
    };
    const res = runJackknife(changed, baseFit, capturingDouble().refit);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('BOOTSTRAP_INPUT_MISMATCH');
      expect(res.error.details?.kind).toBe('observation-changed');
    }
  });
});

describe('determinism with the real optimizer', () => {
  it('produces identical summaries across two runs (no RNG, warm start)', () => {
    const refit: JackknifeRefitFn = (d, c) => fitModel(d, c);
    const a = runJackknife(ds, baseFit, refit);
    const b = runJackknife(ds, baseFit, refit);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value).toEqual(b.value);
    const loo = jackknifeLooValues(a.value, 'k1');
    expect(loo).not.toBeNull();
    expect(loo?.some((v) => v !== baseFit.params.k1)).toBe(true);
  });
});

describe('deleting an observation that carries no information', () => {
  // At t = t0 the prediction does not depend on the parameters, so removing
  // that observation leaves the optimum where the warm start already is.
  it('does not count the refit as a failure', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const data = dataset(0.01, seed);
      const fit = fitModel(data, { modelId: 'consecutive-first-order', initialState: ic });
      if (!fit.ok) throw new Error(fit.error.message);
      const res = runJackknife(data, fit.value, (d, c) => fitModel(d, c));
      if (!res.ok) throw new Error(res.error.message);
      expect(res.value.failureCounts).toEqual({});
      expect(res.value.valid).toBe(true);
    }
  });
});
