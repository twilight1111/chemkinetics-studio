import type { KineticModel } from '../types/model';
import { err, ok, type EngineResult } from '../types/errors';
import { firstOrderDecay } from './firstOrderDecay';
import { consecutiveFirstOrder } from './consecutiveFirstOrder';
import { reversibleFirstOrder } from './reversibleFirstOrder';
import { parallelFirstOrder } from './parallelFirstOrder';
import { secondOrderDecay } from './secondOrderDecay';
import { bimolecularSecondOrder } from './bimolecularSecondOrder';
import { reversibleBimolecular } from './reversibleBimolecular';

const MODELS: KineticModel[] = [
  firstOrderDecay,
  consecutiveFirstOrder,
  reversibleFirstOrder,
  parallelFirstOrder,
  secondOrderDecay,
  bimolecularSecondOrder,
  reversibleBimolecular,
];

export function listModels(): KineticModel[] {
  return MODELS.slice();
}

export function getModel(id: string): EngineResult<KineticModel> {
  const model = MODELS.find((m) => m.id === id);
  if (!model) {
    return err('MODEL_UNKNOWN', `Unknown model id: ${id}`, { id });
  }
  return ok(model);
}