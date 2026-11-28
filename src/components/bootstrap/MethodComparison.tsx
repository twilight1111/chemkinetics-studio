import { Alert, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import type { BootstrapResult, FitResult } from '@/engine';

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

interface Row {
  id: string;
  unit: string;
  p2se: number | null;
  p2ci: [number | null, number | null] | null;
  p3se: number | null;
  p3ci: [number, number] | null;
}

interface Props {
  fit: FitResult;
  result: BootstrapResult;
}

/**
 * Side-by-side P2 (local normal approximation, JᵀWJ information matrix,
 * Student-t 95% CI) vs P3 (global parametric bootstrap, percentile CI at the
 * configured level). The two rest on different statistical assumptions and
 * are never presented as interchangeable.
 */
export default function MethodComparison({ fit, result }: Props) {
  const executed = result.status === 'completed';
  const p3Pct = `${(result.confidence * 100).toFixed(0)}%`;
  const levelsDiffer = result.confidence !== 0.95;

  const rows: Row[] = executed
    ? result.parameters.map((p) => {
        const u = fit.uncertainty.params[p.id];
        return {
          id: p.id,
          unit: p.unit,
          p2se: u?.standardError ?? null,
          p2ci: u?.ci95 ?? null,
          p3se: p.standardError,
          p3ci: p.ci,
        };
      })
    : Object.keys(fit.params).map((id) => {
        const u = fit.uncertainty.params[id];
        return {
          id,
          unit: fit.paramUnits[id] ?? '',
          p2se: u?.standardError ?? null,
          p2ci: u?.ci95 ?? null,
          p3se: null,
          p3ci: null,
        };
      });

  const columns: NonNullable<TableProps<Row>['columns']> = [
    { title: '参数', dataIndex: 'id', key: 'id', render: (v: string, r) => `${v} (${r.unit})` },
    {
      title: 'P2 局部 SE（JᵀWJ 正态近似）',
      dataIndex: 'p2se',
      key: 'p2se',
      render: (v: number | null) => fmt(v),
    },
    {
      title: 'P2 95% CI（Student-t，固定 95%）',
      dataIndex: 'p2ci',
      key: 'p2ci',
      render: (v: [number | null, number | null] | null) => ciText(v),
    },
    {
      title: 'P3 Bootstrap SE（经验分布 SD）',
      dataIndex: 'p3se',
      key: 'p3se',
      render: (v: number | null) => (executed ? fmt(v) : '—（未执行）'),
    },
    {
      title: `P3 百分位 CI（${p3Pct}）`,
      dataIndex: 'p3ci',
      key: 'p3ci',
      render: (v: [number, number] | null) =>
        executed ? (
          v === null ? (
            <Typography.Text type="secondary">—（已抑制）</Typography.Text>
          ) : (
            <Space size={4}>
              <span>{ciText(v)}</span>
              {!result.intervalsReliable && <Tag color="red">不可靠</Tag>}
            </Space>
          )
        ) : (
          '—（未执行）'
        ),
    },
  ];

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title="两种方法依赖不同的统计假设，不可混为一谈"
        description={
          <>
            P2 是局部正态近似：由最优点处的 JᵀWJ 信息矩阵推导 SE，CI 用 Student-t
            分布（小样本感知），固定 95% 置信水平，假设模型正确且误差近似高斯。 P3 是全局参数化
            Bootstrap：以拟合预测为真值重采样噪声并重复拟合，SE 为经验分布标准差，CI
            取百分位数，不依赖局部线性化，但依赖噪声模型正确、重拟合稳定且失败抽样随机。
            {levelsDiffer && (
              <Typography.Text strong>
                {' '}
                注意：本次 P3 置信水平为 {p3Pct}，与 P2 的 95% 不同，二者区间宽度不能直接比较。
              </Typography.Text>
            )}
          </>
        }
      />
      <Table<Row>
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