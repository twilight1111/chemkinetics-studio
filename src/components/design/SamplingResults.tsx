import { useMemo } from 'react';
import { Alert, Card, Descriptions, Space, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { getModel, type SamplingDesignResult } from '@/engine';
import type { SamplingSource } from '@/lib/samplingSource';
import {
  classifyBaselineScore,
  classifyOptimizedScore,
  formatConditionNumber,
  formatRatio,
  formatScore,
  improvementRatios,
  RATIO_DESCRIPTIONS,
  samplingTimeRows,
  type SamplingTimeRow,
} from '@/lib/samplingDisplay';
import SamplingTimesChart from '@/components/charts/SamplingTimesChart';
import type { SamplingTimesChartInput } from '@/components/charts/samplingChartOptions';

interface Props {
  result: SamplingDesignResult;
  /** The run's frozen source: dataset/fit references + provenance snapshot. */
  source: SamplingSource;
}

const TERMINATION_LABEL: Record<string, string> = {
  'no-improvement': '无进一步改善（有限网格上的局部收敛，非全局最优保证）',
  'max-iterations': '达到迭代上限（结果未必局部收敛）',
  'evaluation-limit': '达到评分安全上限（搜索被截断，结果未必局部收敛）',
};

function fmt(v: number | null | undefined, digits = 6): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

const timeColumns: NonNullable<TableProps<SamplingTimeRow>['columns']> = [
  { title: '#', dataIndex: 'index', key: 'index', render: (v: number) => v + 1 },
  { title: 't (s)', dataIndex: 'text', key: 't' },
  {
    title: '域外',
    dataIndex: 'outOfDomain',
    key: 'outOfDomain',
    render: (v: boolean) =>
      v ? <Tag color="orange">超出数据域（外推采样）</Tag> : <Tag color="green">数据域内</Tag>,
  },
];

interface MatrixRow {
  key: string;
  cells: number[];
}

export default function SamplingResults({ result, source }: Props) {
  const { fit, dataset, provenance } = source;
  const modelRes = getModel(fit.modelId);
  const modelName = modelRes.ok ? modelRes.value.name : fit.modelId;
  const modelSpecies = modelRes.ok ? modelRes.value.species : dataset.species;

  const optimized = classifyOptimizedScore(result.fisher);
  const baseline = classifyBaselineScore(result.baseline);
  const ratios = improvementRatios(result.improvementOverBaseline);
  const cond = formatConditionNumber(result.fisher.conditionNumber);

  const domain = useMemo<[number, number] | null>(() => {
    const first = dataset.points[0];
    const last = dataset.points[dataset.points.length - 1];
    return first && last ? [first.t, last.t] : null;
  }, [dataset]);

  const optimizedRows = useMemo(() => samplingTimeRows(result.times, domain), [result, domain]);
  const baselineRows = useMemo(
    () => samplingTimeRows(result.baseline.times, domain),
    [result, domain],
  );

  const chartInput = useMemo<SamplingTimesChartInput>(
    () => ({
      optimizedTimes: result.times,
      baselineTimes: result.baseline.times,
      dataDomain: domain,
      curve: {
        t: fit.fittedCurve.t,
        y: fit.fittedCurve.y,
        species: modelSpecies,
        label: '拟合预测（名义参数）',
      },
      timeUnit: dataset.units.time,
    }),
    [result, domain, fit, modelSpecies, dataset],
  );

  const matrixRows: MatrixRow[] = result.fisher.parameterIds.map((id, i) => ({
    key: id,
    cells: result.fisher.matrix[i] ?? [],
  }));
  const matrixColumns: NonNullable<TableProps<MatrixRow>['columns']> = [
    { title: '', dataIndex: 'key', key: 'row' },
    ...result.fisher.parameterIds.map((id, j) => ({
      title: id,
      key: id,
      render: (_: unknown, r: MatrixRow) => fmt(r.cells[j]),
    })),
  ];

  const nominalParams = Object.entries(fit.params)
    .map(([id, v]) => `${id} = ${fmt(v)}${fit.paramUnits[id] ? ` ${fit.paramUnits[id]}` : ''}`)
    .join('；');
  const icText = `t0 = ${fmt(fit.initialState.t0)} s；${Object.entries(fit.initialState.values)
    .map(([sp, v]) => `${sp}₀ = ${fmt(v)} mol/L`)
    .join('，')}`;

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      <Card size="small" title="运行溯源（启动快照，非实时 UI 状态）">
        <Descriptions
          size="small"
          column={{ xs: 1, sm: 2 }}
          items={[
            { key: 'model', label: '模型', children: `${modelName}（${fit.modelId}）` },
            { key: 'params', label: '名义参数（来自拟合）', children: nominalParams },
            { key: 'ic', label: '初始状态（fit.initialState）', children: icText },
            {
              key: 'quality',
              label: '拟合质量',
              children: (
                <Space size={4} wrap>
                  <Tag
                    color={
                      provenance.fitQualityStatus === 'ok'
                        ? 'green'
                        : provenance.fitQualityStatus === 'suspect'
                          ? 'orange'
                          : 'red'
                    }
                  >
                    {provenance.fitQualityStatus}
                  </Tag>
                  <Tag color={provenance.fitConverged ? 'green' : 'red'}>
                    {provenance.fitConverged ? '已收敛' : '未收敛'}
                  </Tag>
                  <Typography.Text type="secondary">
                    RMSE {fmt(fit.metrics.rmse)}；R² {fmt(fit.metrics.r2)}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              key: 'dataset',
              label: '数据集',
              children: (
                <Space size={4} wrap>
                  <span>
                    {dataset.name}（{dataset.id}，{dataset.source}）
                  </span>
                  {provenance.datasetSynthetic && <Tag color="orange">模拟数据，非真实实验</Tag>}
                </Space>
              ),
            },
            { key: 'fitDataset', label: '拟合来源数据集 id', children: provenance.fitDatasetId },
            {
              key: 'suspectAck',
              label: '风险确认（启动时）',
              children: provenance.suspectAcknowledged ? '已确认' : '未确认（拟合质量为 ok）',
            },
            {
              key: 'sigmaAck',
              label: 'σ 确认（启动时）',
              children: Object.entries(provenance.sigmaConfirmed)
                .map(([sp, ok]) => `${sp}: ${ok ? '已确认' : '未确认'}`)
                .join('；'),
            },
          ]}
        />
        {fit.quality.reasons.length > 0 && (
          <Typography.Paragraph type="warning" style={{ margin: '8px 0 0' }}>
            拟合质量理由：{fit.quality.reasons.join('；')}
          </Typography.Paragraph>
        )}
      </Card>

      {optimized.kind !== 'valid' && (
        <Alert
          type={optimized.kind === 'rank-deficient' ? 'warning' : 'error'}
          showIcon
          title="优化设计无有效 D-最优评分"
          description={
            optimized.kind === 'rank-deficient'
              ? `${formatScore(optimized)}：存在无信息的参数方向，行列式为零，log det F = −∞ 不是可用评分，绝不作为正常数值展示或比较。`
              : `${formatScore(optimized)}：数值分解失败，评分不可用。`
          }
        />
      )}

      <Descriptions
        size="small"
        bordered
        column={{ xs: 1, sm: 2 }}
        title="优化方案 vs 基准方案"
        items={[
          {
            key: 'optScore',
            label: '优化方案 log det F',
            children: formatScore(optimized),
          },
          {
            key: 'baseScore',
            label: '基准方案 log det F',
            children: (
              <Space size={4}>
                <span>{formatScore(baseline)}</span>
                <Typography.Text type="secondary">（基准仅提供评分有效性，引擎未提供秩信息）</Typography.Text>
              </Space>
            ),
          },
          {
            key: 'rank',
            label: '优化方案秩 / 参数数',
            children: `${result.fisher.rank} / ${result.fisher.nParameters}`,
          },
          { key: 'nMeas', label: '测量数 nMeasurements', children: result.fisher.nMeasurements },
          { key: 'cond', label: '谱条件数', children: cond.text },
          {
            key: 'ident',
            label: '局部可辨识性',
            children: result.fisher.identifiable ? (
              <Tag color="green">满秩且条件数 &lt; 1e8（局部设计诊断，非全局保证）</Tag>
            ) : (
              <Tag color="red">局部不可辨识 / 病态</Tag>
            ),
          },
        ]}
      />

      {cond.illConditioned && cond.meaning && (
        <Alert type="warning" showIcon title="设计病态 / 不可辨识警告" description={cond.meaning} />
      )}

      {ratios === null ? (
        <Alert
          type="info"
          showIcon
          title="无有效改善比值"
          description="优化或基准方案至少一方无有效 D-最优评分（improvementOverBaseline = null），不计算任何改善比值。"
        />
      ) : (
        <Card size="small" title={`相对基准的改善（ΔlogDet = ${fmt(ratios.deltaLogDet)}）`}>
          <Descriptions
            size="small"
            column={1}
            items={(
              [
                'fisherDeterminantRatio',
                'covarianceDeterminantRatio',
                'confidenceEllipsoidVolumeRatio',
              ] as const
            ).map((key) => ({
              key,
              label: `${RATIO_DESCRIPTIONS[key].label} ${RATIO_DESCRIPTIONS[key].formula}`,
              children: (
                <Space orientation="vertical" size={0}>
                  <span>{formatRatio(ratios[key])}</span>
                  <Typography.Text type="secondary">{RATIO_DESCRIPTIONS[key].meaning}</Typography.Text>
                </Space>
              ),
            }))}
          />
          <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
            三个比值含义不同，不可混用；均为局部正态近似下的设计诊断，不是真实实验改善的保证。
          </Typography.Paragraph>
        </Card>
      )}

      <Card size="small" title="优化采样时间（规范单位 s）">
        <Table<SamplingTimeRow>
          size="small"
          rowKey="index"
          columns={timeColumns}
          dataSource={optimizedRows}
          pagination={false}
        />
      </Card>
      <Card size="small" title="基准采样时间（规范单位 s）">
        <Table<SamplingTimeRow>
          size="small"
          rowKey="index"
          columns={timeColumns}
          dataSource={baselineRows}
          pagination={false}
        />
      </Card>

      <Card size="small" title="采样时间图（预测曲线不外推；超域采样明确标记）">
        <SamplingTimesChart input={chartInput} />
      </Card>

      <Card size="small" title={`Fisher 信息矩阵（参数顺序：${result.fisher.parameterIds.join(', ')}；工作空间）`}>
        <Table<MatrixRow>
          size="small"
          columns={matrixColumns}
          dataSource={matrixRows}
          pagination={false}
          scroll={{ x: 'max-content' }}
        />
      </Card>

      <Descriptions
        size="small"
        bordered
        column={{ xs: 1, sm: 2, lg: 3 }}
        title="搜索诊断（真实执行记录）"
        items={[
          { key: 'iter', label: '交换迭代数', children: result.diagnostics.iterations },
          { key: 'eval', label: '设计评分次数', children: result.diagnostics.evaluations },
          {
            key: 'term',
            label: '终止原因',
            children: TERMINATION_LABEL[result.diagnostics.termination] ?? result.diagnostics.termination,
          },
          { key: 'starts', label: '实际精化起点数', children: result.diagnostics.startsTried },
          { key: 'cand', label: '候选网格数', children: result.diagnostics.candidateCount },
          { key: 'budget', label: '采样预算', children: result.diagnostics.budget },
          {
            key: 'sep',
            label: '最小时间间隔 (s)',
            children: fmt(result.diagnostics.minTimeSeparation),
          },
          {
            key: 'range',
            label: '时间范围 (s)',
            children: `[${fmt(result.diagnostics.tRange[0])}, ${fmt(result.diagnostics.tRange[1])}]`,
          },
          {
            key: 'observed',
            label: '观测物种',
            children: result.diagnostics.observedSpecies.join(', '),
          },
          {
            key: 'free',
            label: '自由参数',
            children: result.diagnostics.parameterIds.join(', '),
          },
        ]}
      />

      {result.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="优化器警告"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          }
        />
      )}
      {result.fisher.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="Fisher 信息诊断警告"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {result.fisher.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          }
        />
      )}

      <Card size="small" title="统计假设与局限（原文）">
        <Typography.Paragraph type="secondary">{result.assumptions}</Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {result.fisher.assumptions}
        </Typography.Paragraph>
      </Card>
    </Space>
  );
}