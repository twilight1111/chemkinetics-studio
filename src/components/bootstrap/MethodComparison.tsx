import { Alert, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import type { BootstrapResult, FitResult } from '@/engine';
import { BCA_REJECTION_LABEL, buildMethodRows, type MethodRow } from './bcaDisplay';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

function ciText(ci: readonly [number | null, number | null] | null): string {
  if (!ci) return '—';
  const lo = ci[0] === null ? '下溢' : fmt(ci[0]);
  const hi = ci[1] === null ? '上溢' : fmt(ci[1]);
  return `[${lo}, ${hi}]`;
}

interface Props {
  fit: FitResult;
  result: BootstrapResult;
}

/**
 * Side-by-side comparison of three intervals with different assumptions:
 *   Wald      — P2 local normal approximation (JᵀWJ, Student-t, fixed 95%)
 *   Percentile — P3 global parametric bootstrap, percentile CI
 *   BCa       — P3 parametric bootstrap + original-data jackknife acceleration
 * BCa diagnostics (z0, acceleration, adjusted alpha) and its rejection state
 * are shown per parameter. A rejected BCa never hides or alters the percentile
 * interval, and is never rendered as an overall bootstrap failure.
 */
export default function MethodComparison({ fit, result }: Props) {
  const executed = result.status === 'completed';
  const isResidual = result.method === 'residual';
  const bcaRequested = result.bcaMethod !== undefined;
  const bcaLabel = isResidual ? 'Residual BCa' : 'Parametric BCa';
  const p3Pct = `${(result.confidence * 100).toFixed(0)}%`;
  const levelsDiffer = result.confidence !== 0.95;
  const rows = buildMethodRows(fit, result);

  const columns: NonNullable<TableProps<MethodRow>['columns']> = [
    { title: '参数', dataIndex: 'id', key: 'id', render: (v: string, r) => `${v} (${r.unit})` },
    {
      title: '点估计',
      dataIndex: 'estimate',
      key: 'estimate',
      render: (v: number) => fmt(v, 6),
    },
    {
      title: 'Wald 95% CI（P2 局部 Student-t）',
      dataIndex: 'waldCi',
      key: 'waldCi',
      render: (v: [number | null, number | null] | null) => ciText(v),
    },
    {
      title: `Percentile CI（P3，${p3Pct}）`,
      dataIndex: 'percentileCi',
      key: 'percentileCi',
      render: (v: [number, number] | null) => {
        if (!executed) return '—（未执行）';
        if (v === null) return <Typography.Text type="secondary">—（已抑制）</Typography.Text>;
        return (
          <Space size={4}>
            <span>{ciText(v)}</span>
            {!result.intervalsReliable && <Tag color="red">不可靠</Tag>}
          </Space>
        );
      },
    },
    {
      title: `${bcaLabel} CI（P3，${p3Pct}）`,
      dataIndex: 'bcaCi',
      key: 'bcaCi',
      render: (_v: [number, number] | null, r) => {
        if (!executed) return '—（未执行）';
        if (!bcaRequested) return <Typography.Text type="secondary">—（未启用）</Typography.Text>;
        if (r.bcaStatus === 'not-computed') return '—';
        if (r.bcaStatus === 'rejected') return <Tag color="orange">已拒绝（保留 Percentile）</Tag>;
        return <span>{ciText(r.bcaCi)}</span>;
      },
    },
    {
      title: 'BCa z₀',
      dataIndex: 'z0',
      key: 'z0',
      render: (v: number | null) => (bcaRequested ? fmt(v) : '—'),
    },
    {
      title: 'BCa 加速度 a',
      dataIndex: 'acceleration',
      key: 'acceleration',
      render: (v: number | null) => (bcaRequested ? fmt(v) : '—'),
    },
    {
      title: 'BCa 调整 α₁ / α₂',
      dataIndex: 'adjustedAlpha',
      key: 'adjustedAlpha',
      render: (v: [number, number] | null) =>
        bcaRequested && v !== null ? `${fmt(v[0])} / ${fmt(v[1])}` : '—',
    },
    {
      title: 'BCa 状态',
      dataIndex: 'bcaStatus',
      key: 'bcaStatus',
      render: (v: MethodRow['bcaStatus']) => {
        if (!bcaRequested) return <Tag>未启用</Tag>;
        if (v === 'ok') return <Tag color="green">成功</Tag>;
        if (v === 'rejected') return <Tag color="orange">拒绝</Tag>;
        return <Tag>—</Tag>;
      },
    },
    {
      title: 'BCa 拒绝原因',
      dataIndex: 'rejectionReasons',
      key: 'rejectionReasons',
      render: (v: MethodRow['rejectionReasons']) =>
        v.length === 0 ? '—' : v.map((r) => BCA_REJECTION_LABEL[r]).join('；'),
    },
  ];

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title="三种置信区间依赖不同的统计假设，不可混为一谈"
        description={
          <>
            Wald 是 P2 局部正态近似：由最优点处 JᵀWJ 信息矩阵推导 SE，CI 用 Student-t
            分布，固定 95%，假设模型正确且误差近似高斯。Percentile 是 P3 全局
            {isResidual ? '残差' : '参数化'} Bootstrap：以拟合预测值为均值
            {isResidual ? '按物种重采样中心化残差' : '按噪声模型重采样噪声'}并重复拟合，端点取成功复制的百分位数。
            {bcaLabel} 在 Percentile 基础上用同一复制分布估计偏差校正 z₀，并用原始数据逐
            (t, species) 观测 Jackknife 估计加速度 a，属混合方法；它不是经典非参数 BCa。
            BCa 被拒绝时仅表示该方法不可用，Percentile 区间照常保留。
            {levelsDiffer && (
              <Typography.Text strong>
                {' '}
                注意：本次 P3 置信水平为 {p3Pct}，与 Wald 的 95% 不同，区间宽度不能直接比较。
              </Typography.Text>
            )}
          </>
        }
      />
      <Table<MethodRow>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 'max-content' }}
      />
    </Space>
  );
}