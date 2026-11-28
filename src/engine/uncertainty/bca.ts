import { normalCdf, normalQuantile } from './normal';
import { mean, quantileSorted } from './bootstrapStats';

/**
 * Parametric BCa interval for ONE free parameter.
 *
 * Inputs are already-selected samples: `bootstrapValues` are the successful
 * parametric-bootstrap estimates of the parameter, `jackknifeValues` are the
 * leave-one-observation-out estimates from the ORIGINAL data (null whenever the
 * jackknife is unavailable or any deletion refit failed — D8 then rejects BCa
 * only; the percentile interval is kept by the caller). This module computes
 * statistics only: no resampling, no fitting, no RNG.
 *
 * Definitions (standard Efron BCa):
 *   z0 = Phi^-1( #{theta* < thetaHat} / n )
 *   a  = sum(d^3) / (6 * (sum(d^2))^(3/2)),  d_i = mean(theta_(.)) - theta_(i)
 *   alpha1 = Phi( z0 + (z0 + z_{alpha/2}) / (1 - a (z0 + z_{alpha/2})) )
 *   alpha2 = Phi( z0 + (z0 + z_{1-alpha/2}) / (1 - a (z0 + z_{1-alpha/2})) )
 *   CI = [Q(alpha1), Q(alpha2)] on the sorted bootstrap estimates (type 7).
 * When z0 = 0 and a = 0 exactly, BCa reduces to the percentile interval and the
 * endpoints are taken from the same type-7 quantiles bit for bit.
 */

export type BcaRejectionReason =
  /** Fewer successful replicates than the configured minimum. */
  | 'insufficient-successful'
  /** The estimate or some bootstrap value is not finite. */
  | 'non-finite-bootstrap'
  /** p0 = 0 or 1: z0 is infinite, BCa is undefined. */
  | 'zero-proportion'
  /** Jackknife estimates unavailable, too few, or a deletion refit failed. */
  | 'jackknife-failure'
  /** Sum of squared LOO deviations is zero: acceleration undefined. */
  | 'degenerate-acceleration'
  /** Acceleration (or a jackknife estimate) is non-finite. */
  | 'non-finite-acceleration'
  /** Adjusted alpha outside (0, 1) or its denominator vanished. */
  | 'adjusted-alpha-invalid'
  /** Adjusted lower quantile >= adjusted upper quantile. */
  | 'inverted-interval'
  /** An interval endpoint is not finite. */
  | 'non-finite-interval';

export interface BcaInput {
  /** Original fit estimate thetaHat, the BCa centering point. */
  estimate: number;
  /** Successful bootstrap estimates of this parameter (any order). */
  bootstrapValues: readonly number[];
  /**
   * Leave-one-out estimates from the original data, in observation index order.
   * null when the jackknife is unavailable or ANY deletion refit failed (D8).
   */
  jackknifeValues: readonly number[] | null;
  /** Confidence level in (0, 1). */
  confidence: number;
  /** Minimum successful bootstrap count; integer >= 2, default 30. */
  minSuccessful?: number;
}

export interface BcaResult {
  status: 'ok' | 'rejected';
  nBootstrap: number;
  nJackknife: number;
  /** Bias-correction estimate; null when p0 is 0/1 or inputs are non-finite. */
  z0: number | null;
  /** Acceleration estimate; null when the jackknife is unusable. */
  acceleration: number | null;
  /** Adjusted quantiles; only reported for an accepted interval. */
  adjustedAlpha: [number, number] | null;
  /** BCa interval; null whenever status === 'rejected'. */
  ci: [number, number] | null;
  /** Machine-readable reasons; empty only when status === 'ok'. */
  rejectionReasons: BcaRejectionReason[];
}

const DEFAULT_MIN_SUCCESSFUL = 30;

export type AdjustedQuantilesResult =
  | { ok: true; alpha1: number; alpha2: number }
  | {
      ok: false;
      reason: 'adjusted-alpha-invalid' | 'inverted-interval';
      alpha1: number | null;
      alpha2: number | null;
    };

/**
 * Standard BCa adjusted quantiles. Exported so the rejection branches
 * (denominator vanishing, alpha out of range, inversion) can be validated
 * directly with synthetic z0/a values that real LOO vectors cannot produce.
 */
export function bcaAdjustedQuantiles(
  z0: number,
  acceleration: number,
  confidence: number,
): AdjustedQuantilesResult {
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError(`confidence must be in (0, 1); received ${String(confidence)}`);
  }
  const alpha = 1 - confidence;
  const zLo = normalQuantile(alpha / 2);
  const zHi = normalQuantile(1 - alpha / 2);
  const shift = (z: number): number => {
    const t = z0 + z;
    const den = 1 - acceleration * t;
    if (den === 0) return Number.NaN;
    return z0 + t / den;
  };
  const raw1 = shift(zLo);
  const raw2 = shift(zHi);
  if (!Number.isFinite(raw1) || !Number.isFinite(raw2)) {
    return { ok: false, reason: 'adjusted-alpha-invalid', alpha1: null, alpha2: null };
  }
  const alpha1 = normalCdf(raw1);
  const alpha2 = normalCdf(raw2);
  if (
    !Number.isFinite(alpha1) ||
    !Number.isFinite(alpha2) ||
    alpha1 <= 0 ||
    alpha2 <= 0 ||
    alpha1 >= 1 ||
    alpha2 >= 1
  ) {
    return { ok: false, reason: 'adjusted-alpha-invalid', alpha1: null, alpha2: null };
  }
  if (alpha1 >= alpha2) {
    return { ok: false, reason: 'inverted-interval', alpha1, alpha2 };
  }
  return { ok: true, alpha1, alpha2 };
}

/** Acceleration from leave-one-out estimates; null when undefined. */
function accelerationOf(loo: readonly number[]): {
  acceleration: number | null;
  reason: 'degenerate-acceleration' | 'non-finite-acceleration' | null;
} {
  if (loo.length < 2) return { acceleration: null, reason: 'degenerate-acceleration' };
  if (loo.some((v) => !Number.isFinite(v))) {
    return { acceleration: null, reason: 'non-finite-acceleration' };
  }
  const m = mean(loo);
  let sum3 = 0;
  let sum2 = 0;
  for (const v of loo) {
    const d = m - v;
    sum3 += d * d * d;
    sum2 += d * d;
  }
  if (!(sum2 > 0) || !Number.isFinite(sum2)) {
    return { acceleration: null, reason: 'degenerate-acceleration' };
  }
  const a = sum3 / (6 * Math.pow(sum2, 1.5));
  if (!Number.isFinite(a)) return { acceleration: null, reason: 'non-finite-acceleration' };
  return { acceleration: a, reason: null };
}

export function computeBcaInterval(input: BcaInput): BcaResult {
  const { estimate, bootstrapValues, jackknifeValues, confidence } = input;
  const minSuccessful = input.minSuccessful ?? DEFAULT_MIN_SUCCESSFUL;
  if (!Number.isInteger(minSuccessful) || minSuccessful < 2) {
    throw new RangeError(`minSuccessful must be an integer >= 2; received ${String(minSuccessful)}`);
  }

  const nBootstrap = bootstrapValues.length;
  const nJackknife = jackknifeValues?.length ?? 0;
  const reasons: BcaRejectionReason[] = [];

  const bootstrapFinite = Number.isFinite(estimate)
    ? bootstrapValues.every((v) => Number.isFinite(v))
    : false;
  if (!bootstrapFinite) reasons.push('non-finite-bootstrap');
  if (nBootstrap < minSuccessful) reasons.push('insufficient-successful');

  let z0: number | null = null;
  if (bootstrapFinite && nBootstrap > 0) {
    let below = 0;
    for (const v of bootstrapValues) if (v < estimate) below++;
    const p0 = below / nBootstrap;
    if (p0 > 0 && p0 < 1) z0 = normalQuantile(p0);
    else reasons.push('zero-proportion');
  } else if (!bootstrapFinite) {
    // z0 is not computable from non-finite input; non-finite-bootstrap covers it.
  } else {
    reasons.push('zero-proportion');
  }

  let acceleration: number | null = null;
  if (jackknifeValues === null || jackknifeValues.length < 2) {
    reasons.push('jackknife-failure');
  } else {
    const acc = accelerationOf(jackknifeValues);
    acceleration = acc.acceleration;
    if (acc.reason !== null) reasons.push(acc.reason);
  }

  const rejected = (): BcaResult => ({
    status: 'rejected',
    nBootstrap,
    nJackknife,
    z0,
    acceleration,
    adjustedAlpha: null,
    ci: null,
    rejectionReasons: reasons,
  });

  if (reasons.length > 0) return rejected();

  // z0 and acceleration are non-null here; TypeScript needs the narrowing.
  const z0v = z0 as number;
  const av = acceleration as number;

  // Exact percentile reduction: no floating round-trip through Phi/Phi^-1.
  if (z0v === 0 && av === 0) {
    const sorted = [...bootstrapValues].sort((a, b) => a - b);
    const alpha = 1 - confidence;
    return {
      status: 'ok',
      nBootstrap,
      nJackknife,
      z0: 0,
      acceleration: 0,
      adjustedAlpha: [alpha / 2, 1 - alpha / 2],
      ci: [quantileSorted(sorted, alpha / 2), quantileSorted(sorted, 1 - alpha / 2)],
      rejectionReasons: [],
    };
  }

  const adj = bcaAdjustedQuantiles(z0v, av, confidence);
  if (!adj.ok) {
    reasons.push(adj.reason);
    return rejected();
  }

  const sorted = [...bootstrapValues].sort((a, b) => a - b);
  const lo = quantileSorted(sorted, adj.alpha1);
  const hi = quantileSorted(sorted, adj.alpha2);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    reasons.push('non-finite-interval');
    return rejected();
  }
  return {
    status: 'ok',
    nBootstrap,
    nJackknife,
    z0: z0v,
    acceleration: av,
    adjustedAlpha: [adj.alpha1, adj.alpha2],
    ci: [lo, hi],
    rejectionReasons: [],
  };
}
