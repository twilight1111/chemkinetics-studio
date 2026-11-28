import type { ExperimentDataset, FitResult } from '@/engine';

export interface ProfileSource {
  dataset: ExperimentDataset;
  fit: FitResult;
  configKey: string;
  parameter: string;
  confidence: number;
  gridPoints: number;
}

export interface ProfileSourceCheck {
  dataset: ExperimentDataset | null;
  fit: FitResult | null;
  configKey: string;
  parameter: string;
  confidence: number;
  gridPoints: number;
}

export function isProfileSourceCurrent(
  source: ProfileSource | null,
  current: ProfileSourceCheck,
): boolean {
  if (!source || !current.dataset || !current.fit) return false;
  return (
    source.dataset === current.dataset &&
    source.fit === current.fit &&
    source.configKey === current.configKey &&
    source.parameter === current.parameter &&
    source.confidence === current.confidence &&
    source.gridPoints === current.gridPoints
  );
}
