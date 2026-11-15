import { err, ok, type EngineResult } from '../types/errors';
import type { SpeciesId } from '../types/data';
import type { SpeciesErrorModel, WeightConfig } from '../types/fitting';

export const DEFAULT_RELATIVE_FLOOR = 1e-12;

export interface ResolvedWeights {
  mode: 'ols' | 'wls';
  bySpecies: Record<SpeciesId, SpeciesErrorModel>;
  /** Key `${t}|${species}` -> explicit weight. */
  byObservation: Map<string, number>;
  relativeFloor: number;
}

/**
 * Structural validation of the user weight configuration. Measurement error
 * (sigma) must be user-declared, positive and finite; it is never inferred
 * from residuals. Unknown species, duplicate observation weights and invalid
 * numbers are rejected with FIT_WEIGHTS_INVALID.
 */
export function resolveWeights(
  config: WeightConfig | undefined,
  modelSpecies: readonly SpeciesId[],
): EngineResult<ResolvedWeights> {
  if (config === undefined) {
    return ok({
      mode: 'ols',
      bySpecies: {},
      byObservation: new Map(),
      relativeFloor: DEFAULT_RELATIVE_FLOOR,
    });
  }
  if (config.mode !== 'ols' && config.mode !== 'wls') {
    return err('FIT_WEIGHTS_INVALID', "weights.mode must be 'ols' or 'wls'", {
      mode: config.mode,
    });
  }
  const relativeFloor = config.relativeFloor ?? DEFAULT_RELATIVE_FLOOR;
  if (!Number.isFinite(relativeFloor) || relativeFloor <= 0) {
    return err('FIT_WEIGHTS_INVALID', 'weights.relativeFloor must be finite and > 0', {
      relativeFloor,
    });
  }

  const bySpecies: Record<SpeciesId, SpeciesErrorModel> = {};
  if (config.bySpecies !== undefined) {
    for (const [sp, em] of Object.entries(config.bySpecies)) {
      if (!modelSpecies.includes(sp)) {
        return err('FIT_WEIGHTS_INVALID', `weights.bySpecies references unknown species "${sp}"`, {
          species: sp,
          modelSpecies: [...modelSpecies],
        });
      }
      if (em.kind === 'absolute') {
        if (!Number.isFinite(em.sigma) || em.sigma <= 0) {
          return err(
            'FIT_WEIGHTS_INVALID',
            `Absolute sigma for species "${sp}" must be finite and > 0 (mol/L)`,
            { species: sp, sigma: em.sigma },
          );
        }
      } else if (em.kind === 'relative') {
        if (!Number.isFinite(em.relSigma) || em.relSigma <= 0) {
          return err(
            'FIT_WEIGHTS_INVALID',
            `Relative relSigma for species "${sp}" must be finite and > 0`,
            { species: sp, relSigma: em.relSigma },
          );
        }
      } else {
        return err('FIT_WEIGHTS_INVALID', `Unknown error model kind for species "${sp}"`, {
          species: sp,
          kind: (em as { kind: unknown }).kind,
        });
      }
      bySpecies[sp] = em;
    }
  }

  const byObservation = new Map<string, number>();
  if (config.byObservation !== undefined) {
    for (const ow of config.byObservation) {
      if (!Number.isFinite(ow.t)) {
        return err('FIT_WEIGHTS_INVALID', 'Observation weight t must be finite', { t: ow.t });
      }
      if (!modelSpecies.includes(ow.species)) {
        return err(
          'FIT_WEIGHTS_INVALID',
          `weights.byObservation references unknown species "${ow.species}"`,
          { species: ow.species, modelSpecies: [...modelSpecies] },
        );
      }
      if (!Number.isFinite(ow.weight) || ow.weight <= 0) {
        return err(
          'FIT_WEIGHTS_INVALID',
          `Observation weight for ${ow.species} at t=${ow.t} must be finite and > 0`,
          { t: ow.t, species: ow.species, weight: ow.weight },
        );
      }
      const key = `${ow.t}|${ow.species}`;
      if (byObservation.has(key)) {
        return err('FIT_WEIGHTS_INVALID', `Duplicate observation weight for ${ow.species} at t=${ow.t}`, {
          t: ow.t,
          species: ow.species,
        });
      }
      byObservation.set(key, ow.weight);
    }
  }

  return ok({ mode: config.mode, bySpecies, byObservation, relativeFloor });
}

export interface ObservationLike {
  t: number;
  species: SpeciesId;
  observed: number;
}

export interface ObservationWeight {
  /** Effective measurement sigma (mol/L); 1 for OLS unit weights. */
  sigma: number;
  /** w = 1/sigma^2. */
  weight: number;
}

/**
 * Per-observation weights for the objective SSE_w = sum w*(obs-pred)^2.
 * Relative sigma uses the observed concentration (weights fixed by data, not
 * by the current parameter iterate): sigma_i = max(relSigma*|obs_i|, floor).
 * Explicit byObservation weights override the species error model.
 */
export function buildObservationWeights(
  resolved: ResolvedWeights,
  observations: readonly ObservationLike[],
): EngineResult<ObservationWeight[]> {
  if (resolved.mode === 'ols') {
    return ok(observations.map(() => ({ sigma: 1, weight: 1 })));
  }
  const out: ObservationWeight[] = [];
  for (const ob of observations) {
    const explicit = resolved.byObservation.get(`${ob.t}|${ob.species}`);
    if (explicit !== undefined) {
      out.push({ sigma: 1 / Math.sqrt(explicit), weight: explicit });
      continue;
    }
    const em = resolved.bySpecies[ob.species];
    if (em === undefined) {
      return err(
        'FIT_WEIGHTS_INVALID',
        `No error model or explicit weight for species "${ob.species}" at t=${ob.t}`,
        { species: ob.species, t: ob.t },
      );
    }
    const sigma =
      em.kind === 'absolute'
        ? em.sigma
        : Math.max(em.relSigma * Math.abs(ob.observed), resolved.relativeFloor);
    out.push({ sigma, weight: 1 / (sigma * sigma) });
  }
  return ok(out);
}