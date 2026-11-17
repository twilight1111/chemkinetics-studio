import { describe, expect, it } from 'vitest';
import {
  isBootstrapRunRequest,
  isBootstrapWorkerResponse,
} from './bootstrapProtocol';

const validInput = { dataset: {}, fit: {}, config: {} };
const validRun = { type: 'run', taskId: 1, input: validInput };

describe('bootstrap protocol: run request guard', () => {
  it('accepts a well-formed run request', () => {
    expect(isBootstrapRunRequest(validRun)).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['number', 42],
    ['string', 'run'],
    ['missing type', { taskId: 1, input: validInput }],
    ['wrong type', { type: 'cancel', taskId: 1, input: validInput }],
    ['missing taskId', { type: 'run', input: validInput }],
    ['non-integer taskId', { type: 'run', taskId: 1.5, input: validInput }],
    ['string taskId', { type: 'run', taskId: '1', input: validInput }],
    ['missing input', { type: 'run', taskId: 1 }],
    ['null input', { type: 'run', taskId: 1, input: null }],
    ['missing dataset', { type: 'run', taskId: 1, input: { fit: {}, config: {} } }],
    ['missing fit', { type: 'run', taskId: 1, input: { dataset: {}, config: {} } }],
    ['missing config', { type: 'run', taskId: 1, input: { dataset: {}, fit: {} } }],
    ['null dataset', { type: 'run', taskId: 1, input: { dataset: null, fit: {}, config: {} } }],
  ])('rejects %s', (_label, msg) => {
    expect(isBootstrapRunRequest(msg)).toBe(false);
  });
});

describe('bootstrap protocol: worker response guard', () => {
  it('accepts progress/done/error responses', () => {
    expect(isBootstrapWorkerResponse({ type: 'progress', taskId: 1, completed: 3, total: 10 })).toBe(true);
    expect(isBootstrapWorkerResponse({ type: 'done', taskId: 1, result: { status: 'completed' } })).toBe(true);
    expect(
      isBootstrapWorkerResponse({
        type: 'error',
        taskId: 1,
        error: { code: 'WORKER_INTERNAL_ERROR', message: 'boom' },
      }),
    ).toBe(true);
  });

  it.each([
    ['null', null],
    ['run request (wrong direction)', validRun],
    ['unknown type', { type: 'cancelled', taskId: 1 }],
    ['missing taskId', { type: 'progress', completed: 1, total: 2 }],
    ['non-integer taskId', { type: 'progress', taskId: 0.5, completed: 1, total: 2 }],
    ['progress missing counts', { type: 'progress', taskId: 1, completed: 1 }],
    ['progress string count', { type: 'progress', taskId: 1, completed: '1', total: 2 }],
    ['done missing result', { type: 'done', taskId: 1 }],
    ['done null result', { type: 'done', taskId: 1, result: null }],
    ['error missing error', { type: 'error', taskId: 1 }],
    ['error without code', { type: 'error', taskId: 1, error: { message: 'x' } }],
    ['error without message', { type: 'error', taskId: 1, error: { code: 'DATA_EMPTY' } }],
  ])('rejects %s', (_label, msg) => {
    expect(isBootstrapWorkerResponse(msg)).toBe(false);
  });
});