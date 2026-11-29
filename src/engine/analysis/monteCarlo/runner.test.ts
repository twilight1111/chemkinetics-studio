import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { geometricGrid } from './scenarios';
import {
  canonicalJson,
  configHashOf,
  readTrialFile,
  runScenarioToFile,
  sha256,
} from './runner';
import type { McScenario, MCTrialRecord } from './types';

const TIMES = [0, 2, 4, 6, 8, 10];

const SCENARIO: McScenario = {
  id: 'R1',
  arm: 'R1',
  description: 'runner unit test',
  dataSeedKey: 'R1',
  R: 6,
  B: 30,
  includeBca: false,
  runProfile: true,
  bootStream: 'boot',
  dgp: {
    kind: 'fo',
    truth: { k: 0.1 },
    initial: { A: 1, B: 0 },
    times: TIMES,
    observedSpecies: ['A', 'B'],
    noise: { kind: 'absolute', sigma: 0.005 },
    truncate: false,
  },
  fit: { modelId: 'first-order-decay', initialParams: { k: 0.15 }, multiStart: 1 },
  grid: { k: geometricGrid(0.05, 0.2, 11) },
  target: { k: 0.1 },
};

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mc-runner-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function stripTimings(record: MCTrialRecord): unknown {
  const { timingsMs: _timingsMs, ...rest } = record;
  return rest;
}

describe('MC-I5 study runner persistence and resume', () => {
  it('writes a config, appends contiguously and resumes without duplication', () => {
    const dir = tempDir();
    const first = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 2 });
    expect(first.executed).toBe(2);
    expect(first.previouslyCompleted).toBe(0);
    expect(first.totalCompleted).toBe(2);

    const second = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 4 });
    expect(second.previouslyCompleted).toBe(2);
    expect(second.executed).toBe(2);
    expect(second.totalCompleted).toBe(4);

    const records = readTrialFile(join(dir, 'trials.jsonl'));
    expect(records).toHaveLength(4);
    records.forEach((r, i) => expect(r.trialIndex).toBe(i));

    const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      configHash: string;
      masterSeed: number;
      scenarioId: string;
      studyConfig: unknown;
    };
    expect(config.scenarioId).toBe(SCENARIO.id);
    expect(config.configHash).toBe(configHashOf(SCENARIO));
    expect(config.configHash).toBe(sha256(canonicalJson(config.studyConfig)));
  });

  it('produces identical trial bytes whether run continuously or resumed', () => {
    const continuous = tempDir();
    const resumed = tempDir();
    runScenarioToFile(SCENARIO, { outDir: continuous, maxTrials: 3 });
    runScenarioToFile(SCENARIO, { outDir: resumed, maxTrials: 1 });
    runScenarioToFile(SCENARIO, { outDir: resumed, maxTrials: 3 });

    const a = readTrialFile(join(continuous, 'trials.jsonl'));
    const b = readTrialFile(join(resumed, 'trials.jsonl'));
    expect(a.map(stripTimings)).toEqual(b.map(stripTimings));
  });

  it('refuses resume when the stored config hash does not match', () => {
    const dir = tempDir();
    runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 1 });
    const other: McScenario = { ...SCENARIO, B: 50 };
    expect(() => runScenarioToFile(other, { outDir: dir, maxTrials: 2 })).toThrow(
      /Config hash mismatch/,
    );
  });

  it('refuses resume when a recorded seed does not match the derived seed', () => {
    const dir = tempDir();
    runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 2 });
    const file = join(dir, 'trials.jsonl');
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    const tampered = JSON.parse(lines[0]) as MCTrialRecord;
    tampered.seeds.boot += 1;
    lines[0] = JSON.stringify(tampered);
    writeFileSync(file, `${lines.join('\n')}\n`);
    expect(() => runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 })).toThrow(
      /Seed mismatch/,
    );
  });

  it('refuses resume when trial indices are not contiguous', () => {
    const dir = tempDir();
    runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 });
    const file = join(dir, 'trials.jsonl');
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    // Keep trials 0 and 2: the second record's index (2) no longer matches its
    // position (1).
    writeFileSync(file, `${lines[0]}\n${lines[2]}\n`);
    expect(() => runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 })).toThrow(
      /Resume identity mismatch/,
    );
  });

  it('truncates only a partial last line and keeps earlier trials', () => {
    const dir = tempDir();
    runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 2 });
    const file = join(dir, 'trials.jsonl');
    appendFileSync(file, '{"trialIndex":2,"scenarioId":"R1"');
    const records = readTrialFile(file);
    expect(records).toHaveLength(2);
    const text = readFileSync(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toContain('trialIndex":2');

    const resumed = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 });
    expect(resumed.previouslyCompleted).toBe(2);
    expect(resumed.executed).toBe(1);
    expect(readTrialFile(file)).toHaveLength(3);
  });

  it('throws on corruption in the middle of the file', () => {
    const dir = tempDir();
    runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 });
    const file = join(dir, 'trials.jsonl');
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    lines[1] = '{broken';
    writeFileSync(file, `${lines.join('\n')}\n`);
    expect(() => readTrialFile(file)).toThrow(/Corrupt JSONL line 2/);
  });

  it('stops on the cancellation sentinel and resumes after it is removed', () => {
    const dir = tempDir();
    const stop = join(dir, 'STOP');
    writeFileSync(stop, '');
    const stopped = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 });
    expect(stopped.stoppedEarly).toBe(true);
    expect(stopped.executed).toBe(0);
    expect(stopped.totalCompleted).toBe(0);
    expect(existsSync(join(dir, 'trials.jsonl'))).toBe(false);

    rmSync(stop);
    const resumed = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 3 });
    expect(resumed.stoppedEarly).toBe(false);
    expect(resumed.executed).toBe(3);
  });

  it('never writes more trials than the requested cap', () => {
    const dir = tempDir();
    const done = runScenarioToFile(SCENARIO, { outDir: dir, maxTrials: 10 });
    expect(done.target).toBe(SCENARIO.R);
    expect(done.executed).toBe(SCENARIO.R);
    expect(readTrialFile(join(dir, 'trials.jsonl'))).toHaveLength(SCENARIO.R);
  });
});
