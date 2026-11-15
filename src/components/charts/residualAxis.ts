/**
 * ECharts' interval scale rounds tick values to at most 20 decimal places
 * (TO_FIXED_SUPPORTED_PRECISION_MAX). For a near-perfect noiseless fit the
 * residuals can sit at the numerical noise floor (~1e-20 mol/L); the auto
 * "nice" tick interval then falls below 1e-20 and collapses to zero, which
 * trips IntervalScale.setConfig's assertion and crashes the chart (white
 * screen). When the residual span is below the renderable threshold we supply
 * an explicit, symmetric, representable axis instead. This changes only the
 * axis ticks used to draw the residuals — never the residual data itself.
 */

/** Smallest tick interval ECharts can represent without collapsing to zero. */
const MIN_RENDERABLE_INTERVAL = 1e-20;
/** Spans below this can produce a sub-precision auto interval; guard them. */
const SUB_PRECISION_SPAN = 1e-18;

export interface AxisBound {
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
 * Returns an explicit symmetric axis for sub-precision residual spans, or null
 * when ECharts' auto scaling is safe (normal spans) or there is no finite data.
 */
export function residualAxisBound(residuals: number[]): AxisBound | null {
  let maxAbs = 0;
  let any = false;
  for (const r of residuals) {
    if (!Number.isFinite(r)) continue;
    any = true;
    const a = Math.abs(r);
    if (a > maxAbs) maxAbs = a;
  }
  if (!any) return null;
  if (2 * maxAbs >= SUB_PRECISION_SPAN) return null;
  const interval = Math.max(niceCeil125(maxAbs / 2), MIN_RENDERABLE_INTERVAL);
  const half = Math.max(Math.ceil(maxAbs / interval), 1) * interval;
  return { min: -half, max: half, interval };
}