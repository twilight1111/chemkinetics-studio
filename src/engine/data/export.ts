import type { ExperimentDataset } from '../types/data';
import type { FitResult } from '../types/fitting';

/** Canonical units (s, mol/L) with '#' metadata comments; re-importable. */
export function datasetToCsv(ds: ExperimentDataset): string {
  const metaLines = [
    `# name=${ds.name}`,
    '# time_unit=s',
    '# concentration_unit=mol/L',
    `# source=${ds.source}`,
    `# synthetic=${ds.synthetic}`,
    `# exportedAt=${new Date().toISOString()}`,
  ];
  const header = ['time', ...ds.species].join(',');
  const rows = ds.points.map((p) =>
    [
      String(p.t),
      ...ds.species.map((s) => {
        const v = p.concentrations[s];
        return v === undefined ? '' : String(v);
      }),
    ].join(','),
  );
  return [...metaLines, header, ...rows].join('\n') + '\n';
}

export function fitResultToJson(result: FitResult, dataset: ExperimentDataset): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      dataset: {
        id: dataset.id,
        name: dataset.name,
        synthetic: dataset.synthetic,
        species: dataset.species,
        units: dataset.units,
      },
      modelId: result.modelId,
      initialState: result.initialState,
      boundsUsed: result.boundsUsed,
      params: result.params,
      paramUnits: result.paramUnits,
      metrics: result.metrics,
      diagnostics: result.diagnostics,
      uncertainty: result.uncertainty,
      optimization: result.optimization,
      observations: result.observations,
      evaluations: result.evaluations,
      converged: result.converged,
      quality: result.quality,
      weightMode: result.weightMode,
      weightsUsed: result.weightsUsed,
      objectiveValue: result.objectiveValue,
      warnings: result.warnings,
      residuals: result.residuals,
    },
    null,
    2,
  );
}

export function fitResidualsToCsv(result: FitResult): string {
  // Provenance: the predictions honour the confirmed initial state (independent
  // of the data by design), so the export records the IC, fitted parameter and
  // metrics that produced every row. This makes the file self-auditable instead
  // of leaving the reader to guess which initial state was used.
  const corr = result.uncertainty.correlation;
  const corrIds = Object.keys(corr);
  const corrLines: string[] = [];
  for (let i = 0; i < corrIds.length; i++) {
    for (let j = i + 1; j < corrIds.length; j++) {
      const v = corr[corrIds[i]][corrIds[j]];
      corrLines.push(`# corr_${corrIds[i]}_${corrIds[j]}=${v === null ? 'null' : v}`);
    }
  }
  const metaLines = [
    '# time_unit=s',
    '# concentration_unit=mol/L',
    `# model=${result.modelId}`,
    `# initial_t0=${result.initialState.t0}`,
    ...Object.entries(result.initialState.values).map(([sp, v]) => `# initial_${sp}=${v}`),
    ...Object.entries(result.params).map(([p, v]) => `# param_${p}=${v}`),
    `# converged=${result.converged}`,
    `# quality_status=${result.quality.status}`,
    `# quality_trustworthy=${result.quality.trustworthy}`,
    `# weight_mode=${result.weightMode}`,
    `# objective_value=${result.objectiveValue}`,
    `# sse=${result.metrics.sse}`,
    `# rmse=${result.metrics.rmse}`,
    `# r2=${result.metrics.r2}`,
    `# n=${result.metrics.n}`,
    ...corrLines,
    ...result.warnings.map((w, i) => `# warning_${i}=${w}`),
  ];
  const header = 't,species,observed,predicted,residual';
  const rows = result.residuals.map((r) =>
    [r.t, r.species, r.observed, r.predicted, r.residual].join(','),
  );
  return [...metaLines, header, ...rows].join('\n') + '\n';
}