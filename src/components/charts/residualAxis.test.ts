import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCsv, fitModel, type InitialState } from '@/engine';
import { residualAxisBound } from './residualAxis';
// ECharts' real interval-scale pipeline — the exact code path in the white-screen stack.
import IntervalScale from 'echarts/lib/scale/Interval.js';
import { scaleCalcNiceDirectly } from 'echarts/lib/coord/axisNiceTicks.js';

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../engine/data/__fixtures__/${name}`, import.meta.url)),
    'utf8',
  );
}
const sMolar = { name: 'm09a', timeUnit: 's' as const, concentrationUnit: 'mol/L' as const };

/** Mirror what ECharts does for a value axis with the given options. */
function niceConfig(
  lo: number,
  hi: number,
  axis: { min?: number; max?: number; interval?: number } | null,
) {
  const scale = new (IntervalScale as unknown as new () => {
    setExtent(a: number, b: number): void;
    getConfig(): { interval: number; niceExtent: number[] };
    getTicks(): { value: number }[];
  })();
  const fixed = axis != null;
  scale.setExtent(fixed ? axis!.min! : lo, fixed ? axis!.max! : hi);
  scaleCalcNiceDirectly(scale as never, {
    splitNumber: 5,
    fixMinMax: fixed ? [true, true] : [],
    userInterval: fixed ? axis!.interval : null,
    rawExtentResult: {},
  } as never);
  return scale;
}

describe('residualAxisBound (pure helper)', () => {
  it('returns null for normal spans so ECharts auto scaling is untouched', () => {
    expect(residualAxisBound([0.01, -0.02, 0.03])).toBeNull();
    expect(residualAxisBound([1e-12, -1e-12])).toBeNull();
    expect(residualAxisBound([1e-15, 0, -1e-15])).toBeNull();
  });

  it('returns null when there is no finite residual', () => {
    expect(residualAxisBound([])).toBeNull();
    expect(residualAxisBound([NaN, Infinity])).toBeNull();
  });

  it('provides a symmetric representable axis covering sub-precision residuals', () => {
    const b = residualAxisBound([1.5e-20, -1.5e-20, 0]);
    expect(b).not.toBeNull();
    expect(b!.interval).toBeGreaterThanOrEqual(1e-20);
    expect(b!.min).toBeLessThanOrEqual(-1.5e-20);
    expect(b!.max).toBeGreaterThanOrEqual(1.5e-20);
    expect(b!.min).toBe(-b!.max);
    // min/max/interval must all survive ECharts' 20-decimal rounding.
    for (const v of [b!.min, b!.max, b!.interval]) {
      expect(Number(v.toFixed(20))).toBe(v);
    }
  });

  it('handles all-zero residuals (exact noiseless fit) without a degenerate axis', () => {
    const b = residualAxisBound([0, 0, 0]);
    expect(b).not.toBeNull();
    expect(b!.interval).toBeGreaterThanOrEqual(1e-20);
    expect(b!.max).toBeGreaterThan(0);
  });

  it('ignores non-finite residuals when measuring the span', () => {
    const b = residualAxisBound([NaN, 1.5e-20, Infinity, -1.5e-20]);
    expect(b).not.toBeNull();
    expect(b!.max).toBeGreaterThanOrEqual(1.5e-20);
  });
});

describe('P1-1.1 regression: M09A residual chart must not crash the ECharts scale', () => {
  function m09aResiduals(): number[] {
    const ds = parseCsv(fixture('m09a_A0_1e-12_noiseless.csv'), sMolar);
    expect(ds.ok).toBe(true);
    if (!ds.ok) throw new Error(ds.error.message);
    const ic: InitialState = { t0: 0, values: { A: 1e-12, B: 0 } };
    const fit = fitModel(ds.value, { modelId: 'first-order-decay', initialState: ic });
    expect(fit.ok).toBe(true);
    if (!fit.ok) throw new Error(fit.error.message);
    // The identifiable noiseless data must still recover k ~= 0.1 s^-1.
    expect(fit.value.params.k).toBeCloseTo(0.1, 6);
    return fit.value.residuals.map((r) => r.residual);
  }

  it('documents the ECharts limitation: auto nice ticks throw on the ~1e-20 residual extent', () => {
    const rs = m09aResiduals();
    const lo = Math.min(...rs, 0);
    const hi = Math.max(...rs, 0);
    expect(hi - lo).toBeLessThan(1e-18); // genuinely sub-precision
    // Without the guard, IntervalScale.setConfig asserts (the browser white screen).
    expect(() => niceConfig(lo, hi, null)).toThrow();
  });

  it('with the guard axis the real scale pipeline yields finite ticks covering the data', () => {
    const rs = m09aResiduals();
    const lo = Math.min(...rs, 0);
    const hi = Math.max(...rs, 0);
    const bound = residualAxisBound(rs);
    expect(bound).not.toBeNull();
    const scale = niceConfig(lo, hi, bound);
    const cfg = scale.getConfig();
    expect(Number.isFinite(cfg.interval)).toBe(true);
    expect(cfg.interval).toBeGreaterThan(0);
    for (const v of cfg.niceExtent) expect(Number.isFinite(v)).toBe(true);
    const ticks = scale.getTicks().map((t) => t.value);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) expect(Number.isFinite(t)).toBe(true);
    // Ticks must span at least the observed residual range (no data clipped).
    expect(Math.min(...ticks)).toBeLessThanOrEqual(lo);
    expect(Math.max(...ticks)).toBeGreaterThanOrEqual(hi);
  });
});