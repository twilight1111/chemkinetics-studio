import type { OdeProblem, SolverResult } from '../types/solver';
import { err, ok, type EngineResult } from '../types/errors';

export interface Dopri5Settings {
  rtol: number;
  atol: number;
  maxSteps: number;
}

/**
 * Dormand–Prince 5(4) with FSAL. Output times are hit exactly by step clipping.
 * All exp-free arithmetic; divergence and step underflow are reported as errors.
 */
export function integrateDopri5(
  problem: OdeProblem,
  tEval: number[],
  settings: Dopri5Settings,
): EngineResult<SolverResult> {
  const { rhs, t0, y0, params } = problem;
  const { rtol, atol, maxSteps } = settings;
  const n = y0.length;

  const tOut: number[] = [];
  const yOut: number[][] = [];
  let outIdx = 0;
  let t = t0;
  let y = y0.slice();

  if (tEval[0] === t0) {
    tOut.push(t);
    yOut.push(y.slice());
    outIdx = 1;
  }
  if (outIdx >= tEval.length) {
    return ok({ t: tOut, y: yOut, steps: 0 });
  }

  const tLast = tEval[tEval.length - 1];
  let h = Math.min((tLast - t0) / 100, tEval[outIdx] - t);
  let k1 = rhs(t, y, params);
  let steps = 0;

  const yt = new Array<number>(n);
  const y5 = new Array<number>(n);

  while (outIdx < tEval.length) {
    if (steps >= maxSteps) {
      return err('SOLVER_MAX_STEPS', `DOPRI5 exceeded ${maxSteps} steps before t=${tEval[outIdx]}`, {
        maxSteps,
        reached: t,
      });
    }
    const tNext = tEval[outIdx];
    const clipped = t + h >= tNext;
    if (clipped) h = tNext - t;

    for (let i = 0; i < n; i++) yt[i] = y[i] + h * (k1[i] / 5);
    const k2 = rhs(t + h / 5, yt, params);

    for (let i = 0; i < n; i++) yt[i] = y[i] + h * ((3 / 40) * k1[i] + (9 / 40) * k2[i]);
    const k3 = rhs(t + (3 * h) / 10, yt, params);

    for (let i = 0; i < n; i++)
      yt[i] = y[i] + h * ((44 / 45) * k1[i] - (56 / 15) * k2[i] + (32 / 9) * k3[i]);
    const k4 = rhs(t + (4 * h) / 5, yt, params);

    for (let i = 0; i < n; i++)
      yt[i] =
        y[i] +
        h *
          ((19372 / 6561) * k1[i] -
            (25360 / 2187) * k2[i] +
            (64448 / 6561) * k3[i] -
            (212 / 729) * k4[i]);
    const k5 = rhs(t + (8 * h) / 9, yt, params);

    for (let i = 0; i < n; i++)
      yt[i] =
        y[i] +
        h *
          ((9017 / 3168) * k1[i] -
            (355 / 33) * k2[i] +
            (46732 / 5247) * k3[i] +
            (49 / 176) * k4[i] -
            (5103 / 18656) * k5[i]);
    const k6 = rhs(t + h, yt, params);

    for (let i = 0; i < n; i++)
      y5[i] =
        y[i] +
        h *
          ((35 / 384) * k1[i] +
            (500 / 1113) * k3[i] +
            (125 / 192) * k4[i] -
            (2187 / 6784) * k5[i] +
            (11 / 84) * k6[i]);
    const k7 = rhs(t + h, y5, params);

    let errNorm = 0;
    let finite = true;
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(y5[i])) finite = false;
      const e =
        h *
        ((71 / 57600) * k1[i] -
          (71 / 16695) * k3[i] +
          (71 / 1920) * k4[i] -
          (17253 / 339200) * k5[i] +
          (22 / 525) * k6[i] -
          (1 / 40) * k7[i]);
      const sc = atol + rtol * Math.max(Math.abs(y[i]), Math.abs(y5[i]));
      errNorm += (e / sc) ** 2;
    }
    errNorm = Math.sqrt(errNorm / n);
    steps++;

    if (!finite || !Number.isFinite(errNorm)) {
      return err('SOLVER_DIVERGED', `DOPRI5 produced non-finite values near t=${t + h}`, { t });
    }

    if (errNorm <= 1) {
      const tBefore = t;
      t = clipped ? tNext : t + h;
      y = y5.slice();
      k1 = k7;
      if (clipped) {
        tOut.push(t);
        yOut.push(y.slice());
        outIdx++;
      }
      if (t === tBefore) {
        // Accepted step that cannot advance t (h below its ulp): genuine
        // stagnation, distinct from a legitimately tiny clipped remainder.
        return err('SOLVER_DIVERGED', `DOPRI5 stalled near t=${t}`, { t, h });
      }
      const factor =
        errNorm === 0 ? 5 : Math.min(5, Math.max(0.2, 0.9 * Math.pow(errNorm, -0.2)));
      h *= factor;
    } else {
      h *= Math.max(0.2, 0.9 * Math.pow(errNorm, -0.2));
      // Only a rejected step can stall: h shrank, so if it is now below the
      // resolution of t the error control will never make progress. An
      // ACCEPTED clipped step always advances t to tNext (progress) even when
      // the remaining distance is ~1 ulp; treating that as divergence was a
      // false failure for smooth trajectories with sparse output times.
      if (h < 1e-14 * Math.max(1, Math.abs(t))) {
        return err('SOLVER_DIVERGED', `DOPRI5 step size underflow near t=${t}`, { t, h });
      }
    }
  }

  return ok({ t: tOut, y: yOut, steps });
}