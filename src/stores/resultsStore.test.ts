/**
 * P4-3 B1 (plan §7 row #1): fitDataset provenance metadata in resultsStore.
 * Third-param atomic write; 2-param calls default to null; a null result never
 * carries provenance; clear() wipes everything; reference replacement semantics.
 * All FitResult fixtures are REAL deterministic engine outputs (two separate
 * fitModel calls give distinct references with equal content, which is exactly
 * what reference-identity assertions need).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  firstOrderDecay,
  fitModel,
  solveOde,
  type ExperimentDataset,
  type FitResult,
  type SolverResult,
} from '@/engine';
import { DEMO_DATASET, PRESET_DATASETS } from '@/presets/datasets';
import { useResultsStore } from './resultsStore';

function realFit(): FitResult {
  const res = fitModel(DEMO_DATASET.dataset, {
    modelId: 'first-order-decay',
    initialState: { t0: 0, values: { A: 1, B: 0 } },
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function realPreview(): SolverResult {
  const res = solveOde(
    { rhs: firstOrderDecay.rhs, t0: 0, y0: [1, 0], params: [0.1] },
    { method: 'dopri5', tEval: [0, 10, 20], rtol: 1e-8, atol: 1e-10 },
  );
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

const fit1 = realFit();
const fit2 = realFit();
const dsA = DEMO_DATASET.dataset;
const cleanPreset = PRESET_DATASETS.find((p) => p.id === 'preset-ab-clean');
if (!cleanPreset) throw new Error('preset-ab-clean missing');
const dsB: ExperimentDataset = cleanPreset.dataset;

beforeEach(() => {
  useResultsStore.getState().clear();
});

describe('resultsStore: third-param atomic write', () => {
  it('writes fitResult and fitDataset in a single state notification', () => {
    const seen: { fit: FitResult | null; ds: ExperimentDataset | null }[] = [];
    const unsub = useResultsStore.subscribe((s) => seen.push({ fit: s.fitResult, ds: s.fitDataset }));
    const { setFitResult } = useResultsStore.getState();
    setFitResult(fit1, null, dsA);
    setFitResult(fit2, null, dsB);
    unsub();
    // Exactly one notification per write, each already carrying BOTH new
    // references: no intermediate state pairs a new fit with an old dataset.
    expect(seen).toHaveLength(2);
    expect(seen[0]?.fit).toBe(fit1);
    expect(seen[0]?.ds).toBe(dsA);
    expect(seen[1]?.fit).toBe(fit2);
    expect(seen[1]?.ds).toBe(dsB);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(fit2);
    expect(s.fitDataset).toBe(dsB);
    expect(s.fitError).toBeNull();
  });

  it('stores the exact dataset reference, not a copy', () => {
    useResultsStore.getState().setFitResult(fit1, null, dsA);
    expect(useResultsStore.getState().fitDataset).toBe(dsA);
  });
});

describe('resultsStore: backward-compatible 2-param calls', () => {
  it('a 2-param call defaults fitDataset to null', () => {
    useResultsStore.getState().setFitResult(fit1, null);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(fit1);
    expect(s.fitDataset).toBeNull();
  });

  it('a 2-param call after a 3-param write resets provenance to null', () => {
    const { setFitResult } = useResultsStore.getState();
    setFitResult(fit1, null, dsA);
    setFitResult(fit2, null);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(fit2);
    expect(s.fitDataset).toBeNull();
  });

  it('an explicit null third param yields null provenance', () => {
    useResultsStore.getState().setFitResult(fit1, null, null);
    expect(useResultsStore.getState().fitDataset).toBeNull();
  });
});

describe('resultsStore: null result never carries provenance', () => {
  it('setFitResult(null, error) clears fitDataset', () => {
    const { setFitResult } = useResultsStore.getState();
    setFitResult(fit1, null, dsA);
    setFitResult(null, { code: 'FIT_NOT_IDENTIFIABLE', message: 'k unidentifiable' });
    const s = useResultsStore.getState();
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
    expect(s.fitError?.code).toBe('FIT_NOT_IDENTIFIABLE');
  });

  it('a null result forces fitDataset=null even if a dataset is passed', () => {
    useResultsStore
      .getState()
      .setFitResult(null, { code: 'FIT_CONFIG_INVALID', message: 'bad config' }, dsA);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBeNull();
    expect(s.fitDataset).toBeNull();
  });
});

describe('resultsStore: clear wipes all fields including fitDataset', () => {
  it('clear() nulls preview, previewError, fitResult, fitError and fitDataset', () => {
    const { setPreview, setFitResult, clear } = useResultsStore.getState();
    setPreview(realPreview(), null);
    setFitResult(fit1, null, dsA);
    clear();
    const s = useResultsStore.getState();
    expect(s.preview).toBeNull();
    expect(s.previewError).toBeNull();
    expect(s.fitResult).toBeNull();
    expect(s.fitError).toBeNull();
    expect(s.fitDataset).toBeNull();
  });

  it('clear() also wipes a preview error state', () => {
    const { setPreview, clear } = useResultsStore.getState();
    setPreview(null, { code: 'DATA_EMPTY', message: 'no data' });
    clear();
    expect(useResultsStore.getState().previewError).toBeNull();
  });
});

describe('resultsStore: reference replacement semantics', () => {
  it('successive writes replace both references exactly', () => {
    const { setFitResult } = useResultsStore.getState();
    setFitResult(fit1, null, dsA);
    setFitResult(fit2, null, dsB);
    const s = useResultsStore.getState();
    expect(s.fitResult).toBe(fit2);
    expect(s.fitResult).not.toBe(fit1);
    expect(s.fitDataset).toBe(dsB);
    expect(s.fitDataset).not.toBe(dsA);
  });

  it('refit on the same dataset gives a new fit reference but the same dataset reference', () => {
    const { setFitResult } = useResultsStore.getState();
    setFitResult(fit1, null, dsA);
    setFitResult(fit2, null, dsA);
    const s = useResultsStore.getState();
    // fit1/fit2 have equal content (deterministic engine) but distinct identities:
    // provenance binds references, so different fits never share source identity.
    expect(fit2).not.toBe(fit1);
    expect(s.fitResult).toBe(fit2);
    expect(s.fitDataset).toBe(dsA);
  });
});