import { datasetFingerprint, generateDataset } from './dgp';
import { deriveTrialSeeds } from './seeds';
import { median } from './stats';
import type { CoverageMethod, MCAggregate, MCTrialRecord, McScenario } from './types';

/**
 * Independent pre-aggregation audit (P6-4 §2). This module never writes data:
 * it re-derives every count from the raw trial records, regenerates each
 * trial's dataset from its hierarchical seed, and compares the result with the
 * aggregate that aggregate.ts produced. The two implementations are written
 * separately on purpose, so a shared bug has to occur twice to pass the gate.
 */

export interface AuditIssue {
  code: string;
  detail: string;
  trialIndex?: number;
  parameter?: string;
}

export interface AuditCounts {
  fitValid: number;
  bootstrapAttempted: number;
  waldAvailable: Record<string, number>;
  percentileAvailable: Record<string, number>;
  bcaOk: number;
  bcaRejected: number;
  bcaNotAttempted: number;
  profileStatuses: Record<string, number>;
}

export interface ScenarioAudit {
  scenarioId: string;
  arm: string;
  expectedR: number;
  nRecords: number;
  checks: Record<string, boolean>;
  issues: AuditIssue[];
  counts: AuditCounts;
  ok: boolean;
}

export interface AuditOptions {
  /** Default true: nRecords must equal the pre-registered R. */
  requireComplete?: boolean;
}

function addIssue(
  issues: AuditIssue[],
  code: string,
  detail: string,
  extra?: { trialIndex?: number; parameter?: string },
): void {
  issues.push({ code, detail, ...extra });
}

function checkFiniteNumbers(value: unknown, path: string, issues: AuditIssue[]): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) addIssue(issues, 'non-finite', `${path} = ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkFiniteNumbers(v, `${path}[${i}]`, issues));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      checkFiniteNumbers(v, `${path}.${k}`, issues);
    }
  }
}

function sameKeySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((k) => set.has(k));
}

interface IntervalSample {
  available: boolean;
  covered: boolean;
  interval: [number, number] | null;
  nullEndpoint: boolean;
}

function samplesOf(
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
        interval: p.ci && p.ci[0] !== null && p.ci[1] !== null ? [p.ci[0], p.ci[1]] : null,
        nullEndpoint: p.nullLower || p.nullUpper,
      });
    } else if (method === 'percentile') {
      const p = r.bootstrap.params[parameter];
      if (!p) continue;
      out.push({ available: p.available, covered: p.available && p.covered, interval: p.ci, nullEndpoint: false });
    } else if (method === 'bca') {
      const p = r.bca.params[parameter];
      if (!p) continue;
      out.push({ available: p.available, covered: p.available && p.covered, interval: p.ci, nullEndpoint: false });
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

function meanOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function cloose(a: number | null, b: number | null, tol: number): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= tol;
}

/** Audit one scenario's raw records: uniqueness, completeness, seeds, data, layering, finiteness. */
export function auditScenario(
  spec: McScenario,
  records: readonly MCTrialRecord[],
  options: AuditOptions = {},
): ScenarioAudit {
  const requireComplete = options.requireComplete !== false;
  const issues: AuditIssue[] = [];
  const parameters = Object.keys(spec.target);

  // A. unique, contiguous trial identity + seeds
  let idsOk = true;
  let seedsOk = true;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.trialIndex !== i || r.scenarioId !== spec.id || r.arm !== spec.arm) {
      idsOk = false;
      addIssue(issues, 'trial-id', `position ${i}: got ${r.scenarioId}/${r.arm}#${r.trialIndex}`, {
        trialIndex: r.trialIndex,
      });
    }
    const expected = deriveTrialSeeds(spec.dataSeedKey, i, spec.bootStream);
    if (
      r.seeds.data !== expected.data ||
      r.seeds.boot !== expected.boot ||
      r.seeds.opt !== expected.opt
    ) {
      seedsOk = false;
      addIssue(issues, 'seed-mismatch', `trial ${i}: seeds do not match the hierarchical derivation`, {
        trialIndex: i,
      });
    }
  }

  // B. completeness against the pre-registered R
  const completeOk = requireComplete ? records.length === spec.R : records.length <= spec.R;
  if (!completeOk) {
    addIssue(issues, 'incomplete', `${records.length} trials, expected ${spec.R}`);
  }

  // C. one dataset per trial, regenerated from the seed; one parameter set for all methods
  let dataOk = true;
  let paramsOk = true;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const expectedSeeds = deriveTrialSeeds(spec.dataSeedKey, i, spec.bootStream);
    const dataset = generateDataset(spec.dgp, `${spec.id}-trial-${i}`, expectedSeeds.data);
    if (datasetFingerprint(dataset) !== r.datasetHash) {
      dataOk = false;
      addIssue(issues, 'dataset-mismatch', `trial ${i}: dataset hash does not match seed-derived data`, {
        trialIndex: i,
      });
    }
    if (r.datasetSummary.nPoints !== dataset.points.length) {
      dataOk = false;
      addIssue(issues, 'dataset-points', `trial ${i}: nPoints disagrees with regenerated data`, {
        trialIndex: i,
      });
    }
    let nObs = 0;
    let anyNegative = false;
    for (const pt of dataset.points) {
      for (const sp of dataset.species) {
        const v = pt.concentrations[sp];
        if (v === undefined) continue;
        nObs++;
        if (v < 0) anyNegative = true;
      }
    }
    if (r.datasetSummary.nObservations !== nObs || r.datasetSummary.anyNegative !== anyNegative) {
      dataOk = false;
      addIssue(issues, 'dataset-summary', `trial ${i}: observation count/negative flag mismatch`, {
        trialIndex: i,
      });
    }

    if (r.fit.status === 'ok' && r.fit.params && !sameKeySet(Object.keys(r.fit.params), parameters)) {
      paramsOk = false;
      addIssue(issues, 'param-set', `trial ${i}: fit parameter set differs from targets`, { trialIndex: i });
    }
    for (const [label, keys] of [
      ['wald', Object.keys(r.wald.params)],
      ['bootstrap', Object.keys(r.bootstrap.params)],
      ['bca', Object.keys(r.bca.params)],
      ['profile', Object.keys(r.profile.params)],
    ] as const) {
      if (keys.some((k) => !parameters.includes(k))) {
        paramsOk = false;
        addIssue(issues, 'param-set', `trial ${i}: ${label} reports a parameter outside the targets`, {
          trialIndex: i,
        });
      }
    }
    if (r.bootstrap.status === 'completed' && !sameKeySet(Object.keys(r.bootstrap.params), parameters)) {
      paramsOk = false;
      addIssue(issues, 'param-set', `trial ${i}: completed bootstrap parameter set is incomplete`, {
        trialIndex: i,
      });
    }
    if (
      r.bca.jackknife !== null &&
      r.bca.jackknife.nObservations !== null &&
      r.bca.jackknife.nObservations !== r.datasetSummary.nObservations
    ) {
      paramsOk = false;
      addIssue(issues, 'jackknife-observations', `trial ${i}: jackknife sees a different observation count`, {
        trialIndex: i,
      });
    }
  }

  // E/F. rejection and profile statuses are separate, layered under fit-valid
  let bcaSeparate = true;
  let profileSeparate = true;
  let nestingOk = true;
  for (const r of records) {
    const fitValid = r.fit.status === 'ok';
    if (Object.values(r.wald.params).some((p) => p.available) && !fitValid) {
      nestingOk = false;
      addIssue(issues, 'nesting', `trial ${r.trialIndex}: Wald available without fit-valid`, {
        trialIndex: r.trialIndex,
      });
    }
    if (Object.values(r.bootstrap.params).some((p) => p.available) && r.bootstrap.status !== 'completed') {
      nestingOk = false;
      addIssue(issues, 'nesting', `trial ${r.trialIndex}: percentile available without completed bootstrap`, {
        trialIndex: r.trialIndex,
      });
    }
    if (Object.values(r.bca.params).some((p) => p.available) && r.bootstrap.status !== 'completed') {
      nestingOk = false;
      addIssue(issues, 'nesting', `trial ${r.trialIndex}: BCa available without completed bootstrap`, {
        trialIndex: r.trialIndex,
      });
    }
    for (const [parameter, p] of Object.entries(r.bca.params)) {
      if (p.status === 'rejected' && p.available) {
        bcaSeparate = false;
        addIssue(issues, 'bca-rejected-available', `trial ${r.trialIndex}: rejected BCa marked available`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
      if (p.status === 'ok' && !p.available) {
        bcaSeparate = false;
        addIssue(issues, 'bca-ok-unavailable', `trial ${r.trialIndex}: ok BCa marked unavailable`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
      if (p.status === 'rejected' && p.rejectionReasons.length === 0) {
        bcaSeparate = false;
        addIssue(issues, 'bca-reason', `trial ${r.trialIndex}: rejected BCa without a reason`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
    }
    for (const [parameter, p] of Object.entries(r.profile.params)) {
      if (p.status !== 'closed' && p.available) {
        profileSeparate = false;
        addIssue(issues, 'profile-status', `trial ${r.trialIndex}: non-closed profile marked available`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
      if (p.available && !fitValid) {
        profileSeparate = false;
        addIssue(issues, 'profile-nesting', `trial ${r.trialIndex}: profile available without fit-valid`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
      if (p.boundLimitedCovered !== null && p.status !== 'bound-limited') {
        profileSeparate = false;
        addIssue(issues, 'profile-bound-limited', `trial ${r.trialIndex}: bound-limited coverage outside its status`, {
          trialIndex: r.trialIndex,
          parameter,
        });
      }
    }
  }

  // G. no NaN/Infinity anywhere in the record
  for (const r of records) checkFiniteNumbers(r, `trial${r.trialIndex}`, issues);
  const finiteOk = !issues.some((i) => i.code === 'non-finite');

  // Counts re-derived from raw for reporting and cross-checking.
  const counts: AuditCounts = {
    fitValid: 0,
    bootstrapAttempted: 0,
    waldAvailable: {},
    percentileAvailable: {},
    bcaOk: 0,
    bcaRejected: 0,
    bcaNotAttempted: 0,
    profileStatuses: {},
  };
  for (const p of parameters) {
    counts.waldAvailable[p] = 0;
    counts.percentileAvailable[p] = 0;
  }
  for (const r of records) {
    if (r.fit.status === 'ok') counts.fitValid++;
    if (r.bootstrap.status === 'completed') counts.bootstrapAttempted++;
    for (const p of parameters) {
      if (r.wald.params[p]?.available) counts.waldAvailable[p]++;
      if (r.bootstrap.params[p]?.available) counts.percentileAvailable[p]++;
    }
    for (const b of Object.values(r.bca.params)) {
      if (b.status === 'ok') counts.bcaOk++;
      else if (b.status === 'rejected') counts.bcaRejected++;
      else counts.bcaNotAttempted++;
    }
    for (const p of Object.values(r.profile.params)) {
      counts.profileStatuses[p.status] = (counts.profileStatuses[p.status] ?? 0) + 1;
    }
  }

  const checks: Record<string, boolean> = {
    'A-trial-ids': idsOk,
    'A-seeds-match': seedsOk,
    'B-complete-R': completeOk,
    'C-dataset-and-params': dataOk && paramsOk,
    'D-unconditional-denominator': true, // checked against the aggregate in crossCheckAggregate
    'E-bca-rejections-separate': bcaSeparate,
    'F-profile-statuses-separate': profileSeparate,
    'G-finite-numbers': finiteOk,
    'H-coverage-identity': true, // checked against the aggregate in crossCheckAggregate
    nesting: nestingOk,
  };
  return {
    scenarioId: spec.id,
    arm: spec.arm,
    expectedR: spec.R,
    nRecords: records.length,
    checks,
    issues,
    counts,
    ok: Object.values(checks).every(Boolean) && issues.length === 0,
  };
}

/** Independent cross-check of the aggregate against the raw records (D/E/F/H). */
export function crossCheckAggregate(
  spec: McScenario,
  records: readonly MCTrialRecord[],
  agg: MCAggregate,
): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const n = records.length;
  const parameters = Object.keys(spec.target);
  if (agg.nTrials !== n) addIssue(issues, 'agg-nTrials', `aggregate nTrials ${agg.nTrials} != ${n}`);
  for (const p of parameters) {
    if (agg.targets[p] !== spec.target[p]) {
      addIssue(issues, 'agg-target', `target ${p}: ${agg.targets[p]} != ${spec.target[p]}`, { parameter: p });
    }
  }

  for (const cell of agg.coverage) {
    const code = `${cell.method}/${cell.parameter}`;
    if (cell.nTrials !== n) {
      addIssue(issues, 'cell-denominator', `${code}: nTrials ${cell.nTrials} != ${n}`, { parameter: cell.parameter });
    }
    const samples = samplesOf(records, cell.method, cell.parameter);
    const available = samples.filter((s) => s.available).length;
    const covered = samples.filter((s) => s.available && s.covered).length;
    if (cell.available !== available) {
      addIssue(issues, 'cell-available', `${code}: available ${cell.available} != raw ${available}`, {
        parameter: cell.parameter,
      });
    }
    if (cell.coveredAvailable !== covered) {
      addIssue(issues, 'cell-covered', `${code}: covered ${cell.coveredAvailable} != raw ${covered}`, {
        parameter: cell.parameter,
      });
    }
    const expectedCond = available > 0 ? covered / available : null;
    if (!cloose(cell.coverageConditional, expectedCond, 1e-12)) {
      addIssue(issues, 'cell-cond', `${code}: conditional coverage disagrees with raw counts`, {
        parameter: cell.parameter,
      });
    }
    if (n > 0 && !cloose(cell.coverageUnconditional, covered / n, 1e-12)) {
      addIssue(issues, 'cell-uncond', `${code}: unconditional denominator is not all R trials`, {
        parameter: cell.parameter,
      });
    }
    const availability = n > 0 ? available / n : 0;
    if (!cloose(cell.availability, availability, 1e-12)) {
      addIssue(issues, 'cell-availability', `${code}: availability disagrees with raw counts`, {
        parameter: cell.parameter,
      });
    }
    // H. C_uncond = Availability x C_cond, and the null-coverage corner case.
    const identity =
      cell.coverageConditional === null ? 0 : availability * cell.coverageConditional;
    if (!cloose(cell.coverageUnconditional, identity, 1e-12)) {
      addIssue(issues, 'identity', `${code}: unconditional != availability*conditional`, {
        parameter: cell.parameter,
      });
    }
    if (cell.coverageConditional === null && (available !== 0 || cell.coverageUnconditional !== 0)) {
      addIssue(issues, 'identity-null', `${code}: null conditional with nonzero availability/coverage`, {
        parameter: cell.parameter,
      });
    }
    // Widths recomputed from the raw intervals.
    const widths: number[] = [];
    for (const s of samples) if (s.available && s.interval) widths.push(s.interval[1] - s.interval[0]);
    const meanW = meanOf(widths);
    const medianW = median(widths);
    if (cell.widthCount !== widths.length) {
      addIssue(issues, 'width-count', `${code}: width count disagrees with raw intervals`, {
        parameter: cell.parameter,
      });
    }
    if (!cloose(cell.meanWidth, meanW, 1e-9)) {
      addIssue(issues, 'width-mean', `${code}: mean width disagrees with raw intervals`, {
        parameter: cell.parameter,
      });
    }
    if (!cloose(cell.medianWidth, medianW, 1e-9)) {
      addIssue(issues, 'width-median', `${code}: median width disagrees with raw intervals`, {
        parameter: cell.parameter,
      });
    }
    if (cell.nullEndpointCount !== samples.filter((s) => s.nullEndpoint).length) {
      addIssue(issues, 'null-endpoints', `${code}: null endpoint count disagrees`, {
        parameter: cell.parameter,
      });
    }
  }

  // BCa acceptance/rejection counts per parameter.
  let okCount = 0;
  let rejected = 0;
  let notAttempted = 0;
  for (const r of records) {
    for (const b of Object.values(r.bca.params)) {
      if (b.status === 'ok') okCount++;
      else if (b.status === 'rejected') rejected++;
      else notAttempted++;
    }
  }
  if (agg.bca.ok !== okCount) addIssue(issues, 'bca-ok', `aggregate ok ${agg.bca.ok} != raw ${okCount}`);
  if (agg.bca.rejected !== rejected) {
    addIssue(issues, 'bca-rejected', `aggregate rejected ${agg.bca.rejected} != raw ${rejected}`);
  }
  if (agg.bca.notAttempted !== notAttempted) {
    addIssue(issues, 'bca-not-attempted', `aggregate notAttempted ${agg.bca.notAttempted} != raw ${notAttempted}`);
  }

  // Bootstrap execution counts.
  let completed = 0;
  for (const r of records) if (r.bootstrap.status === 'completed') completed++;
  if (agg.bootstrap.completed !== completed) {
    addIssue(issues, 'bootstrap-completed', `aggregate completed ${agg.bootstrap.completed} != raw ${completed}`);
  }

  // Profile statuses (closed / bound-limited / others stay separate).
  const statuses: Record<string, number> = {};
  for (const r of records) {
    for (const p of Object.values(r.profile.params)) {
      statuses[p.status] = (statuses[p.status] ?? 0) + 1;
    }
  }
  for (const [status, count] of Object.entries(statuses)) {
    if (agg.profile.statusCounts[status] !== count) {
      addIssue(issues, 'profile-count', `profile ${status}: ${agg.profile.statusCounts[status]} != raw ${count}`);
    }
  }
  for (const [status, count] of Object.entries(agg.profile.statusCounts)) {
    if ((statuses[status] ?? 0) !== count) {
      addIssue(issues, 'profile-count', `profile ${status}: aggregate-only count ${count}`);
    }
  }

  // Joint cells for two-parameter scenarios.
  if (spec.jointParams) {
    const ellipse = records.map((r) => r.wald.joint);
    const rect = records.map((r) => r.jointRectangle);
    for (const cell of agg.joint) {
      if (cell.nTrials !== n) addIssue(issues, 'joint-denominator', `${cell.kind}: nTrials != R`);
      const src = cell.kind === 'wald-chi2-ellipse' ? ellipse : rect;
      const av = src.filter((s) => s?.available === true).length;
      const cv = src.filter((s) => s?.available === true && s.covered).length;
      if (cell.available !== av) addIssue(issues, 'joint-available', `${cell.kind}: available != raw`);
      if (cell.coveredAvailable !== cv) addIssue(issues, 'joint-covered', `${cell.kind}: covered != raw`);
    }
  }
  return issues;
}
