import { describe, expect, it } from 'vitest';
import {
  concentrationToMolar,
  describeUnitConversion,
  molarToConcentration,
  secondsToTime,
  timeToSeconds,
} from './units';

describe('units', () => {
  it('converts time to seconds', () => {
    expect(timeToSeconds(2, 'min')).toBe(120);
    expect(timeToSeconds(1, 'h')).toBe(3600);
    expect(timeToSeconds(5, 's')).toBe(5);
  });

  it('round-trips time units', () => {
    for (const unit of ['s', 'min', 'h'] as const) {
      expect(secondsToTime(timeToSeconds(123.456, unit), unit)).toBeCloseTo(123.456, 10);
    }
  });

  it('converts mmol/L to mol/L', () => {
    expect(concentrationToMolar(5, 'mmol/L')).toBeCloseTo(0.005, 12);
    expect(molarToConcentration(0.005, 'mmol/L')).toBeCloseTo(5, 12);
    expect(concentrationToMolar(1, 'mol/L')).toBe(1);
  });

  it('round-trips concentration units', () => {
    for (const unit of ['mol/L', 'mmol/L'] as const) {
      expect(molarToConcentration(concentrationToMolar(0.123, unit), unit)).toBeCloseTo(0.123, 12);
    }
  });
});

describe('describeUnitConversion', () => {
  it('records the one-time factors matching the converters', () => {
    const note = describeUnitConversion('min', 'mmol/L');
    expect(note).toContain('min → s（×60）');
    expect(note).toContain('mmol/L → mol/L（×0.001）');
  });

  it('states no conversion when already canonical', () => {
    const note = describeUnitConversion('s', 'mol/L');
    expect(note).toContain('无需换算');
  });

  it('covers hours', () => {
    expect(describeUnitConversion('h', 'mol/L')).toContain('h → s（×3600）');
  });
});