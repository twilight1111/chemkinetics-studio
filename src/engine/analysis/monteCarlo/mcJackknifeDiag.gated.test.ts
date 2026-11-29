import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { expect, it } from 'vitest';
import { fitModel } from '../../fitting';
import { bootstrapUncertainty } from '../../uncertainty/bootstrap';
import { profileLikelihood } from '../../uncertainty/profile';
import type { BootstrapResult } from '../../types/uncertainty';
import { getScenario } from './scenarios';
import { readTrialFile } from './runner';
import { runTrial, type TrialDeps } from './trial';
import {
  coverageAssociation,
  independenceDiagnostic,
  summarizeJackknife,
  type CoverageAssociationRow,
  type JackknifeTrialDetail,
} from './jackknifeDiag';

/**
 * Gated post-hoc diagnostic: BCa availability in S0 is limited by jackknife
 * leave-one-observation-out refits. The per-deletion detail (index, t, species,
 * failure reason, bound hit) is not stored in the official trial JSONL, so this
 * test deterministically replays each trial with the same scenario, seeds and
 * bootstrap configuration, captures the engine's full JackknifeSummary, and
 * first PROVES the replay reproduces the archived record (dataset hash, fit
 * estimates, bootstrap/BCa intervals, jackknife counts) before attributing
 * failures. It never modifies raw data and never changes a frozen rule.
 *
 *   MC_DIAG=1 [MC_DIAG_SCENARIO=S0] npx vitest run \
 *     src/engine/analysis/monteCarlo/mcJackknifeDiag.gated.test.ts
 */

const enabled = process.env.MC_DIAG === '1';
const scenarioId = process.env.MC_DIAG_SCENARIO ?? 'S0';
const rawRoot = process.env.MC_OUT ?? join(process.cwd(), 'artifacts', 'p6-4', 'raw');
const outFile =
  process.env.MC_DIAG_OUT ??
  join(process.cwd(), 'artifacts', 'p6-4', 'summary', `${scenarioId}_jackknife_diag.json`);

function git(args: string): string | null {
  try {
    return execSync(`git ${args}`, { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function replayTrial(
  spec: ReturnType<typeof getScenario>,
  trialIndex: number,
): { record: ReturnType<typeof runTrial>; boot: BootstrapResult } {
  let captured: BootstrapResult | null = null;
  const deps: TrialDeps = {
    fit: fitModel,
    bootstrap: (input) => {
      const res = bootstrapUncertainty(input);
      if (res.ok) captured = res.value;
      return res;
    },
    profile: profileLikelihood,
  };
  const record = runTrial(spec, trialIndex, deps);
  if (!captured) throw new Error(`bootstrap result was not captured for trial ${trialIndex}`);
  return { record, boot: captured };
}

it.skipIf(!enabled)(
  'MC jackknife availability diagnostic',
  () => {
    const spec = getScenario(scenarioId);
    const parameters = Object.keys(spec.target);
    if (parameters.length !== 1) {
      throw new Error(`Diagnostic assumes a single target parameter, got ${parameters.join(',')}`);
    }
    const parameter = parameters[0];
    const truth = spec.target[parameter];
    const records = readTrialFile(join(rawRoot, spec.id, 'trials.jsonl'));
    expect(records.length).toBe(spec.R);

    const details: JackknifeTrialDetail[] = [];
    const coverageRows: CoverageAssociationRow[] = [];
    let replayChecks = 0;
    let skippedNotExecuted = 0;
    let nObservations = 0;

    for (const raw of records) {
      const { record, boot } = replayTrial(spec, raw.trialIndex);

      // Replay fidelity: the archived record must be reproduced exactly.
      expect(record.datasetHash).toBe(raw.datasetHash);
      expect(record.seeds).toEqual(raw.seeds);
      expect(record.fit.status).toBe(raw.fit.status);
      expect(record.fit.params).toEqual(raw.fit.params);

      const percentile = raw.bootstrap.params[parameter];
      coverageRows.push({
        bcaAvailable: raw.bca.params[parameter]?.available ?? false,
        bcaCovered: raw.bca.params[parameter]?.covered ?? false,
        percentileCovered: percentile ? percentile.available && percentile.covered : false,
        absEstimateError:
          raw.fit.params && raw.fit.params[parameter] !== undefined
            ? Math.abs(raw.fit.params[parameter] - truth)
            : null,
        waldSe: raw.wald.params[parameter]?.se ?? null,
        conditionNumber: raw.fit.conditionNumber,
        residualVariance: raw.fit.residualVariance,
        objectiveValue: raw.fit.objectiveValue,
      });

      if (raw.bootstrap.status !== 'completed') {
        // Invalid reference fit: the engine must not bootstrap or attempt BCa.
        expect(record.bootstrap.status).toBe(raw.bootstrap.status);
        expect(record.bootstrap.reason).toBe(raw.bootstrap.reason);
        expect(boot.status).toBe(raw.bootstrap.status);
        expect(boot.notExecutedReason ?? null).toBe(raw.bootstrap.reason);
        expect(boot.parameters.length).toBe(0);
        expect(boot.jackknife ?? null).toBeNull();
        expect(raw.bca.jackknife ?? null).toBeNull();
        expect(record.bca.status).toBe('not-attempted');
        replayChecks++;
        skippedNotExecuted++;
        continue;
      }

      const replayP = boot.parameters.find((p) => p.id === parameter);
      if (!replayP) throw new Error(`trial ${raw.trialIndex}: replay has no ${parameter}`);
      expect(replayP.ci).toEqual(percentile.ci);
      expect(replayP.bca?.status).toBe(raw.bca.params[parameter].status);
      expect(replayP.bca?.ci ?? null).toEqual(raw.bca.params[parameter].ci);
      const jk = boot.jackknife;
      if (!jk) throw new Error(`trial ${raw.trialIndex}: replay has no jackknife`);
      expect(jk.nObservations).toBe(raw.bca.jackknife?.nObservations);
      expect(jk.nFailed).toBe(raw.bca.jackknife?.nFailed);
      expect(jk.valid).toBe(raw.bca.jackknife?.valid);
      replayChecks++;

      nObservations = jk.nObservations;
      const failures = jk.records
        .filter((r) => r.status === 'failed')
        .map((r) => ({
          index: r.index,
          t: r.t,
          species: r.species,
          reason:
            r.failureReason === 'fit-error' ? (r.failureCode ?? 'fit-error') : (r.failureReason ?? 'unknown'),
          converged: r.converged,
          qualityStatus: r.qualityStatus,
          boundHit: r.boundHit,
          boundHitParams: r.boundHitParams,
        }));
      expect(failures.length).toBe(jk.nFailed);

      details.push({
        trialIndex: raw.trialIndex,
        attempts: jk.nObservations,
        failed: jk.nFailed,
        boundHitObservations: jk.boundHitObservations,
        failures,
        bcaStatus: raw.bca.params[parameter].status,
      });
    }

    const summary = summarizeJackknife(details, nObservations);
    const available = details.filter((d) => d.bcaStatus === 'ok').length;
    // D8: BCa is accepted only when no deletion failed, so these must agree.
    expect(summary.distribution.zero).toBe(available);
    const independence = independenceDiagnostic({
      nTrials: details.length,
      nObservations,
      failuresTotal: summary.failuresTotal,
      available,
    });
    const coverage = coverageAssociation(coverageRows);
    const percentileAvailable = records.filter(
      (r) => r.bootstrap.params[parameter]?.available,
    ).length;

    const output = {
      generatedAt: new Date().toISOString(),
      gitSha: git('rev-parse HEAD'),
      gitBranch: git('rev-parse --abbrev-ref HEAD'),
      scenarioId: spec.id,
      arm: spec.arm,
      parameter,
      truth,
      nTrials: details.length,
      skippedNotExecuted,
      nObservations,
      replayVerified: replayChecks === records.length,
      replayChecks,
      percentileAvailable,
      summary,
      independence,
      coverage,
      perTrial: details,
    };
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`);

    console.log(
      `[diag] ${spec.id}: trials=${details.length} obs=${nObservations} ` +
        `attempts=${summary.attemptsTotal} failures=${summary.failuresTotal} q=${summary.q} ` +
        `available=${available} predicted=${independence.predictedAvailability} ` +
        `observed=${independence.observedAvailability} insideCP=${independence.predictedInsideCp}`,
    );
    console.log(
      `[diag] distribution ${JSON.stringify(summary.distribution)} reasons ${JSON.stringify(
        summary.failureReasons,
      )} topPoint=${summary.maxPointKey}@${summary.maxPointFailures}`,
    );
  },
  30 * 60 * 1000,
);
