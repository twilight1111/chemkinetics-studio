/**
 * P4-3 Stage D (plan §6.4, §7 row #12): sampling-design export DTO + frozen
 * provenance tests. Placement disclosure: this file lives in src/lib (not
 * src/engine/data) because the real-run flow tests need Zustand stores and
 * the ESLint engine layering forbids '@/stores/*' inside src/engine/** —
 * the same signed-off precedent as datasetImmutability.test.ts (Stage C).
 *
 * Fixture honesty: the happy-path design/fit are REAL fitModel/optimizeSampling
 * outputs; the rank-deficient Fisher is a REAL fisherInformation output (B only
 * at t=0 → zero sensitivity → rank 0, cond Infinity). Edge variants are
 * shallow clones of real outputs with disclosed overrides:
 *  - rank-deficient design = real design + the real rank-deficient Fisher;
 *  - full-rank-invalid = real Fisher with logDeterminantValid/logDeterminant
 *    overridden (gate-input style, never a fabricated success);
 *  - baseline-invalid / zero-score = flag/value overrides on real clones;
 *  - suspect fit = real fit with quality overridden (B2 withQuality pattern);
 *  - special-char dataset/warnings = shallow clones with text replaced.
 * Confirmation-flip flows run the REAL manager (startSampling with the real
 * validateSamplingDesign precheck + SamplingFakeWorker) end to end.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fisherInformation,
  fitModel,
  optimizeSampling,
  reconstructSamplingDesignConfig,
  samplingDesignToJson,
  samplingTimesToCsv,
  type ExperimentDataset,
  type FisherInformationResult,
  type FitResult,
  type SamplingDesignConfig,
  type SamplingDesignResult,
} from '@/engine';
import { DEMO_INITIAL_STATE, PRESET_DATASETS } from '@/presets/datasets';
import { useDatasetStore } from '@/stores/datasetStore';
import { useResultsStore } from '@/stores/resultsStore';
import { DEFAULT_SAMPLING_CONFIG, useSamplingStore } from '@/stores/samplingStore';
import { SamplingFakeWorker } from '@/workers/samplingFakeWorker';
import {
  disposeSampling,
  isSamplingSourceLive,
  startSampling,
} from '@/workers/samplingManager';
import { validateSamplingDesign } from './samplingValidation';
import {
  classifyBaselineScore,
  classifyOptimizedScore,
  formatConditionNumber,
} from './samplingDisplay';
import type { SamplingRunProvenance } from './samplingSource';

const foundClean = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!foundClean) throw new Error('preset-ab-clean missing');
const cleanPreset = foundClean;

function realFit(): FitResult {
  const res = fitModel(cleanPreset.dataset, {
    modelId: 'first-order-decay',
    initialState: DEMO_INITIAL_STATE,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const MATH_CONFIG = {
  observedSpecies: ['A', 'B'],
  sigma: { A: 0.01, B: 0.01 },
  tRange: [0, 60] as [number, number],
  budget: 6,
  candidateCount: 101,
  minTimeSeparation: 0,
  maxIterations: 100,
};

function realDesign(fit: FitResult): { result: SamplingDesignResult; config: SamplingDesignConfig } {
  const config = reconstructSamplingDesignConfig(fit, MATH_CONFIG);
  const res = optimizeSampling(config);
  if (!res.ok) throw new Error(res.error.message);
  return { result: res.value, config };
}

/** REAL rank-deficient Fisher: B at t=0 has zero sensitivity to k. */
function realRankDeficientFisher(fit: FitResult): FisherInformationResult {
  const res = fisherInformation({
    modelId: fit.modelId,
    initialState: fit.initialState,
    params: fit.params,
    times: [0],
    observedSpecies: ['B'],
    sigma: { B: 0.01 },
  });
  if (!res.ok) throw new Error(res.error.message);
  if (res.value.rank >= res.value.nParameters) throw new Error('fixture must be rank-deficient');
  return res.value;
}

function provenanceFor(dataset: ExperimentDataset, suspect = false): SamplingRunProvenance {
  return Object.freeze({
    suspectAcknowledged: suspect,
    sigmaConfirmed: Object.freeze({ A: true, B: true }),
    fitQualityStatus: suspect ? ('suspect' as const) : ('ok' as const),
    fitConverged: true,
    datasetId: dataset.id,
    datasetName: dataset.name,
    datasetSynthetic: dataset.synthetic,
    fitDatasetId: dataset.id,
  });
}

function metaValue(csv: string, key: string): string | undefined {
  const prefix = `# ${key}=`;
  const line = csv.split('\n').find((l) => l.startsWith(prefix));
  return line === undefined ? undefined : line.slice(prefix.length);
}

function collectNumbers(v: unknown, out: number[]): void {
  if (typeof v === 'number') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectNumbers(x, out));
  else if (v !== null && typeof v === 'object') {
    Object.values(v).forEach((x) => collectNumbers(x, out));
  }
}

/** Item-by-item JSON/CSV agreement on confirmation/quality/dataset-origin/score fields. */
function expectFormatsAgree(jsonText: string, csv: string, species: string[]): void {
  const dto = JSON.parse(jsonText);
  expect(metaValue(csv, 'suspect_acknowledged')).toBe(String(dto.fitProvenance.suspectAcknowledged));
  for (const sp of species) {
    expect(metaValue(csv, `sigma_confirmed_${sp}`)).toBe(
      String(dto.fitProvenance.sigmaConfirmed[sp] === true),
    );
    expect(metaValue(csv, `sigma_${sp}`)).toBe(String(dto.config.sigma[sp]));
  }
  expect(metaValue(csv, 'fit_quality_status')).toBe(dto.fitProvenance.fitQualityStatus);
  expect(metaValue(csv, 'fit_converged')).toBe(String(dto.fitProvenance.fitConverged));
  expect(metaValue(csv, 'dataset_id')).toBe(dto.dataset.id);
  expect(metaValue(csv, 'dataset_synthetic')).toBe(String(dto.dataset.synthetic));
  expect(metaValue(csv, 'fit_dataset_id')).toBe(dto.fitProvenance.fitDatasetId);
  expect(metaValue(csv, 'optimized_log_det_valid')).toBe(String(dto.design.score.valid));
  expect(metaValue(csv, 'baseline_log_det_valid')).toBe(String(dto.design.baseline.score.valid));
  expect(metaValue(csv, 'improvement_log_det_valid')).toBe(String(dto.design.improvement.valid));
  expect(metaValue(csv, 'condition_number_infinite')).toBe(
    String(dto.design.fisher.conditionNumber.infinite),
  );
  expect(metaValue(csv, 'rank')).toBe(String(dto.design.fisher.rank));
  expect(metaValue(csv, 'model')).toBe(dto.fitProvenance.modelId);
  expect(metaValue(csv, 'initial_t0')).toBe(String(dto.fitProvenance.initialState.t0));
}

// ---------------------------------------------------------------------------
// Pure-function fixtures (no stores involved)
// ---------------------------------------------------------------------------

const fit = realFit();
const dataset = cleanPreset.dataset;
const { result: realResult, config: realConfig } = realDesign(fit);
const provenance = provenanceFor(dataset);

const rankDefResult: SamplingDesignResult = {
  ...realResult,
  criterion: Number.NEGATIVE_INFINITY,
  fisher: realRankDeficientFisher(fit),
  improvementOverBaseline: null,
};
const fullRankInvalidResult: SamplingDesignResult = {
  ...realResult,
  fisher: {
    ...realResult.fisher,
    logDeterminantValid: false,
    logDeterminant: Number.NEGATIVE_INFINITY,
  },
  improvementOverBaseline: null,
};
const baselineInvalidResult: SamplingDesignResult = {
  ...realResult,
  baseline: {
    ...realResult.baseline,
    logDeterminantValid: false,
    logDeterminant: Number.NEGATIVE_INFINITY,
  },
  improvementOverBaseline: null,
};
const zeroScoreResult: SamplingDesignResult = {
  ...realResult,
  criterion: 0,
  fisher: { ...realResult.fisher, logDeterminant: 0 },
  baseline: { ...realResult.baseline, logDeterminant: 0 },
  improvementOverBaseline: 0,
};

function exportJson(r: SamplingDesignResult, p: SamplingRunProvenance = provenance): string {
  return samplingDesignToJson(r, fit, dataset, realConfig, p);
}
function exportCsv(r: SamplingDesignResult, p: SamplingRunProvenance = provenance): string {
  return samplingTimesToCsv(r, fit, dataset, realConfig, p);
}

describe('samplingExport: JSON DTO — valid real design (req 1/9/10/11/12)', () => {
  it('exports every top-level and design field with correct types and values', () => {
    const dto = JSON.parse(exportJson(realResult));
    expect(dto.kind).toBe('sampling-design');
    expect(Number.isNaN(Date.parse(dto.exportedAt))).toBe(false);
    expect(dto.canonicalUnits).toEqual({ time: 's', concentration: 'mol/L' });
    expect(dto.nullSemantics).toBe('null 表示无效或缺失，绝不表示零或有效评分；valid 为权威判据');
    expect(dto.dataset).toEqual({
      id: dataset.id,
      name: dataset.name,
      source: dataset.source,
      synthetic: dataset.synthetic,
      species: dataset.species,
      units: dataset.units,
      canonicalUnits: { time: 's', concentration: 'mol/L' },
    });
    expect(dto.fitProvenance.suspectAcknowledged).toBe(false);
    expect(dto.fitProvenance.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(dto.fitProvenance.fitQualityStatus).toBe('ok');
    expect(dto.fitProvenance.fitConverged).toBe(true);
    expect(dto.fitProvenance.datasetId).toBe(dataset.id);
    expect(dto.fitProvenance.datasetName).toBe(dataset.name);
    expect(dto.fitProvenance.datasetSynthetic).toBe(dataset.synthetic);
    expect(dto.fitProvenance.fitDatasetId).toBe(dataset.id);
    expect(dto.fitProvenance.modelId).toBe(fit.modelId);
    expect(dto.fitProvenance.initialState).toEqual(fit.initialState);
    expect(dto.fitProvenance.nominalParams).toEqual(fit.params);
    expect(dto.fitProvenance.paramUnits).toEqual(fit.paramUnits);
    expect(dto.fitProvenance.weightMode).toBe(fit.weightMode);
    expect(dto.runProvenance).toEqual(provenance);
    expect(dto.design.times).toEqual(realResult.times);
    expect(dto.design.score).toEqual({
      logDeterminant: realResult.fisher.logDeterminant,
      valid: true,
      invalidReason: null,
    });
    expect(dto.design.fisher.parameterIds).toEqual(realResult.fisher.parameterIds);
    expect(dto.design.fisher.matrix).toEqual(realResult.fisher.matrix);
    expect(dto.design.fisher.rank).toBe(realResult.fisher.rank);
    expect(dto.design.fisher.nParameters).toBe(realResult.fisher.nParameters);
    expect(dto.design.fisher.nMeasurements).toBe(realResult.fisher.nMeasurements);
    expect(dto.design.fisher.identifiable).toBe(realResult.fisher.identifiable);
    expect(dto.design.fisher.logDeterminantValid).toBe(true);
    expect(dto.design.fisher.conditionNumber).toEqual({
      value: realResult.fisher.conditionNumber,
      infinite: false,
      meaning: formatConditionNumber(realResult.fisher.conditionNumber).meaning,
    });
    expect(dto.design.fisher.assumptions).toBe(realResult.fisher.assumptions);
    expect(dto.design.fisher.warnings).toEqual(realResult.fisher.warnings);
    expect(dto.design.baseline.times).toEqual(realResult.baseline.times);
    expect(dto.design.baseline.score).toEqual({
      logDeterminant: realResult.baseline.logDeterminant,
      valid: true,
      invalidReason: null,
    });
    expect(dto.design.improvement).toEqual({
      deltaLogDet: realResult.improvementOverBaseline,
      valid: true,
    });
    expect(dto.design.diagnostics).toEqual(realResult.diagnostics);
    expect(dto.design.assumptions).toBe(realResult.assumptions);
    expect(dto.design.warnings).toEqual(realResult.warnings);
  });

  it('config is the engine config in canonical seconds with NO confirmation flags', () => {
    const dto = JSON.parse(exportJson(realResult));
    expect(dto.config.modelId).toBe(fit.modelId);
    expect(dto.config.initialState).toEqual(fit.initialState);
    expect(dto.config.params).toEqual(fit.params);
    expect(dto.config.observedSpecies).toEqual(['A', 'B']);
    expect(dto.config.sigma).toEqual({ A: 0.01, B: 0.01 });
    expect(dto.config.tRange).toEqual([0, 60]);
    expect(dto.config.budget).toBe(6);
    expect(dto.config.candidateCount).toBe(101);
    expect(dto.config.minTimeSeparation).toBe(0);
    expect(dto.config.maxIterations).toBe(100);
    expect(dto.config.criterion).toBe('D-optimal');
    expect(dto.config).not.toHaveProperty('sigmaConfirmed');
    expect(dto.config).not.toHaveProperty('suspectAcknowledged');
  });

  it('raw non-finite score fields are excluded: no criterion, no raw fisher logDeterminant', () => {
    const dto = JSON.parse(exportJson(realResult));
    expect(dto.design).not.toHaveProperty('criterion');
    expect(dto.design.fisher).not.toHaveProperty('logDeterminant');
    expect(typeof dto.design.fisher.conditionNumber).toBe('object');
    expect(dto.design.baseline).not.toHaveProperty('logDeterminant');
    expect(dto.design.baseline).not.toHaveProperty('logDeterminantValid');
  });

  it('baseline never carries rank or nParameters, even when optimized is valid', () => {
    const dto = JSON.parse(exportJson(realResult));
    expect(Object.keys(dto.design.baseline).sort()).toEqual(['score', 'times']);
    expect(dto.design.baseline.score).not.toHaveProperty('rank');
    expect(dto.design.baseline.score).not.toHaveProperty('nParameters');
  });

  it('a valid 0 score is strictly distinct from an invalid null (req 8)', () => {
    const dto = JSON.parse(exportJson(zeroScoreResult));
    expect(dto.design.score).toEqual({ logDeterminant: 0, valid: true, invalidReason: null });
    expect(dto.design.baseline.score).toEqual({ logDeterminant: 0, valid: true, invalidReason: null });
    expect(dto.design.improvement).toEqual({ deltaLogDet: 0, valid: true });
    const invalid = JSON.parse(exportJson(rankDefResult));
    expect(invalid.design.score.logDeterminant).toBeNull();
    expect(invalid.design.score.valid).toBe(false);
  });

  it('no Infinity/-Infinity/NaN numeric literal and every exported number is finite (req 7)', () => {
    for (const r of [realResult, rankDefResult, fullRankInvalidResult, baselineInvalidResult, zeroScoreResult]) {
      const text = exportJson(r);
      // Unquoted numeric literals only: engine warning PROSE may legitimately
      // mention Infinity (e.g. the rank-deficient disclosure) and is verbatim.
      expect(text).not.toMatch(/:\s*(-?Infinity|NaN)\b/);
      const numbers: number[] = [];
      const dto = JSON.parse(text);
      collectNumbers(dto, numbers);
      expect(numbers.length).toBeGreaterThan(0);
      for (const n of numbers) expect(Number.isFinite(n)).toBe(true);
      expect(dto.design.fisher.warnings).toEqual(r.fisher.warnings);
      expect(dto.design.warnings).toEqual(r.warnings);
    }
  });
});

describe('samplingExport: invalid classifications (req 2/3/4/5/6)', () => {
  it('rank-deficient: null + valid=false + rank-deficient reason; cond Infinity explained', () => {
    const dto = JSON.parse(exportJson(rankDefResult));
    expect(dto.design.score).toEqual({
      logDeterminant: null,
      valid: false,
      invalidReason: 'rank-deficient',
    });
    expect(dto.design.fisher.rank).toBeLessThan(dto.design.fisher.nParameters);
    expect(dto.design.fisher.conditionNumber.value).toBeNull();
    expect(dto.design.fisher.conditionNumber.infinite).toBe(true);
    expect(dto.design.fisher.conditionNumber.meaning).toBe(
      formatConditionNumber(Number.POSITIVE_INFINITY).meaning,
    );
    expect(dto.design.fisher.conditionNumber.meaning).toContain('秩亏');
    expect(dto.design.improvement).toEqual({ deltaLogDet: null, valid: false });
  });

  it('full-rank Cholesky/score failure: invalid classification, no fabricated finite score', () => {
    const dto = JSON.parse(exportJson(fullRankInvalidResult));
    expect(dto.design.fisher.rank).toBe(dto.design.fisher.nParameters);
    expect(dto.design.score).toEqual({
      logDeterminant: null,
      valid: false,
      invalidReason: 'cholesky-failure',
    });
    expect(dto.design.improvement).toEqual({ deltaLogDet: null, valid: false });
  });

  it('baseline invalid: score-invalid reason, no rank invented, improvement null', () => {
    const dto = JSON.parse(exportJson(baselineInvalidResult));
    expect(dto.design.baseline.score).toEqual({
      logDeterminant: null,
      valid: false,
      invalidReason: 'score-invalid',
    });
    expect(dto.design.baseline).not.toHaveProperty('rank');
    expect(dto.design.baseline).not.toHaveProperty('nParameters');
    expect(dto.design.improvement).toEqual({ deltaLogDet: null, valid: false });
    // Optimized side stays valid: invalidity is per-design, not contagious.
    expect(dto.design.score.valid).toBe(true);
  });

  it('verdicts match the signed Stage C classifiers exactly (UI/export consistency)', () => {
    for (const r of [realResult, rankDefResult, fullRankInvalidResult, baselineInvalidResult, zeroScoreResult]) {
      const dto = JSON.parse(exportJson(r));
      const opt = classifyOptimizedScore(r.fisher);
      expect(dto.design.score.valid).toBe(opt.kind === 'valid');
      if (opt.kind === 'valid') expect(dto.design.score.logDeterminant).toBe(opt.logDeterminant);
      if (opt.kind === 'rank-deficient') expect(dto.design.score.invalidReason).toBe('rank-deficient');
      if (opt.kind === 'invalid-full-rank') expect(dto.design.score.invalidReason).toBe('cholesky-failure');
      const base = classifyBaselineScore(r.baseline);
      expect(dto.design.baseline.score.valid).toBe(base.kind === 'valid');
      if (base.kind === 'valid') {
        expect(dto.design.baseline.score.logDeterminant).toBe(base.logDeterminant);
      } else {
        expect(dto.design.baseline.score.invalidReason).toBe('score-invalid');
      }
    }
  });
});

describe('samplingExport: CSV contract (req 17/18/19)', () => {
  it('data section has both complete time groups in canonical seconds, 0-based indices', () => {
    const csv = exportCsv(realResult);
    const lines = csv.split('\n');
    const headerIdx = lines.indexOf('design,index,t_s');
    expect(headerIdx).toBeGreaterThan(0);
    const rows = lines.slice(headerIdx + 1).filter((l) => l.length > 0);
    const expected = [
      ...realResult.times.map((t, i) => `optimized,${i},${t}`),
      ...realResult.baseline.times.map((t, i) => `baseline,${i},${t}`),
    ];
    expect(rows).toEqual(expected);
    expect(csv.endsWith('\n')).toBe(true);
  });

  it('required metadata keys are all present with snapshot/config values', () => {
    const csv = exportCsv(realResult);
    const required = [
      'dataset_id', 'dataset_name', 'dataset_source', 'dataset_synthetic', 'fit_dataset_id',
      'suspect_acknowledged', 'sigma_confirmed_A', 'sigma_confirmed_B',
      'fit_quality_status', 'fit_converged', 'time_unit', 'concentration_unit',
      'model', 'initial_t0', 'observed_species', 'sigma_A', 'sigma_B',
      't_range_min_s', 't_range_max_s', 'budget', 'candidate_count',
      'min_time_separation_s', 'max_iterations', 'criterion',
      'optimized_log_det', 'optimized_log_det_valid',
      'baseline_log_det', 'baseline_log_det_valid',
      'improvement_log_det', 'improvement_log_det_valid',
      'rank', 'condition_number', 'condition_number_infinite',
      'termination', 'iterations', 'evaluations', 'starts_tried', 'null_semantics',
    ];
    for (const key of required) expect(metaValue(csv, key)).toBeDefined();
    expect(metaValue(csv, 'time_unit')).toBe('s');
    expect(metaValue(csv, 'concentration_unit')).toBe('mol/L');
    expect(metaValue(csv, 'criterion')).toBe('D-optimal');
    expect(metaValue(csv, 't_range_min_s')).toBe('0');
    expect(metaValue(csv, 't_range_max_s')).toBe('60');
    expect(metaValue(csv, 'sigma_A')).toBe('0.01');
    expect(metaValue(csv, 'sigma_confirmed_A')).toBe('true');
    expect(metaValue(csv, 'suspect_acknowledged')).toBe('false');
    for (const [p, v] of Object.entries(fit.params)) {
      expect(metaValue(csv, `nominal_${p}`)).toBe(String(v));
      expect(metaValue(csv, `param_unit_${p}`)).toBe(fit.paramUnits[p]);
    }
    for (const [sp, v] of Object.entries(fit.initialState.values)) {
      expect(metaValue(csv, `initial_${sp}`)).toBe(String(v));
    }
    expect(csv).toContain('# assumptions=');
    expect(csv).toContain('# fisher_assumptions=');
  });

  it('invalid scores: numeric field EMPTY + valid=false + explicit reason, never -Infinity', () => {
    const csv = exportCsv(rankDefResult);
    expect(metaValue(csv, 'optimized_log_det')).toBe('');
    expect(metaValue(csv, 'optimized_log_det_valid')).toBe('false');
    expect(metaValue(csv, 'optimized_invalid_reason')).toBe('rank-deficient');
    expect(metaValue(csv, 'improvement_log_det')).toBe('');
    expect(metaValue(csv, 'improvement_log_det_valid')).toBe('false');
    expect(metaValue(csv, 'condition_number')).toBe('');
    expect(metaValue(csv, 'condition_number_infinite')).toBe('true');
    expect(metaValue(csv, 'condition_number_meaning')).toContain('秩亏');
    // Numeric meta fields never carry -Infinity; engine warning prose that
    // mentions Infinity is a verbatim disclosure and must be preserved.
    for (const key of ['optimized_log_det', 'baseline_log_det', 'improvement_log_det', 'condition_number']) {
      expect(metaValue(csv, key)).not.toBe('-Infinity');
    }
    expect(csv).toContain('logDeterminant=−Infinity，conditionNumber=Infinity');
    const baseCsv = exportCsv(baselineInvalidResult);
    expect(metaValue(baseCsv, 'baseline_log_det')).toBe('');
    expect(metaValue(baseCsv, 'baseline_log_det_valid')).toBe('false');
    expect(metaValue(baseCsv, 'baseline_invalid_reason')).toBe('score-invalid');
    const fullRankCsv = exportCsv(fullRankInvalidResult);
    expect(metaValue(fullRankCsv, 'optimized_invalid_reason')).toBe('cholesky-failure');
  });

  it('baseline has no rank line; the rank line is the optimized Fisher rank', () => {
    const csv = exportCsv(realResult);
    expect(csv).not.toContain('# baseline_rank');
    expect(metaValue(csv, 'rank')).toBe(String(realResult.fisher.rank));
  });

  it('escapes commas, double quotes and newlines without breaking the data columns', () => {
    const specialName = '数据, "A→B"\n第二行';
    const specialDataset: ExperimentDataset = { ...dataset, name: specialName };
    const specialWarnings: SamplingDesignResult = {
      ...realResult,
      warnings: ['警告, 含逗号', '含"引号"与\n换行'],
    };
    const csv = samplingTimesToCsv(specialWarnings, fit, specialDataset, realConfig, provenance);
    const escapedName = `"${specialName.replace(/"/g, '""')}"`;
    expect(csv).toContain(`# dataset_name=${escapedName}`);
    const match = csv.match(/# dataset_name=("(?:[^"]|"")*"|[^\n]*)/);
    expect(match).not.toBeNull();
    const raw = match?.[1] ?? '';
    const unquoted = raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw;
    expect(unquoted).toBe(specialName);
    expect(csv).toContain('# warning_0="警告, 含逗号"');
    expect(csv).toContain('# warning_1="含""引号""与\n换行"');
    const lines = csv.split('\n');
    const headerIdx = lines.indexOf('design,index,t_s');
    for (const row of lines.slice(headerIdx + 1).filter((l) => l.length > 0)) {
      expect(row).toMatch(/^(optimized|baseline),\d+,-?\d+(\.\d+)?(e-?\d+)?$/);
      expect(row.split(',')).toHaveLength(3);
    }
    // JSON keeps the same special characters verbatim (no CSV escaping there).
    const dto = JSON.parse(samplingDesignToJson(specialWarnings, fit, specialDataset, realConfig, provenance));
    expect(dto.dataset.name).toBe(specialName);
    expect(dto.design.warnings).toEqual(specialWarnings.warnings);
  });

  it('pure CSV function emits NO BOM; it starts with the metadata section', () => {
    const csv = exportCsv(realResult);
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(csv.startsWith('# kind=sampling-design')).toBe(true);
  });
});

describe('samplingExport: JSON/CSV same-source snapshot (req 13/16)', () => {
  it('confirmation/quality/dataset-origin/score fields agree item by item across formats', () => {
    for (const r of [realResult, rankDefResult, baselineInvalidResult]) {
      expectFormatsAgree(exportJson(r), exportCsv(r), ['A', 'B']);
    }
    const suspectProv = provenanceFor(dataset, true);
    expectFormatsAgree(exportJson(realResult, suspectProv), exportCsv(realResult, suspectProv), ['A', 'B']);
  });

  it('exports read ONLY the passed snapshot, never live store confirmation state', () => {
    useSamplingStore.setState({
      config: {
        ...DEFAULT_SAMPLING_CONFIG,
        observedSpecies: ['A', 'B'],
        sigma: { A: 0.5, B: 0.5 },
        sigmaConfirmed: { A: false, B: false },
      },
      suspectAcknowledgedForFit: null,
    });
    const dto = JSON.parse(exportJson(realResult));
    const csv = exportCsv(realResult);
    expect(dto.fitProvenance.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(dto.config.sigma).toEqual({ A: 0.01, B: 0.01 });
    expect(metaValue(csv, 'sigma_confirmed_A')).toBe('true');
    expect(metaValue(csv, 'sigma_confirmed_B')).toBe('true');
    expect(metaValue(csv, 'sigma_A')).toBe('0.01');
    expect(metaValue(csv, 'suspect_acknowledged')).toBe('false');
  });

  it('sigma_confirmed lines follow the ACTUAL observed species, not a fixed A/B list', () => {
    const singleConfig: SamplingDesignConfig = {
      ...realConfig,
      observedSpecies: ['B'],
      sigma: { B: 0.02 },
    };
    const singleProv: SamplingRunProvenance = {
      ...provenance,
      sigmaConfirmed: { B: true },
    };
    const csv = samplingTimesToCsv(realResult, fit, dataset, singleConfig, singleProv);
    expect(metaValue(csv, 'sigma_confirmed_B')).toBe('true');
    expect(csv).not.toContain('# sigma_confirmed_A=');
    expect(metaValue(csv, 'sigma_B')).toBe('0.02');
    expect(csv).not.toContain('# sigma_A=');
    expect(metaValue(csv, 'observed_species')).toBe('B');
  });
});

describe('samplingExport: input immutability (req 20)', () => {
  it('neither serializer mutates result/fit/dataset/config/provenance (incl. frozen provenance)', () => {
    const frozenProv = provenanceFor(dataset, true);
    expect(Object.isFrozen(frozenProv)).toBe(true);
    expect(Object.isFrozen(frozenProv.sigmaConfirmed)).toBe(true);
    for (const r of [realResult, rankDefResult, baselineInvalidResult, zeroScoreResult]) {
      const snapshots = [r, fit, dataset, realConfig, frozenProv].map((x) => structuredClone(x));
      samplingDesignToJson(r, fit, dataset, realConfig, frozenProv);
      samplingTimesToCsv(r, fit, dataset, realConfig, frozenProv);
      const after = [r, fit, dataset, realConfig, frozenProv];
      for (let i = 0; i < after.length; i++) expect(after[i]).toEqual(snapshots[i]);
    }
  });
});

// ---------------------------------------------------------------------------
// Real-run flows: real manager + real precheck + fake worker transport
// ---------------------------------------------------------------------------

let workers: SamplingFakeWorker[] = [];
const factory = () => {
  const w = new SamplingFakeWorker();
  workers.push(w);
  return w;
};

function resetSampling(): void {
  useSamplingStore.setState({
    status: 'idle',
    taskId: null,
    phase: null,
    result: null,
    error: null,
    source: null,
    config: {
      ...DEFAULT_SAMPLING_CONFIG,
      observedSpecies: [],
      sigma: {},
      sigmaConfirmed: {},
      tRange: [0, 60],
    },
    suspectAcknowledgedForFit: null,
    startedAt: null,
    finishedAt: null,
  });
}

function seedConfig(): void {
  const st = useSamplingStore.getState();
  st.setConfig({ ...MATH_CONFIG });
  st.setConfig({ sigmaConfirmed: { A: true, B: true } });
}

function seedFit(f: FitResult): void {
  useDatasetStore.getState().setDataset(cleanPreset.dataset);
  useResultsStore.getState().setFitResult(f, null, cleanPreset.dataset);
}

/** Starts a REAL run through all seven gates and completes it with a REAL engine result. */
function completeRealRun(f: FitResult): { taskId: number; result: SamplingDesignResult } {
  seedFit(f);
  seedConfig();
  const res = startSampling(validateSamplingDesign, factory);
  if (!res.ok) throw new Error(res.error.message);
  const input = workers[0]?.posted[0]?.input;
  if (!input) throw new Error('no posted input');
  const done = optimizeSampling(input);
  if (!done.ok) throw new Error(done.error.message);
  workers[0]?.emit({ type: 'done', taskId: res.taskId, result: done.value });
  const s = useSamplingStore.getState();
  if (s.status !== 'completed') throw new Error(`expected completed, got ${s.status}`);
  return { taskId: res.taskId, result: done.value };
}

/** The Panel's exact export path: reconstruct from frozen source + live math config. */
function exportFromStore(): { json: string; csv: string } {
  const s = useSamplingStore.getState();
  if (s.status !== 'completed' || !s.result || !s.source || !isSamplingSourceLive()) {
    throw new Error('export gate closed');
  }
  const config = reconstructSamplingDesignConfig(s.source.fit, s.config);
  return {
    json: samplingDesignToJson(s.result, s.source.fit, s.source.dataset, config, s.source.provenance),
    csv: samplingTimesToCsv(s.result, s.source.fit, s.source.dataset, config, s.source.provenance),
  };
}

beforeEach(() => {
  disposeSampling();
  workers = [];
  resetSampling();
  useDatasetStore.setState({ dataset: null, importError: null });
  useResultsStore.getState().clear();
});

describe('samplingExport: real run — reconstruction provenance (authorized helper)', () => {
  it('reconstructSamplingDesignConfig(source.fit, live config) equals the posted worker input', () => {
    completeRealRun(realFit());
    const s = useSamplingStore.getState();
    if (!s.source) throw new Error('no source');
    const rebuilt = reconstructSamplingDesignConfig(s.source.fit, s.config);
    expect(rebuilt).toEqual(workers[0]?.posted[0]?.input);
    expect(rebuilt).not.toHaveProperty('sigmaConfirmed');
    expect(rebuilt.initialState).toBe(s.source.fit.initialState);
    expect(rebuilt.params).toBe(s.source.fit.params);
  });

  it('a post-completion σ VALUE edit closes the live gate (reconstruction no longer authorized)', () => {
    completeRealRun(realFit());
    expect(isSamplingSourceLive()).toBe(true);
    useSamplingStore.getState().setConfig({ sigma: { A: 0.02 } });
    expect(isSamplingSourceLive()).toBe(false);
    expect(() => exportFromStore()).toThrow('export gate closed');
  });
});

describe('samplingExport: real run — post-completion σ confirmation flip (req 14)', () => {
  it('unconfirming σ after completion keeps the result live and exports the start-time true', () => {
    const { result } = completeRealRun(realFit());
    const s = useSamplingStore.getState();
    expect(s.source?.provenance.sigmaConfirmed).toEqual({ A: true, B: true });

    useSamplingStore.getState().setConfig({ sigmaConfirmed: { A: false, B: false } });
    const after = useSamplingStore.getState();
    expect(after.status).toBe('completed');
    expect(after.result).toBe(result);
    expect(after.config.sigmaConfirmed).toEqual({ A: false, B: false });
    expect(isSamplingSourceLive()).toBe(true);

    const { json, csv } = exportFromStore();
    const dto = JSON.parse(json);
    expect(dto.fitProvenance.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(dto.runProvenance.sigmaConfirmed).toEqual({ A: true, B: true });
    expect(metaValue(csv, 'sigma_confirmed_A')).toBe('true');
    expect(metaValue(csv, 'sigma_confirmed_B')).toBe('true');
    expectFormatsAgree(json, csv, ['A', 'B']);
    const rebuilt = reconstructSamplingDesignConfig(after.source!.fit, after.config);
    expect(rebuilt).toEqual(workers[0]?.posted[0]?.input);
  });
});

describe('samplingExport: real run — post-completion suspect acknowledgment flip (req 15)', () => {
  it('unchecking the risk acknowledgment after completion keeps exports at start-time true', () => {
    // Gate-input fixture: real fit with quality overridden to suspect (B2 pattern).
    const suspectFit: FitResult = {
      ...realFit(),
      quality: { status: 'suspect', trustworthy: false, reasons: ['测试科学疑点'] },
    };
    seedFit(suspectFit);
    seedConfig();
    useSamplingStore.getState().setSuspectAcknowledged(true);
    expect(useSamplingStore.getState().suspectAcknowledgedForFit).toBe(suspectFit);
    const res = startSampling(validateSamplingDesign, factory);
    if (!res.ok) throw new Error(res.error.message);
    const input = workers[0]?.posted[0]?.input;
    if (!input) throw new Error('no posted input');
    const done = optimizeSampling(input);
    if (!done.ok) throw new Error(done.error.message);
    workers[0]?.emit({ type: 'done', taskId: res.taskId, result: done.value });
    expect(useSamplingStore.getState().status).toBe('completed');
    expect(useSamplingStore.getState().source?.provenance.suspectAcknowledged).toBe(true);
    expect(useSamplingStore.getState().source?.provenance.fitQualityStatus).toBe('suspect');

    useSamplingStore.getState().setSuspectAcknowledged(false);
    const after = useSamplingStore.getState();
    expect(after.suspectAcknowledgedForFit).toBeNull();
    expect(after.status).toBe('completed');
    expect(after.result).toBe(done.value);
    expect(isSamplingSourceLive()).toBe(true);

    const { json, csv } = exportFromStore();
    const dto = JSON.parse(json);
    expect(dto.fitProvenance.suspectAcknowledged).toBe(true);
    expect(dto.runProvenance.suspectAcknowledged).toBe(true);
    expect(dto.fitProvenance.fitQualityStatus).toBe('suspect');
    expect(metaValue(csv, 'suspect_acknowledged')).toBe('true');
    expect(metaValue(csv, 'fit_quality_status')).toBe('suspect');
    expectFormatsAgree(json, csv, ['A', 'B']);
  });

  it('an ok-quality run records suspect_acknowledged=false in both formats', () => {
    completeRealRun(realFit());
    const { json, csv } = exportFromStore();
    expect(JSON.parse(json).fitProvenance.suspectAcknowledged).toBe(false);
    expect(metaValue(csv, 'suspect_acknowledged')).toBe('false');
    expect(metaValue(csv, 'fit_quality_status')).toBe('ok');
  });
});