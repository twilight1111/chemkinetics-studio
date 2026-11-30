import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableProps } from 'antd';
import EmptyState from '@/components/ui/EmptyState';
import {
  comparisonRankingToCsv,
  comparisonResultToJson,
  getModel,
  listModels,
  type ComparisonRank,
  type ModelComparisonEntry,
  type ModelComparisonResult,
} from '@/engine';
import ConcentrationChart, { type CurveOverlay } from '@/components/charts/ConcentrationChart';
import ComparisonResidualChart, {
  type ResidualSeries,
} from '@/components/charts/ComparisonResidualChart';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import { useComparisonStore } from '@/stores/comparisonStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import {
  cancelComparison,
  disposeComparison,
  isComparisonSourceLive,
  startComparison,
} from '@/workers/comparisonManager';

function fmt(v: number | null | undefined, digits = 4): string {
  if (v === null || v === undefined) return '—';
  if (!Number.isFinite(v)) return String(v);
  return v.toPrecision(digits);
}

function fmtWeight(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(2)}%`;
}

const RANK_TAG: Record<ComparisonRank, { color: string; text: string }> = {
  trusted: { color: 'green', text: '可信' },
  warned: { color: 'orange', text: '有警告' },
  excluded: { color: 'red', text: '已排除' },
};

const PHASE_TEXT: Record<string, string> = {
  spawning: '启动计算 Worker…',
  fitting: '正在对每个候选模型独立拟合…',
};

function rankedColumns(): NonNullable<TableProps<ModelComparisonEntry>['columns']> {
  return [
    { title: '排名', dataIndex: 'rankIndex', key: 'rankIndex', render: (v: number | null) => v ?? '—' },
    {
      title: '模型',
      key: 'model',
      render: (_, r) => (
        <Space orientation="vertical" size={0}>
          <Typography.Text strong>{r.modelName}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {r.modelId}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: '状态',
      key: 'rank',
      render: (_, r) => <Tag color={RANK_TAG[r.rank].color}>{RANK_TAG[r.rank].text}</Tag>,
    },
    { title: 'n', key: 'n', render: (_, r) => r.criteria?.n ?? '—' },
    { title: 'p', key: 'p', render: (_, r) => r.criteria?.p ?? '—' },
    { title: 'K=p+1', key: 'k', render: (_, r) => r.criteria?.k ?? '—' },
    { title: 'SSE', key: 'sse', render: (_, r) => fmt(r.criteria?.sse) },
    { title: 'RMSE', key: 'rmse', render: (_, r) => fmt(r.criteria?.rmse) },
    { title: 'AIC', key: 'aic', render: (_, r) => fmt(r.criteria?.aic) },
    { title: 'AICc', key: 'aicc', render: (_, r) => fmt(r.criteria?.aicc) },
    { title: 'BIC', key: 'bic', render: (_, r) => fmt(r.criteria?.bic) },
    { title: 'ΔAIC', key: 'daic', render: (_, r) => fmt(r.deltas?.aic) },
    { title: 'ΔAICc', key: 'daicc', render: (_, r) => fmt(r.deltas?.aicc) },
    { title: 'ΔBIC', key: 'dbic', render: (_, r) => fmt(r.deltas?.bic) },
    {
      title: '权重',
      key: 'weight',
      render: (_, r) => fmtWeight(r.weight),
    },
  ];
}

const EXCLUDED_COLUMNS: NonNullable<TableProps<ModelComparisonEntry>['columns']> = [
  {
    title: '模型',
    key: 'model',
    render: (_, r) => (
      <Space orientation="vertical" size={0}>
        <Typography.Text>{r.modelName}</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {r.modelId}
        </Typography.Text>
      </Space>
    ),
  },
  { title: 'n', key: 'n', render: (_, r) => r.criteria?.n ?? '—' },
  { title: 'SSE', key: 'sse', render: (_, r) => fmt(r.criteria?.sse) },
  { title: 'AIC', key: 'aic', render: (_, r) => fmt(r.criteria?.aic) },
  { title: 'AICc', key: 'aicc', render: (_, r) => fmt(r.criteria?.aicc) },
  { title: 'BIC', key: 'bic', render: (_, r) => fmt(r.criteria?.bic) },
  {
    title: '排除原因（不参与排名与权重）',
    key: 'exclusions',
    render: (_, r) => (
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {r.exclusions.map((e, i) => (
          <li key={i}>
            <Tag color="red">{e.code}</Tag>
            {e.message}
          </li>
        ))}
      </ul>
    ),
  },
];

function buildOverlays(result: ModelComparisonResult): CurveOverlay[] {
  const overlays: CurveOverlay[] = [];
  for (const e of result.entries) {
    if (e.rank === 'excluded' || !e.fit) continue;
    const m = getModel(e.modelId);
    if (!m.ok) continue;
    overlays.push({
      t: e.fit.fittedCurve.t,
      y: e.fit.fittedCurve.y,
      species: m.value.species,
      label: e.modelName,
    });
  }
  return overlays;
}

function buildResidualSeries(result: ModelComparisonResult): ResidualSeries[] {
  return result.entries
    .filter((e) => e.rank !== 'excluded' && e.fit)
    .map((e) => ({ label: e.modelName, residuals: e.fit!.residuals }));
}

export default function MultiModelComparisonPanel() {
  const dataset = useDatasetStore((s) => s.dataset);
  const initialState = useModelStore((s) => s.initialState);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const confirmed = useModelStore((s) => s.initialState.confirmed);
  const candidateIds = useComparisonStore((s) => s.candidateIds);
  const setCandidateIds = useComparisonStore((s) => s.setCandidateIds);
  const status = useComparisonStore((s) => s.status);
  const phase = useComparisonStore((s) => s.phase);
  const result = useComparisonStore((s) => s.result);
  const error = useComparisonStore((s) => s.error);
  const startedAt = useComparisonStore((s) => s.startedAt);
  const finishedAt = useComparisonStore((s) => s.finishedAt);

  const allModels = useMemo(() => listModels(), []);
  const options = useMemo(
    () =>
      allModels.map((m) => ({
        value: m.id,
        label: `${m.name}（${m.id}）`,
      })),
    [allModels],
  );

  // Active invalidation (§6): a stale source is really cancelled (worker
  // terminated) then invalidated; the candidate selection is preserved. The
  // manager's three-layer onDone verification stays the authoritative receive
  // layer. Depending on initialState/selectedModelId catches IC edits and
  // model-identity changes that make the frozen source unattributable.
  const candidatesKey = candidateIds.join('|');
  useEffect(() => {
    const s = useComparisonStore.getState();
    if (!s.source) return;
    if (!isComparisonSourceLive()) {
      if (s.status === 'running') cancelComparison();
      useComparisonStore.getState().invalidate();
    }
  }, [dataset, initialState, selectedModelId, candidatesKey]);

  // Unmount cleanup terminates any running worker; idle-safe under StrictMode.
  useEffect(() => () => disposeComparison(), []);

  // Mount-time snapshot until the first running tick, so the start-of-run
  // elapsed time can never become negative.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status]);

  // Render-time authority: a stale completed result must not render as current
  // even before the invalidation effect runs.
  const sourceLive = isComparisonSourceLive();
  const hasConfirmedIc = confirmed && Boolean(useModelStore.getState().getConfirmedInitialState());
  const canStart = Boolean(dataset) && hasConfirmedIc && candidateIds.length >= 2 && status !== 'running';

  const onStart = () => {
    const r = startComparison();
    if (!r.ok) message.error(r.error.message);
  };

  const onExport = (format: 'json' | 'csv') => {
    const s = useComparisonStore.getState();
    if (s.status !== 'completed' || !s.result || !s.source || !isComparisonSourceLive()) {
      message.warning('比较结果已失效（数据集/初始状态/候选模型已变化），请重新运行后再导出');
      return;
    }
    if (format === 'json') {
      downloadTextFile(
        'model-comparison.json',
        comparisonResultToJson(s.result, s.source.request),
        'application/json',
      );
    } else {
      downloadTextFile(
        'model-comparison.csv',
        `\uFEFF${comparisonRankingToCsv(s.result, s.source.request)}`,
        'text/csv',
      );
    }
  };

  const trusted = result?.entries.filter((e) => e.rank === 'trusted') ?? [];
  const warned = result?.entries.filter((e) => e.rank === 'warned') ?? [];
  const excluded = result?.entries.filter((e) => e.rank === 'excluded') ?? [];
  const overlays = result ? buildOverlays(result) : [];
  const residualSeries = result ? buildResidualSeries(result) : [];

  const elapsedMs = startedAt === null ? null : Math.max(0, (finishedAt ?? now) - startedAt);

  return (
    <Card size="small" title="多模型比较（OLS，AIC/AICc/BIC）">
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          title="统计假设：残差独立同分布、同方差、高斯噪声（OLS）。"
          description={
            <span>
              每个候选模型都在<b>同一数据集、同一已确认初始状态</b>下从零独立重新拟合，
              并且必须共享<b>完全一致的有效观测集</b>（相同时间点、物种、观测值与 n）。
              信息准则使用含残差方差参数的高斯似然：<code>K = p + 1</code>（p 为自由动力学参数；
              <code>AIC = n[ln(2π)+1+ln(SSE/n)] + 2K</code>）。AICc 优先；若任一参与排名的模型
              <code>n−K−1 ≤ 0</code>，则整体回退 AIC 并给出原因。BIC 单独展示，绝不参与
              AIC/AICc 权重。信息准则的相对排名只表示在当前数据与假设下哪个模型更简约，
              <b>绝不等于模型为真的概率</b>。
            </span>
          }
        />

        {!dataset && (
          <EmptyState description="尚未载入数据，请先在「数据分析」页导入 CSV 或选择示例数据" />
        )}

        {dataset && (
          <>
            <Space wrap align="center">
              <Typography.Text>候选模型</Typography.Text>
              <Select
                mode="multiple"
                style={{ minWidth: 420, maxWidth: '100%' }}
                placeholder="选择至少 2 个候选模型"
                value={candidateIds}
                onChange={(v) => setCandidateIds(v)}
                options={options}
                optionFilterProp="label"
                disabled={status === 'running'}
              />
            </Space>
            <Space wrap size={16}>
              <Tag color={dataset ? 'green' : 'red'}>① 数据集已载入</Tag>
              <Tag color={hasConfirmedIc ? 'green' : 'red'}>
                ② 初始状态已确认{hasConfirmedIc ? '' : '（需覆盖所有候选模型物种）'}
              </Tag>
              <Tag color={candidateIds.length >= 2 ? 'green' : 'red'}>③ 至少 2 个候选模型</Tag>
              <Typography.Text type="secondary">
                未共享同一有效观测集 / 未收敛 / 质量无效 / 不可辨识 / 初始条件不一致 / WLS
                的候选会被<b>排除</b>（见下方排除原因），不参与排名与权重。
              </Typography.Text>
            </Space>
            <Space wrap>
              <Button type="primary" disabled={!canStart} onClick={onStart}>
                运行比较
              </Button>
              {status === 'running' && <Button onClick={() => cancelComparison()}>取消</Button>}
              {status === 'running' && (
                <Typography.Text type="secondary">
                  {PHASE_TEXT[phase ?? 'spawning']}
                  {elapsedMs !== null ? `（已用时 ${(elapsedMs / 1000).toFixed(1)} s）` : ''}
                </Typography.Text>
              )}
              {status === 'cancelled' && <Typography.Text type="secondary">已取消</Typography.Text>}
            </Space>
          </>
        )}

        {error && (
          <Alert type="error" showIcon title="比较失败" description={describeError(error)} />
        )}

        {result && sourceLive && (
          <>
            <Card size="small" title="比较概览">
              <Descriptions
                size="small"
                column={{ xs: 1, sm: 2, lg: 3 }}
                items={[
                  {
                    key: 'metric',
                    label: '排名准则',
                    children:
                      result.metric === 'aicc' ? (
                        <Tag color="blue">AICc</Tag>
                      ) : result.metric === 'aic' ? (
                        <Tag color="orange">AIC（回退）</Tag>
                      ) : (
                        <Tag>无可排名模型</Tag>
                      ),
                  },
                  {
                    key: 'weight',
                    label: '权重口径',
                    children: result.weightLabel ?? '—',
                  },
                  {
                    key: 'wsum',
                    label: '权重之和',
                    children: fmt(result.weightSum),
                  },
                  { key: 'n', label: '共同观测数 n', children: result.n },
                  {
                    key: 'species',
                    label: '观测物种',
                    children: result.species.join('、') || '—',
                  },
                  {
                    key: 'obs',
                    label: '有效观测集指纹',
                    children: (
                      <Typography.Text code copyable style={{ fontSize: 12 }}>
                        {result.observationFingerprint || '—'}
                      </Typography.Text>
                    ),
                  },
                ]}
              />
              {result.metricFallbackReason && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginTop: 8 }}
                  title="已回退到 AIC"
                  description={result.metricFallbackReason}
                />
              )}
              <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                {result.notes.map((n, i) => (
                  <li key={i}>
                    <Typography.Text type="secondary">{n}</Typography.Text>
                  </li>
                ))}
              </ul>
              <Space style={{ marginTop: 8 }} wrap>
                <Button size="small" onClick={() => onExport('json')}>
                  导出比较 JSON
                </Button>
                <Button size="small" onClick={() => onExport('csv')}>
                  导出排名 CSV
                </Button>
              </Space>
            </Card>

            {trusted.length > 0 && (
              <Card size="small" title="可信排名（无科学警告，参与排名）">
                <Table<ModelComparisonEntry>
                  size="small"
                  rowKey="modelId"
                  columns={rankedColumns()}
                  dataSource={trusted}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              </Card>
            )}

            {warned.length > 0 && (
              <Card size="small" title="有警告但可比较（参与排名，警告单独展示）">
                <Table<ModelComparisonEntry>
                  size="small"
                  rowKey="modelId"
                  columns={rankedColumns()}
                  dataSource={warned}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                  {warned.flatMap((e) =>
                    e.warnings.map((w, i) => (
                      <li key={`${e.modelId}-${i}`}>
                        <Tag color="orange">{e.modelName}</Tag>
                        <Typography.Text type="secondary">{w}</Typography.Text>
                      </li>
                    )),
                  )}
                </ul>
                <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
                  这些模型通过了信任门控但带有科学疑点；其排名与权重可用，但不得与「科学上已验证有效」混为一谈。
                </Typography.Paragraph>
              </Card>
            )}

            {excluded.length > 0 && (
              <Card size="small" title="已排除（不参与排名与权重）">
                <Table<ModelComparisonEntry>
                  size="small"
                  rowKey="modelId"
                  columns={EXCLUDED_COLUMNS}
                  dataSource={excluded}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              </Card>
            )}

            {trusted.length + warned.length === 0 && (
              <Alert
                type="warning"
                showIcon
                title="没有可参与排名的模型"
                description="所有候选都因未收敛、质量无效、不可辨识、观测集/初始条件不一致或 WLS 而被排除。请查看排除原因。"
              />
            )}

            {overlays.length > 0 && (
              <Card size="small" title="多模型拟合曲线与观测（颜色 + 线型区分模型，仅含可比较模型）">
                <ConcentrationChart dataset={dataset!} overlays={overlays} height={420} />
              </Card>
            )}

            {residualSeries.length > 0 && (
              <Card size="small" title="残差对比（颜色 + 标记区分模型）">
                <ComparisonResidualChart series={residualSeries} height={320} />
              </Card>
            )}
          </>
        )}

        {result && !sourceLive && (
          <Alert
            type="warning"
            showIcon
            title="比较结果已失效"
            description="数据集 / 初始状态 / 候选模型已变化，旧比较结果不再适用，请重新运行比较。"
          />
        )}
      </Space>
    </Card>
  );
}
