import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  InputNumber,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { TableProps } from 'antd';
import {
  getModel,
  type ProfileLikelihoodPoint,
  type ProfileLikelihoodResult,
} from '@/engine';
import ProfileLikelihoodChart from '@/components/charts/ProfileLikelihoodChart';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import { fitConfigKey } from '@/lib/bootstrapSource';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useProfileStore } from '@/stores/profileStore';
import { useResultsStore } from '@/stores/resultsStore';
import {
  cancelProfile,
  disposeProfile,
  isProfileSourceLive,
  startProfile,
} from '@/workers/profileManager';

const INTERVAL_LABEL: Record<ProfileLikelihoodResult['intervalStatus'], string> = {
  closed: '完整括定',
  'bound-limited': '触及参数边界',
  unbracketed: '网格未能括定',
  disconnected: '多段不连通区间',
  incomplete: '结果不完整',
  unavailable: '不可用',
};

function fmt(value: number | null | undefined, digits = 5): string {
  if (value === null || value === undefined) return '—';
  if (!Number.isFinite(value)) return String(value);
  return value.toPrecision(digits);
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function resultCsv(result: ProfileLikelihoodResult): string {
  const header = [
    'parameter',
    'value',
    'objective_value',
    'likelihood_ratio',
    'status',
    'converged',
    'iterations',
    'termination',
    'failure_code',
  ];
  const rows = result.points.map((point) => [
    result.parameter,
    point.value,
    point.objectiveValue,
    point.likelihoodRatio,
    point.status,
    point.converged,
    point.iterations,
    point.termination,
    point.failureCode,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export default function ProfileLikelihoodPanel() {
  const dataset = useDatasetStore((state) => state.dataset);
  const fitResult = useResultsStore((state) => state.fitResult);
  const selectedModelId = useModelStore((state) => state.selectedModelId);
  const bounds = useModelStore((state) => state.bounds);
  const weightMode = useModelStore((state) => state.weightMode);
  const speciesSigma = useModelStore((state) => state.speciesSigma);
  const fitInitialParams = useModelStore((state) => state.fitInitialParams);

  const status = useProfileStore((state) => state.status);
  const progress = useProfileStore((state) => state.progress);
  const result = useProfileStore((state) => state.result);
  const error = useProfileStore((state) => state.error);
  const config = useProfileStore((state) => state.config);
  const setConfig = useProfileStore((state) => state.setConfig);
  const startedAt = useProfileStore((state) => state.startedAt);
  const finishedAt = useProfileStore((state) => state.finishedAt);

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

  const modelRes = fitResult ? getModel(fitResult.modelId) : null;
  const model = modelRes?.ok ? modelRes.value : null;
  const freeParameters = useMemo(
    () =>
      model && fitResult
        ? model.parameters.filter((spec) =>
            Object.prototype.hasOwnProperty.call(fitResult.uncertainty.params, spec.id),
          )
        : [],
    [model, fitResult],
  );
  const freeParameterIds = useMemo(
    () => freeParameters.map((parameter) => parameter.id),
    [freeParameters],
  );

  useEffect(() => {
    if (freeParameterIds.length > 0 && !freeParameterIds.includes(config.parameter)) {
      setConfig({ parameter: freeParameterIds[0] });
    }
  }, [freeParameterIds, config.parameter, setConfig]);

  useEffect(() => {
    const state = useProfileStore.getState();
    if (!state.source) return;
    if (!isProfileSourceLive()) {
      if (state.status === 'running') cancelProfile();
      useProfileStore.getState().invalidate();
    }
  }, [
    dataset,
    fitResult,
    configKey,
    config.parameter,
    config.confidence,
    config.gridPoints,
  ]);

  useEffect(() => () => disposeProfile(), []);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status]);

  const canStart =
    Boolean(dataset) &&
    Boolean(fitResult?.converged) &&
    freeParameters.some((p) => p.id === config.parameter) &&
    status !== 'running';
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;
  const elapsedMs =
    startedAt === null ? 0 : Math.max(0, (finishedAt ?? now) - startedAt);

  const onStart = () => {
    const started = startProfile();
    if (!started.ok) message.error(describeError(started.error));
  };

  const columns: NonNullable<TableProps<ProfileLikelihoodPoint>['columns']> = [
    {
      title: `${result?.parameter ?? '参数'} 固定值`,
      dataIndex: 'value',
      key: 'value',
      render: (value: number) => fmt(value, 7),
    },
    {
      title: '剖面目标函数',
      dataIndex: 'objectiveValue',
      key: 'objective',
      render: (value: number | null) => fmt(value, 7),
    },
    {
      title: 'LR 统计量',
      dataIndex: 'likelihoodRatio',
      key: 'lr',
      render: (value: number | null) => fmt(value, 6),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (value: ProfileLikelihoodPoint['status']) =>
        value === 'success' ? <Tag color="success">成功</Tag> : <Tag color="error">失败</Tag>,
    },
    {
      title: '终止原因',
      dataIndex: 'termination',
      key: 'termination',
      render: (value: string | null) => value ?? '—',
    },
    {
      title: '错误码',
      dataIndex: 'failureCode',
      key: 'failureCode',
      render: (value: string | null) => value ?? '—',
    },
  ];

  return (
    <Card size="small" title="P6-2 · Profile Likelihood（剖面似然）">
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          固定一个目标参数，在每个网格点重新优化其余自由参数。OLS 使用
          LR = n·ln(SSE_profile/SSE_min)；WLS 使用 LR = Q_profile − Q_min。
          置信区间由 χ²(1) 阈值确定，不依赖局部 Wald 正态近似。剖面扫描仍受模型、
          高斯误差假设、拟合边界及数值优化收敛情况影响。
        </Typography.Paragraph>

        {!dataset && <Alert type="info" showIcon title="请先载入实验数据集" />}
        {dataset && !fitResult && (
          <Alert type="info" showIcon title="Profile Likelihood 需要当前数据集的一次成功拟合结果" />
        )}
        {fitResult && !fitResult.converged && (
          <Alert type="warning" showIcon title="当前拟合未收敛，不能作为剖面似然基准；请重新拟合" />
        )}

        <Space wrap>
          <Typography.Text>目标参数</Typography.Text>
          <Select
            style={{ minWidth: 150 }}
            value={config.parameter || undefined}
            disabled={status === 'running' || freeParameters.length === 0}
            placeholder="选择自由参数"
            onChange={(parameter) => setConfig({ parameter })}
            options={freeParameters.map((parameter) => ({
              label: `${parameter.label} · ${parameter.id} (${parameter.unit})`,
              value: parameter.id,
            }))}
          />
          <Typography.Text>置信水平</Typography.Text>
          <Select
            style={{ width: 100 }}
            value={config.confidence}
            disabled={status === 'running'}
            onChange={(confidence) => setConfig({ confidence })}
            options={[
              { label: '90%', value: 0.9 },
              { label: '95%', value: 0.95 },
              { label: '99%', value: 0.99 },
            ]}
          />
          <Typography.Text>初始网格点数</Typography.Text>
          <InputNumber
            min={9}
            max={201}
            step={8}
            precision={0}
            value={config.gridPoints}
            disabled={status === 'running'}
            onChange={(gridPoints) => gridPoints !== null && setConfig({ gridPoints })}
          />
        </Space>

        <Space wrap>
          <Button type="primary" disabled={!canStart} onClick={onStart}>
            运行剖面似然
          </Button>
          {status === 'running' && (
            <Button danger onClick={cancelProfile}>
              取消计算
            </Button>
          )}
          {startedAt !== null && (
            <Typography.Text type="secondary">
              耗时 {(elapsedMs / 1000).toFixed(1)} s
            </Typography.Text>
          )}
        </Space>

        {status === 'running' && progress && (
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Progress percent={percent} status="active" />
            <Typography.Text type="secondary">
              正在计算剖面点及阈值穿越细化：{progress.completed} / {progress.total}
            </Typography.Text>
          </Space>
        )}
        {status === 'cancelled' && (
          <Alert
            type="warning"
            showIcon
            title="计算已取消：Worker 已终止，没有生成完整剖面结果"
            description="取消前的进度不构成可用于推断的置信区间。"
          />
        )}
        {status === 'error' && error && (
          <Alert type="error" showIcon title="Profile Likelihood 失败" description={describeError(error)} />
        )}

        {status === 'completed' && result && (
          <>
            <Alert
              type={result.intervalStatus === 'closed' ? 'success' : 'warning'}
              showIcon
              title={`${(result.confidence * 100).toFixed(0)}% Profile Likelihood CI：${INTERVAL_LABEL[result.intervalStatus]}`}
              description={
                <Space orientation="vertical" size={4}>
                  <Typography.Text>
                    {result.interval
                      ? `[${fmt(result.interval[0], 7)}, ${fmt(result.interval[1], 7)}] ${result.unit}`
                      : result.intervals.length > 1
                        ? result.intervals.map((ci) => `[${fmt(ci[0], 7)}, ${fmt(ci[1], 7)}]`).join('；')
                        : '未报告完整区间；请查看网格覆盖范围和失败点'}
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    LR 阈值 {fmt(result.likelihoodRatioCutoff, 7)}；基准目标函数 {fmt(result.baselineObjectiveValue, 7)}；
                    方法 {result.method.toUpperCase()}；观测数 n={result.nObservations}；
                    重新优化参数数={result.nuisanceParameterCount}
                  </Typography.Text>
                </Space>
              }
            />
            {result.warnings.length > 0 && (
              <Alert
                type="warning"
                showIcon
                title="剖面分析警告"
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                  </ul>
                }
              />
            )}
            <Typography.Text type="secondary">{result.assumptions}</Typography.Text>
            <ProfileLikelihoodChart result={result} />
            <Table<ProfileLikelihoodPoint>
              size="small"
              rowKey={(point) => String(point.value)}
              columns={columns}
              dataSource={result.points}
              pagination={{ pageSize: 10, showTotal: (total) => `共 ${total} 个剖面点` }}
              scroll={{ x: 'max-content' }}
            />
            <Space wrap>
              <Button
                size="small"
                onClick={() =>
                  downloadTextFile(
                    'profile-likelihood-result.json',
                    JSON.stringify(result, null, 2),
                    'application/json',
                  )
                }
              >
                导出完整结果 JSON
              </Button>
              <Button
                size="small"
                onClick={() =>
                  downloadTextFile(
                    'profile-likelihood-points.csv',
                    `\uFEFF${resultCsv(result)}`,
                    'text/csv',
                  )
                }
              >
                导出剖面点 CSV
              </Button>
            </Space>
          </>
        )}
      </Space>
    </Card>
  );
}
