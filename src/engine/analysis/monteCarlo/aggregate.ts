import type {
  BcaCounts,
  BootstrapCounts,
  CoverageCell,
  CoverageMethod,
  FailureRow,
  FitCounts,
  JointCell,
  MCAggregate,
  MCTrialRecord,
  McScenario,
  ProfileCounts,
} from './types';
import { clopperPearson, mcse, mean, median } from './stats';

/**
 * Coverage aggregation. Conditional and unconditional coverage are always
 * reported together; unavailable trials are never removed. The accounting
 * identity unconditional = availability * conditional and the availability
 * nesting are checked explicitly.
 */

interface IntervalSample {
  available: boolean;
  covered: boolean;
  interval: [number, number] | null;
  nullEndpoint: boolean;
}

function addWidth(samples: readonly IntervalSample[]): number[] {
  const widths: number[] = [];
  for (const s of samples) {
    if (s.available && s.interval) widths.push(s.interval[1] - s.interval[0]);
  }
  return widths;
}

function buildCell(
  scenario: McScenario,
  method: CoverageMethod,
  parameter: string,
  samples: readonly IntervalSample[],
  nTrials: number,
): CoverageCell {
  let available = 0;
  let coveredAvailable = 0;
  let nullEndpointCount = 0;
  for (const s of samples) {
    if (s.available) available++;
    if (s.available && s.covered) coveredAvailable++;
    if (s.nullEndpoint) nullEndpointCount++;
  }
  const widths = addWidth(samples);
  const coverageConditional = available > 0 ? coveredAvailable / available : null;
  const cpConditional =
    available > 0 ? clopperPearson(coveredAvailable, available) : null;
  const coverageUnconditional = nTrials > 0 ? coveredAvailable / nTrials : 0;
  const cpUnconditional = nTrials > 0 ? clopperPearson(coveredAvailable, nTrials) : null;
  return {
    scenarioId: scenario.id,
    method,
    parameter,
    nTrials,
    available,
    availability: nTrials > 0 ? available / nTrials : 0,
    coveredAvailable,
    coverageConditional,
    cpConditional: cpConditional ? [cpConditional.lo, cpConditional.hi] : null,
    mcseConditional:
      coverageConditional === null ? null : mcse(coverageConditional, available),
    coveredUnconditional: coveredAvailable,
    coverageUnconditional,
    cpUnconditional: cpUnconditional ? [cpUnconditional.lo, cpUnconditional.hi] : null,
    mcseUnconditional: nTrials > 0 ? (mcse(coverageUnconditional, nTrials) ?? 0) : 0,
    meanWidth: mean(widths),
    medianWidth: median(widths),
    widthCount: widths.length,
    nullEndpointCount,
  };
}

function samplesFromRecords(
  records: readonly MCTrialRecord[],
  method: CoverageMethod,
  parameter: string,
): IntervalSample[] {
  const out: IntervalSample[] = [];
  for (const r of records) {
    if (method === 'wald') {
      const p = r.wald.params[parameter];
      if (!p) continue;
      out.push({
        available: p.available,
        covered: p.available && p.covered,
        interval:
          p.ci && p.ci[0] !== null && p.ci[1] !== null ? [p.ci[0], p.ci[1]] : null,
        nullEndpoint: p.nullLower || p.nullUpper,
      });
    } else if (method === 'percentile') {
      const p = r.bootstrap.params[parameter];
      if (!p) continue;
      out.push({
        available: p.available,
        covered: p.available && p.covered,
        interval: p.ci,
        nullEndpoint: false,
      });
    } else if (method === 'bca') {
      const p = r.bca.params[parameter];
      if (!p) continue;
      out.push({
        available: p.available,
        covered: p.available && p.covered,
        interval: p.ci,
        nullEndpoint: false,
      });
    } else if (method === 'profile-closed') {
      const p = r.profile.params[parameter];
      if (!p) continue;
      out.push({
        available: p.available,
        covered: p.available && p.covered,
        interval: p.available ? p.interval : null,
        nullEndpoint: false,
      });
    } else {
      const p = r.profile.params[parameter];
      if (!p) continue;
      out.push({
        available: p.boundLimitedCovered !== null,
        covered: p.boundLimitedCovered === true,
        interval: p.boundLimitedCovered !== null ? p.interval : null,
        nullEndpoint: false,
      });
    }
  }
  return out;
}

function fitCounts(records: readonly MCTrialRecord[]): FitCounts {
  const counts: FitCounts = {
    valid: 0,
    error: 0,
    notConverged: 0,
    invalidQuality: 0,
    notIdentifiable: 0,
    validRate: 0,
    errorCodes: {},
  };
  for (const r of records) {
    if (r.fit.status === 'ok') counts.valid++;
    else if (r.fit.status === 'error') {
      counts.error++;
      const code = r.fit.code ?? 'UNKNOWN';
      counts.errorCodes[code] = (counts.errorCodes[code] ?? 0) + 1;
    } else if (r.fit.status === 'not-converged') counts.notConverged++;
    else counts.invalidQuality++;
    if (r.fit.identifiable === false) counts.notIdentifiable++;
  }
  counts.validRate = records.length > 0 ? counts.valid / records.length : 0;
  return counts;
}

function bootstrapCounts(records: readonly MCTrialRecord[]): BootstrapCounts {
  const counts: BootstrapCounts = {
    completed: 0,
    notExecuted: 0,
    error: 0,
    notRun: 0,
    meanSuccessRate: null,
    failureCounts: {},
    reliability: {},
  };
  const successRates: number[] = [];
  for (const r of records) {
    const b = r.bootstrap;
    if (b.status === 'completed') {
      counts.completed++;
      if (b.successRate !== null) successRates.push(b.successRate);
    } else if (b.status === 'not-executed') counts.notExecuted++;
    else if (b.status === 'error') counts.error++;
    else counts.notRun++;
    for (const [key, value] of Object.entries(b.failureCounts)) {
      counts.failureCounts[key] = (counts.failureCounts[key] ?? 0) + value;
    }
    const reliability = b.reliabilityStatus ?? 'none';
    counts.reliability[reliability] = (counts.reliability[reliability] ?? 0) + 1;
  }
  counts.meanSuccessRate = mean(successRates);
  return counts;
}

function bcaCounts(records: readonly MCTrialRecord[], targetCount: number): BcaCounts {
  const counts: BcaCounts = {
    ok: 0,
    rejected: 0,
    notAttempted: 0,
    notRun: 0,
    rejectionReasons: {},
    jackknifeInvalid: 0,
    meanZ0: null,
    meanAcceleration: null,
    medianZ0: null,
    medianAcceleration: null,
  };
  const z0s: number[] = [];
  const accels: number[] = [];
  for (const r of records) {
    if (r.bca.status === 'not-run') counts.notRun += targetCount;
    if (r.bca.jackknife?.valid === false) counts.jackknifeInvalid++;
    const params = Object.values(r.bca.params);
    for (const p of params) {
      if (p.status === 'ok') counts.ok++;
      else if (p.status === 'rejected') {
        counts.rejected++;
        for (const reason of p.rejectionReasons) {
          counts.rejectionReasons[reason] = (counts.rejectionReasons[reason] ?? 0) + 1;
        }
      } else counts.notAttempted++;
      if (p.z0 !== null) z0s.push(p.z0);
      if (p.acceleration !== null) accels.push(p.acceleration);
    }
  }
  counts.meanZ0 = mean(z0s);
  counts.meanAcceleration = mean(accels);
  counts.medianZ0 = median(z0s);
  counts.medianAcceleration = median(accels);
  return counts;
}

function profileCounts(records: readonly MCTrialRecord[]): ProfileCounts {
  const counts: ProfileCounts = { statusCounts: {}, closedCovered: 0, boundLimitedCovered: 0 };
  for (const r of records) {
    for (const p of Object.values(r.profile.params)) {
      counts.statusCounts[p.status] = (counts.statusCounts[p.status] ?? 0) + 1;
      if (p.status === 'closed' && p.covered) counts.closedCovered++;
      if (p.boundLimitedCovered === true) counts.boundLimitedCovered++;
    }
  }
  return counts;
}

function jointCells(
  scenario: McScenario,
  records: readonly MCTrialRecord[],
): JointCell[] {
  if (!scenario.jointParams) return [];
  const n = records.length;
  const ellipse: IntervalSample[] = [];
  const rectangle: IntervalSample[] = [];
  for (const r of records) {
    if (r.wald.joint) {
      ellipse.push({
        available: r.wald.joint.available,
        covered: r.wald.joint.covered,
        interval: null,
        nullEndpoint: false,
      });
    }
    if (r.jointRectangle) {
      rectangle.push({
        available: r.jointRectangle.available,
        covered: r.jointRectangle.covered,
        interval: null,
        nullEndpoint: false,
      });
    }
  }
  const build = (kind: JointCell['kind'], samples: IntervalSample[]): JointCell => {
    let available = 0;
    let coveredAvailable = 0;
    for (const s of samples) {
      if (s.available) available++;
      if (s.available && s.covered) coveredAvailable++;
    }
    const coverageConditional = available > 0 ? coveredAvailable / available : null;
    const cpConditional = available > 0 ? clopperPearson(coveredAvailable, available) : null;
    const cpUnconditional = n > 0 ? clopperPearson(coveredAvailable, n) : null;
    return {
      kind,
      nTrials: n,
      available,
      availability: n > 0 ? available / n : 0,
      coveredAvailable,
      coverageConditional,
      cpConditional: cpConditional ? [cpConditional.lo, cpConditional.hi] : null,
      coveredUnconditional: coveredAvailable,
      coverageUnconditional: n > 0 ? coveredAvailable / n : 0,
      cpUnconditional: cpUnconditional ? [cpUnconditional.lo, cpUnconditional.hi] : null,
    };
  };
  return [
    build('wald-chi2-ellipse', ellipse),
    build('simultaneous-marginal-rectangle', rectangle),
  ];
}

function seRatios(
  records: readonly MCTrialRecord[],
  parameters: readonly string[],
): Record<string, { median: number | null; count: number }> {
  const out: Record<string, { median: number | null; count: number }> = {};
  for (const parameter of parameters) {
    const ratios: number[] = [];
    for (const r of records) {
      const wald = r.wald.params[parameter];
      const boot = r.bootstrap.params[parameter];
      if (!wald?.available || !boot?.available) continue;
      const local = wald.se;
      const resampled = boot.se;
      if (local === null || resampled === null || !(local > 0) || !(resampled > 0)) continue;
      ratios.push(resampled / local);
    }
    out[parameter] = { median: median(ratios), count: ratios.length };
  }
  return out;
}

function accountingChecks(
  cells: readonly CoverageCell[],
  records: readonly MCTrialRecord[],
  scenario: McScenario,
  nTrials: number,
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  for (const cell of cells) {
    const expected =
      nTrials > 0 && cell.coverageConditional !== null
        ? (cell.available / nTrials) * cell.coverageConditional
        : 0;
    if (Math.abs(cell.coverageUnconditional - expected) > 1e-12) {
      violations.push(
        `${cell.method}/${cell.parameter}: unconditional ${cell.coverageUnconditional} != availability*conditional ${expected}`,
      );
    }
    if (cell.coveredUnconditional !== cell.coveredAvailable) {
      violations.push(`${cell.method}/${cell.parameter}: covered counts disagree`);
    }
  }
  for (const r of records) {
    const fitValid = r.fit.status === 'ok';
    const waldAvail = Object.values(r.wald.params).some((p) => p.available);
    if (waldAvail && !fitValid) violations.push(`trial ${r.trialIndex}: Wald without fit-valid`);
    if (r.bootstrap.status === 'completed' && !fitValid) {
      violations.push(`trial ${r.trialIndex}: bootstrap completed without fit-valid`);
    }
    if (Object.values(r.bca.params).some((p) => p.available) && r.bootstrap.status !== 'completed') {
      violations.push(`trial ${r.trialIndex}: BCa available without completed bootstrap`);
    }
    for (const parameter of Object.keys(scenario.target)) {
      const p = r.profile.params[parameter];
      if (p?.available && !fitValid) {
        violations.push(`trial ${r.trialIndex}: profile closed without fit-valid`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

export function aggregateScenario(
  scenario: McScenario,
  records: readonly MCTrialRecord[],
): MCAggregate {
  const nTrials = records.length;
  const parameters = Object.keys(scenario.target);
  const methods: CoverageMethod[] = [
    'wald',
    'percentile',
    'bca',
    'profile-closed',
    'profile-bound-limited',
  ];
  const coverage: CoverageCell[] = [];
  for (const method of methods) {
    for (const parameter of parameters) {
      const samples = samplesFromRecords(records, method, parameter);
      coverage.push(buildCell(scenario, method, parameter, samples, nTrials));
    }
  }
  return {
    scenarioId: scenario.id,
    arm: scenario.arm,
    nTrials,
    targets: { ...scenario.target },
    fit: fitCounts(records),
    bootstrap: bootstrapCounts(records),
    bca: bcaCounts(records, parameters.length),
    profile: profileCounts(records),
    coverage,
    joint: jointCells(scenario, records),
    seRatio: seRatios(records, parameters),
    accounting: accountingChecks(coverage, records, scenario, nTrials),
  };
}

export function collectFailures(records: readonly MCTrialRecord[]): FailureRow[] {
  const rows: FailureRow[] = [];
  for (const r of records) {
    if (r.fit.status !== 'ok') {
      rows.push({
        scenarioId: r.scenarioId,
        trialIndex: r.trialIndex,
        layer: 'fit',
        method: 'fit',
        parameter: '-',
        reason: r.fit.code ?? r.fit.status,
      });
    }
    if (r.bootstrap.status === 'not-executed') {
      rows.push({
        scenarioId: r.scenarioId,
        trialIndex: r.trialIndex,
        layer: 'bootstrap',
        method: 'percentile',
        parameter: '-',
        reason: r.bootstrap.reason ?? 'not-executed',
      });
    } else if (r.bootstrap.status === 'error') {
      rows.push({
        scenarioId: r.scenarioId,
        trialIndex: r.trialIndex,
        layer: 'bootstrap',
        method: 'percentile',
        parameter: '-',
        reason: r.bootstrap.code ?? 'error',
      });
    }
    for (const [parameter, p] of Object.entries(r.bca.params)) {
      if (p.status === 'rejected') {
        rows.push({
          scenarioId: r.scenarioId,
          trialIndex: r.trialIndex,
          layer: 'bca',
          method: 'bca',
          parameter,
          reason: p.rejectionReasons.join('+') || 'rejected',
        });
      }
    }
    for (const [parameter, p] of Object.entries(r.profile.params)) {
      if (p.status === 'error') {
        rows.push({
          scenarioId: r.scenarioId,
          trialIndex: r.trialIndex,
          layer: 'profile',
          method: 'profile',
          parameter,
          reason: p.code ?? 'error',
        });
      } else if (
        p.status !== 'closed' &&
        p.status !== 'bound-limited' &&
        p.status !== 'not-run'
      ) {
        rows.push({
          scenarioId: r.scenarioId,
          trialIndex: r.trialIndex,
          layer: 'profile',
          method: 'profile',
          parameter,
          reason: p.status,
        });
      }
    }
  }
  return rows;
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [header.map(csvEscape).join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  return `${lines.join('\n')}\n`;
}

export function summaryCsv(aggregates: readonly MCAggregate[]): string {
  const header = [
    'scenario',
    'method',
    'parameter',
    'n_trials',
    'available',
    'availability',
    'covered_conditional',
    'coverage_conditional',
    'cp_cond_low',
    'cp_cond_high',
    'mcse_conditional',
    'coverage_unconditional',
    'cp_uncond_low',
    'cp_uncond_high',
    'mcse_unconditional',
    'mean_width',
    'median_width',
    'width_count',
    'null_endpoint_count',
  ];
  const rows: unknown[][] = [];
  for (const agg of aggregates) {
    for (const c of agg.coverage) {
      rows.push([
        agg.scenarioId,
        c.method,
        c.parameter,
        c.nTrials,
        c.available,
        c.availability,
        c.coveredAvailable,
        c.coverageConditional,
        c.cpConditional?.[0] ?? null,
        c.cpConditional?.[1] ?? null,
        c.mcseConditional,
        c.coverageUnconditional,
        c.cpUnconditional?.[0] ?? null,
        c.cpUnconditional?.[1] ?? null,
        c.mcseUnconditional,
        c.meanWidth,
        c.medianWidth,
        c.widthCount,
        c.nullEndpointCount,
      ]);
    }
  }
  return toCsv(header, rows);
}

export function failuresCsv(rows: readonly FailureRow[]): string {
  return toCsv(
    ['scenario', 'trial_index', 'layer', 'method', 'parameter', 'reason'],
    rows.map((r) => [r.scenarioId, r.trialIndex, r.layer, r.method, r.parameter, r.reason]),
  );
}
