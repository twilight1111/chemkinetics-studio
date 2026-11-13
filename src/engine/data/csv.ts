import Papa from 'papaparse';
import type { ConcentrationUnit, DataPoint, ExperimentDataset, TimeUnit } from '../types/data';
import { err, type EngineResult } from '../types/errors';
import { concentrationToMolar, timeToSeconds } from './units';
import { validateDataset } from './validate';

export interface CsvImportOptions {
  name: string;
  timeUnit: TimeUnit;
  concentrationUnit: ConcentrationUnit;
}

type Cell = { kind: 'missing' } | { kind: 'invalid' } | { kind: 'value'; value: number };

function parseCell(raw: string | undefined): Cell {
  if (raw === undefined) return { kind: 'missing' };
  const s = raw.trim();
  if (s === '') return { kind: 'missing' };
  const v = Number(s);
  if (!Number.isFinite(v)) return { kind: 'invalid' };
  return { kind: 'value', value: v };
}

/**
 * All-or-nothing import: any invalid row rejects the whole file with row-level
 * details. No row is silently dropped, padded or altered. Parser errors (e.g.
 * unterminated quotes), per-row field-count mismatches and empty header names
 * are explicit errors. Rows are sorted ascending by time (recorded in meta).
 * '#' comment lines carry metadata and are skipped; declared time_unit /
 * concentration_unit metadata must match the selected import units, otherwise
 * the file is rejected (no silent conversion). Missing cells stay missing.
 * Units are converted to canonical s / mol/L.
 */
export function parseCsv(text: string, options: CsvImportOptions): EngineResult<ExperimentDataset> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const keptRows: number[] = [];
  const dataLines: string[] = [];
  const meta: Record<string, string> = {};

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    if (trimmed.startsWith('#')) {
      const eq = trimmed.indexOf('=');
      if (eq > 1) meta[trimmed.slice(1, eq).trim()] = trimmed.slice(eq + 1).trim();
      return;
    }
    keptRows.push(idx + 1);
    dataLines.push(line);
  });

  if (dataLines.length === 0) {
    return err('DATA_EMPTY', 'CSV file contains no data');
  }

  const fileTimeUnit = meta.time_unit;
  const fileConcUnit = meta.concentration_unit;
  if (
    (fileTimeUnit !== undefined && fileTimeUnit !== options.timeUnit) ||
    (fileConcUnit !== undefined && fileConcUnit !== options.concentrationUnit)
  ) {
    return err(
      'DATA_UNIT_CONFLICT',
      'CSV metadata units differ from the selected import units; import blocked without any conversion',
      {
        fileTimeUnit: fileTimeUnit ?? null,
        selectedTimeUnit: options.timeUnit,
        fileConcentrationUnit: fileConcUnit ?? null,
        selectedConcentrationUnit: options.concentrationUnit,
      },
    );
  }

  const parsed = Papa.parse<string[]>(dataLines.join('\n'), {
    skipEmptyLines: 'greedy',
    delimiter: ',',
  });
  if (parsed.errors.length > 0) {
    const rows = parsed.errors
      .map((e) => (e.row !== undefined ? (keptRows[e.row] ?? e.row + 1) : undefined))
      .filter((r): r is number => r !== undefined);
    return err('DATA_INVALID', 'CSV parse error (e.g. unterminated quoted field); file rejected', {
      rows,
      messages: parsed.errors.slice(0, 5).map((e) => e.message),
    });
  }
  const rows = parsed.data;
  if (rows.length < 3) {
    return err('DATA_EMPTY', 'CSV requires a header and at least 2 data rows', {
      dataRows: Math.max(0, rows.length - 1),
    });
  }

  const header = rows[0].map((h) => h.trim());
  if (header.some((h) => h === '')) {
    return err('DATA_INVALID', 'Header contains an empty column name', { header });
  }
  const lowerHeader = header.map((h) => h.toLowerCase());
  if (new Set(lowerHeader).size !== lowerHeader.length) {
    return err('DATA_INVALID', 'Duplicate column names in header (case-insensitive)', { header });
  }
  const timeIdx = header.findIndex((h) => h.toLowerCase() === 'time');
  if (timeIdx === -1) {
    return err('DATA_MISSING_TIME_COLUMN', 'Header must contain a "time" column', { header });
  }
  const speciesCols = header
    .map((name, i) => ({ name, i }))
    .filter((c) => c.i !== timeIdx && c.name !== '');
  if (speciesCols.length === 0) {
    return err('DATA_NO_SPECIES', 'No species columns found besides time');
  }
  const names = speciesCols.map((c) => c.name);

  const invalidRows: number[] = [];
  const negTimeRows: number[] = [];
  const negConcRows: number[] = [];
  const columnMismatch: { row: number; fields: number }[] = [];
  const entries: { point: DataPoint; fileRow: number }[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const fileRow = keptRows[r];
    if (row.length !== header.length) {
      columnMismatch.push({ row: fileRow, fields: row.length });
      continue;
    }
    const tCell = parseCell(row[timeIdx]);
    if (tCell.kind !== 'value') {
      invalidRows.push(fileRow);
      continue;
    }
    const t = timeToSeconds(tCell.value, options.timeUnit);
    if (t < 0) negTimeRows.push(fileRow);

    const concentrations: DataPoint['concentrations'] = {};
    let rowInvalid = false;
    for (const col of speciesCols) {
      const cell = parseCell(row[col.i]);
      if (cell.kind === 'invalid') {
        rowInvalid = true;
        break;
      }
      if (cell.kind === 'value') {
        const c = concentrationToMolar(cell.value, options.concentrationUnit);
        if (c < 0) negConcRows.push(fileRow);
        concentrations[col.name] = c;
      }
    }
    if (rowInvalid) {
      invalidRows.push(fileRow);
      continue;
    }
    entries.push({ point: { t, concentrations }, fileRow });
  }

  if (columnMismatch.length > 0) {
    return err(
      'DATA_INVALID',
      'Row field count does not match the header; no rows were dropped or padded',
      {
        rows: columnMismatch.map((m) => m.row),
        expectedFields: header.length,
        mismatches: columnMismatch,
      },
    );
  }
  if (invalidRows.length > 0) {
    return err('DATA_INVALID', 'Non-numeric cells or missing time values', { rows: invalidRows });
  }
  if (negTimeRows.length > 0) {
    return err('DATA_NEGATIVE_TIME', 'Negative time values are not allowed', { rows: negTimeRows });
  }
  if (negConcRows.length > 0) {
    return err('DATA_NEGATIVE_CONCENTRATION', 'Negative concentrations are outside the model scope', {
      rows: negConcRows,
    });
  }

  entries.sort((a, b) => a.point.t - b.point.t);
  const dupRows: number[] = [];
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].point.t === entries[i - 1].point.t) {
      dupRows.push(entries[i - 1].fileRow, entries[i].fileRow);
    }
  }
  if (dupRows.length > 0) {
    return err('DATA_DUPLICATE_TIME', 'Duplicate time values are not allowed', {
      rows: [...new Set(dupRows)],
    });
  }

  const ds: ExperimentDataset = {
    id: `csv-${Date.now()}`,
    name: options.name,
    source: 'csv-import',
    synthetic: meta.synthetic === 'true',
    species: names,
    points: entries.map((e) => e.point),
    units: { time: options.timeUnit, concentration: options.concentrationUnit },
    meta: { ...meta, importedAt: new Date().toISOString(), rowOrder: 'sorted-ascending-by-time' },
  };
  return validateDataset(ds);
}