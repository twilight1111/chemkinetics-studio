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
      observations: result.observations,
      evaluations: result.evaluations,
      converged: result.converged,
      residuals: result.residuals,
    },
    null,
    2,
  );
}

export function fitResidualsToCsv(result: FitResult): string {
  const metaLines = ['# time_unit=s', '# concentration_unit=mol/L', `# model=${result.modelId}`];
  const header = 't,species,observed,predicted,residual';
  const rows = result.residuals.map((r) =>
    [r.t, r.species, r.observed, r.predicted, r.residual].join(','),
  );
  return [...metaLines, header, ...rows].join('\n') + '\n';
}