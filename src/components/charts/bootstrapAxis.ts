/**
 * Explicit axis bounds for bootstrap distribution charts. ECharts' interval
 * scale collapses (assertion → white screen) when the auto tick interval
 * falls below its 1e-20 representable precision — exactly what zero-variance,
 * extremely narrow or near-zero-magnitude bootstrap distributions produce.
 * We therefore always supply {min, max, interval} with a representable
 * interval and magnitude-relative padding. Data values are never modified.
 */

/** Smallest tick interval ECharts can represent without collapsing to zero. */
export const MIN_RENDERABLE_INTERVAL = 1e-20;

export interface PaddedAxis {
  min: number;
  max: number;
  interval: number;
}

/** Smallest 1/2/5 x 10^n >= x (0 for x <= 0). */
function niceCeil125(x: number): number {
  if (!(x > 0)) return 0;
  const exp = Math.floor(Math.log10(x));
  const base = 10 ** exp;
  const f = x / base;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * base;
}

/**
 * Axis covering all finite values (plus optional reference points such as the
 * original estimate or CI endpoints). Zero/near-zero spans get padding that is
 * relative to the magnitude so narrow distributions around nonzero centers
 * stay visible; the interval never drops below MIN_RENDERABLE_INTERVAL.
 */
export function paddedAxis(values: number[], extras: number[] = []): PaddedAxis {
  const finite = [...values, ...extras].filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { min: 0, max: 1, interval: 0.2 };
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of finite) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const scale = Math.max(Math.abs(lo), Math.abs(hi), 1);
  const pad = Math.max((hi - lo) * 0.05, scale * 1e-9, 2 * MIN_RENDERABLE_INTERVAL);
  lo -= pad;
  hi += pad;
  const interval = Math.max(niceCeil125((hi - lo) / 5), MIN_RENDERABLE_INTERVAL);
  let min = Math.floor(lo / interval) * interval;
  let max = Math.ceil(hi / interval) * interval;
  if (!(max > min)) {
    min = lo - interval;
    max = hi + interval;
  }
  // Floating-point floor/ceil can land one ulp off; re-snap defensively.
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, interval: 0.2 };
  }
  return { min, max, interval };
}