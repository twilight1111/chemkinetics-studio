import {
  consecutiveFirstOrder,
  firstOrderDecay,
  generateSyntheticDataset,
  type ExperimentDataset,
  type InitialState,
  type KineticModel,
  type SyntheticOptions,
} from '@/engine';

export interface PresetDataset {
  id: string;
  label: string;
  description: string;
  modelId: string;
  dataset: ExperimentDataset;
  /** Known truth of the simulation; used by the one-click demo, never inferred from data. */
  initialState: InitialState;
  trueParams: Record<string, number>;
}

function mustGenerate(
  model: KineticModel,
  ic: InitialState,
  params: number[],
  opts: SyntheticOptions,
): ExperimentDataset {
  const res = generateSyntheticDataset(model, ic, params, opts);
  if (!res.ok) {
    throw new Error(`Preset dataset generation failed: ${res.error.message}`);
  }
  return res.value;
}

const demoGrid = Array.from({ length: 31 }, (_, i) => i * 2);
const consecGrid = Array.from({ length: 51 }, (_, i) => i * 2);

export const DEMO_INITIAL_STATE: InitialState = { t0: 0, values: { A: 1, B: 0 } };
export const DEMO_TRUE_K = 0.1;

export const DEMO_DATASET: PresetDataset = {
  id: 'demo-ab',
  label: 'A → B 模拟实验（一键演示）',
  description:
    '按 k=0.1 s⁻¹ 的 A→B 反应生成：A₀=1 mol/L，取 0–60 s，加 1% 相对高斯噪声（seed=42）。程序生成，用于演示。',
  modelId: 'first-order-decay',
  initialState: DEMO_INITIAL_STATE,
  trueParams: { k: DEMO_TRUE_K },
  dataset: mustGenerate(firstOrderDecay, DEMO_INITIAL_STATE, [DEMO_TRUE_K], {
    name: 'A→B 演示数据',
    tGrid: demoGrid,
    noiseSd: 0.01,
    seed: 42,
  }),
};

export const PRESET_DATASETS: PresetDataset[] = [
  DEMO_DATASET,
  {
    id: 'preset-ab-clean',
    label: 'A → B 无噪声数据',
    description: '同一条 A→B 反应，解析解直接采样，没有噪声。用来检验拟合能不能把 k=0.1 原样找回来。',
    modelId: 'first-order-decay',
    initialState: DEMO_INITIAL_STATE,
    trueParams: { k: DEMO_TRUE_K },
    dataset: mustGenerate(firstOrderDecay, DEMO_INITIAL_STATE, [DEMO_TRUE_K], {
      name: 'A→B 无噪声数据',
      tGrid: demoGrid,
      noiseSd: 0,
      seed: 1,
    }),
  },
  {
    id: 'preset-abc',
    label: 'A → B → C 模拟数据',
    description:
      'A→B→C 连串反应：k₁=0.1、k₂=0.05 s⁻¹，取 0–100 s，加 1% 相对噪声（seed=7）。程序生成，用于演示。',
    modelId: 'consecutive-first-order',
    initialState: { t0: 0, values: { A: 1, B: 0, C: 0 } },
    trueParams: { k1: 0.1, k2: 0.05 },
    dataset: mustGenerate(
      consecutiveFirstOrder,
      { t0: 0, values: { A: 1, B: 0, C: 0 } },
      [0.1, 0.05],
      { name: 'A→B→C 演示数据', tGrid: consecGrid, noiseSd: 0.01, seed: 7 },
    ),
  },
];