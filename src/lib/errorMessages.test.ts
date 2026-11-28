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

describe('describeError — parameter label follows error semantics (P2-01)', () => {
  const cases: Array<{
    code: EngineError['code'];
    details: Record<string, unknown>;
    expectedContext: string;
  }> = [
    {
      code: 'FIT_BOUNDS_INVALID',
      details: { parameter: 'k1', lower: 5, upper: 1 },
      expectedContext: '拟合边界非法',
    },
    {
      code: 'PARAM_OUT_OF_BOUNDS',
      details: { parameter: 'k', value: -1 },
      expectedContext: '参数超出允许范围',
    },
    {
      code: 'FIT_CONFIG_INVALID',
      details: { parameter: 'k_unknown' },
      expectedContext: '拟合配置非法',
    },
    {
      code: 'PARAM_COUNT_MISMATCH',
      details: { parameter: 'k2' },
      expectedContext: '参数个数',
    },
  ];

  for (const { code, details, expectedContext } of cases) {
    it(`${code} names the parameter without claiming non-identifiability`, () => {
      const error: EngineError = { code, message: `raw ${code}`, details };
      const text = describeError(error);
      expect(text).toContain(`参数：${String(details.parameter)}`);
      expect(text).not.toContain('不可辨识参数');
      expect(text).toContain(expectedContext);
    });
  }

  it('keeps details.parameter intact on the error object', () => {
    const error: EngineError = {
      code: 'PARAM_OUT_OF_BOUNDS',
      message: 'Initial value for k must be finite',
      details: { parameter: 'k', value: -1 },
    };
    describeError(error);
    expect(error.details?.parameter).toBe('k');
    expect(error.code).toBe('PARAM_OUT_OF_BOUNDS');
  });

  it('still labels FIT_NOT_IDENTIFIABLE as non-identifiable', () => {
    const error: EngineError = {
      code: 'FIT_NOT_IDENTIFIABLE',
      message: 'Parameter k2 has no prediction sensitivity',
      details: { parameter: 'k2' },
    };
    const text = describeError(error);
    expect(text).toContain('不可辨识参数：k2');
  });
});

describe('describeError — profile likelihood provenance', () => {
  it('explains a dataset/fit mismatch without mislabeling it as Bootstrap', () => {
    const error: EngineError = {
      code: 'PROFILE_INPUT_MISMATCH',
      message: 'raw mismatch',
    };
    const text = describeError(error);
    expect(text).toContain('Profile Likelihood');
    expect(text).toContain('重新拟合');
    expect(text).not.toContain('Bootstrap');
  });
});
