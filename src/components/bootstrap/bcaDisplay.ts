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
  'Bootstrap 复制分布来自参数化重采样（以原始拟合预测值为真值均值，按噪声模型重新抽样）。',
  '偏差校正 z₀ 由成功的参数化 Bootstrap 复制分布计算（θ* < θ̂ 的比例经 Φ⁻¹ 变换）。',
  '加速度 acceleration 由原始数据逐标量观测 Jackknife 计算（不是从 Bootstrap 复制分布获得）。',
  'Jackknife 删除单位为单个 (t, species) 标量观测：保留完整时间网格与其余观测，每条观测删除一次。',
  'BCa 对模型结构和噪声假设敏感（任一次删除重拟合失败、未收敛或触界都会拒绝 BCa）。',
  '本方法不是经典非参数 BCa，BCa 区间不是不依赖模型假设的置信区间。',
];

/** BCa disclosure for the residual bootstrap (empirical residual replication). */
export const RESIDUAL_BCA_DISCLOSURE: readonly string[] = [
  'Bootstrap 复制分布来自残差重采样（按物种分组对拟合残差中心化后，以拟合预测值为均值逐观测有放回抽取）。',
  '偏差校正 z₀ 由成功的残差 Bootstrap 复制分布计算（θ* < θ̂ 的比例经 Φ⁻¹ 变换）。',
  '加速度 acceleration 由原始数据逐标量观测 Jackknife 计算（不是从 Bootstrap 复制分布获得）。',
  'Jackknife 删除单位为单个 (t, species) 标量观测：保留完整时间网格与其余观测，每条观测删除一次。',
  'BCa 对模型结构和残差可交换性假设敏感（任一次删除重拟合失败、未收敛或触界都会拒绝 BCa）。',
  '本方法不是经典非参数 BCa，BCa 区间不是不依赖模型假设的置信区间。',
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
