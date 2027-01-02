import type { FitResult } from '@/engine';

/**
 * True when the confirmed initial state equals the measured row at t0 (the
 * "prefill from first row" suggestion accepted as is): every residual at t0 is
 * then exactly zero. The fit treats the initial state as exact, so the noise of
 * that one row is missing from every reported interval.
 */
export function initialStateIsFirstObservation(fit: FitResult): boolean {
  const atStart = fit.residuals.filter((r) => r.t === fit.initialState.t0);
  return (
    atStart.some((r) => r.observed !== 0) &&
    atStart.every((r) => r.observed === fit.initialState.values[r.species])
  );
}
