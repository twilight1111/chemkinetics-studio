import type { OdeProblem, SolverResult } from '../types/solver';
import { err, ok, type EngineResult } from '../types/errors';

/** Classic fixed-step RK4; output times are hit exactly by step clipping. */
export function integrateRk4(
  problem: OdeProblem,
  tEval: number[],
  fixedStep: number,
  maxSteps: number,
): EngineResult<SolverResult> {
  const { rhs, t0, y0, params } = problem;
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

  let steps = 0;
  const yt = new Array<number>(n);
  const yNew = new Array<number>(n);

  while (outIdx < tEval.length) {
    if (steps >= maxSteps) {
      return err('SOLVER_MAX_STEPS', `RK4 exceeded ${maxSteps} steps before t=${tEval[outIdx]}`, {
        maxSteps,
        reached: t,
      });
    }
    const tNext = tEval[outIdx];
    let h = fixedStep;
    const clipped = t + h >= tNext;
    if (clipped) h = tNext - t;

    const k1 = rhs(t, y, params);
    for (let i = 0; i < n; i++) yt[i] = y[i] + (h / 2) * k1[i];
    const k2 = rhs(t + h / 2, yt, params);
    for (let i = 0; i < n; i++) yt[i] = y[i] + (h / 2) * k2[i];
    const k3 = rhs(t + h / 2, yt, params);
    for (let i = 0; i < n; i++) yt[i] = y[i] + h * k3[i];
    const k4 = rhs(t + h, yt, params);

    let finite = true;
    for (let i = 0; i < n; i++) {
      yNew[i] = y[i] + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
      if (!Number.isFinite(yNew[i])) finite = false;
    }
    steps++;
    if (!finite) {
      return err('SOLVER_DIVERGED', `RK4 produced non-finite values near t=${t + h}`, { t });
    }

    t = clipped ? tNext : t + h;
    y = yNew.slice();
    if (clipped) {
      tOut.push(t);
      yOut.push(y.slice());
      outIdx++;
    }
  }

  return ok({ t: tOut, y: yOut, steps });
}