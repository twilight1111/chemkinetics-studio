import { describe, expect, it } from 'vitest';
import type { EngineResult, ModelComparisonResult } from '@/engine';
import { handleComparisonRequest } from './comparisonWorkerCore';
import type { ComparisonRunRequest, ComparisonWorkerResponse } from './comparisonProtocol';

const REQUEST: ComparisonRunRequest = {
  type: 'run',
  taskId: 7,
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

const RESULT = { assumption: 'a', n: 1, species: ['A'] } as unknown as ModelComparisonResult;

function collect() {
  const messages: ComparisonWorkerResponse[] = [];
  return { messages, post: (m: ComparisonWorkerResponse) => messages.push(m) };
}

describe('handleComparisonRequest', () => {
  it('emits started then done for a successful run', () => {
    const { messages, post } = collect();
    handleComparisonRequest(REQUEST, post, () => ({ ok: true, value: RESULT }));
    expect(messages.map((m) => m.type)).toEqual(['started', 'done']);
    expect(messages[1]).toMatchObject({ type: 'done', taskId: 7, result: RESULT });
  });

  it('emits started then the engine error for a failed run', () => {
    const { messages, post } = collect();
    const error = { code: 'FIT_CONFIG_INVALID', message: 'bad' } as const;
    const run = (): EngineResult<ModelComparisonResult> => ({ ok: false, error });
    handleComparisonRequest(REQUEST, post, run);
    expect(messages.map((m) => m.type)).toEqual(['started', 'error']);
    expect(messages[1]).toMatchObject({ type: 'error', taskId: 7, error });
  });

  it('maps a thrown run to a single WORKER_INTERNAL_ERROR terminal', () => {
    const { messages, post } = collect();
    handleComparisonRequest(REQUEST, post, () => {
      throw new Error('boom');
    });
    expect(messages.map((m) => m.type)).toEqual(['started', 'error']);
    const err = messages[1];
    if (err.type !== 'error') throw new Error('expected error');
    expect(err.error.code).toBe('WORKER_INTERNAL_ERROR');
    expect(err.error.message).toContain('boom');
  });

  it('ignores malformed messages (no started, no terminal)', () => {
    const { messages, post } = collect();
    let ran = false;
    handleComparisonRequest({ type: 'run', taskId: 1, request: {} }, post, () => {
      ran = true;
      return { ok: true, value: RESULT };
    });
    expect(ran).toBe(false);
    expect(messages).toHaveLength(0);
  });
});
