import type { OdeProblem, SolverOptions, SolverResult } from '../types/solver';
import { err, type EngineResult } from '../types/errors';
import { integrateDopri5 } from './dopri5';
import { integrateRk4 } from './rk4';

const DEFAULT_RTOL = 1e-8;
const DEFAULT_ATOL = 1e-10;
const DEFAULT_MAX_STEPS = 100_000;
const DEFAULT_OUTPUT_POINTS = 201;

function linspace(a: number, b: number, n: number): number[] {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = a + ((b - a) * i) / (n - 1);
  out[n - 1] = b;
  return out;
}

function isFiniteArray(v: readonly number[]): boolean {
  return v.every((x) => Number.isFinite(x));
}

/** Unified ODE entry point. The solver only knows the RHS; y0 must be explicit. */
export function solveOde(problem: OdeProblem, options: SolverOptions): EngineResult<SolverResult> {
  const { t0, y0, params } = problem;
  if (!Number.isFinite(t0) || y0.length === 0 || !isFiniteArray(y0) || !isFiniteArray(params)) {
    return err('SOLVER_INVALID_OPTIONS', 'Problem must have finite t0, non-empty finite y0 and finite params');
  }
  if (y0.some((v) => v < 0)) {
    return err('SOLVER_INVALID_OPTIONS', 'Initial concentrations must be non-negative (zero is allowed)', {
      y0,
    });
  }

  const method = options.method ?? 'dopri5';
  const rtol = options.rtol ?? DEFAULT_RTOL;
  const atol = options.atol ?? DEFAULT_ATOL;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  if (
    !Number.isFinite(rtol) ||
    !(rtol > 0) ||
    !Number.isFinite(atol) ||
    !(atol >= 0) ||
    !(maxSteps > 0) ||
    !Number.isInteger(maxSteps)
  ) {
    return err(
      'SOLVER_INVALID_OPTIONS',
      'Require finite rtol > 0, finite atol >= 0 and positive integer maxSteps',
      { rtol, atol, maxSteps },
    );
  }

  let tEval: number[];
  if (options.tEval !== undefined) {
    tEval = options.tEval;
    if (tEval.length === 0 || !isFiniteArray(tEval)) {
      return err('SOLVER_INVALID_OPTIONS', 'tEval must be a non-empty finite array');
    }
    for (let i = 0; i < tEval.length; i++) {
      if (tEval[i] < t0 || (i > 0 && tEval[i] <= tEval[i - 1])) {
        return err('SOLVER_INVALID_OPTIONS', 'tEval must be strictly ascending and >= t0', {
          index: i,
        });
      }
    }
  } else if (options.tEnd !== undefined) {
    if (!(options.tEnd > t0)) {
      return err('SOLVER_INVALID_OPTIONS', 'tEnd must be greater than t0', { t0, tEnd: options.tEnd });
    }
    tEval = linspace(t0, options.tEnd, DEFAULT_OUTPUT_POINTS);
  } else {
    return err('SOLVER_INVALID_OPTIONS', 'Either tEnd or tEval must be provided');
  }

  if (method === 'dopri5') {
    return integrateDopri5(problem, tEval, { rtol, atol, maxSteps });
  }

  const span = tEval[tEval.length - 1] - t0;
  const fixedStep = options.fixedStep ?? span / 1000;
  if (!(fixedStep > 0) || !Number.isFinite(fixedStep)) {
    return err('SOLVER_INVALID_OPTIONS', 'fixedStep must be positive and finite', { fixedStep });
  }
  return integrateRk4(problem, tEval, fixedStep, maxSteps);
}