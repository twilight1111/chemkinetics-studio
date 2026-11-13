import type { ConcentrationUnit, TimeUnit } from '../types/data';

const TIME_TO_SECONDS: Record<TimeUnit, number> = { s: 1, min: 60, h: 3600 };
const CONC_TO_MOLAR: Record<ConcentrationUnit, number> = { 'mol/L': 1, 'mmol/L': 1e-3 };

export function timeToSeconds(value: number, unit: TimeUnit): number {
  return value * TIME_TO_SECONDS[unit];
}

export function secondsToTime(value: number, unit: TimeUnit): number {
  return value / TIME_TO_SECONDS[unit];
}

export function concentrationToMolar(value: number, unit: ConcentrationUnit): number {
  return value * CONC_TO_MOLAR[unit];
}

export function molarToConcentration(value: number, unit: ConcentrationUnit): number {
  return value / CONC_TO_MOLAR[unit];
}