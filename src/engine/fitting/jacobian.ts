import { solveOde } from '../solver';
import type { KineticModel } from '../types/model';

/** Parameter sensitivity dy_i/dparam_j at elapsed time t (rows: species, cols: params). */
export type JacobianFn = (
  t: number,
  y0: readonly number[],
  params: readonly number[],
) => number[][];

/**
 * Relative central-difference step. The absolute floor keeps the perturbed
 * difference f(p+h)-f(p-h) above double-precision roundoff (~eps*|y|) for
 * near-zero parameters; truncation error O(h^2) stays negligible for the
 * smooth exponential kinetics here.
 */
const REL_STEP = 1e-6;
const ABS_STEP_FLOOR = 1e-8;

function evaluate(
  model: KineticModel,
  t: number,
  y0: readonly number[],
  params: readonly number[],
  t0: number,
): number[] | null {
  if (model.analytical) return model.analytical(t, y0, params);
  const res = solveOde(
    { rhs: model.rhs, t0, y0: [...y0], params: [...params] },
    { method: 'dopri5', tEval: [t0 + t], rtol: 1e-12, atol: 1e-14 },
  );
  return res.ok ? res.value.y[0] : null;
}

/**
 * Central-difference parameter sensitivity. Uses the exact solution when the
 * model provides one, otherwise integrates the ODE. At t = 0 the solution
 * equals y0 for every parameter, so the sensitivity is exactly zero.
 * A failed perturbed solve yields NaN entries (callers must check finiteness).
 */
export function numericalJacobian(
  model: KineticModel,
  t: number,
  y0: readonly number[],
  params: readonly number[],
  t0 = 0,
): number[][] {
  const nSpecies = model.species.length;
  const nParams = model.parameters.length;
  const zero = Array.from({ length: nSpecies }, () => new Array<number>(nParams).fill(0));
  if (t === 0) return zero;

  const plus: (number[] | null)[] = [];
  const minus: (number[] | null)[] = [];
  const steps: number[] = [];
  for (let j = 0; j < nParams; j++) {
    const h = Math.max(Math.abs(params[j]) * REL_STEP, ABS_STEP_FLOOR);
    steps.push(h);
    const pPlus = [...params];
    const pMinus = [...params];
    pPlus[j] += h;
    pMinus[j] -= h;
    plus.push(evaluate(model, t, y0, pPlus, t0));
    minus.push(evaluate(model, t, y0, pMinus, t0));
  }

  const out = zero;
  for (let j = 0; j < nParams; j++) {
    const yp = plus[j];
    const ym = minus[j];
    for (let i = 0; i < nSpecies; i++) {
      out[i][j] = yp && ym ? (yp[i] - ym[i]) / (2 * steps[j]) : Number.NaN;
    }
  }
  return out;
}

/** Analytical model Jacobian when declared, numerical central differences otherwise. */
export function modelJacobian(model: KineticModel): JacobianFn {
  if (model.jacobian) return model.jacobian;
  return (t, y0, params) => numericalJacobian(model, t, y0, params);
}