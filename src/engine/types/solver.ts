import type { RhsFunction } from './model';

export interface OdeProblem {
  rhs: RhsFunction;
  t0: number;
  y0: number[];
  params: number[];
}

export interface SolverOptions {
  method?: 'rk4' | 'dopri5';
  tEnd?: number;
  /** Output times, ascending; the integrator lands on them exactly. */
  tEval?: number[];
  rtol?: number;
  atol?: number;
  fixedStep?: number;
  maxSteps?: number;
}

export interface SolverResult {
  t: number[];
  /** y[timeIndex][speciesIndex] */
  y: number[][];
  steps: number;
}