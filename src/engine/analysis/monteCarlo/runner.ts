import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { McScenario, MCTrialRecord } from './types';
import { runTrial, type TrialDeps } from './trial';
import { MC_MASTER_SEED, deriveTrialSeeds } from './seeds';

/**
 * Gated study runner. The pure core (trial.ts) has no IO; this module owns
 * JSONL persistence, config hashing, resume validation and cancellation.
 * Appends are one synchronous write per trial, so a kill can only leave a
 * partial LAST line, which resume detects and truncates.
 */

export interface StudyConfig {
  studyVersion: 1;
  masterSeed: number;
  scenario: McScenario;
}

export interface RunOptions {
  outDir: string;
  /** Optional cap for smoke runs; defaults to scenario.R. */
  maxTrials?: number;
  /** Cancellation sentinel; defaults to <outDir>/STOP. */
  stopFile?: string;
  onProgress?: (completed: number, total: number) => void;
  deps?: TrialDeps;
  /** Written to meta.json when the file does not exist yet. */
  meta?: Record<string, unknown>;
}

export interface RunSummary {
  scenarioId: string;
  R: number;
  target: number;
  previouslyCompleted: number;
  executed: number;
  totalCompleted: number;
  stoppedEarly: boolean;
  configHash: string;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(',')}}`;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function buildStudyConfig(scenario: McScenario): StudyConfig {
  return { studyVersion: 1, masterSeed: MC_MASTER_SEED, scenario };
}

export function configHashOf(scenario: McScenario): string {
  return sha256(canonicalJson(buildStudyConfig(scenario)));
}

/**
 * Reads a trials JSONL, validating that every line parses and trial indices are
 * contiguous from zero. A partially written LAST line (no trailing newline and
 * unparsable) is truncated, since it can only be an interrupted append.
 */
export function readTrialFile(file: string): MCTrialRecord[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  if (text.length === 0) return [];
  const hasTrailingNewline = text.endsWith('\n');
  const lines = text.split('\n');
  if (hasTrailingNewline) lines.pop();

  const records: MCTrialRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      throw new Error(`Blank line ${i + 1} in ${file}`);
    }
    try {
      records.push(JSON.parse(line) as MCTrialRecord);
    } catch (err) {
      const isLast = i === lines.length - 1;
      if (!isLast || hasTrailingNewline) {
        throw new Error(`Corrupt JSONL line ${i + 1} in ${file}: ${(err as Error).message}`);
      }
      const keep = lines.slice(0, i).map((l) => `${l}\n`).join('');
      writeFileSync(file, keep);
      return records;
    }
  }
  return records;
}

function writeJsonOnce(file: string, value: unknown): void {
  if (existsSync(file)) return;
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function runScenarioToFile(
  scenario: McScenario,
  options: RunOptions,
): RunSummary {
  const { outDir } = options;
  mkdirSync(outDir, { recursive: true });
  const trialsPath = join(outDir, 'trials.jsonl');
  const configPath = join(outDir, 'config.json');
  const metaPath = join(outDir, 'meta.json');
  const stopFile = options.stopFile ?? join(outDir, 'STOP');

  const studyConfig = buildStudyConfig(scenario);
  const configHash = sha256(canonicalJson(studyConfig));

  if (existsSync(configPath)) {
    const stored = JSON.parse(readFileSync(configPath, 'utf8')) as {
      configHash?: string;
      masterSeed?: number;
      scenarioId?: string;
    };
    if (stored.configHash !== configHash) {
      throw new Error(
        `Config hash mismatch for ${scenario.id}: stored ${String(stored.configHash)} != ${configHash}`,
      );
    }
    if (stored.masterSeed !== MC_MASTER_SEED || stored.scenarioId !== scenario.id) {
      throw new Error(`Stored config identity mismatch for ${scenario.id}`);
    }
  } else {
    writeFileSync(
      configPath,
      `${JSON.stringify(
        { configHash, masterSeed: MC_MASTER_SEED, scenarioId: scenario.id, studyConfig },
        null,
        2,
      )}\n`,
    );
  }
  if (options.meta) {
    writeJsonOnce(metaPath, options.meta);
  }

  const existing = readTrialFile(trialsPath);
  existing.forEach((record, i) => {
    if (record.scenarioId !== scenario.id || record.trialIndex !== i) {
      throw new Error(
        `Resume identity mismatch at index ${i} in ${trialsPath}: ${record.scenarioId}/#${record.trialIndex}`,
      );
    }
    const expected = deriveTrialSeeds(scenario.dataSeedKey, i, scenario.bootStream);
    if (
      record.seeds.data !== expected.data ||
      record.seeds.boot !== expected.boot ||
      record.seeds.opt !== expected.opt
    ) {
      throw new Error(`Seed mismatch at trial ${i} in ${trialsPath}: resume refused`);
    }
  });

  const target = Math.min(options.maxTrials ?? scenario.R, scenario.R);
  if (existing.length > target) {
    throw new Error(
      `Existing file has ${existing.length} trials, above the requested target ${target}`,
    );
  }

  let executed = 0;
  let stoppedEarly = false;
  for (let index = existing.length; index < target; index++) {
    if (existsSync(stopFile)) {
      stoppedEarly = true;
      break;
    }
    const record = runTrial(scenario, index, options.deps);
    appendFileSync(trialsPath, `${JSON.stringify(record)}\n`);
    executed++;
    options.onProgress?.(index + 1, target);
  }

  return {
    scenarioId: scenario.id,
    R: scenario.R,
    target,
    previouslyCompleted: existing.length,
    executed,
    totalCompleted: existing.length + executed,
    stoppedEarly,
    configHash,
  };
}

/** File size in bytes; used by reports to record artifact sizes. */
export function fileSize(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}
