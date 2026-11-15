import { useMemo } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  InputNumber,
  Row,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import { Link } from 'react-router-dom';
import { fitResidualsToCsv, fitResultToJson, getModel, type FitQualityStatus, type ResidualPoint } from '@/engine';
import ConcentrationChart, { type CurveOverlay } from '@/components/charts/ConcentrationChart';
import ResidualChart from '@/components/charts/ResidualChart';
import InitialStatePanel from '@/components/InitialStatePanel';
import NotImplemented from '@/components/NotImplemented';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import { runFit } from '@/stores/actions';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

const QUALITY_LABEL: Record<FitQualityStatus, { color: string; text: string }> = {
  ok: { color: 'green', text: '科学有效' },
  suspect: { color: 'orange', text: '存疑（严重警告）' },
  invalid: { color: 'red', text: '科学检查未通过' },
};

export default function ModelComparison() {
  const dataset = useDatasetStore((s) => s.dataset);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const bounds = useModelStore((s) => s.bounds);
  const setBound = useModelStore((s) => s.setBound);
  const confirmed = useModelStore((s) => s.initialState.confirmed);
  const fitResult = useResultsStore((s) => s.fitResult);
  const fitError = useResultsStore((s) => s.fitError);

  const modelRes = getModel(selectedModelId);
  const model = modelRes.ok ? modelRes.value : null;
  const fittable = selectedModelId === 'first-order-decay';
  const canFit = Boolean(dataset) && fittable && confirmed;

  const overlay = useMemo<CurveOverlay | null>(
    () =>
      fitResult && model
        ? {
            t: fitResult.fittedCurve.t,
            y: fitResult.fittedCurve.y,
            species: model.species,
            label: '拟合',
          }
        : null,
    [fitResult, model],
  );

  const residualColumns: NonNullable<TableProps<ResidualPoint>['columns']> = [
    { title: 't (s)', dataIndex: 't', key: 't', render: (v: number) => v.toPrecision(6) },
    { title: '物种', dataIndex: 'species', key: 'species' },
    {
      title: '观测值 (mol/L)',
      dataIndex: 'observed',
      key: 'observed',
      render: (v: number) => v.toPrecision(6),
    },
    {
      title: '预测值 (mol/L)',
      dataIndex: 'predicted',
      key: 'predicted',
      render: (v: number) => v.toPrecision(6),
    },
    {
      title: '残差 (mol/L)',
      dataIndex: 'residual',
      key: 'residual',
      render: (v: number) => v.toPrecision(4),
    },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        P1-D：A → B 单参数（k）有界最小二乘拟合。预测由 DOPRI5
        从已确认初始状态数值积分得到；统计假设：观测噪声独立、等权（A 与 B
        同权），AIC/AICc/BIC 基于高斯似然。注意：内置模拟数据使用相对噪声（σ
        正比于浓度），与等权最小二乘的同方差绝对误差假设不一致——低浓度点被相对高权重，
        估计仍一致但非最优加权，解释 RMSE/AIC 时需谨慎。数据对 k
        无辨识能力时（A₀=0、仅初始时刻观测等）会显式拒绝拟合；收敛不代表可辨识。
        多参数拟合与多模型比较（一致观测集 + 可辨识性诊断）见阶段 2。
      </Typography.Paragraph>

      {!dataset && (
        <Empty
          description={
            <>
              尚未载入数据，请先前往 <Link to="/analysis">数据分析</Link> 导入 CSV
              或选择示例数据
            </>
          }
        />
      )}

      {dataset && model && (
        <>
          <Card size="small" title="拟合配置">
            <Space orientation="vertical" style={{ width: '100%' }}>
              <Space wrap>
                <Typography.Text>数据集：{dataset.name}</Typography.Text>
                {dataset.synthetic && <Tag color="purple">模拟数据</Tag>}
                <Typography.Text>模型：{model.name}</Typography.Text>
              </Space>
              {fittable ? (
                <Space wrap>
                  {model.parameters.map((p) => {
                    const [lo, hi] = bounds[p.id] ?? [p.lower, p.upper];
                    return (
                      <Space key={p.id} wrap>
                        <Typography.Text>{p.label} 下界</Typography.Text>
                        <InputNumber
                          value={lo}
                          onChange={(v) => v !== null && setBound(p.id, [v, hi])}
                        />
                        <Typography.Text>上界</Typography.Text>
                        <InputNumber
                          value={hi}
                          onChange={(v) => v !== null && setBound(p.id, [lo, v])}
                        />
                        <Typography.Text type="secondary">
                          单位 {p.unit}（默认 [{p.lower}, {p.upper}]）
                        </Typography.Text>
                      </Space>
                    );
                  })}
                </Space>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  title="A → B → C 的拟合入口未实现（阶段 2：多参数反演）；其求解预览可在数据分析页使用。"
                />
              )}
              <Space wrap>
                <Button type="primary" disabled={!canFit} onClick={runFit}>
                  运行拟合
                </Button>
                {!confirmed && (
                  <Typography.Text type="warning">需先在下方确认初始状态</Typography.Text>
                )}
              </Space>
            </Space>
          </Card>

          <InitialStatePanel model={model} />

          {fitError && (
            <Alert type="error" showIcon title="拟合失败" description={describeError(fitError)} />
          )}

          {fitResult && (
            <>
              <Card size="small" title="拟合结果">
                {fitResult.quality.status === 'invalid' && (
                  <Alert
                    type="error"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title="科学有效性检查未通过：即使优化器收敛，该结果也不是可信估计"
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {fitResult.quality.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    }
                  />
                )}
                {fitResult.warnings.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title="拟合结果存在科学性问题（收敛不代表正确）"
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {fitResult.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    }
                  />
                )}
                <Descriptions
                  size="small"
                  column={{ xs: 1, sm: 2, lg: 3 }}
                  items={[
                    {
                      key: 'ic',
                      label: '拟合所用初始状态',
                      children: (
                        <Typography.Text>
                          {`t₀=${fitResult.initialState.t0} s；` +
                            Object.entries(fitResult.initialState.values)
                              .map(([sp, v]) => `${sp}₀=${v}`)
                              .join('，') +
                            ' mol/L'}
                        </Typography.Text>
                      ),
                    },
                    {
                      key: 'k',
                      label: `k（${fitResult.paramUnits.k}）`,
                      children: (
                        <Typography.Text strong>{fitResult.params.k.toPrecision(8)}</Typography.Text>
                      ),
                    },
                    {
                      key: 'converged',
                      label: '优化器收敛',
                      children: fitResult.converged ? (
                        <Tag color="green">已收敛</Tag>
                      ) : (
                        <Tag color="red">未收敛（结果仅供参考）</Tag>
                      ),
                    },
                    {
                      key: 'quality',
                      label: '科学质量',
                      children: (
                        <Tag color={QUALITY_LABEL[fitResult.quality.status].color}>
                          {QUALITY_LABEL[fitResult.quality.status].text}
                        </Tag>
                      ),
                    },
                    {
                      key: 'trustworthy',
                      label: '可信估计',
                      children: fitResult.quality.trustworthy ? (
                        <Tag color="green">是</Tag>
                      ) : (
                        <Tag color="red">否（不可作为可信估计）</Tag>
                      ),
                    },
                    { key: 'rmse', label: 'RMSE (mol/L)', children: fmt(fitResult.metrics.rmse) },
                    { key: 'sse', label: 'SSE', children: fmt(fitResult.metrics.sse) },
                    { key: 'r2', label: 'R²', children: fmt(fitResult.metrics.r2) },
                    { key: 'aic', label: 'AIC', children: fmt(fitResult.metrics.aic) },
                    { key: 'aicc', label: 'AICc', children: fmt(fitResult.metrics.aicc) },
                    { key: 'bic', label: 'BIC', children: fmt(fitResult.metrics.bic) },
                    {
                      key: 'np',
                      label: '观测数 n / 参数数 p',
                      children: `${fitResult.metrics.n} / ${fitResult.metrics.p}`,
                    },
                    {
                      key: 'missing',
                      label: '缺失剔除（显式计数）',
                      children: fitResult.observations.excludedMissing,
                    },
                    { key: 'evals', label: '目标函数评估次数', children: fitResult.evaluations },
                    {
                      key: 'bounds',
                      label: '使用边界',
                      children: `[${fitResult.boundsUsed.k[0]}, ${fitResult.boundsUsed.k[1]}]`,
                    },
                  ]}
                />
                <Space style={{ marginTop: 12 }} wrap>
                  <Button
                    size="small"
                    onClick={() =>
                      downloadTextFile(
                        'fit-result.json',
                        fitResultToJson(fitResult, dataset),
                        'application/json',
                      )
                    }
                  >
                    导出结果 JSON
                  </Button>
                  <Button
                    size="small"
                    onClick={() =>
                      downloadTextFile(
                        'fit-residuals.csv',
                        `\uFEFF${fitResidualsToCsv(fitResult)}`,
                        'text/csv',
                      )
                    }
                  >
                    导出残差 CSV
                  </Button>
                </Space>
              </Card>

              <Card size="small" title="拟合曲线与观测">
                <ConcentrationChart dataset={dataset} overlay={overlay} />
              </Card>

              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <Card size="small" title="残差图">
                    <ResidualChart residuals={fitResult.residuals} />
                  </Card>
                </Col>
                <Col xs={24} lg={12}>
                  <Card size="small" title="残差表">
                    <Table<ResidualPoint>
                      size="small"
                      rowKey={(r) => `${r.t}-${r.species}`}
                      columns={residualColumns}
                      dataSource={fitResult.residuals}
                      pagination={{ pageSize: 8, showTotal: (t) => `共 ${t} 条残差` }}
                      scroll={{ x: 'max-content' }}
                    />
                  </Card>
                </Col>
              </Row>
            </>
          )}
        </>
      )}

      <NotImplemented feature="多参数拟合与多模型比较（一致观测集 + 可辨识性诊断）" phase={2} />
      <NotImplemented feature="Bootstrap 不确定度（参数 CI、预测带）" phase={3} />
    </Space>
  );
}