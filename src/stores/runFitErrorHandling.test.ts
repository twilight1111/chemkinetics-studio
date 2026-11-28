/**
 * P5-2 Batch B WP6.2: verify the synchronous fit path (stores/actions.ts runFit)
 * reports three DISTINCT failure classes consistently with the worker path, and
 * never misreports a numeric/inputs failure as a crash:
 *
 *  - a genuine unhandled throw (e.g. a model's numerical-stability guard) is
 *    caught and surfaced as WORKER_INTERNAL_ERROR (the SAME helper the worker
 *    cores use), with fitResult left null and no exception reaching the UI;
 *  - a scientific non-identifiability result that fitModel returns as an
 *    EngineResult failure passes through UNCHANGED (its own FIT_NOT_IDENTIFIABLE
 *    code) — it is NOT reinterpreted as a crash;
 *  - an illegal pre-fit input (no dataset) short-circuits with its own
 *    DATA_EMPTY code, distinct from an internal error.
 *
 * The real engine drives every case except the labeled throw case, which mocks
 * fitModel to throw exactly as an unhandled model exception would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '@/engine';
import type { ExperimentDataset } from '@/engine';
import { runFit } from './actions';
import { useDatasetStore } from './datasetStore';
import { useModelStore } from './modelStore';
import { useResultsStore } from './resultsStore';

const M3 = 'second-order-decay';

/** Flat M3 data (A0 = 0 ⇒ no reaction ⇒ k carries zero information). */
const flatM3: ExperimentDataset = {
  id: 'p5-b-runfit-flat',
  name: 'flat second order',
  source: 'preset',
  synthetic: true,
  species: ['A', 'B'],
  points: [
    { t: 0, concentrations: { A: 0, B: 1 } },
    { t: 5, concentrations: { A: 0, B: 1 } },
    { t: 10, concentrations: { A: 0, B: 1 } },
  ],
  units: { time: 's', concentration: 'mol/L' },
};

function selectM3(ic: Record<string, number>): void {
  useModelStore.getState().selectModel(M3);
  useModelStore.getState().setConfirmedInitialState({ t0: 0, values: ic });
}

beforeEach(() => {
  useDatasetStore.getState().clear();
  useResultsStore.getState().clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P5-2 WP6.2 runFit error semantics (sync path, distinct classes)', () => {
  it('an unhandled model exception is caught → WORKER_INTERNAL_ERROR, no crash, no result', () => {
    useDatasetStore.getState().setDataset(flatM3);
    selectM3({ A: 0, B: 1 });
    const spy = vi.spyOn(engine, 'fitModel').mockImplementation(() => {
      throw new Error('boom: stability guard');
    });

    // runFit must absorb the throw: reaching the assertions proves no propagation.
    expect(() => runFit()).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);

    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError).not.toBeNull();
    expect(fitError?.code).toBe('WORKER_INTERNAL_ERROR');
    expect(fitError?.message).toBe('boom: stability guard');
  });

  it('a scientific FIT_NOT_IDENTIFIABLE result passes through unchanged (not a crash)', () => {
    useDatasetStore.getState().setDataset(flatM3);
    selectM3({ A: 0, B: 1 });

    // Real engine: A0 = 0 ⇒ zero sensitivity ⇒ FIT_NOT_IDENTIFIABLE EngineResult.
    expect(() => runFit()).not.toThrow();
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError?.code).toBe('FIT_NOT_IDENTIFIABLE');
    expect(fitError?.code).not.toBe('WORKER_INTERNAL_ERROR');
  });

  it('an illegal pre-fit input (no dataset) short-circuits with DATA_EMPTY', () => {
    // dataset store is empty (cleared in beforeEach).
    selectM3({ A: 1, B: 0 });
    expect(() => runFit()).not.toThrow();
    const { fitResult, fitError } = useResultsStore.getState();
    expect(fitResult).toBeNull();
    expect(fitError?.code).toBe('DATA_EMPTY');
  });
});