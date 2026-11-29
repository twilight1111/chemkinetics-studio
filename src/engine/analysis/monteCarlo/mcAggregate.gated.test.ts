import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import {
  aggregateScenario,
  collectFailures,
  failuresCsv,
  summaryCsv,
} from './aggregate';
import { readTrialFile, configHashOf, fileSize } from './runner';
import { getScenario, listScenarios } from './scenarios';
import type { MCAggregate } from './types';

/**
 * Gated aggregation of completed study artifacts. Reads raw per-scenario JSONL,
 * writes summary CSV/JSON and failures CSV under artifacts/p6-4/summary, and
 * fails loudly if any accounting invariant is violated. Enable with:
 *
 *   MC_AGGREGATE=1 [MC_SCENARIOS=S0,S1] npx vitest run \
 *     src/engine/analysis/monteCarlo/mcAggregate.gated.test.ts
 */

const enabled = process.env.MC_AGGREGATE === '1';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const summaryRoot =
  process.env.MC_SUMMARY ?? join(process.cwd(), 'artifacts', 'p6-4', 'summary');

function scenarioIds(): string[] {
  const fromEnv = process.env.MC_SCENARIOS?.split(',').map((s) => s.trim()).filter(Boolean);
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return listScenarios().map((s) => s.id);
}

it.skipIf(!enabled)(
  'MC aggregate completed trials',
  () => {
    mkdirSync(summaryRoot, { recursive: true });
    const aggregates: MCAggregate[] = [];
    const failures = [] as ReturnType<typeof collectFailures>;
    const manifest: Record<string, unknown>[] = [];

    for (const id of scenarioIds()) {
      const scenario = getScenario(id);
      const dir = join(rawRoot, id);
      const trialsPath = join(dir, 'trials.jsonl');
      const records = readTrialFile(trialsPath);
      if (records.length === 0) {
        console.log(`[mc] ${id}: no trials, skipped`);
        continue;
      }
      const agg = aggregateScenario(scenario, records);
      aggregates.push(agg);
      failures.push(...collectFailures(records));
      writeFileSync(
        join(summaryRoot, `${id}.csv`),
        summaryCsv([agg]),
      );
      writeFileSync(
        join(summaryRoot, `${id}.json`),
        `${JSON.stringify(agg, null, 2)}\n`,
      );
      manifest.push({
        scenarioId: id,
        arm: scenario.arm,
        R_requested: scenario.R,
        R_completed: records.length,
        B: scenario.B,
        configHash: configHashOf(scenario),
        trialsBytes: fileSize(trialsPath),
        accountingOk: agg.accounting.ok,
        accountingViolations: agg.accounting.violations,
      });
      console.log(
        `[mc] ${id}: n=${records.length} fitValid=${agg.fit.valid} accountingOk=${agg.accounting.ok}`,
      );
      // Accounting invariants are a hard gate; violations are never suppressed.
      expect(agg.accounting.ok, `${id}: ${agg.accounting.violations.join('; ')}`).toBe(true);
    }

    writeFileSync(join(summaryRoot, 'summary.csv'), summaryCsv(aggregates));
    writeFileSync(join(summaryRoot, 'aggregates.json'), `${JSON.stringify(aggregates, null, 2)}\n`);
    writeFileSync(join(summaryRoot, 'failures.csv'), failuresCsv(failures));
    writeFileSync(join(summaryRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  },
  30 * 60 * 1000,
);
