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

/**
 * Human-readable record of the one-time conversion applied at import, from the
 * file's declared units to the canonical internal units (s / mol/L). Reuses the
 * same factor maps as the converters so the displayed relationship cannot drift
 * from the actual computation.
 */
export function describeUnitConversion(timeUnit: TimeUnit, concUnit: ConcentrationUnit): string {
  const tf = TIME_TO_SECONDS[timeUnit];
  const cf = CONC_TO_MOLAR[concUnit];
  const timePart = tf === 1 ? '时间已为 s（无需换算）' : `时间 ${timeUnit} → s（×${tf}）`;
  const concPart =
    cf === 1 ? '浓度已为 mol/L（无需换算）' : `浓度 ${concUnit} → mol/L（×${cf}）`;
  return `${timePart}；${concPart}`;
}