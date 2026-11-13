import type { DataPoint, ExperimentDataset, InitialState } from '../types/data';
import type { KineticModel } from '../types/model';
import { err, ok, type EngineResult } from '../types/errors';
import { gaussian, mulberry32 } from '../random/mulberry32';
import { solveOde } from '../solver';
import { validateInitialState } from './validate';

export interface SyntheticOptions {
  name: string;
  /** Elapsed-time grid since t0 (seconds), ascending, >= 2 entries. */
  tGrid: number[];
  noiseSd: number;
  /** true (default): sd relative to |clean value|; false: absolute mol/L (clamped at 0). */
  relativeNoise?: boolean;
  seed: number;
}

/**
 * Simulated demo data: numerical solution + seeded Gaussian noise.
 * Always flagged synthetic: true so the UI can label it prominently.
 */
export function generateSyntheticDataset(
  model: KineticModel,
  initialState: InitialState,
  params: number[],
  opts: SyntheticOptions,
): EngineResult<ExperimentDataset> {
  const icCheck = validateInitialState(model, initialState);
  if (!icCheck.ok) return { ok: false, error: icCheck.error };
  if (opts.tGrid.length < 2) {
    return err('DATA_EMPTY', 'Synthetic time grid needs at least 2 entries');
  }
  const relative = opts.relativeNoise ?? true;
  const y0 = model.species.map((s) => initialState.values[s]);
  const tEval = opts.tGrid.map((dt) => initialState.t0 + dt);
  const solved = solveOde(
    { rhs: model.rhs, t0: initialState.t0, y0, params },
    { method: 'dopri5', tEval, rtol: 1e-10, atol: 1e-12 },
  );
  if (!solved.ok) return { ok: false, error: solved.error };

  const rng = mulberry32(opts.seed);
  const points: DataPoint[] = solved.value.t.map((t, i) => {
    const concentrations: DataPoint['concentrations'] = {};
    model.species.forEach((sp, j) => {
      const clean = solved.value.y[i][j];
      const sd = relative ? opts.noiseSd * Math.abs(clean) : opts.noiseSd;
      const noisy = clean + gaussian(rng) * sd;
      concentrations[sp] = relative ? noisy : Math.max(0, noisy);
    });
    return { t, concentrations };
  });

  return ok({
    id: `synthetic-${model.id}-${opts.seed}`,
    name: opts.name,
    source: 'preset',
    synthetic: true,
    species: model.species.slice(),
    points,
    units: { time: 's', concentration: 'mol/L' },
    meta: {
      model: model.id,
      seed: opts.seed,
      noiseSd: opts.noiseSd,
      relativeNoise: relative ? 'true' : 'false',
      t0: initialState.t0,
      params: params.join(' '),
    },
  });
}