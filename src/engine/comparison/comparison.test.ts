import { describe, expect, it } from 'vitest';
import type { ExperimentDataset, InitialState } from '../types/data';
import {
  chooseComparisonMetric,
  computeAkaikeRanking,
  gaussianInformationCriteria,
} from './ic';
import {
  compareInitialStates,
  compareObservationSets,
  collectCanonicalObservationSet,
} from './observationSet';
import { compareModels } from './multiModel';
import { comparisonRankingToCsv, comparisonResultToJson } from './comparisonExport';
import { computeMetrics } from '../fitting/metrics';
import { fitModel } from '../fitting';
import type { ComparisonRequest, ModelComparisonResult } from '../types/comparison';
import type { WeightConfig } from '../types/fitting';
import type { EngineResult } from '../types/errors';

function abDataset(): ExperimentDataset {
  const t = [0, 10, 20, 30, 40, 50, 60];
  const a = [1.0, 0.61, 0.37, 0.22, 0.14, 0.085, 0.05];
  const b = [0.0, 0.38, 0.62, 0.77, 0.85, 0.91, 0.948];
  return {
    id: 'ab',
    name: 'A→B 测试数据',
    source: 'preset',
    synthetic: true,
    species: ['A', 'B'],
    points: t.map((time, i) => ({ t: time, concentrations: { A: a[i], B: b[i] } })),
    units: { time: 's', concentration: 'mol/L' },
  };
}

const AB_IC: InitialState = { t0: 0, values: { A: 1, B: 0 } };

function rankedRequest(): ComparisonRequest {
  return {
    dataset: abDataset(),
    initialState: AB_IC,
    candidates: [{ modelId: 'first-order-decay' }],
  };
}

describe('gaussianInformationCriteria: independent formula and K=p+1', () => {
  it('matches AIC/AICc/BIC computed by hand with K = p + 1', () => {
    const sse = 7.3;
    const n = 12;
    const p = 2;
    const k = p + 1;
    const c = gaussianInformationCriteria(sse, n, p);
    const logTerm = n * (Math.log(2 * Math.PI) + 1 + Math.log(sse / n));
    expect(c.k).toBe(k);
    expect(c.aic).toBeCloseTo(logTerm + 2 * k, 10);
    expect(c.aicc).toBeCloseTo(logTerm + 2 * k + (2 * k * (k + 1)) / (n - k - 1), 10);
    expect(c.bic).toBeCloseTo(logTerm + k * Math.log(n), 10);
    expect(c.sse).toBe(sse);
    expect(c.rmse).toBeCloseTo(Math.sqrt(sse / n), 12);
  });

  it('counts the residual-variance parameter, unlike computeMetrics (p, no constant)', () => {
    const n = 10;
    const p = 1;
    // Residuals with sum of squares exactly 2.0.
    const residuals = Array.from({ length: n }, () => Math.sqrt(2.0 / n));
    const sse = residuals.reduce((s, r) => s + r * r, 0);
    const ours = gaussianInformationCriteria(sse, n, p);
    const theirs = computeMetrics(residuals, residuals.map(() => 1), p);
    // Our AIC = n(ln2π+1) + n·ln(SSE/n) + 2(p+1); theirs = n·ln(SSE/n) + 2p.
    const expectedGap = n * (Math.log(2 * Math.PI) + 1) + 2;
    expect(ours.aic! - theirs.aic).toBeCloseTo(expectedGap, 9);
  });

  it('returns null AICc when n − K − 1 ≤ 0 (K = p + 1)', () => {
    // n=4, p=2 => K=3 => n-K-1 = 0 => AICc undefined.
    const boundary = gaussianInformationCriteria(1.0, 4, 2);
    expect(boundary.aicc).toBeNull();
    expect(boundary.aic).not.toBeNull();
    // n=5, p=1 => K=2 => n-K-1 = 2 > 0 => AICc finite.
    const ok = gaussianInformationCriteria(1.0, 5, 1);
    expect(ok.aicc).not.toBeNull();
  });

  it('reports null criteria for a degenerate (SSE=0) perfect fit', () => {
    const c = gaussianInformationCriteria(0, 10, 1);
    expect(c.aic).toBeNull();
    expect(c.aicc).toBeNull();
    expect(c.bic).toBeNull();
  });
});

describe('deltas and Akaike weights', () => {
  it('computes deltas relative to the minimum', () => {
    const r = computeAkaikeRanking([10, 12, 14]);
    expect(r.deltas).toEqual([0, 2, 4]);
  });

  it('weights are exp(−Δ/2) normalised and sum to 1', () => {
    const r = computeAkaikeRanking([10, 12]);
    const raw0 = 1;
    const raw1 = Math.exp(-1);
    expect(r.weights![0]).toBeCloseTo(raw0 / (raw0 + raw1), 12);
    expect(r.weights![1]).toBeCloseTo(raw1 / (raw0 + raw1), 12);
    expect(r.sum!).toBeCloseTo(1, 12);
  });

  it('propagates null (a partially applicable criterion is never coerced)', () => {
    const r = computeAkaikeRanking([10, null, 12]);
    expect(r.deltas).toEqual([0, null, 2]);
    expect(r.weights).toEqual([null, null, null]);
    expect(r.sum).toBeNull();
  });

  it('distinguishes AICc metric from AIC fallback', () => {
    expect(chooseComparisonMetric([5, 6]).metric).toBe('aicc');
    const fallback = chooseComparisonMetric([5, null]);
    expect(fallback.metric).toBe('aic');
    expect(fallback.fallbackReason).toContain('回退 AIC');
    // Weights come from the chosen metric's own deltas: identical Δ gives the
    // same weight regardless of the absolute IC values, while a larger Δ (AIC
    // here) gives the runner-up a smaller weight than AICc would.
    const viaAicc = computeAkaikeRanking([5, 7]).weights!; // Δ = [0, 2]
    const sameDelta = computeAkaikeRanking([50, 52]).weights!; // Δ = [0, 2]
    const viaAic = computeAkaikeRanking([50, 70]).weights!; // Δ = [0, 20]
    expect(sameDelta[0]!).toBeCloseTo(viaAicc[0]!, 12);
    expect(viaAicc[1]!).toBeGreaterThan(viaAic[1]!);
  });
});

describe('observation-set and initial-state consistency', () => {
  it('rejects the same species observed at different times', () => {
    const base = abDataset();
    const shifted: ExperimentDataset = {
      ...base,
      points: base.points.map((p) => ({ ...p, t: p.t + 1 })),
    };
    const a = collectCanonicalObservationSet(base);
    const b = collectCanonicalObservationSet(shifted);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const cmp = compareObservationSets(a.value, b.value);
    expect(cmp.identical).toBe(false);
  });

  it('rejects a different missing mask', () => {
    const full = abDataset();
    const masked: ExperimentDataset = {
      ...full,
      points: full.points.map((p, i) =>
        i === 2 ? { ...p, concentrations: { A: p.concentrations.A } } : p,
      ),
    };
    const a = collectCanonicalObservationSet(full);
    const b = collectCanonicalObservationSet(masked);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const cmp = compareObservationSets(a.value, b.value);
    expect(cmp.identical).toBe(false);
    expect(cmp.identical === false && cmp.mismatch.missingKeys.length).toBeGreaterThan(0);
  });

  it('rejects the same keys with a different observed value', () => {
    const base = abDataset();
    const perturbed: ExperimentDataset = {
      ...base,
      points: base.points.map((p, i) =>
        i === 3
          ? { ...p, concentrations: { ...p.concentrations, A: (p.concentrations.A as number) * 1.01 } }
          : p,
      ),
    };
    const a = collectCanonicalObservationSet(base);
    const b = collectCanonicalObservationSet(perturbed);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    const cmp = compareObservationSets(a.value, b.value);
    expect(cmp.identical).toBe(false);
    expect(cmp.identical === false && cmp.mismatch.valueMismatches.length).toBe(1);
  });

  it('rejects a different confirmed initial state', () => {
    expect(compareInitialStates({ t0: 0, values: { A: 1, B: 0 } }, { t0: 0, values: { A: 1, B: 0 } }).identical).toBe(true);
    expect(compareInitialStates({ t0: 0, values: { A: 1, B: 0 } }, { t0: 0, values: { A: 1, B: 0.1 } }).identical).toBe(false);
    expect(compareInitialStates({ t0: 0, values: { A: 1 } }, { t0: 1, values: { A: 1 } }).identical).toBe(false);
  });
});

describe('compareModels integration', () => {
  it('ranks a single well-behaved OLS model with AICc and weight 1', () => {
    const res = compareModels(rankedRequest());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = res.value;
    expect(r.metric).toBe('aicc');
    expect(r.entries).toHaveLength(1);
    const e = r.entries[0];
    expect(e.rank).toBe('trusted');
    expect(e.rankIndex).toBe(1);
    expect(e.criteria!.k).toBe(e.criteria!.p + 1);
    expect(e.weight).toBeCloseTo(1, 12);
    expect(r.weightSum).toBeCloseTo(1, 12);
    expect(r.weightLabel).toContain('AICc');
    // IC matches the independent formula for the reported SSE/n/p/K.
    const c = e.criteria!;
    const logTerm = c.n * (Math.log(2 * Math.PI) + 1 + Math.log(c.sse / c.n));
    expect(c.aic).toBeCloseTo(logTerm + 2 * c.k, 9);
    expect(c.aicc).toBeCloseTo(c.aic! + (2 * c.k * (c.k + 1)) / (c.n - c.k - 1), 9);
  });

  it('excludes a WLS candidate from the OLS comparison', () => {
    const req: ComparisonRequest = {
      dataset: abDataset(),
      initialState: AB_IC,
      candidates: [
        {
          modelId: 'first-order-decay',
          weights: {
            mode: 'wls',
            bySpecies: {
              A: { kind: 'absolute', sigma: 0.01 },
              B: { kind: 'absolute', sigma: 0.01 },
            },
          },
        },
        { modelId: 'first-order-decay' },
      ],
    };
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const wls = res.value.entries.find((e) => e.exclusions.some((x) => x.code === 'wls-not-comparable'));
    expect(wls).toBeDefined();
    expect(wls!.rank).toBe('excluded');
    expect(wls!.weight).toBeNull();
    const ols = res.value.entries.find((e) => e.rank !== 'excluded');
    expect(ols).toBeDefined();
  });

  it('excludes a fit failure (trr reserved) but still ranks a healthy model', () => {
    const req: ComparisonRequest = {
      dataset: abDataset(),
      initialState: AB_IC,
      candidates: [
        { modelId: 'reversible-first-order', optimizer: { method: 'trr' } },
        { modelId: 'first-order-decay' },
      ],
    };
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const failed = res.value.entries.find((e) => e.modelId === 'reversible-first-order');
    expect(failed!.rank).toBe('excluded');
    expect(failed!.exclusions.some((x) => x.code === 'fit-error')).toBe(true);
    expect(failed!.weight).toBeNull();
    const healthy = res.value.entries.find((e) => e.modelId === 'first-order-decay');
    expect(healthy!.rank).not.toBe('excluded');
    expect(healthy!.weight).not.toBeNull();
  });

  it('excludes a structurally non-identifiable model (A0 = 0)', () => {
    const req: ComparisonRequest = {
      dataset: abDataset(),
      initialState: { t0: 0, values: { A: 0, B: 1 } },
      candidates: [{ modelId: 'first-order-decay' }],
    };
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const e = res.value.entries[0];
    expect(e.rank).toBe('excluded');
    expect(e.exclusions.some((x) => x.code === 'not-identifiable')).toBe(true);
    expect(res.value.metric).toBeNull();
  });

  it('excludes a candidate whose species set does not match the dataset', () => {
    const three: ExperimentDataset = {
      ...abDataset(),
      id: 'abc-like',
      species: ['A', 'B', 'C'],
      points: abDataset().points.map((p) => ({
        ...p,
        concentrations: { ...p.concentrations, C: 0 },
      })),
    };
    const req: ComparisonRequest = {
      dataset: three,
      initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
      candidates: [{ modelId: 'first-order-decay' }], // [A,B] model on [A,B,C] data
    };
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.entries[0].rank).toBe('excluded');
    expect(res.value.entries[0].exclusions.some((x) => x.code === 'dataset-inconsistent')).toBe(true);
  });

  it('excludes a candidate whose confirmed initial state does not cover its species (C missing)', () => {
    const req: ComparisonRequest = {
      dataset: abDataset(),
      initialState: AB_IC, // A,B only; parallel-first-order is [A,B,C]
      candidates: [{ modelId: 'first-order-decay' }, { modelId: 'parallel-first-order' }],
    };
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const parallel = res.value.entries.find((e) => e.modelId === 'parallel-first-order');
    expect(parallel!.rank).toBe('excluded');
    expect(
      parallel!.exclusions.some((x) => x.code === 'initial-state-inconsistent'),
    ).toBe(true);
    expect(parallel!.weight).toBeNull();
    const m1 = res.value.entries.find((e) => e.modelId === 'first-order-decay');
    expect(m1!.rank).not.toBe('excluded');
  });

  it('rejects an empty candidate list and an invalid t0', () => {
    const empty = compareModels({ dataset: abDataset(), initialState: AB_IC, candidates: [] });
    expect(empty.ok).toBe(false);
    const badT0 = compareModels({
      dataset: abDataset(),
      initialState: { t0: Number.NaN, values: { A: 1, B: 0 } },
      candidates: [{ modelId: 'first-order-decay' }],
    });
    expect(badT0.ok).toBe(false);
  });
});

describe('OLS semantics: comparison never reuses a prior WLS fit', () => {
  // The page may currently hold a WLS fit (weighted analysis). The comparison is
  // OLS-ONLY: candidates are built as { modelId } with no weights, and the engine
  // refits each one from scratch, so a page-level WLS state can neither turn the
  // comparison into WLS nor be reused as a candidate's fit.
  const WLS_WEIGHTS: WeightConfig = {
    mode: 'wls',
    bySpecies: {
      A: { kind: 'absolute', sigma: 0.01 },
      B: { kind: 'absolute', sigma: 0.01 },
    },
  };

  function assertRankedEligible(r: EngineResult<ModelComparisonResult>): ModelComparisonResult {
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('comparison failed');
    return r.value;
  }

  it('refits every candidate under OLS even when a WLS fit exists on the same dataset', () => {
    const ds = abDataset();
    // Simulate the page's current WLS fit result.
    const wlsFit = fitModel(ds, {
      modelId: 'first-order-decay',
      initialState: AB_IC,
      weights: WLS_WEIGHTS,
    });
    expect(wlsFit.ok).toBe(true);
    if (wlsFit.ok) expect(wlsFit.value.weightMode).toBe('wls');

    // UI-selected candidates carry no weights.
    const result = assertRankedEligible(
      compareModels({
        dataset: ds,
        initialState: AB_IC,
        candidates: [{ modelId: 'first-order-decay' }],
      }),
    );
    const e = result.entries.find((x) => x.rank !== 'excluded');
    expect(e).toBeDefined();
    expect(e!.fit).not.toBeNull();
    // A fresh OLS refit — never the pre-existing WLS result object.
    expect(e!.fit!.weightMode).toBe('ols');
    if (wlsFit.ok) expect(e!.fit).not.toBe(wlsFit.value);
  });

  it('produces identical results whether or not a WLS fit was computed first', () => {
    const ds = abDataset();
    const candidates: ComparisonRequest['candidates'] = [
      { modelId: 'first-order-decay' },
      { modelId: 'reversible-first-order' },
    ];
    const fresh = assertRankedEligible(
      compareModels({ dataset: ds, initialState: AB_IC, candidates }),
    );
    // The page now computes a WLS fit, then runs the same comparison again.
    fitModel(ds, { modelId: 'first-order-decay', initialState: AB_IC, weights: WLS_WEIGHTS });
    const afterWls = assertRankedEligible(
      compareModels({
        dataset: ds,
        initialState: AB_IC,
        candidates: [
          { modelId: 'first-order-decay' },
          { modelId: 'reversible-first-order' },
        ],
      }),
    );
    const strip = (r: ModelComparisonResult) =>
      r.entries.map((e) => ({
        modelId: e.modelId,
        rank: e.rank,
        sse: e.criteria?.sse ?? null,
        aic: e.criteria?.aic ?? null,
        aicc: e.criteria?.aicc ?? null,
        weight: e.weight,
        weightMode: e.fit?.weightMode ?? null,
      }));
    expect(strip(afterWls)).toEqual(strip(fresh));
    // Every candidate that fitted did so under OLS, not the earlier WLS fit.
    for (const e of afterWls.entries) {
      if (e.fit) expect(e.fit.weightMode).toBe('ols');
    }
  });

  it('excludes an explicitly-WLS candidate instead of ranking it', () => {
    const result = assertRankedEligible(
      compareModels({
        dataset: abDataset(),
        initialState: AB_IC,
        candidates: [
          { modelId: 'first-order-decay', weights: WLS_WEIGHTS },
          { modelId: 'first-order-decay' },
        ],
      }),
    );
    const wls = result.entries.find((e) => e.exclusions.some((x) => x.code === 'wls-not-comparable'));
    expect(wls?.rank).toBe('excluded');
    expect(wls?.weight).toBeNull();
    // The weightless OLS candidate is still ranked.
    expect(result.entries.some((e) => e.rank !== 'excluded')).toBe(true);
  });
});

describe('comparison export equals computation', () => {
  it('JSON and CSV reproduce the computed criteria and weights', () => {
    const req = rankedRequest();
    const res = compareModels(req);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const result = res.value;
    const json = JSON.parse(comparisonResultToJson(result, req)) as {
      comparison: { metric: string; weightSum: number | null };
      entries: { modelId: string; aic: number | null; weight: number | null }[];
    };
    expect(json.comparison.metric).toBe(result.metric);
    const e = result.entries[0];
    const je = json.entries.find((x) => x.modelId === e.modelId)!;
    expect(je.aic).toBeCloseTo(e.criteria!.aic!, 9);
    expect(je.weight).toBeCloseTo(e.weight!, 12);
    expect(json.comparison.weightSum).toBeCloseTo(result.weightSum!, 12);

    const csv = comparisonRankingToCsv(result, req);
    expect(csv).toContain('model_id,model_name,rank');
    expect(csv).toContain('first-order-decay');
    expect(csv).toContain(String(e.criteria!.aic));
  });
});
