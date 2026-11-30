import { useMemo, useState } from 'react';
import { Alert, Card, Descriptions, Select, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { Link } from 'react-router-dom';
import { getModel, type SpeciesId } from '@/engine';
import { computePredictionBand, type PredictionBandResult } from '@/lib/predictionBand';
import { fitConfigKey, isBootstrapSourceCurrent } from '@/lib/bootstrapSource';
import PredictionBandChart from '@/components/charts/PredictionBandChart';
import { useBootstrapStore } from '@/stores/bootstrapStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';

const WALD_METHOD = 'Wald（局部正态近似 JᵀWJ）';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

function fmtCi(ci: [number | null, number | null] | null | undefined, digits = 4): string {
  if (ci === null || ci === undefined) return '—';
  const end = (v: number | null) =>
    v === null ? '浮点不可表示' : Number.isFinite(v) ? v.toPrecision(digits) : String(v);
  return `[${end(ci[0])}, ${end(ci[1])}]`;
}

interface ParamRow {
  key: string;
  id: string;
  unit: string;
  estimate: number;
  se: number | null;
  ci: [number | null, number | null] | null;
  bootSe: number | null;
  bootCi: [number, number] | null;
  bcaCi: [number, number] | null;
  bcaRejected: string | null;
}

const RELIABILITY_NOTE =
  '三种参数区间含义不同，不可混用：Wald 来自局部正态近似（JᵀWJ 信息矩阵，收敛≠可靠）；' +
  'Bootstrap Percentile 由重采样的经验分布直接取分位数（一阶精度）；' +
  'Bootstrap BCa 在百分位基础上做偏差校正与加速度校正（依赖 Jackknife 与可交换性假设）。' +
  '浓度预测带使用 Delta 方法，是 95% 逐点预测区间（Pointwise Prediction Interval），' +
  '不是同时置信带，也不与参数均值置信区间强制对应。';

export default function UncertaintyDisplayPanel() {
  const dataset = useDatasetStore((s) => s.dataset);
  const fitResult = useResultsStore((s) => s.fitResult);
  const fitDataset = useResultsStore((s) => s.fitDataset);

  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const bounds = useModelStore((s) => s.bounds);
  const weightMode = useModelStore((s) => s.weightMode);
  const speciesSigma = useModelStore((s) => s.speciesSigma);
  const fitInitialParams = useModelStore((s) => s.fitInitialParams);

  const bootStatus = useBootstrapStore((s) => s.status);
  const bootResult = useBootstrapStore((s) => s.result);
  const bootSource = useBootstrapStore((s) => s.source);

  const model = useMemo(() => {
    if (!fitResult) return null;
    const r = getModel(fitResult.modelId);
    return r.ok ? r.value : null;
  }, [fitResult]);

  const sourceMismatch = Boolean(fitResult && (!fitDataset || !dataset || fitDataset !== dataset));

  const configKey = useMemo(
    () =>
      fitConfigKey({
        modelId: selectedModelId,
        bounds,
        weightMode,
        speciesSigma,
        fitInitialParams,
        ic: fitResult ? fitResult.initialState : null,
      }),
    [selectedModelId, bounds, weightMode, speciesSigma, fitInitialParams, fitResult],
  );

  const bootstrapValid = useMemo(
    () =>
      bootStatus === 'completed' &&
      bootResult !== null &&
      bootResult.status === 'completed' &&
      isBootstrapSourceCurrent(bootSource, { dataset, fit: fitResult, configKey }),
    [bootStatus, bootResult, bootSource, dataset, fitResult, configKey],
  );
  const bootParams = useMemo(() => {
    const map = new Map<string, NonNullable<typeof bootResult>['parameters'][number]>();
    if (bootstrapValid && bootResult) for (const p of bootResult.parameters) map.set(p.id, p);
    return map;
  }, [bootstrapValid, bootResult]);

  const paramRows = useMemo<ParamRow[]>(() => {
    if (!fitResult || !model) return [];
    const rows: ParamRow[] = [];
    for (const spec of model.parameters) {
      const pu = fitResult.uncertainty.params[spec.id];
      if (!pu) continue; // fixed parameters carry no estimate uncertainty
      const boot = bootParams.get(spec.id);
      rows.push({
        key: spec.id,
        id: spec.id,
        unit: fitResult.paramUnits[spec.id] ?? spec.unit,
        estimate: fitResult.params[spec.id],
        se: pu.standardError,
        ci: pu.ci95,
        bootSe: boot?.standardError ?? null,
        bootCi: boot?.ci ?? null,
        bcaCi: boot?.bca?.ci ?? null,
        bcaRejected:
          boot?.bca && boot.bca.status === 'rejected'
            ? boot.bca.rejectionReasons.join(', ') || '拒绝'
            : null,
      });
    }
    return rows;
  }, [fitResult, model, bootParams]);

  const bcaLabel =
    bootResult?.bcaMethod === 'residual-bca'
      ? 'Bootstrap BCa（Residual）'
      : 'Bootstrap BCa（Parametric）';
  const showBca = bootstrapValid && bootResult?.bcaMethod !== undefined;
  const bootPct = bootResult ? Math.round(bootResult.confidence * 100) : 95;

  const columns = useMemo<NonNullable<TableProps<ParamRow>['columns']>>(() => {
    const cols: NonNullable<TableProps<ParamRow>['columns']> = [
      {
        title: '参数',
        dataIndex: 'id',
        key: 'id',
        render: (_: unknown, r: ParamRow) => (
          <Space size={4}>
            <span>{r.id}</span>
            <Typography.Text type="secondary">{r.unit}</Typography.Text>
          </Space>
        ),
      },
      {
        title: '估计值 θ̂',
        dataIndex: 'estimate',
        key: 'estimate',
        render: (v: number) => fmt(v),
      },
      {
        title: '标准误 SE（Wald）',
        dataIndex: 'se',
        key: 'se',
        render: (v: number | null) => fmt(v),
      },
      {
        title: 'Wald 95% CI',
        dataIndex: 'ci',
        key: 'ci',
        render: (v: [number | null, number | null] | null) => fmtCi(v),
      },
      {
        title: '方法',
        key: 'method',
        render: () => <Tag color="blue">{WALD_METHOD}</Tag>,
      },
    ];
    if (bootstrapValid) {
      cols.push(
        {
          title: 'Bootstrap 标准误',
          dataIndex: 'bootSe',
          key: 'bootSe',
          render: (v: number | null) => fmt(v),
        },
        {
          title: `Bootstrap ${bootPct}% CI（Percentile）`,
          dataIndex: 'bootCi',
          key: 'bootCi',
          render: (v: [number, number] | null) =>
            v === null ? '—（抑制，未伪造）' : fmtCi(v),
        },
      );
      if (showBca) {
        cols.push({
          title: `${bcaLabel} ${bootPct}% CI`,
          key: 'bcaCi',
          render: (_: unknown, r: ParamRow) =>
            r.bcaCi !== null ? fmtCi(r.bcaCi) : r.bcaRejected ? `拒绝（${r.bcaRejected}）` : '—',
        });
      }
    }
    return cols;
  }, [bootstrapValid, showBca, bcaLabel, bootPct]);

  const speciesOptions = model?.species ?? [];
  const [selectedSpecies, setSelectedSpecies] = useState<SpeciesId | null>(null);
  const species =
    selectedSpecies !== null && speciesOptions.includes(selectedSpecies)
      ? selectedSpecies
      : (speciesOptions[0] ?? null);

  const band = useMemo<PredictionBandResult | null>(() => {
    if (!fitResult || !species || sourceMismatch) return null;
    return computePredictionBand(fitResult, species);
  }, [fitResult, species, sourceMismatch]);

  const chartInput = useMemo(() => {
    if (!band || !band.ok || !dataset || !species) return null;
    return {
      species,
      observations: dataset.points
        .filter((p) => p.concentrations[species] !== undefined)
        .map((p) => ({ t: p.t, value: p.concentrations[species] as number })),
      band: band.points,
    };
  }, [band, dataset, species]);

  return (
    <Card size="small" title="P7 · 不确定度展示（参数置信区间 / 预测带）">
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {RELIABILITY_NOTE}
        </Typography.Paragraph>

        {!dataset && (
          <Alert type="info" showIcon title="尚未载入数据：请先在数据分析页导入 CSV 或选择示例数据" />
        )}
        {dataset && !fitResult && (
          <Alert
            type="info"
            showIcon
            title="不确定度展示需要当前数据集的一次成功拟合"
            description={
              <span>
                请先在 <Link to="/comparison">模型比较页</Link> 完成拟合，再回到本页查看参数区间与预测带。
              </span>
            }
          />
        )}
        {fitResult && sourceMismatch && (
          <Alert
            type="warning"
            showIcon
            title="无法确认当前拟合来源于当前数据集"
            description="数据切换/清除后旧拟合不可用于不确定度展示。请对当前数据集重新拟合。"
          />
        )}
        {fitResult && !sourceMismatch && fitResult.quality.status === 'suspect' && (
          <Alert
            type="warning"
            showIcon
            title="该拟合存在科学疑点（收敛 ≠ 科学可靠）"
            description={
              <Space orientation="vertical" size={2}>
                <span>{fitResult.quality.reasons.join('；')}</span>
                <span>下方参数区间与预测带仅按当前拟合如实计算，须结合疑点谨慎解释。</span>
              </Space>
            }
          />
        )}
        {fitResult && !sourceMismatch && fitResult.quality.status === 'invalid' && (
          <Alert
            type="error"
            showIcon
            title="拟合质量无效"
            description={fitResult.quality.reasons.join('；') || '科学检查未通过，区间与预测带不可信。'}
          />
        )}

        {fitResult && model && (
          <Card size="small" title="参数置信区间（Wald / Bootstrap 对照）">
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Table<ParamRow>
                size="small"
                rowKey="key"
                columns={columns}
                dataSource={paramRows}
                pagination={false}
                scroll={{ x: 'max-content' }}
              />
              {bootstrapValid && bootResult ? (
                <Space orientation="vertical" size={2} style={{ width: '100%' }}>
                  <Typography.Text type="secondary">
                    Bootstrap 对照来自当前拟合的有效 Bootstrap 结果（种子 {bootResult.seed}，
                    复制 {bootResult.nSuccessful}/{bootResult.nAttempted} 成功，
                    可靠性：<Tag color={bootResult.intervalsReliable ? 'green' : 'orange'}>
                      {bootResult.reliability.status}
                    </Tag>
                    ）。Percentile 与 BCa 是全局重采样诊断，与上面的 Wald 局部近似本质不同。
                  </Typography.Text>
                  {!bootResult.intervalsReliable && (
                    <Typography.Text type="warning">
                      Bootstrap 区间标记为不可靠或需谨慎；不得将其当作可无条件信赖的真实参数区间。
                    </Typography.Text>
                  )}
                </Space>
              ) : (
                <Typography.Text type="secondary">
                  尚未得到与当前拟合匹配的有效 Bootstrap 结果：Bootstrap 对照列不显示（不伪造）。
                  可在模型比较页运行 Bootstrap 后返回本页。
                </Typography.Text>
              )}
            </Space>
          </Card>
        )}

        {fitResult && model && !sourceMismatch && species && (
          <Card size="small" title="浓度预测带（Delta 方法，95% 逐点预测区间）">
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              <Space wrap>
                <Typography.Text>物种</Typography.Text>
                <Select
                  style={{ minWidth: 160 }}
                  value={species}
                  onChange={(v: SpeciesId) => setSelectedSpecies(v)}
                  options={speciesOptions.map((sp) => ({ label: sp, value: sp }))}
                />
                <Typography.Text type="secondary">
                  仅绘制在观测时间范围内（不外推）；区间为单点预测区间，非同时置信带。
                </Typography.Text>
              </Space>

              {band && !band.ok && (
                <Alert
                  type="error"
                  showIcon
                  title={`无法生成预测带（${band.reason}）`}
                  description={band.message}
                />
              )}

              {band && band.ok && (
                <>
                  <Descriptions
                    size="small"
                    bordered
                    column={{ xs: 1, sm: 2, lg: 3 }}
                    items={[
                      {
                        key: 'model',
                        label: '误差模型',
                        children:
                          band.noiseSource === 'ols-residual'
                            ? `OLS：σ²=s²=SSE/(n−p)（残差估计）`
                            : `WLS：σ_s²（用户声明的测量误差平方）`,
                      },
                      { key: 'nu', label: '自由度 ν=n−p', children: band.degreesOfFreedom },
                      { key: 't', label: 't₀.₉₇₅,ν 临界值', children: fmt(band.criticalValue) },
                      { key: 'var', label: '噪声方差 σ² (mol/L)²', children: fmt(band.noiseVariance, 4) },
                      { key: 'n', label: '区间采样点数', children: band.points.length },
                      { key: 'species', label: '物种', children: band.species },
                    ]}
                  />
                  {chartInput && <PredictionBandChart input={chartInput} />}
                  <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
                    {band.assumptions}
                  </Typography.Paragraph>
                </>
              )}
            </Space>
          </Card>
        )}

        {fitResult && model && (
          <Card size="small" title="可靠性说明（原文）">
            <Space orientation="vertical" size={6} style={{ width: '100%' }}>
              <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
                {fitResult.uncertainty.assumptions}
              </Typography.Paragraph>
              {fitResult.warnings.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title="拟合 / 不确定度警告"
                  description={
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {fitResult.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  }
                />
              )}
              {bootstrapValid && bootResult && (
                <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
                  Bootstrap 统计假设：{bootResult.assumptions}
                </Typography.Paragraph>
              )}
            </Space>
          </Card>
        )}
      </Space>
    </Card>
  );
}
