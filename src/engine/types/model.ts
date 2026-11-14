import type { SpeciesId } from './data';

export interface ParameterSpec {
  id: string;
  label: string;
  /** e.g. 's⁻¹' for first-order rate constants */
  unit: string;
  initial: number;
  lower: number;
  upper: number;
  fixed?: boolean;
  logScale?: boolean;
}

/** State vector y follows model.species order; params follows model.parameters order. */
export type RhsFunction = (
  t: number,
  y: readonly number[],
  params: readonly number[],
) => number[];

export interface KineticModel {
  id: string;
  name: string;
  description: string;
  species: SpeciesId[];
  parameters: ParameterSpec[];
  rhs: RhsFunction;
  /** Exact solution when available; used for validation and synthetic data. */
  analytical?: (t: number, y0: readonly number[], params: readonly number[]) => number[];
  /**
   * Parameter sensitivity of the exact solution, dy_i/dparam_j, evaluated at
   * elapsed time t since the initial state (same convention as `analytical`).
   * Rows follow species order, columns follow parameters order. When absent,
   * the fitter falls back to central differences (see fitting/jacobian.ts).
   */
  jacobian?: (t: number, y0: readonly number[], params: readonly number[]) => number[][];
}