import { Alert, Card, Descriptions, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import type {
  BootstrapNotExecutedReason,
  BootstrapParameterStats,
  BootstrapReliabilityReason,
  BootstrapReliabilityStatus,
  BootstrapResult,
} from '@/engine';
import {
  BCA_REJECTION_LABEL,
  JACKKNIFE_FAILURE_LABEL,
  collectRejectionReasons,
  hasRejectedBca,
} from './bcaDisplay';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

const RELIABILITY_LABEL: Record<
  BootstrapReliabilityStatus,
  { type: 'success' | 'warning' | 'error' | 'info'; text: string }
> = {
  reliable: { type: 'success', text: '区间可靠（在方法假设成立的前提下）' },
  caution: { type: 'warning', text: '存疑：区间继承原始拟合疑虑，或噪声尺度接近数值精度' },
  unreliable: { type: 'error', text: '不可靠：区间被抑制或存在严重统计风险' },
  'not-executed': { type: 'info', text: '未执行：预检拒绝，未进行任何抽样' },
};

const REASON_LABEL: Record<BootstrapReliabilityReason, string> = {
  'insufficient-successful': '成功样本数低于最低要求，百分位 CI 已被抑制（不伪造区间）',
  'low-success-rate': '成功率低于阈值：失败抽样若非随机，区间可能有偏',
  'bound-hit-risk': '参数触界率超过阈值：区间可能被参数边界截断',
  'suspect-original-fit': '原始拟合科学质量为 suspect：Bootstrap 区间继承其科学疑虑',
  'noise-scale-numerical':
    '噪声尺度处于数值精度水平（相对浓度尺度 ≤1e-8）：区间宽度反映浮点/积分/优化容差误差，不是测量不确定度',
  'noise-scale-ambiguous':
    '噪声尺度接近数值精度（相对浓度尺度 1e-8–1e-6）：无法可靠区分测量噪声与数值残差，来源与局限见警告',
  'residual-pool-small':
    '至少一个物种的残差池小于软阈值 10（仍 ≥ 硬下限 5）：经验残差分布较小，尾部分位数稳定性有限，区间可能欠/过度反映真实不确定度（区间照常计算，仅提示局限）',
  'not-executed': '预检拒绝执行，未产生任何抽样',
};

const NOT_EXECUTED_LABEL: Record<BootstrapNotExecutedReason, string> = {
  unidentifiable: '原始拟合局部不可辨识（JᵀWJ 秩/条件数不足），其最优值不是有效的重采样中心',
  'noise-scale-unavailable': '噪声尺度不可估计（观测数 n − 参数数 p ≤ 0）',
  'fit-not-converged': '原始拟合未收敛，其最优值不是有效的重采样中心',
  'fit-invalid-quality': '原始拟合科学质量 invalid（科学检查未通过），不得产生可信 Bootstrap CI',
  'noise-scale-degenerate': '噪声尺度处处为零：重采样将退化为点质量，无统计意义',
  'noise-scale-invalid': '噪声尺度非有限或为负（如 WLS 权重为零/无效）',
  'wls-not-supported':
    '残差 Bootstrap 仅支持 OLS；当前拟合为 WLS，残差不可交换。已拒绝（不静默降级），请改用 Parametric',
  'insufficient-residual-pool': '至少一个物种的有限残差数不足最小要求（5），经验残差分布样本过小',
  'residual-nonfinite': '拟合残差包含非有限值，残差池不可用',
};

const FAILURE_LABEL: Record<string, string> = {
  'not-converged': '重拟合未收敛',
  'invalid-quality': '重拟合科学质量 invalid',
  'fit-error': '重拟合引擎报错',
};

interface Props {
  result: BootstrapResult;
}

export default function BootstrapResults({ result }: Props) {
  const rel = result.reliability;
  const label = RELIABILITY_LABEL[rel.status];
  const ciPct = `${(result.confidence * 100).toFixed(0)}%`;

  const columns: NonNullable<TableProps<BootstrapParameterStats>['columns']> = [
    { title: '参数', dataIndex: 'id', key: 'id', render: (v: string, r) => `${v} (${r.unit})` },
    { title: '原始估计', dataIndex: 'estimate', key: 'estimate', render: (v: number) => fmt(v, 6) },
    { title: 'Bootstrap 均值', dataIndex: 'mean', key: 'mean', render: (v: number | null) => fmt(v) },
    { title: 'Bootstrap SE', dataIndex: 'standardError', key: 'se', render: (v: number | null) => fmt(v) },
    { title: '偏差 (均值−估计)', dataIndex: 'bias', key: 'bias', render: (v: number | null) => fmt(v) },
    {
      title: `${ciPct} 百分位 CI`,
      dataIndex: 'ci',
      key: 'ci',
      render: (v: [number, number] | null) =>
        v === null ? (
          <Typography.Text type="secondary">—（已抑制）</Typography.Text>
        ) : (
          <Space size={4}>
            <span>[{fmt(v[0])}, {fmt(v[1])}]</span>
            {!result.intervalsReliable && <Tag color="red">不可靠</Tag>}
            {result.intervalsReliable && rel.status === 'caution' && <Tag color="orange">存疑</Tag>}
          </Space>
        ),
    },
    { title: '最小值', dataIndex: 'min', key: 'min', render: (v: number | null) => fmt(v) },
    { title: '最大值', dataIndex: 'max', key: 'max', render: (v: number | null) => fmt(v) },
    {
      title: '触界比例',
      dataIndex: 'boundHitRate',
      key: 'boundHitRate',
      render: (v: number) => (
        <span>
          {(v * 100).toFixed(1)}%{v > 0.05 && <Tag color="red" style={{ marginLeft: 4 }}>触界风险</Tag>}
        </span>
      ),
    },
  ];

  const failureEntries = Object.entries(result.failureCounts);
  const jk = result.jackknife;
  const isResidual = result.method === 'residual';
  const methodLabel = isResidual
    ? 'Residual Bootstrap（残差重采样）'
    : 'Parametric Bootstrap（参数化）';
  const bcaMethodLabel = isResidual
    ? 'Residual BCa（经验残差复制 + 原始数据 Jackknife）'
    : 'Parametric BCa（参数化复制 + 原始数据 Jackknife）';
  const bcaRequested = result.bcaMethod !== undefined;
  const bcaRejected = bcaRequested && hasRejectedBca(result);
  const rejectionReasons = collectRejectionReasons(result);
  const jkFailureEntries = Object.entries(jk?.failureCounts ?? {});
  const poolEntries = Object.entries(result.residualPoolSizes ?? {});

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type={label.type}
        showIcon
        title={`Reliability：${label.text}`}
        description={
          rel.reasons.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {rel.reasons.map((r) => (
                <li key={r}>{REASON_LABEL[r]}</li>
              ))}
            </ul>
          ) : undefined
        }
      />

      {result.status === 'not-executed' ? (
        <Alert
          type="warning"
          showIcon
          title="Bootstrap 未执行（区别于抽样失败：一次抽样都未进行）"
          description={
            result.notExecutedReason ? NOT_EXECUTED_LABEL[result.notExecutedReason] : '预检拒绝执行'
          }
        />
      ) : (
        <>
          <Descriptions
            size="small"
            column={{ xs: 1, sm: 2, lg: 3 }}
            items={[
              {
                key: 'method',
                label: '方法',
                children: methodLabel,
              },
              ...(poolEntries.length > 0
                ? [
                    {
                      key: 'residual-pools',
                      label: '残差池（按物种，绝不混合）',
                      children: (
                        <Space wrap size={4}>
                          {poolEntries.map(([sp, n]) => (
                            <Tag color="blue" key={sp}>
                              {sp}: {n} 残差
                            </Tag>
                          ))}
                        </Space>
                      ),
                    },
                  ]
                : []),
              { key: 'seed', label: '随机种子', children: String(result.seed) },
              { key: 'confidence', label: 'CI 置信水平', children: ciPct },
              { key: 'requested', label: '请求抽样次数', children: result.nResamples },
              { key: 'attempted', label: '实际执行次数', children: result.nAttempted },
              {
                key: 'success',
                label: '成功 / 失败',
                children: (
                  <Space size={4}>
                    <Tag color="green">{result.nSuccessful} 成功</Tag>
                    <Tag color={result.nFailed > 0 ? 'red' : 'default'}>{result.nFailed} 失败</Tag>
                  </Space>
                ),
              },
              {
                key: 'rate',
                label: '成功率',
                children: `${(result.successRate * 100).toFixed(1)}%`,
              },
              {
                key: 'elapsed',
                label: '计算耗时',
                children: `${(result.elapsedMs / 1000).toFixed(2)} s`,
              },
              {
                key: 'failures',
                label: '失败原因分类',
                children:
                  failureEntries.length === 0 ? (
                    '无失败'
                  ) : (
                    <Space wrap size={4}>
                      {failureEntries.map(([k, n]) => (
                        <Tag color="red" key={k}>
                          {FAILURE_LABEL[k] ?? k} × {n}
                        </Tag>
                      ))}
                    </Space>
                  ),
              },
              ...(jk
                ? [
                    {
                      key: 'bca-method',
                      label: 'BCa 方法',
                      children: bcaMethodLabel,
                    },
                    {
                      key: 'jk-unit',
                      label: 'Jackknife 删除单位',
                      children: `标量 (t, species) × ${jk.nObservations}（保留完整时间网格）`,
                    },
                    {
                      key: 'jk-counts',
                      label: 'Jackknife 成功 / 失败',
                      children: (
                        <Space size={4}>
                          <Tag color="green">{jk.nSuccessful} 成功</Tag>
                          <Tag color={jk.nFailed > 0 ? 'red' : 'default'}>{jk.nFailed} 失败</Tag>
                        </Space>
                      ),
                    },
                    {
                      key: 'jk-failures',
                      label: 'Jackknife 失败分类',
                      children:
                        jkFailureEntries.length === 0 ? (
                          '无失败'
                        ) : (
                          <Space wrap size={4}>
                            {jkFailureEntries.map(([k, n]) => (
                              <Tag color="red" key={k}>
                                {JACKKNIFE_FAILURE_LABEL[k] ?? k} × {n}
                              </Tag>
                            ))}
                          </Space>
                        ),
                    },
                  ]
                : []),
            ]}
          />

          <Table<BootstrapParameterStats>
            size="small"
            rowKey="id"
            columns={columns}
            dataSource={result.parameters}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />

          {bcaRejected && (
            <Alert
              type="warning"
              showIcon
              title="BCa 已拒绝：仅该方法不可用，Percentile CI 仍然有效"
              description={
                <Space orientation="vertical" size={2}>
                  <span>
                    这不是 Bootstrap 整体失败：Percentile 区间保留且未受影响，BCa
                    不伪造端点（D8）。
                  </span>
                  {rejectionReasons.length > 0 && (
                    <span>
                      拒绝原因：{rejectionReasons.map((r) => BCA_REJECTION_LABEL[r]).join('；')}
                    </span>
                  )}
                  {jk && jk.nFailed > 0 && (
                    <span>
                      Jackknife 删除重拟合失败 {jk.nFailed} / {jk.nObservations}{' '}
                      次（分类见上方与导出的 Jackknife CSV）。
                    </span>
                  )}
                </Space>
              }
            />
          )}
          {bcaRequested && !bcaRejected && (
            <Alert
              type="success"
              showIcon
              title={`${isResidual ? 'Residual' : 'Parametric'} BCa 计算成功：所有参数的 BCa 区间均可用`}
            />
          )}

          {result.warnings.length > 0 && (
            <Alert
              type="warning"
              showIcon
              title="Bootstrap 警告"
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {result.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              }
            />
          )}
        </>
      )}

      <Card size="small" title="统计假设与局限">
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {result.assumptions}
        </Typography.Paragraph>
      </Card>
    </Space>
  );
}