import {
  validateInitialState,
  type InitialState,
  type KineticModel,
  type SpeciesId,
} from '@/engine';

/**
 * Raw editable initial-state input. `null` means an empty field; negative or
 * non-finite numbers are preserved as typed so validation can reject them
 * rather than silently coercing to 0. This is a suggestion/draft, distinct from
 * a formally confirmed InitialState (which only ever holds valid numbers).
 */
export interface InitialStateDraftInput {
  t0: number | null;
  values: Record<SpeciesId, number | null>;
}

export interface DraftFieldErrors {
  t0: string | null;
  values: Record<SpeciesId, string | null>;
}

export interface DraftValidation {
  valid: boolean;
  errors: DraftFieldErrors;
  /** Validated InitialState (numbers) when valid; null otherwise. */
  ic: InitialState | null;
}

/**
 * Unified initial-state validation entry. The same finite / non-negative /
 * present rules apply to t0 and to every model species, regardless of whether
 * the dataset happens to contain that species' observation column. The engine
 * validateInitialState remains the authoritative scientific gate.
 */
export function validateInitialStateDraft(
  model: KineticModel,
  draft: InitialStateDraftInput,
): DraftValidation {
  const errors: DraftFieldErrors = { t0: null, values: {} };

  if (draft.t0 === null || draft.t0 === undefined) {
    errors.t0 = 't₀ 不能为空';
  } else if (!Number.isFinite(draft.t0)) {
    errors.t0 = 't₀ 必须是有限数值';
  } else if (draft.t0 < 0) {
    errors.t0 = 't₀ 不能为负';
  }

  const values: Record<SpeciesId, number> = {};
  for (const sp of model.species) {
    const v = draft.values[sp];
    if (v === null || v === undefined) {
      errors.values[sp] = `${sp}₀ 不能为空`;
    } else if (!Number.isFinite(v)) {
      errors.values[sp] = `${sp}₀ 必须是有限数值`;
    } else if (v < 0) {
      errors.values[sp] = `${sp}₀ 不能为负`;
    } else {
      errors.values[sp] = null;
      values[sp] = v;
    }
  }

  const valid = errors.t0 === null && model.species.every((sp) => errors.values[sp] === null);
  if (!valid) return { valid: false, errors, ic: null };

  const ic: InitialState = { t0: draft.t0 as number, values };
  const res = validateInitialState(model, ic);
  if (!res.ok) return { valid: false, errors, ic: null };
  return { valid: true, errors, ic };
}