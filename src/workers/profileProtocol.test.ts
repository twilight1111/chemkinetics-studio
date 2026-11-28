import { describe, expect, it } from 'vitest';
import { isProfileRunRequest, isProfileWorkerResponse } from './profileProtocol';

const input = { dataset: {}, fit: {}, parameter: 'k', grid: [0.1, 0.2, 0.3] };
const request = { type: 'run', taskId: 4, input };

describe('profile protocol: request guard', () => {
  it('accepts a valid profile request', () => {
    expect(isProfileRunRequest(request)).toBe(true);
  });

  it.each([
    ['null', null],
    ['wrong direction', { type: 'done', taskId: 1, result: {} }],
    ['missing task id', { type: 'run', input }],
    ['non-integer task id', { type: 'run', taskId: 1.5, input }],
    ['missing dataset', { type: 'run', taskId: 1, input: { fit: {}, parameter: 'k', grid: [] } }],
    ['missing fit', { type: 'run', taskId: 1, input: { dataset: {}, parameter: 'k', grid: [] } }],
    ['missing parameter', { type: 'run', taskId: 1, input: { dataset: {}, fit: {}, grid: [] } }],
    ['non-array grid', { type: 'run', taskId: 1, input: { dataset: {}, fit: {}, parameter: 'k', grid: 2 } }],
  ])('rejects %s', (_label, value) => {
    expect(isProfileRunRequest(value)).toBe(false);
  });
});

describe('profile protocol: response guard', () => {
  it('accepts progress, done and error messages', () => {
    expect(isProfileWorkerResponse({ type: 'progress', taskId: 1, completed: 2, total: 10 })).toBe(true);
    expect(isProfileWorkerResponse({ type: 'done', taskId: 1, result: { parameter: 'k' } })).toBe(true);
    expect(isProfileWorkerResponse({
      type: 'error',
      taskId: 1,
      error: { code: 'FIT_NOT_CONVERGED', message: 'failed' },
    })).toBe(true);
  });

  it.each([
    ['null', null],
    ['unknown type', { type: 'cancel', taskId: 1 }],
    ['missing task id', { type: 'progress', completed: 1, total: 2 }],
    ['invalid progress', { type: 'progress', taskId: 1, completed: '1', total: 2 }],
    ['missing result', { type: 'done', taskId: 1 }],
    ['null result', { type: 'done', taskId: 1, result: null }],
    ['malformed error', { type: 'error', taskId: 1, error: { code: 'X' } }],
  ])('rejects %s', (_label, value) => {
    expect(isProfileWorkerResponse(value)).toBe(false);
  });
});
