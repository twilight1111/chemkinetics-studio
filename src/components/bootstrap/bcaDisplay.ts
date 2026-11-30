import type {
  BcaRejectionReason,
  BootstrapParameterStats,
  BootstrapResult,
  FitResult,
} from '@/engine';

/**
 * UI-side mapping for the three interval methods. Percentile and BCa come from
 * the P3 bootstrap result; the Wald interval is the P2 local Student-t CI
 * (fit.uncertainty.ci95, fixed 95%). The three rest on different assumptions
 * and are never presented as interchangeable.
 */

export const BCA_DISCLOSURE: readonly string[] = [
  'Bootstrap 复制分布来自参数化重采样：把原始拟合的预测值当作真值，按噪声模型重新抽样。',
  '偏差校正 z₀ 用成功的复制分布来算：统计 θ* < θ̂ 的比例，再做 Φ⁻¹ 变换。',
  'acceleration（加速度）由原始数据上的逐点 Jackknife 算出，不从 Bootstrap 复制分布里取。',
  'Jackknife 每次只删一个 (t, species) 标量观测，完整时间网格和其余观测保留，每条观测各删一次。',
  'BCa 依赖模型结构和噪声假设：任何一次删除重拟合失败、没收敛或碰到边界，整个 BCa 都会被拒绝。',
  '本方法不是经典非参数 BCa，BCa 区间也不是不依赖模型假设的置信区间。',
];

/** BCa disclosure for the residual bootstrap (empirical residual replication). */
export const RESIDUAL_BCA_DISCLOSURE: readonly string[] = [
  'Bootstrap 复制分布来自残差重采样：按物种分组把残差中心化，再以拟合预测值为均值逐点有放回抽取。',
  '偏差校正 z₀ 用成功的残差复制分布来算：统计 θ* < θ̂ 的比例，再做 Φ⁻¹ 变换。',
  'acceleration（加速度）由原始数据上的逐点 Jackknife 算出，不从 Bootstrap 复制分布里取。',
  'Jackknife 每次只删一个 (t, species) 标量观测，完整时间网格和其余观测保留，每条观测各删一次。',
  'BCa 依赖模型结构和残差可交换性：任何一次删除重拟合失败、没收敛或碰到边界，整个 BCa 都会被拒绝。',
  '本方法不是经典非参数 BCa，BCa 区间也不是不依赖模型假设的置信区间。',
];

export const BCA_REJECTION_LABEL: Record<BcaRejectionReason, string> = {
  'insufficient-successful': '成功复制数低于最低要求',
  'non-finite-bootstrap': '估计或复制值非有限',
  'zero-proportion': 'θ* < θ̂ 比例为 0 或 1，z₀ 无定义',
  'jackknife-failure': 'Jackknife 删除重拟合失败/不可用',
  'degenerate-acceleration': '加速度退化（LOO 偏差平方和为 0）',
  'non-finite-acceleration': '加速度或 LOO 估计非有限',
  'adjusted-alpha-invalid': '调整后 α 越界或分母为 0',
  'inverted-interval': '调整后分位数倒置',
  'non-finite-interval': '区间端点非有限',
};

export const JACKKNIFE_FAILURE_LABEL: Record<string, string> = {
  'fit-error': '删除重拟合引擎报错',
  'not-converged': '删除重拟合未收敛',
  'invalid-quality': '删除重拟合科学质量 invalid',
  'bound-hit': '删除重拟合参数触界',
};

export type BcaDisplayStatus = 'ok' | 'rejected' | 'not-computed';

export interface MethodRow {
  id: string;
  unit: string;
  estimate: number;
  /** P2 local Student-t 95% CI endpoints (null where non-representable). */
  waldCi: [number | null, number | null] | null;
  percentileCi: [number, number] | null;
  bcaCi: [number, number] | null;
  bcaStatus: BcaDisplayStatus;
  z0: number | null;
  acceleration: number | null;
  adjustedAlpha: [number, number] | null;
  rejectionReasons: BcaRejectionReason[];
}

function bcaFields(p: BootstrapParameterStats): Pick<
  MethodRow,
  | 'bcaCi'
  | 'bcaStatus'
  | 'z0'
  | 'acceleration'
  | 'adjustedAlpha'
  | 'rejectionReasons'
> {
  if (p.bca === undefined) {
    return {
      bcaCi: null,
      bcaStatus: 'not-computed',
      z0: null,
      acceleration: null,
      adjustedAlpha: null,
      rejectionReasons: [],
    };
  }
  return {
    bcaCi: p.bca.ci,
    bcaStatus: p.bca.status,
    z0: p.bca.z0,
    acceleration: p.bca.acceleration,
    adjustedAlpha: p.bca.adjustedAlpha,
    rejectionReasons: p.bca.rejectionReasons,
  };
}

/** One row per free parameter: Wald (P2), percentile and BCa (P3) side by side. */
export function buildMethodRows(fit: FitResult, result: BootstrapResult): MethodRow[] {
  const waldOf = (id: string): [number | null, number | null] | null =>
    fit.uncertainty.params[id]?.ci95 ?? null;

  if (result.status !== 'completed') {
    return Object.keys(fit.params).map((id) => ({
      id,
      unit: fit.paramUnits[id] ?? '',
      estimate: fit.params[id],
      waldCi: waldOf(id),
      percentileCi: null,
      bcaCi: null,
      bcaStatus: 'not-computed',
      z0: null,
      acceleration: null,
      adjustedAlpha: null,
      rejectionReasons: [],
    }));
  }

  return result.parameters.map((p) => ({
    id: p.id,
    unit: p.unit,
    estimate: p.estimate,
    waldCi: waldOf(p.id),
    percentileCi: p.ci,
    ...bcaFields(p),
  }));
}

/** Aggregate BCa rejection reasons across parameters (deduplicated, ordered). */
export function collectRejectionReasons(result: BootstrapResult): BcaRejectionReason[] {
  const seen = new Set<BcaRejectionReason>();
  for (const p of result.parameters) {
    for (const r of p.bca?.rejectionReasons ?? []) seen.add(r);
  }
  return [...seen];
}

/** True when BCa was requested but at least one parameter's interval was rejected. */
export function hasRejectedBca(result: BootstrapResult): boolean {
  return result.parameters.some((p) => p.bca?.status === 'rejected');
}
