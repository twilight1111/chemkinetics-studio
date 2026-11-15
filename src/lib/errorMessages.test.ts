import { describe, expect, it } from 'vitest';
import { describeError } from './errorMessages';
import type { EngineError } from '@/engine';

describe('describeError — unidentifiable parameter is named (P2 M04-B)', () => {
  it('surfaces the offending parameter from FIT_NOT_IDENTIFIABLE details', () => {
    const error: EngineError = {
      code: 'FIT_NOT_IDENTIFIABLE',
      message: 'Parameter k2 has no prediction sensitivity for any observation',
      details: { parameter: 'k2', sensitivityMax: 0 },
    };
    const text = describeError(error);
    expect(text).toContain('k2');
    expect(text).toContain('不可辨识参数');
    expect(text).toContain('已拒绝拟合');
  });

  it('falls back to the generic message when no parameter detail is present', () => {
    const error: EngineError = {
      code: 'FIT_NOT_IDENTIFIABLE',
      message: 'Objective is flat near the initial parameters',
    };
    const text = describeError(error);
    expect(text).toContain('无辨识能力');
    expect(text).not.toContain('不可辨识参数');
  });
});