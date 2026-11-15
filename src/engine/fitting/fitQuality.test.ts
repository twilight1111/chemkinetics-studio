import { describe, expect, it } from 'vitest';
import { fitFirstOrderDecay } from './firstOrderFit';
import { firstOrderDecay } from '../models/firstOrderDecay';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitResidualsToCsv, fitResultToJson } from '../data/export';
import type { ExperimentDataset, InitialState } from '../types/data';
import type { FitConfig } from '../types/fitting';

const grid = Array.from({ length: 31 }, (_, i) => i * 2);

function dataFrom(
  ic: InitialState,
  k: number,
  tGrid: number[] = grid,
  noiseSd = 0,
  seed = 1,
): ExperimentDataset {
  const res = generateSyntheticDataset(firstOrderDecay, ic, [k], {
    name: 'quality',
    tGrid,
    noiseSd,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function cfg(ic: InitialState): FitConfig {
  return { modelId: 'first-order-decay', initialState: ic };
}

describe('P1-1.4: optimizer convergence is strictly separate from scientific quality', () => {
  it('A0=1e100 against order-1 data converges, but quality is invalid and NOT trustworthy', () => {
    const ds = dataFrom({ t0: 0, values: { A: 1, B: 0 } }, 0.1);
    const res = fitFirstOrderDecay(ds, cfg({ t0: 0, values: { A: 1e100, B: 0 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    // The optimizer really did converge — that alone must not be reported as success.
    expect(fit.converged).toBe(true);
    expect(fit.metrics.r2!).toBeLessThan(0);
    expect(fit.quality.status).toBe('invalid');
    expect(fit.quality.trustworthy).toBe(false);
    expect(fit.quality.reasons.some((r) => r.includes('R²'))).toBe(true);
  });

  it('a clean noiseless fit is a trustworthy estimate (converged + ok)', () => {
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const res = fitFirstOrderDecay(dataFrom(ic, 0.1), cfg(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.converged).toBe(true);
    expect(res.value.quality).toEqual({ status: 'ok', trustworthy: true, reasons: [] });
  });

  it('does NOT penalise a legitimate high-concentration experiment (A0=1e6): no absolute cap', () => {
    const ic: InitialState = { t0: 0, values: { A: 1e6, B: 0 } };
    const res = fitFirstOrderDecay(dataFrom(ic, 0.1), cfg(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(Math.abs(fit.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
    expect(fit.warnings).toEqual([]);
    expect(fit.quality.status).toBe('ok');
    expect(fit.quality.trustworthy).toBe(true);
  });

  it('does NOT penalise a legitimate dilute experiment (A0=1e-7): relative criteria only', () => {
    const ic: InitialState = { t0: 0, values: { A: 1e-7, B: 0 } };
    const res = fitFirstOrderDecay(dataFrom(ic, 0.1), cfg(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.warnings).toEqual([]);
    expect(res.value.quality.status).toBe('ok');
    expect(res.value.quality.trustworthy).toBe(true);
  });

  it('converged with a serious IC-scale caution but R²>=0 is suspect (not invalid); results still returned', () => {
    // Late-time data: the true A0=1 is far above the tiny observed A scale, so the
    // existing scale caution fires, yet the fit is good (R²>=0). This must be a
    // caution, not an outright scientific failure, and never an absolute-cap reject.
    const ic: InitialState = { t0: 0, values: { A: 1, B: 0 } };
    const lateGrid = Array.from({ length: 11 }, (_, i) => 100 + i * 4);
    const res = fitFirstOrderDecay(dataFrom(ic, 0.1, lateGrid), cfg(ic));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    expect(fit.converged).toBe(true);
    expect(fit.warnings.length).toBeGreaterThan(0);
    expect(fit.metrics.r2!).toBeGreaterThanOrEqual(0);
    expect(fit.quality.status).toBe('suspect');
    expect(fit.quality.trustworthy).toBe(false);
    expect(Math.abs(fit.params.k - 0.1)).toBeLessThanOrEqual(1e-6);
  });

  it('exports the invalid verdict in JSON and residual CSV provenance (convergence kept distinct)', () => {
    const ds = dataFrom({ t0: 0, values: { A: 1, B: 0 } }, 0.1);
    const res = fitFirstOrderDecay(ds, cfg({ t0: 0, values: { A: 1e100, B: 0 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const fit = res.value;
    const json = JSON.parse(fitResultToJson(fit, ds));
    expect(json.converged).toBe(true);
    expect(json.quality.status).toBe('invalid');
    expect(json.quality.trustworthy).toBe(false);
    const csv = fitResidualsToCsv(fit);
    expect(csv).toContain('# quality_status=invalid');
    expect(csv).toContain('# quality_trustworthy=false');
  });
});