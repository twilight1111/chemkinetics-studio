import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import { datasetToCsv } from './export';

const opts = { name: 'test', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };
const VALID = 'time,A,B\n0,1,0\n10,0.9,0.1\n20,0.8,0.2\n';

describe('parseCsv happy path', () => {
  it('parses a valid CSV', () => {
    const res = parseCsv(VALID, opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.species).toEqual(['A', 'B']);
    expect(res.value.points.length).toBe(3);
    expect(res.value.points[1].concentrations.A).toBeCloseTo(0.9);
    expect(res.value.synthetic).toBe(false);
    expect(res.value.source).toBe('csv-import');
  });

  it('converts declared units to canonical s / mol/L', () => {
    const res = parseCsv('time,A\n0,1000\n1,500\n', {
      name: 'u',
      timeUnit: 'min',
      concentrationUnit: 'mmol/L',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points[1].t).toBe(60);
    expect(res.value.points[0].concentrations.A).toBeCloseTo(1, 12);
  });

  it('keeps missing cells missing (no silent fill)', () => {
    const res = parseCsv('time,A,B\n0,1,\n10,,0.1\n20,0.8,0.2\n', opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points[0].concentrations.B).toBeUndefined();
    expect(res.value.points[1].concentrations.A).toBeUndefined();
  });

  it('skips # comments and preserves the synthetic flag', () => {
    const res = parseCsv('# synthetic=true\n# name=demo\n' + VALID, opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.synthetic).toBe(true);
    expect(res.value.points.length).toBe(3);
  });

  it('sorts rows ascending by time', () => {
    const res = parseCsv('time,A\n20,0.8\n0,1\n10,0.9\n', opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points.map((p) => p.t)).toEqual([0, 10, 20]);
  });

  it('handles BOM and CRLF', () => {
    const res = parseCsv('\uFEFFtime,A,B\r\n0,1,0\r\n10,0.9,0.1\r\n', opts);
    expect(res.ok).toBe(true);
  });
});

describe('parseCsv rejects invalid input with typed errors', () => {
  const cases: [string, string, string][] = [
    ['empty file', '', 'DATA_EMPTY'],
    ['header only', 'time,A\n', 'DATA_EMPTY'],
    ['single data row', 'time,A\n0,1\n', 'DATA_EMPTY'],
    ['missing time column', 't,A\n0,1\n1,0.9\n', 'DATA_MISSING_TIME_COLUMN'],
    ['no species column', 'time\n0\n1\n', 'DATA_NO_SPECIES'],
    ['non-numeric cell', 'time,A\n0,1\n10,abc\n', 'DATA_INVALID'],
    ['missing time value', 'time,A\n0,1\n,0.9\n', 'DATA_INVALID'],
    ['negative time', 'time,A\n0,1\n-5,0.9\n', 'DATA_NEGATIVE_TIME'],
    ['duplicate time', 'time,A\n0,1\n10,0.9\n10,0.8\n', 'DATA_DUPLICATE_TIME'],
    ['negative concentration', 'time,A\n0,1\n10,-0.2\n', 'DATA_NEGATIVE_CONCENTRATION'],
    ['duplicate species headers', 'time,A,A\n0,1,1\n10,0.9,0.1\n', 'DATA_INVALID'],
  ];
  for (const [label, text, code] of cases) {
    it(`rejects ${label} with ${code}`, () => {
      const res = parseCsv(text, opts);
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe(code);
    });
  }

  it('reports original file row numbers for non-numeric cells', () => {
    const res = parseCsv('# comment\ntime,A\n0,1\n10,abc\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.details?.rows).toEqual([4]);
  });
});

describe('R1-01: structural integrity (no silent truncation / padding / ignoring)', () => {
  it('rejects a row with extra fields instead of ignoring them', () => {
    const res = parseCsv('time,A\n0,1\n10,0.9,0.1\n20,0.8\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
    expect(res.error.details?.rows).toEqual([3]);
    expect(res.error.details?.expectedFields).toBe(2);
  });

  it('rejects a row with missing trailing fields instead of treating them as missing values', () => {
    const res = parseCsv('time,A,B\n0,1,0\n10,0.9\n20,0.8,0.2\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
    expect(res.error.details?.rows).toEqual([3]);
  });

  it('still accepts empty cells inside a complete row as missing values', () => {
    const res = parseCsv('time,A,B\n0,1,\n10,,0.1\n20,0.8,0.2\n', opts);
    expect(res.ok).toBe(true);
  });

  it('rejects an empty header column name instead of silently ignoring the column', () => {
    const res = parseCsv('time,A,\n0,1,0\n10,0.9,0.1\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
  });

  it('rejects malformed quoting (unterminated quote) reported by the parser', () => {
    const res = parseCsv('time,A\n0,1\n10,"0.9\n20,0.8\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
    expect(Array.isArray(res.error.details?.messages)).toBe(true);
  });

  it('reports original file row numbers for field-count mismatches after comments', () => {
    const res = parseCsv('# comment\ntime,A\n0,1\n10,0.9,0.1\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.details?.rows).toEqual([4]);
  });
});

describe('R1-03: unit metadata is enforced, never silently converted', () => {
  it('round-trips an exported file (metadata + values + synthetic flag)', () => {
    const first = parseCsv('# synthetic=true\n' + VALID, opts);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const text = datasetToCsv(first.value);
    const second = parseCsv(text, opts);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.points).toEqual(first.value.points);
    expect(second.value.species).toEqual(first.value.species);
    expect(second.value.synthetic).toBe(true);
    expect(second.value.units).toEqual({ time: 's', concentration: 'mol/L' });
  });

  it('round-trips missing values through export and re-import', () => {
    const first = parseCsv('time,A,B\n0,1,\n10,,0.1\n20,0.8,0.2\n', opts);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = parseCsv(datasetToCsv(first.value), opts);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.points).toEqual(first.value.points);
  });

  it('blocks import when file time_unit conflicts with the selected unit', () => {
    const res = parseCsv('# time_unit=s\n# concentration_unit=mol/L\n' + VALID, {
      name: 'conflict',
      timeUnit: 'min',
      concentrationUnit: 'mol/L',
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
    expect(res.error.details?.fileTimeUnit).toBe('s');
    expect(res.error.details?.selectedTimeUnit).toBe('min');
  });

  it('blocks import when file concentration_unit conflicts with the selected unit', () => {
    const res = parseCsv('# concentration_unit=mmol/L\ntime,A\n0,1000\n1,500\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
    expect(res.error.details?.fileConcentrationUnit).toBe('mmol/L');
    expect(res.error.details?.selectedConcentrationUnit).toBe('mol/L');
  });

  it('blocks an unknown unit declared in metadata', () => {
    const res = parseCsv('# time_unit=fortnight\ntime,A\n0,1\n1,0.9\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
  });

  it('accepts matching metadata and converts with the declared units', () => {
    const res = parseCsv('# time_unit=min\n# concentration_unit=mmol/L\ntime,A\n0,1000\n1,500\n', {
      name: 'match',
      timeUnit: 'min',
      concentrationUnit: 'mmol/L',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.points[1].t).toBe(60);
    expect(res.value.points[0].concentrations.A).toBeCloseTo(1, 12);
  });

  it('an exported canonical file cannot be re-imported with different units', () => {
    const first = parseCsv(VALID, opts);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const text = datasetToCsv(first.value);
    const res = parseCsv(text, { name: 'x', timeUnit: 'h', concentrationUnit: 'mmol/L' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_UNIT_CONFLICT');
  });
});

describe('R2-02: whole-header uniqueness (duplicate time columns rejected)', () => {
  it('rejects a duplicated time column instead of treating it as a species', () => {
    const res = parseCsv('time,time\n0,1\n10,0.9\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
  });

  it('rejects case-variant duplicate time columns', () => {
    const res = parseCsv('time,Time,A\n0,1,1\n10,0.9,0.1\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
  });

  it('rejects duplicate species headers regardless of case', () => {
    const res = parseCsv('time,A,a\n0,1,1\n10,0.9,0.1\n', opts);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('DATA_INVALID');
  });

  it('still accepts a single time column with any casing', () => {
    const res = parseCsv('TIME,A\n0,1\n10,0.9\n', opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.species).toEqual(['A']);
  });
});