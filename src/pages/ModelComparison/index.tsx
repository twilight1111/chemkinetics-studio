import { useMemo, useRef } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  InputNumber,
  Radio,
  Row,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import { Link } from 'react-router-dom';
import { CircleCheckIcon, PlayIcon, type PlayIconHandle } from 'lucide-animated';
import {
  fitResidualsToCsv,
  fitResultToJson,
  getModel,
  type FitQualityStatus,
  type ResidualPoint,
  type ResidualStats,
} from '@/engine';
import ConcentrationChart, { type CurveOverlay } from '@/components/charts/ConcentrationChart';
import ResidualChart from '@/components/charts/ResidualChart';
import ResidualVsPredictedChart from '@/components/charts/ResidualVsPredictedChart';
import InitialStatePanel from '@/components/InitialStatePanel';
import EmptyState from '@/components/ui/EmptyState';
import BootstrapPanel from '@/components/bootstrap/BootstrapPanel';
import ProfileLikelihoodPanel from '@/components/profile/ProfileLikelihoodPanel';
import MultiModelComparisonPanel from '@/components/comparison/MultiModelComparisonPanel';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import { initialStateIsFirstObservation } from '@/lib/initialStateSource';
import { runFit } from '@/stores/actions';
import { useDatasetStore } from '@/stores/datasetStore';
import { DEFAULT_SIGMA, useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

/**
 * A null endpoint means "finite in exact arithmetic, not representable as a
 * double" (lower underflow / upper overflow). It is shown explicitly rather
 * than as 0/Infinity or clipped to the parameter bounds.
 */
function ciText(ci: [number | null, number | null] | null): string {
  if (!ci) return '—';
  const lo = ci[0] === null ? '下溢' : fmt(ci[0]);
  const hi = ci[1] === null ? '上溢' : fmt(ci[1]);
  return `[${lo}, ${hi}]`;
}

const QUALITY_LABEL: Record<FitQualityStatus, { color: string; text: string }> = {
  ok: { color: 'green', text: '科学有效' },
  suspect: { color: 'orange', text: '存疑（严重警告）' },
  invalid: { color: 'red', text: '科学检查未通过' },
};

const TERMINATION_LABEL: Record<string, string> = {
  converged: '已收敛',
  'max-iterations': '达到迭代上限',
  'max-evaluations': '达到评估预算上限',
  stalled: '停滞（目标无法继续下降）',
};

interface ParamRow {
  id: string;
  label: string;
  unit: string;
  estimate: number;
  se: number | null;
  ci: [number | null, number | null] | null;
  bounds: [number, number];
}

interface DiagnosticsRow {
  key: string;
  label: string;
  stats: ResidualStats;
}

export default function ModelComparison() {
  const dataset = useDatasetStore((s) => s.dataset);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const bounds = useModelStore((s) => s.bounds);
  const setBound = useModelStore((s) => s.setBound);
  const fitInitialParams = useModelStore((s) => s.fitInitialParams);
  const setFitInitialParam = useModelStore((s) => s.setFitInitialParam);
  const weightMode = useModelStore((s) => s.weightMode);
  const setWeightMode = useModelStore((s) => s.setWeightMode);
  const speciesSigma = useModelStore((s) => s.speciesSigma);
  const setSpeciesSigma = useModelStore((s) => s.setSpeciesSigma);
  const confirmed = useModelStore((s) => s.initialState.confirmed);
  const fitResult = useResultsStore((s) => s.fitResult);
  const fitError = useResultsStore((s) => s.fitError);
  const fitIcon = useRef<PlayIconHandle>(null);

  const modelRes = getModel(selectedModelId);
  const model = modelRes.ok ? modelRes.value : null;
  const canFit = Boolean(dataset) && Boolean(model) && confirmed;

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

  const paramRows = useMemo<ParamRow[]>(() => {
    if (!fitResult || !model) return [];
    return model.parameters.map((p) => {
      const u = fitResult.uncertainty.params[p.id];
      return {
        id: p.id,
        label: p.label,
        unit: p.unit,
        estimate: fitResult.params[p.id],
        se: u?.standardError ?? null,
        ci: u?.ci95 ?? null,
        bounds: fitResult.boundsUsed[p.id],
      };
    });
  }, [fitResult, model]);

  const diagnosticsRows = useMemo<DiagnosticsRow[]>(() => {
    if (!fitResult) return [];
    return [
      { key: '__overall', label: '总体（合并）', stats: fitResult.diagnostics.overall },
      ...Object.entries(fitResult.diagnostics.bySpecies).map(([sp, stats]) => ({
        key: sp,
        label: sp,
        stats,
      })),
    ];
  }, [fitResult]);

  const correlationText = useMemo(() => {
    if (!fitResult) return '';
    const corr = fitResult.uncertainty.correlation;
    const ids = Object.keys(corr);
    const pairs: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const v = corr[ids[i]][ids[j]];
        pairs.push(`ρ(${ids[i]}, ${ids[j]}) = ${v === null ? '—' : fmt(v, 3)}`);
      }
    }
    return pairs.length > 0 ? pairs.join('，') : '单参数模型，无配对相关性';
  }, [fitResult]);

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

  const paramColumns: NonNullable<TableProps<ParamRow>['columns']> = [
    { title: '参数', dataIndex: 'label', key: 'label' },
    {
      title: '估计值',
      dataIndex: 'estimate',
      key: 'estimate',
      render: (v: number, r) => `${v.toPrecision(8)} ${r.unit}`,
    },
    { title: '标准误 SE', dataIndex: 'se', key: 'se', render: (v: number | null) => fmt(v) },
    {
      title: '95% CI',
      dataIndex: 'ci',
      key: 'ci',
      render: (v: [number | null, number | null] | null) => ciText(v),
    },
    {
      title: '使用边界',
      dataIndex: 'bounds',
      key: 'bounds',
      render: (v: [number, number]) => `[${v[0]}, ${v[1]}]`,
    },
  ];

  const diagnosticsColumns: NonNullable<TableProps<DiagnosticsRow>['columns']> = [
    { title: '物种', dataIndex: 'label', key: 'label' },
    { title: 'n', key: 'n', render: (_, r) => r.stats.n },
    { title: 'SSE', key: 'sse', render: (_, r) => fmt(r.stats.sse) },
    { title: 'RMSE', key: 'rmse', render: (_, r) => fmt(r.stats.rmse) },
    { title: 'MAE', key: 'mae', render: (_, r) => fmt(r.stats.mae) },
    { title: 'R²', key: 'r2', render: (_, r) => fmt(r.stats.r2) },
    { title: '残差均值', key: 'mean', render: (_, r) => fmt(r.stats.mean) },
    { title: '残差标准差', key: 'std', render: (_, r) => fmt(r.stats.std) },
    { title: '自相关 lag-1', key: 'ac', render: (_, r) => fmt(r.stats.autocorrelationLag1) },
  ];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <div className="ck-intro">
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          拟合在这一页完成：A→B 和 A→B→C 都在有界范围内做最小二乘，默认 OLS 等权，也可以按物种声明测量误差改走 WLS。A→B 用 Brent 搜索；多参数模型用对数参数化的 LM 从多个起点求解，避开坏解。预测曲线由 DOPRI5 从你确认的初始状态积分得到。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ margin: '6px 0 0' }}>
          结果里有标准误、95% 置信区间、条件数和分物种残差。注意：优化器收敛只说明它停了，不说明解可信。警告、残差结构和可辨识性要一起看；R² 高也可能是模型选错了。
        </Typography.Paragraph>
      </div>

      {!dataset && (
        <EmptyState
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
                      <Typography.Text>初值猜测</Typography.Text>
                      <InputNumber
                        value={fitInitialParams[p.id] ?? p.initial}
                        min={lo}
                        max={hi}
                        step={0.01}
                        onChange={(v) => v !== null && setFitInitialParam(p.id, v)}
                      />
                      <Typography.Text type="secondary">
                        单位 {p.unit}（默认 [{p.lower}, {p.upper}]）
                      </Typography.Text>
                    </Space>
                  );
                })}
              </Space>
              <Typography.Text type="secondary">
                「初值猜测」只是优化器的起点，和数据分析页预览曲线的参数互不影响。A→B 用 Brent
                自己找区间，不用这个值；多参数模型会从它出发。超出上下界会直接报 PARAM_OUT_OF_BOUNDS。
              </Typography.Text>
              <Space wrap>
                <Typography.Text>加权模式</Typography.Text>
                <Radio.Group
                  optionType="button"
                  value={weightMode}
                  onChange={(e) => setWeightMode(e.target.value as 'ols' | 'wls')}
                  options={[
                    { label: 'OLS（等权）', value: 'ols' },
                    { label: 'WLS（测量误差加权）', value: 'wls' },
                  ]}
                />
              </Space>
              {weightMode === 'wls' && (
                <Space wrap>
                  {model.species
                    .filter((sp) => dataset.species.includes(sp))
                    .map((sp) => (
                      <Space key={sp}>
                        <Typography.Text>{sp} 测量 σ (mol/L)</Typography.Text>
                        <InputNumber
                          min={1e-12}
                          step={0.001}
                          value={speciesSigma[sp] ?? DEFAULT_SIGMA}
                          onChange={(v) => v !== null && v > 0 && setSpeciesSigma(sp, v)}
                        />
                      </Space>
                    ))}
                  <Typography.Text type="secondary">
                    σ 填仪器规格或先验估计，各物种可以不同；填 0 或负数会报错。
                  </Typography.Text>
                </Space>
              )}
              <Space wrap>
                <Button
                  type="primary"
                  disabled={!canFit}
                  icon={<PlayIcon ref={fitIcon} size={15} animateOnHover={false} />}
                  onMouseEnter={() => fitIcon.current?.startAnimation()}
                  onMouseLeave={() => fitIcon.current?.stopAnimation()}
                  onClick={runFit}
                >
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
                    title="科学检查没通过：优化器虽然停了，这组参数不能当可信估计用"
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
                    title="结果有科学性问题，别只看收敛状态"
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
                      key: 'converged',
                      label: '优化器收敛',
                      children: fitResult.converged ? (
                        <Tag color="green">
                          <CircleCheckIcon
                            size={13}
                            style={{ display: 'inline-flex', verticalAlign: '-2px', marginRight: 4 }}
                          />
                          已收敛
                        </Tag>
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
                    {
                      key: 'optimizer',
                      label: '优化器 / 终止原因',
                      children:
                        `${fitResult.optimization.method.toUpperCase()} · ` +
                        `${TERMINATION_LABEL[fitResult.optimization.termination] ?? fitResult.optimization.termination} · ` +
                        `迭代 ${fitResult.optimization.iterations} · 起点 ${fitResult.optimization.starts}`,
                    },
                    {
                      key: 'weights',
                      label: '加权模式 / 目标值',
                      children:
                        `${fitResult.weightMode.toUpperCase()} · ` +
                        `SSE_w=${fmt(fitResult.objectiveValue)}`,
                    },
                    {
                      key: 'identifiable',
                      label: '可辨识性（JᵀWJ）',
                      children: (
                        <Space wrap>
                          {fitResult.uncertainty.identifiable ? (
                            <Tag color="green">局部可辨识</Tag>
                          ) : (
                            <Tag color="red">不可辨识 / 信息不足</Tag>
                          )}
                          <Typography.Text type="secondary">
                            {`κ=${Number.isFinite(fitResult.uncertainty.conditionNumber) ? fmt(fitResult.uncertainty.conditionNumber, 3) : '∞（奇异）'}，秩 ${fitResult.uncertainty.rank}/${fitResult.uncertainty.nFree}`}
                          </Typography.Text>
                        </Space>
                      ),
                    },
                    {
                      key: 'correlation',
                      label: '参数相关性 ρ（局部近似）',
                      children: (
                        <Typography.Text type="secondary">{correlationText}</Typography.Text>
                      ),
                    },
                    { key: 'rmse', label: 'RMSE (mol/L)', children: fmt(fitResult.metrics.rmse) },
                    { key: 'sse', label: 'SSE（未加权）', children: fmt(fitResult.metrics.sse) },
                    { key: 'mae', label: 'MAE (mol/L)', children: fmt(fitResult.metrics.mae) },
                    { key: 'r2', label: 'R²', children: fmt(fitResult.metrics.r2) },
                    { key: 'aic', label: 'AIC', children: fmt(fitResult.metrics.aic) },
                    { key: 'aicc', label: 'AICc', children: fmt(fitResult.metrics.aicc) },
                    { key: 'bic', label: 'BIC', children: fmt(fitResult.metrics.bic) },
                    {
                      key: 'np',
                      label: '观测数 n / 自由参数数 p',
                      children: `${fitResult.metrics.n} / ${fitResult.metrics.p}`,
                    },
                    {
                      key: 'missing',
                      label: '缺失剔除（显式计数）',
                      children: fitResult.observations.excludedMissing,
                    },
                    { key: 'evals', label: '目标函数评估次数', children: fitResult.evaluations },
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

              <Card size="small" title="参数估计与不确定度">
                {initialStateIsFirstObservation(fitResult) && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title="初始状态和首行观测完全相同，置信区间可能偏窄"
                    description="拟合把初始状态当作精确值，首行测量的误差没有算进标准误和置信区间，也会使参数估计产生偏差。如果初始浓度是由配制或称量得到的，可以忽略这条提示；如果是直接取自首行测量，请换成更可靠的数值再拟合。"
                  />
                )}
                <Table<ParamRow>
                  size="small"
                  rowKey="id"
                  columns={paramColumns}
                  dataSource={paramRows}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
                <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
                  {fitResult.uncertainty.assumptions}
                </Typography.Paragraph>
              </Card>

              <Card size="small" title="残差诊断（分物种，未加权，mol/L）">
                <Table<DiagnosticsRow>
                  size="small"
                  rowKey="key"
                  columns={diagnosticsColumns}
                  dataSource={diagnosticsRows}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
                <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
                  残差均值明显偏离 0，多半是模型有偏差；lag-1 自相关明显为正，说明误差不独立或模型没选对。
                  R² 再高也替代不了这两项检查。
                </Typography.Paragraph>
              </Card>

              <Card size="small" title="拟合曲线与观测">
                <ConcentrationChart dataset={dataset} overlay={overlay} />
              </Card>

              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <Card size="small" title="残差-时间图">
                    <ResidualChart residuals={fitResult.residuals} />
                  </Card>
                </Col>
                <Col xs={24} lg={12}>
                  <Card size="small" title="残差-预测值图">
                    <ResidualVsPredictedChart residuals={fitResult.residuals} />
                  </Card>
                </Col>
              </Row>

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
            </>
          )}
        </>
      )}

      <MultiModelComparisonPanel />
      <BootstrapPanel />
      <ProfileLikelihoodPanel />
    </Space>
  );
}