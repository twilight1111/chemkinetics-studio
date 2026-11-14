import type { SpeciesId } from '../types/data';
import type { FitDiagnostics, ResidualPoint, ResidualStats } from '../types/fitting';

function statsFor(points: ResidualPoint[]): ResidualStats {
  const n = points.length;
  if (n === 0) {
    return { n: 0, sse: 0, rmse: 0, mae: 0, r2: null, mean: 0, std: 0, autocorrelationLag1: null };
  }
  let sse = 0;
  let absSum = 0;
  let sum = 0;
  let obsSum = 0;
  for (const p of points) {
    sse += p.residual * p.residual;
    absSum += Math.abs(p.residual);
    sum += p.residual;
    obsSum += p.observed;
  }
  const mean = sum / n;
  let varSum = 0;
  let sst = 0;
  const obsMean = obsSum / n;
  for (const p of points) {
    varSum += (p.residual - mean) ** 2;
    sst += (p.observed - obsMean) ** 2;
  }
  const std = n > 1 ? Math.sqrt(varSum / (n - 1)) : 0;
  const r2 = sst > 0 ? 1 - sse / sst : null;

  // Lag-1 autocorrelation in time order: detects systematic residual structure
  // that the i.i.d. Gaussian assumption (and R² alone) would hide.
  let autocorrelationLag1: number | null = null;
  if (n >= 3 && varSum > 0) {
    const ordered = [...points].sort((a, b) => a.t - b.t);
    let num = 0;
    for (let i = 0; i < n - 1; i++) {
      num += (ordered[i].residual - mean) * (ordered[i + 1].residual - mean);
    }
    autocorrelationLag1 = num / varSum;
  }

  return {
    n,
    sse,
    rmse: Math.sqrt(sse / n),
    mae: absSum / n,
    r2,
    mean,
    std,
    autocorrelationLag1,
  };
}

/**
 * Unweighted residual diagnostics (mol/L) for the pooled set and each species.
 * Per-species statistics expose error-scale differences between species that a
 * pooled RMSE would average away; they are descriptive, not a substitute for
 * the declared measurement error model used by WLS.
 */
export function computeDiagnostics(residuals: readonly ResidualPoint[]): FitDiagnostics {
  const bySpecies: Record<SpeciesId, ResidualStats> = {};
  const speciesList: SpeciesId[] = [];
  for (const r of residuals) {
    if (!speciesList.includes(r.species)) speciesList.push(r.species);
  }
  for (const sp of speciesList) {
    bySpecies[sp] = statsFor(residuals.filter((r) => r.species === sp));
  }
  return { overall: statsFor([...residuals]), bySpecies };
}