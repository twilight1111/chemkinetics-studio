import { describe, expect, it } from 'vitest';
import { computeFitUncertainty, uncertaintyWarnings } from './uncertainty';
import type { FitUncertainty } from '../types/fitting';
import type { KineticModel } from '../types/model';

/**
 * P2-03: CI endpoint representability for logScale parameters.
 *
 * The log-space half-width h = t_crit·SE_z is identical on both sides, so the
 * mathematical limits are p·exp(∓h). For h beyond the double exponent range one
 * or both limits are finite in exact arithmetic but not representable. Such an
 * endpoint must surface as null — never NaN, never 0/Infinity, never clipped to
 * the parameter bounds.
 */
const T_NU1 = 12.706; // Student-t 0.975 quantile, dof = 1

const logModel: KineticModel = {
  id: 'mock-log',
  name: 'mock-log',
  description: 'test-only logScale model with unit sensitivity',
  species: ['A'],
  parameters: [
    {
      id: 'k',
      label: 'k',
      unit: 's⁻¹',
      initial: 1,
      lower: 1e-6,
      upper: 1e3,
      logScale: true,
    },
  ],
  rhs: () => [0],
  jacobian: () => [[1]],
};

const OBS = [
  { t: 1, col: 0, weight: 1 },
  { t: 2, col: 0, weight: 1 },
];

/**
 * Build an uncertainty object whose log-space half-width is exactly h.
 * With unit Jacobian, equal unit weights and two observations, JᵀWJ = 2p² and
 * s² = SSE_w/(n−p) = SSE_w, so SE_z = sqrt(SSE_w/(2p²)).
 */
function withLogHalfWidth(p: number, h: number): FitUncertainty {
  const weightedSse = 2 * p * p * (h / T_NU1) ** 2;
  return computeFitUncertainty({
    model: logModel,
    t0: 0,
    y0: [1],
    params: [p],
    freeIdx: [0],
    observations: OBS,
    weightedSse,
  });
}

function ciWarning(u: FitUncertainty): string | undefined {
  return uncertaintyWarnings(u, { k: 1 }).find((w) => w.includes('可表示范围'));
}

describe('P2-03 logScale CI endpoints — representability', () => {
  it('normal case: both endpoints finite and symmetric in log space', () => {
    const p = 0.1;
    const h = 2;
    const u = withLogHalfWidth(p, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[0]).not.toBeNull();
    expect(ci[1]).not.toBeNull();
    expect(Math.log(ci[0]! / p)).toBeCloseTo(-h, 10);
    expect(Math.log(ci[1]! / p)).toBeCloseTo(h, 10);
    expect(u.params.k.standardError).toBeCloseTo(p * (h / T_NU1), 12);
    expect(ciWarning(u)).toBeUndefined();
  });

  it('upper endpoint is representable just below the overflow threshold', () => {
    const h = 709.5; // Number.MAX_VALUE ≈ e^709.78
    const u = withLogHalfWidth(1, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[0]).not.toBeNull();
    expect(ci[1]).not.toBeNull();
    expect(ci[1]! > 1e307).toBe(true);
    expect(ci[1]!).toBeLessThanOrEqual(Number.MAX_VALUE);
    expect(Math.log(ci[1]!)).toBeCloseTo(h, 8);
    expect(Math.log(ci[0]!)).toBeCloseTo(-h, 8);
  });

  it('upper endpoint overflows while the lower endpoint stays representable', () => {
    const h = 711; // e^711 > Number.MAX_VALUE, e^-711 is a subnormal double
    const u = withLogHalfWidth(1, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[1]).toBeNull();
    expect(ci[0]).not.toBeNull();
    expect(ci[0]!).toBeGreaterThan(0);
    expect(ci[0]!).toBeLessThan(1e-300);
    const w = ciWarning(u);
    expect(w).toBeDefined();
    expect(w).toContain('参数 k');
    expect(w).toContain('CI 上界超出');
    expect(w).not.toContain('CI 下界');
    expect(w).toContain('未截断');
  });

  it('lower endpoint nears double underflow but is still representable', () => {
    const h = 730; // e^-730 ≈ 1e-317 (subnormal), upper overflows
    const u = withLogHalfWidth(1, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[0]).not.toBeNull();
    expect(ci[0]!).toBeGreaterThan(0);
    expect(ci[0]!).toBeLessThan(1e-316);
    expect(Math.log(ci[0]!)).toBeCloseTo(-h, 6);
    expect(ci[1]).toBeNull();
  });

  it('both endpoints unrepresentable become null, never 0/Infinity', () => {
    const h = 746; // e^-746 underflows to 0, e^746 overflows
    const u = withLogHalfWidth(1, h);
    const ci = u.params.k.ci95;
    expect(ci).toEqual([null, null]);
    const w = ciWarning(u);
    expect(w).toBeDefined();
    expect(w).toContain('下界与上界');
    expect(w).toContain('未截断');
  });

  it('near the physical lower bound, a large CI is not clipped to [1e-6, 1e3]', () => {
    const p = 1e-6; // model parameter lower bound
    const h = 723; // p·e^723 is still finite, p·e^-723 is subnormal
    const u = withLogHalfWidth(p, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[0]).not.toBeNull();
    expect(ci[1]).not.toBeNull();
    // Both limits lie outside the declared parameter bounds and stay unclipped.
    expect(ci[0]!).toBeLessThan(1e-6);
    expect(ci[0]!).toBeGreaterThan(0);
    expect(ci[1]!).toBeGreaterThan(1e3);
    expect(ci[1]!).toBeLessThanOrEqual(Number.MAX_VALUE);
    expect(ciWarning(u)).toBeUndefined();
  });

  it('at the physical lower bound only the upper endpoint becomes unrepresentable', () => {
    const p = 1e-6;
    const h = 724; // p·e^724 overflows, p·e^-724 ≈ 4e-321
    const u = withLogHalfWidth(p, h);
    const ci = u.params.k.ci95;
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci[0]).not.toBeNull();
    expect(ci[0]!).toBeGreaterThan(0);
    expect(ci[0]!).toBeLessThan(1e-316);
    expect(ci[1]).toBeNull();
  });

  it('never emits NaN or Infinity across the full half-width sweep', () => {
    const halfWidths = [0.1, 1, 10, 100, 500, 700, 709.78, 710, 720, 730, 744, 746, 800, 1000];
    for (const h of halfWidths) {
      for (const p of [1e-6, 1, 1e3]) {
        const u = withLogHalfWidth(p, h);
        const { standardError, ci95 } = u.params.k;
        if (standardError !== null) {
          expect(Number.isNaN(standardError)).toBe(false);
          expect(Number.isFinite(standardError)).toBe(true);
        }
        if (ci95 !== null) {
          for (const endpoint of ci95) {
            if (endpoint !== null) {
              expect(Number.isNaN(endpoint)).toBe(false);
              expect(Number.isFinite(endpoint)).toBe(true);
            }
          }
        }
      }
    }
  });

  it('non-finite residual variance yields null SE/CI instead of NaN', () => {
    const u = computeFitUncertainty({
      model: logModel,
      t0: 0,
      y0: [1],
      params: [1],
      freeIdx: [0],
      observations: OBS,
      weightedSse: Number.POSITIVE_INFINITY,
    });
    expect(u.residualVariance).toBe(Number.POSITIVE_INFINITY);
    expect(u.params.k.standardError).toBeNull();
    expect(u.params.k.ci95).toBeNull();
  });
});