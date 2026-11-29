import { execSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { it } from 'vitest';
import { getScenario } from './scenarios';
import { fileSize, runScenarioToFile } from './runner';

/**
 * Gated Monte Carlo study runner. Disabled in the normal `vitest run` suite;
 * runs only with MC_STUDY=1 so a full test pass never launches a multi-hour
 * experiment. Example:
 *
 *   MC_STUDY=1 MC_SCENARIO=S1 npx vitest run \
 *     src/engine/analysis/monteCarlo/mcStudy.gated.test.ts
 *
 * Environment:
 *   MC_STUDY=1                enable
 *   MC_SCENARIO=<id>          scenario id from scenarios.ts (default S0)
 *   MC_OUT=<dir>              raw output root (default artifacts/p6-4/raw)
 *   MC_MAX_TRIALS=<n>         optional cap below scenario.R (smoke only)
 */

const enabled = process.env.MC_STUDY === '1';
const scenarioId = process.env.MC_SCENARIO ?? 'S0';
const outRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const maxTrials = process.env.MC_MAX_TRIALS
  ? Number(process.env.MC_MAX_TRIALS)
  : undefined;

function git(args: string): string | null {
  try {
    return execSync(`git ${args}`, { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

it.skipIf(!enabled)(
  `MC study scenario ${scenarioId}`,
  () => {
    const scenario = getScenario(scenarioId);
    const outDir = join(outRoot, scenario.id);
    const summary = runScenarioToFile(scenario, {
      outDir,
      maxTrials,
      onProgress: (completed, total) => {
        if (completed % 100 === 0 || completed === total) {
          console.log(`[mc] ${scenario.id}: ${completed}/${total}`);
        }
      },
      meta: {
        scenarioId: scenario.id,
        arm: scenario.arm,
        R: scenario.R,
        B: scenario.B,
        gitSha: git('rev-parse HEAD'),
        gitBranch: git('rev-parse --abbrev-ref HEAD'),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        generatedAt: new Date().toISOString(),
      },
    });
    console.log(`[mc] ${scenario.id} done`, summary);
    console.log(`[mc] trials.jsonl bytes: ${fileSize(join(outDir, 'trials.jsonl'))}`);
    if (!summary.stoppedEarly) {
      if (summary.totalCompleted !== summary.target) {
        throw new Error(
          `${scenario.id}: expected ${summary.target} trials, got ${summary.totalCompleted}`,
        );
      }
    }
  },
  12 * 60 * 60 * 1000,
);
