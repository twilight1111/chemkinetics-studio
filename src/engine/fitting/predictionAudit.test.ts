import { describe, expect, it } from 'vitest';
import { solveOde } from '../solver';
import { listModels } from '../models/registry';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { fitFirstOrderDecay } from './firstOrderFit';
import { fitResidualsToCsv } from '../data/export';
import { parseCsv } from '../data/csv';
import { generateSyntheticDataset } from '../data/synthetic';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig } from '../types/fitting';

/**
 * Audit of the prediction / residual-export chain reported for fit-residuals
 * (1).csv and (2).csv. The computation must reflect the user-confirmed initial
 * state, map species by name (never by an unverified array position), and the
 * export must be self-auditable against the same result object the UI reads.
 */

const IC_A = 0.9904383777061585;

// Observed columns reconstructed from the uploaded fit-residuals (1).csv.
const OBS_A = [
  0.9904383777061585, 0.8036527849595727, 0.6667711451874195, 0.5473379795681115,
  0.44633643704733467, 0.36995901532204767, 0.30572507999347354, 0.24933408351329125,
  0.202773312879589, 0.1693168713792976, 0.1339522706756339, 0.1113475455894133,
  0.09033395700694516, 0.07404559475004459, 0.06062218354336169, 0.050825942532189354,
  0.04108838497961778, 0.03335164172783324, 0.027460056856491187, 0.022578087526114326,
  0.01809339019440661, 0.014772904380012893, 0.01228771894909145, 0.010178229822643024,
  0.008276945211123505, 0.006766834964274693, 0.005502354760494637, 0.004468112371852968,
  0.003724854344704249, 0.0030556168525063127, 0.002472782213251022,
];
const OBS_B = [
  0, 0.17920117858326975, 0.33373037112814985, 0.44305888166099805, 0.5326141078613443,
  0.6384632523939906, 0.7014887725854891, 0.7611651800774599, 0.7866390325015645,
  0.8272835042732993, 0.8596102617426113, 0.892134648849215, 0.898168457053397,
  0.9287757753570113, 0.941296070785366, 0.9367278371461006, 0.9551197201679693,
  0.9700741868978934, 0.9926753603889744, 0.9665013301037813, 0.9797806047982031,
  0.9830574418479877, 0.9754365051706929, 0.9866882038519629, 0.9704432019098423,
  0.9942774978972375, 0.9797774576946797, 0.9994119930258327, 1.0002297253816854,
  0.9932850677034755, 1.0042792562018803,
];
const UPLOADED_TIMES = Array.from({ length: 31 }, (_, i) => i * 2);

function uploadedDataset(species: string[] = ['A', 'B']): ExperimentDataset {
  return {
    id: 'uploaded-real',
    name: 'uploaded-real',
    source: 'csv-import',
    synthetic: false,
    species,
    points: UPLOADED_TIMES.map((t, i) => ({
      t,
      concentrations: { A: OBS_A[i], B: OBS_B[i] },
    })),
    units: { time: 's', concentration: 'mol/L' },
  };
}

function config(ic: InitialState): FitConfig {
  return { modelId: 'first-order-decay', initialState: ic };
}

const REAL_IC: InitialState = { t0: 0, values: { A: IC_A, B: 0 } };

function noiselessDecayDataset(species: string[] = ['A', 'B']): ExperimentDataset {
  const points = UPLOADED_TIMES.map((t) => {
    const [a, b] = firstOrderDecay.analytical!(t, [1, 0], [0.1]);
    return { t, concentrations: { A: a, B: b } };
  });
  return {
    id: 'noiseless',
    name: 'noiseless',
    source: 'csv-import',
    synthetic: false,
    species,
    points,
    units: { time: 's', concentration: 'mol/L' },
  };
}

describe('① initial state: solution at t=0 equals y0 for every legal model', () => {
  for (const model of listModels()) {
    it(`${model.id}: y(t0) === y0 (dopri5 and rk4), species mapped by name`, () => {
      const values: Record<string, number> = {};
      model.species.forEach((sp, i) => {
        values[sp] = [1, 0.5, 0.25][i];
      });
      const y0 = model.species.map((sp) => values[sp]);
      const params = model.parameters.map((p) => p.initial);
      const tEval = [0, 1, 2, 5, 10];
      for (const method of ['dopri5', 'rk4'] as const) {
        const res = solveOde(
          { rhs: model.rhs, t0: 0, y0, params },
          { method, tEval, rtol: 1e-10, atol: 1e-12 },
        );
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        expect(res.value.t[0]).toBe(0);
        const row0 = res.value.y[0];
        model.species.forEach((sp, j) => {
          expect(Math.abs(row0[j] - values[sp])).toBeLessThanOrEqual(1e-12);
        });
      }
    });
  }

  it('fit residuals at t0 equal the confirmed initial state (A0, B0)', () => {
    const res = fitFirstOrderDecay(uploadedDataset(), config(REAL_IC));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const atT0 = res.value.residuals.filter((r) => r.t === REAL_IC.t0);
    expect(atT0.length).toBe(2);
    for (const r of atT0) {
      expect(Math.abs(r.predicted - REAL_IC.values[r.species])).toBeLessThanOrEqual(1e-12);
    }
  });
});

describe('② analytical comparison: A0=1, B0=0, k=0.1, 0–60 s', () => {
  it('numerical solution matches the closed form within 1e-6 and conserves mass', () => {
    const y0 = [1, 0];
    const k = 0.1;
    const tEval = UPLOADED_TIMES;
    const res = solveOde(
      { rhs: firstOrderDecay.rhs, t0: 0, y0, params: [k] },
      { method: 'dopri5', tEval, rtol: 1e-10, atol: 1e-12 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    let maxErr = 0;
    res.value.y.forEach((row, i) => {
      const exact = firstOrderDecay.analytical!(tEval[i], y0, [k]);
      for (let j = 0; j < 2; j++) maxErr = Math.max(maxErr, Math.abs(row[j] - exact[j]));
      expect(Math.abs(row[0] + row[1] - 1)).toBeLessThanOrEqual(1e-9);
    });
    expect(maxErr).toBeLessThanOrEqual(1e-6);
    // A strictly decreasing, B strictly increasing.
    for (let i = 1; i < res.value.y.length; i++) {
      expect(res.value.y[i][0]).toBeLessThan(res.value.y[i - 1][0]);
      expect(res.value.y[i][1]).toBeGreaterThan(res.value.y[i - 1][1]);
    }
  });
});

describe('③ species-order permutation never mismatches A and B', () => {
  it('dataset.species [B,A] gives the same k and correct per-species predictions', () => {
    const normal = fitFirstOrderDecay(noiselessDecayDataset(['A', 'B']), config({ t0: 0, values: { A: 1, B: 0 } }));
    const reversed = fitFirstOrderDecay(noiselessDecayDataset(['B', 'A']), config({ t0: 0, values: { A: 1, B: 0 } }));
    expect(normal.ok && reversed.ok).toBe(true);
    if (!normal.ok || !reversed.ok) return;
    expect(Math.abs(normal.value.params.k - reversed.value.params.k)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(reversed.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    for (const r of reversed.value.residuals) {
      const [a, b] = firstOrderDecay.analytical!(r.t, [1, 0], [reversed.value.params.k]);
      const exact = r.species === 'A' ? a : b;
      expect(Math.abs(r.predicted - exact)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('CSV header time,B,A parses to species [B,A] and fits identically', () => {
    const lines = ['time,B,A'];
    for (const t of UPLOADED_TIMES) {
      const [a, b] = firstOrderDecay.analytical!(t, [1, 0], [0.1]);
      lines.push(`${t},${b},${a}`);
    }
    const parsed = parseCsv(lines.join('\n'), { name: 'perm', timeUnit: 's', concentrationUnit: 'mol/L' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.species).toEqual(['B', 'A']);
    const res = fitFirstOrderDecay(parsed.value, config({ t0: 0, values: { A: 1, B: 0 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Math.abs(res.value.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    for (const r of res.value.residuals) {
      const [a, b] = firstOrderDecay.analytical!(r.t, [1, 0], [res.value.params.k]);
      const exact = r.species === 'A' ? a : b;
      expect(Math.abs(r.predicted - exact)).toBeLessThanOrEqual(1e-6);
    }
  });
});

describe('④ CSV export consistency with the computed result and the UI', () => {
  it('predicted matches the model, residual = observed - predicted, t0 = IC, metadata is provenance', () => {
    const res = fitFirstOrderDecay(noiselessDecayDataset(), config({ t0: 0, values: { A: 1, B: 0 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    const csv = fitResidualsToCsv(fit);
    const allLines = csv.split('\n');

    const meta: Record<string, string> = {};
    for (const l of allLines) {
      if (!l.startsWith('#')) continue;
      const eq = l.indexOf('=');
      meta[l.slice(1, eq).trim()] = l.slice(eq + 1).trim();
    }
    expect(meta.model).toBe(fit.modelId);
    expect(meta.initial_t0).toBe(String(fit.initialState.t0));
    expect(meta.initial_A).toBe(String(fit.initialState.values.A));
    expect(meta.initial_B).toBe(String(fit.initialState.values.B));
    expect(meta.param_k).toBe(String(fit.params.k));
    expect(meta.converged).toBe(String(fit.converged));
    expect(meta.sse).toBe(String(fit.metrics.sse));
    expect(meta.n).toBe(String(fit.metrics.n));

    const dataLines = allLines.filter((l) => l !== '' && !l.startsWith('#'));
    expect(dataLines[0]).toBe('t,species,observed,predicted,residual');
    const rows = dataLines.slice(1).map((l) => l.split(','));
    expect(rows.length).toBe(fit.residuals.length);
    rows.forEach((cells, i) => {
      const [t, sp, obs, pred, resid] = cells;
      const rp = fit.residuals[i];
      // Export reads the very same result object the UI residual table renders.
      expect(Number(t)).toBe(rp.t);
      expect(sp).toBe(rp.species);
      expect(Number(obs)).toBe(rp.observed);
      expect(Number(pred)).toBe(rp.predicted);
      expect(Number(resid)).toBe(rp.residual);
      expect(Number(resid)).toBeCloseTo(Number(obs) - Number(pred), 12);
      const [a, b] = firstOrderDecay.analytical!(
        Number(t) - fit.initialState.t0,
        [fit.initialState.values.A, fit.initialState.values.B],
        [fit.params.k],
      );
      const exact = sp === 'A' ? a : b;
      expect(Math.abs(Number(pred) - exact)).toBeLessThanOrEqual(1e-6);
      if (Number(t) === fit.initialState.t0) {
        expect(Math.abs(Number(pred) - fit.initialState.values[sp])).toBeLessThanOrEqual(1e-12);
      }
    });
  });
});

describe('⑤ independent fit on the uploaded data (reference values are not hardcoded)', () => {
  it('recovers a sensible k, is locally SSE-optimal, and predicts consistently', () => {
    const ds = uploadedDataset();
    const res = fitFirstOrderDecay(ds, config(REAL_IC));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    const k = fit.params.k;
    // Loose sanity band only; the reference k≈0.0993 comes from a 3-parameter
    // fit (A0/B0 free). P1 fits k with the confirmed IC fixed, so we assert
    // local optimality and analytic consistency rather than a target value.
    expect(k).toBeGreaterThan(0.08);
    expect(k).toBeLessThan(0.12);

    const a0 = fit.residuals.find((r) => r.t === 0 && r.species === 'A');
    expect(a0).toBeDefined();
    expect(Math.abs(a0!.predicted - IC_A)).toBeLessThanOrEqual(1e-12);

    const sseAt = (kk: number): number => {
      let s = 0;
      for (const pt of ds.points) {
        const [a, b] = firstOrderDecay.analytical!(pt.t, [IC_A, 0], [kk]);
        s += (pt.concentrations.A! - a) ** 2 + (pt.concentrations.B! - b) ** 2;
      }
      return s;
    };
    const sseHat = sseAt(k);
    expect(sseHat).toBeLessThanOrEqual(sseAt(k * 1.01));
    expect(sseHat).toBeLessThanOrEqual(sseAt(k * 0.99));

    for (const r of fit.residuals) {
      const [a, b] = firstOrderDecay.analytical!(r.t, [IC_A, 0], [k]);
      const exact = r.species === 'A' ? a : b;
      expect(Math.abs(r.predicted - exact)).toBeLessThanOrEqual(1e-6);
      expect(r.residual).toBeCloseTo(r.observed - r.predicted, 12);
    }

    const meanResid = fit.residuals.reduce((s, r) => s + r.residual, 0) / fit.residuals.length;
    expect(Math.abs(meanResid)).toBeLessThan(0.02);
    expect(fit.metrics.r2!).toBeGreaterThan(0.9);
    expect(fit.warnings).toEqual([]);

    const aPred = fit.residuals.filter((r) => r.species === 'A').map((r) => r.predicted);
    const bPred = fit.residuals.filter((r) => r.species === 'B').map((r) => r.predicted);
    for (let i = 1; i < aPred.length; i++) {
      expect(aPred[i]).toBeLessThan(aPred[i - 1]);
      expect(bPred[i]).toBeGreaterThan(bPred[i - 1]);
    }
  });
});

describe('Fix B: warnings surface an IC/data mismatch instead of a silent green fit', () => {
  it('warns for the CSV(1) scenario: confirmed A0=1e-7 against data of order 1', () => {
    const res = fitFirstOrderDecay(uploadedDataset(), config({ t0: 0, values: { A: 1e-7, B: 0 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings.length).toBeGreaterThan(0);
    expect(res.value.warnings.some((w) => w.includes('A'))).toBe(true);
    expect(res.value.metrics.r2!).toBeLessThan(0);
  });

  it('warns for the CSV(2) scenario: confirmed A0=1e-7, B0=1', () => {
    const res = fitFirstOrderDecay(uploadedDataset(), config({ t0: 0, values: { A: 1e-7, B: 1 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings.length).toBeGreaterThan(0);
  });

  it('does NOT warn for a legitimate dilute experiment (R2-01 counterexample)', () => {
    const ic: InitialState = { t0: 0, values: { A: 1e-7, B: 0 } };
    const gen = generateSyntheticDataset(firstOrderDecay, ic, [0.1], {
      name: 'dilute',
      tGrid: UPLOADED_TIMES,
      noiseSd: 0,
      seed: 1,
    });
    expect(gen.ok).toBe(true);
    if (!gen.ok) return;
    const res = fitFirstOrderDecay(gen.value, config(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings).toEqual([]);
  });

  it('does NOT warn when the confirmed IC matches the data', () => {
    const res = fitFirstOrderDecay(uploadedDataset(), config(REAL_IC));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings).toEqual([]);
  });
});