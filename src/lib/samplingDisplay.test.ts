/**
 * P4-3 Stage C (plan §7 row #10): display classifier tests. Valid and
 * rank-deficient fixtures are REAL engine outputs (fisherInformation /
 * optimizeSampling); the Cholesky-failure-at-full-rank and non-finite-score
 * fixtures are shallow clones of a real result overriding the validity flags —
 * display-edge INPUT states for the classifier, never fabricated engine
 * success. Baseline classifications must carry no rank information; invalid
 * scores must never render -Infinity; the three ratios stay separately
 * labeled; null improvement yields no ratios.
 */
import { describe, expect, it } from 'vitest';
import {
  fisherInformation,
  optimizeSampling,
  type FisherInformationResult,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import {
  classifyBaselineScore,
  classifyOptimizedScore,
  CONDITION_LIMIT,
  formatConditionNumber,
  formatRatio,
  formatScore,
  improvementRatios,
  RATIO_DESCRIPTIONS,
  samplingTimeRows,
} from './samplingDisplay';

function fisherOf(
  overrides: Partial<Parameters<typeof fisherInformation>[0]> = {},
): FisherInformationResult {
  const res = fisherInformation({
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    params: { k: 0.1 },
    observedSpecies: ['A'],
    sigma: { A: 0.01 },
    times: [0, 10, 20, 30],
    ...overrides,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const validFisher = fisherOf();
// B's sensitivity dB/dk = t·A(t) is exactly 0 at t=0 → F = [[0]], rank 0.
const rankDeficientFisher = fisherOf({ observedSpecies: ['B'], sigma: { B: 0.01 }, times: [0] });

function realDesign(): SamplingDesignResult {
  const config: SamplingDesignConfig = {
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
    params: { k: 0.1 },
    observedSpecies: ['A'],
    sigma: { A: 0.01 },
    tRange: [0, 60],
    budget: 4,
    candidateCount: 21,
    minTimeSeparation: 0,
    maxIterations: 100,
  };
  const res = optimizeSampling(config);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const design = realDesign();

describe('classifyOptimizedScore', () => {
  it('classifies a real full-rank design as valid with the finite engine score', () => {
    expect(validFisher.logDeterminantValid).toBe(true);
    const c = classifyOptimizedScore(validFisher);
    expect(c.kind).toBe('valid');
    if (c.kind === 'valid') {
      expect(c.logDeterminant).toBe(validFisher.logDeterminant);
      expect(Number.isFinite(c.logDeterminant)).toBe(true);
    }
  });

  it('classifies a real rank-deficient design with rank and nParameters', () => {
    expect(rankDeficientFisher.rank).toBeLessThan(rankDeficientFisher.nParameters);
    const c = classifyOptimizedScore(rankDeficientFisher);
    expect(c).toEqual({
      kind: 'rank-deficient',
      rank: rankDeficientFisher.rank,
      nParameters: rankDeficientFisher.nParameters,
    });
  });

  it('classifies full-rank Cholesky/score failure as invalid-full-rank (not rank-deficient)', () => {
    // Display-edge input: full rank but the validity flag is false.
    const edge: FisherInformationResult = {
      ...validFisher,
      logDeterminantValid: false,
      logDeterminant: Number.NEGATIVE_INFINITY,
    };
    const c = classifyOptimizedScore(edge);
    expect(c).toEqual({
      kind: 'invalid-full-rank',
      rank: edge.rank,
      nParameters: edge.nParameters,
    });
  });

  it('never trusts a non-finite score even if the validity flag were true', () => {
    const edge: FisherInformationResult = {
      ...validFisher,
      logDeterminant: Number.NEGATIVE_INFINITY,
    };
    expect(classifyOptimizedScore(edge).kind).toBe('invalid-full-rank');
  });
});

describe('classifyBaselineScore: no rank information exists or is invented', () => {
  it('classifies the real engine baseline as valid', () => {
    expect(design.baseline.logDeterminantValid).toBe(true);
    const c = classifyBaselineScore(design.baseline);
    expect(c).toEqual({ kind: 'valid', logDeterminant: design.baseline.logDeterminant });
    expect(Object.keys(c).sort()).toEqual(['kind', 'logDeterminant']);
  });

  it('classifies an invalid baseline as invalid with NO rank/nParameters keys', () => {
    const edge = {
      ...design.baseline,
      logDeterminantValid: false,
      logDeterminant: Number.NEGATIVE_INFINITY,
    };
    const c = classifyBaselineScore(edge);
    expect(c).toEqual({ kind: 'invalid' });
    expect(Object.keys(c)).toEqual(['kind']);
    expect('rank' in c).toBe(false);
    expect('nParameters' in c).toBe(false);
  });

  it('rejects a non-finite baseline score even with the validity flag true', () => {
    const edge = { ...design.baseline, logDeterminant: Number.NaN };
    expect(classifyBaselineScore(edge).kind).toBe('invalid');
  });
});

describe('formatScore: invalid scores never render -Infinity', () => {
  it('renders a valid score with toPrecision(6)', () => {
    expect(formatScore(classifyOptimizedScore(validFisher))).toBe(
      validFisher.logDeterminant.toPrecision(6),
    );
  });

  it('renders rank deficiency with rank/nParameters and no -Infinity', () => {
    const text = formatScore(classifyOptimizedScore(rankDeficientFisher));
    expect(text).toContain('秩亏');
    expect(text).toContain(`rank ${rankDeficientFisher.rank}`);
    expect(text).not.toContain('Infinity');
  });

  it('renders full-rank invalidity and baseline invalidity without -Infinity', () => {
    const fullRankEdge: FisherInformationResult = {
      ...validFisher,
      logDeterminantValid: false,
      logDeterminant: Number.NEGATIVE_INFINITY,
    };
    const t1 = formatScore(classifyOptimizedScore(fullRankEdge));
    expect(t1).toContain('Cholesky');
    expect(t1).not.toContain('Infinity');
    const t2 = formatScore(
      classifyBaselineScore({
        ...design.baseline,
        logDeterminantValid: false,
        logDeterminant: Number.NEGATIVE_INFINITY,
      }),
    );
    expect(t2).toContain('无效');
    expect(t2).not.toContain('Infinity');
  });
});

describe('improvementRatios: three distinct ratios, null means none', () => {
  it('computes the three ratios from the real engine improvement', () => {
    const delta = design.improvementOverBaseline;
    expect(delta).not.toBeNull();
    const ratios = improvementRatios(delta);
    expect(ratios).not.toBeNull();
    if (ratios && delta !== null) {
      expect(ratios.deltaLogDet).toBe(delta);
      expect(ratios.fisherDeterminantRatio).toBe(Math.exp(delta));
      expect(ratios.covarianceDeterminantRatio).toBe(Math.exp(-delta));
      expect(ratios.confidenceEllipsoidVolumeRatio).toBe(Math.exp(-delta / 2));
      // Mathematical identities: det(F)·det(C) = 1 and volume² = det(C).
      expect(ratios.fisherDeterminantRatio * ratios.covarianceDeterminantRatio).toBeCloseTo(1, 10);
      expect(ratios.confidenceEllipsoidVolumeRatio ** 2).toBeCloseTo(
        ratios.covarianceDeterminantRatio,
        10,
      );
      // The engine improvement equals logDet(optimized) − logDet(baseline).
      expect(delta).toBeCloseTo(
        design.fisher.logDeterminant - design.baseline.logDeterminant,
        10,
      );
    }
  });

  it('returns null for null / non-finite improvement (no fabricated ratios)', () => {
    expect(improvementRatios(null)).toBeNull();
    expect(improvementRatios(Number.NaN)).toBeNull();
    expect(improvementRatios(Number.POSITIVE_INFINITY)).toBeNull();
    expect(improvementRatios(Number.NEGATIVE_INFINITY)).toBeNull();
  });

  it('labels the three ratios separately with distinct formulas and meanings', () => {
    const entries = Object.values(RATIO_DESCRIPTIONS);
    expect(entries).toHaveLength(3);
    expect(RATIO_DESCRIPTIONS.fisherDeterminantRatio.formula).toBe('exp(ΔlogDet)');
    expect(RATIO_DESCRIPTIONS.covarianceDeterminantRatio.formula).toBe('exp(−ΔlogDet)');
    expect(RATIO_DESCRIPTIONS.confidenceEllipsoidVolumeRatio.formula).toBe('exp(−ΔlogDet/2)');
    const labels = entries.map((e) => e.label);
    expect(new Set(labels).size).toBe(3);
    const meanings = entries.map((e) => e.meaning);
    expect(new Set(meanings).size).toBe(3);
  });

  it('discloses overflow instead of showing Infinity as a normal number', () => {
    const ratios = improvementRatios(1000);
    expect(ratios).not.toBeNull();
    if (ratios) {
      expect(ratios.fisherDeterminantRatio).toBe(Number.POSITIVE_INFINITY);
      const text = formatRatio(ratios.fisherDeterminantRatio);
      expect(text).toContain('溢出');
      expect(text).not.toContain('Infinity');
      expect(formatRatio(ratios.covarianceDeterminantRatio)).toBe(
        ratios.covarianceDeterminantRatio.toPrecision(6),
      );
    }
    expect(formatRatio(Number.NEGATIVE_INFINITY)).toContain('无效');
    expect(formatRatio(Number.NaN)).toContain('无效');
    expect(formatRatio(2.5)).toBe((2.5).toPrecision(6));
  });
});

describe('formatConditionNumber', () => {
  it('explains Infinity scientifically as rank-deficient spectral divergence', () => {
    const d = formatConditionNumber(Number.POSITIVE_INFINITY);
    expect(d.text).toBe('∞（秩亏，谱条件数发散）');
    expect(d.infinite).toBe(true);
    expect(d.illConditioned).toBe(true);
    expect(d.meaning).toContain('秩亏');
  });

  it('flags cond >= 1e8 as ill-conditioned (boundary inclusive)', () => {
    expect(CONDITION_LIMIT).toBe(1e8);
    expect(formatConditionNumber(1e8).illConditioned).toBe(true);
    expect(formatConditionNumber(1e8).meaning).toContain('病态');
    expect(formatConditionNumber(1e8 - 1).illConditioned).toBe(false);
    expect(formatConditionNumber(1e8 - 1).meaning).toBeNull();
  });

  it('formats finite condition numbers with toPrecision(6)', () => {
    expect(formatConditionNumber(12.5).text).toBe((12.5).toPrecision(6));
    expect(formatConditionNumber(1).text).toBe('1.00000');
  });

  it('treats NaN as invalid, never as a normal number', () => {
    const d = formatConditionNumber(Number.NaN);
    expect(d.text).toContain('无效');
    expect(d.infinite).toBe(false);
  });

  it('matches the real engine condition numbers', () => {
    expect(formatConditionNumber(validFisher.conditionNumber).text).toBe(
      validFisher.conditionNumber.toPrecision(6),
    );
    expect(formatConditionNumber(rankDeficientFisher.conditionNumber).infinite).toBe(true);
  });
});

describe('samplingTimeRows: precision and out-of-domain marks', () => {
  it('formats times with toPrecision(6) and marks times outside the data domain', () => {
    const rows = samplingTimeRows([0, 30, 60, 70], [0, 60]);
    expect(rows.map((r) => r.text)).toEqual([0, 30, 60, 70].map((t) => t.toPrecision(6)));
    expect(rows.map((r) => r.outOfDomain)).toEqual([false, false, false, true]);
    expect(rows.map((r) => r.index)).toEqual([0, 1, 2, 3]);
    expect(rows[3]?.t).toBe(70);
  });

  it('marks times before the domain start as out-of-domain too', () => {
    const rows = samplingTimeRows([5, 10], [10, 60]);
    expect(rows.map((r) => r.outOfDomain)).toEqual([true, false]);
  });

  it('with no data domain (null) nothing is marked out-of-domain', () => {
    const rows = samplingTimeRows([0, 1000], null);
    expect(rows.every((r) => !r.outOfDomain)).toBe(true);
  });
});