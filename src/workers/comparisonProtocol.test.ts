import { describe, expect, it } from 'vitest';
import type { ModelComparisonResult } from '@/engine';
import {
  isComparisonRunRequest,
  isComparisonWorkerResponse,
  type ComparisonRunRequest,
} from './comparisonProtocol';

function minimalResult(): ModelComparisonResult {
  return {
    assumption: '假设',
    n: 5,
    species: ['A'],
    observationFingerprint: 'fp',
    initialStateFingerprint: 'ic',
    entries: [
      {
        modelId: 'first-order-decay',
        modelName: 'M1',
        rank: 'trusted',
        rankIndex: 1,
        exclusions: [],
        warnings: [],
        fit: null,
        criteria: { n: 5, p: 1, k: 2, sse: 0.1, rmse: 0.2, aic: 1, aicc: 1.5, bic: 1.2 },
        deltas: { aic: 0, aicc: 0, bic: 0 },
        weight: 1,
      },
    ],
    metric: 'aicc',
    metricFallbackReason: null,
    weightLabel: 'AICc 权重',
    weightSum: 1,
    notes: [],
  };
}

function runRequest(): ComparisonRunRequest {
  return {
    type: 'run',
    taskId: 3,
    request: {
      dataset: {
        id: 'd',
        name: 'd',
        source: 'preset',
        synthetic: true,
        species: ['A'],
        points: [{ t: 0, concentrations: { A: 1 } }],
        units: { time: 's', concentration: 'mol/L' },
      },
      initialState: { t0: 0, values: { A: 1 } },
      candidates: [{ modelId: 'first-order-decay' }],
    },
  };
}

describe('isComparisonRunRequest', () => {
  it('accepts a well-formed run request', () => {
    expect(isComparisonRunRequest(runRequest())).toBe(true);
  });

  it('rejects wrong type, non-integer taskId, malformed request', () => {
    expect(isComparisonRunRequest({ ...runRequest(), type: 'x' })).toBe(false);
    expect(isComparisonRunRequest({ ...runRequest(), taskId: 1.5 })).toBe(false);
    expect(isComparisonRunRequest({ ...runRequest(), request: null })).toBe(false);
    const noCandidates = runRequest();
    (noCandidates.request as unknown as { candidates: unknown }).candidates = 'x';
    expect(isComparisonRunRequest(noCandidates)).toBe(false);
    const badCandidate = runRequest();
    (badCandidate.request as unknown as { candidates: unknown[] }).candidates = [{ nope: 1 }];
    expect(isComparisonRunRequest(badCandidate)).toBe(false);
  });
});

describe('isComparisonWorkerResponse', () => {
  it('accepts started/done/error shapes', () => {
    expect(isComparisonWorkerResponse({ type: 'started', taskId: 1 })).toBe(true);
    expect(isComparisonWorkerResponse({ type: 'done', taskId: 1, result: minimalResult() })).toBe(
      true,
    );
    expect(
      isComparisonWorkerResponse({
        type: 'error',
        taskId: 1,
        error: { code: 'WORKER_INTERNAL_ERROR', message: 'x' },
      }),
    ).toBe(true);
  });

  it('rejects a done result that violates the criteria shape', () => {
    const bad = minimalResult() as unknown as { entries: { criteria: { aic: unknown } }[] };
    bad.entries[0].criteria.aic = 'NaN';
    expect(isComparisonWorkerResponse({ type: 'done', taskId: 1, result: bad })).toBe(false);
  });

  it('rejects unknown type and non-integer taskId', () => {
    expect(isComparisonWorkerResponse({ type: 'nope', taskId: 1 })).toBe(false);
    expect(isComparisonWorkerResponse({ type: 'started', taskId: '1' })).toBe(false);
    expect(isComparisonWorkerResponse(null)).toBe(false);
  });
});
