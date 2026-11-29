import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { aggregateScenario } from './aggregate';
import { auditScenario, crossCheckAggregate, type AuditIssue } from './audit';
import { listScenarios, getScenario } from './scenarios';
import { readTrialFile } from './runner';
import type { MCAggregate } from './types';

/**
 * Gated pre-report audit (P6-4 §2). Reads raw JSONL, re-derives all counts,
 * regenerates every dataset from its hierarchical seed, and cross-checks the
 * committed aggregate JSON. Writes summary/audit.json. Enable with:
 *
 *   MC_AUDIT=1 [MC_AUDIT_SCENARIOS=S0,S1] npx vitest run \
 *     src/engine/analysis/monteCarlo/mcAudit.gated.test.ts
 */

const enabled = process.env.MC_AUDIT === '1';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const summaryRoot =
  process.env.MC_SUMMARY ?? join(process.cwd(), 'artifacts', 'p6-4', 'summary');

it.skipIf(!enabled)('audit raw trials and cross-check aggregates', () => {
  const ids =
    process.env.MC_AUDIT_SCENARIOS?.split(',').map((s) => s.trim()).filter(Boolean) ??
    listScenarios().map((s) => s.id);
  const rows: Record<string, unknown>[] = [];
  const allIssues: (AuditIssue & { scenarioId: string })[] = [];

  for (const id of ids) {
    const scenario = getScenario(id);
    const trialsPath = join(rawRoot, id, 'trials.jsonl');
    if (!existsSync(trialsPath)) {
      rows.push({ scenarioId: id, status: 'no-data' });
      allIssues.push({ scenarioId: id, code: 'no-data', detail: `missing ${trialsPath}` });
      continue;
    }
    const records = readTrialFile(trialsPath);
    const audit = auditScenario(scenario, records);
    const aggPath = join(summaryRoot, `${id}.json`);
    const agg: MCAggregate = existsSync(aggPath)
      ? (JSON.parse(readFileSync(aggPath, 'utf8')) as MCAggregate)
      : aggregateScenario(scenario, records);
    const cross = crossCheckAggregate(scenario, records, agg);
    for (const issue of [...audit.issues, ...cross]) allIssues.push({ ...issue, scenarioId: id });
    rows.push({
      scenarioId: id,
      arm: scenario.arm,
      R: scenario.R,
      B: scenario.B,
      nRecords: records.length,
      checks: audit.checks,
      counts: audit.counts,
      crossCheckIssues: cross.length,
      status: audit.ok && cross.length === 0 ? 'ok' : 'failed',
    });
    console.log(
      `[audit] ${id}: n=${records.length} ok=${audit.ok && cross.length === 0} crossIssues=${cross.length}`,
    );
  }

  mkdirSync(summaryRoot, { recursive: true });
  writeFileSync(
    join(summaryRoot, 'audit.json'),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), scenarios: rows, issues: allIssues }, null, 2)}\n`,
  );

  const failedIds = rows.filter((r) => r.status === 'failed' || r.status === 'no-data').map((r) => r.scenarioId);
  expect(allIssues, `audit failures: ${failedIds.join(', ')}`).toEqual([]);
});
