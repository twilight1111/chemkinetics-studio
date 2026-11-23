import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  InputNumber,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd';
import { Link } from 'react-router-dom';
import {
  getModel,
  reconstructSamplingDesignConfig,
  samplingDesignToJson,
  samplingTimesToCsv,
  secondsToTime,
  timeToSeconds,
  type SamplingDesignConfig,
} from '@/engine';
import { downloadTextFile } from '@/lib/download';
import { describeError } from '@/lib/errorMessages';
import { designConfigKey, isSamplingSourceCurrent } from '@/lib/samplingSource';
import {
  SAMPLING_LIMITS,
  validateSamplingDesign,
  type SamplingField,
} from '@/lib/samplingValidation';
import { DEFAULT_SIGMA } from '@/stores/modelStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useResultsStore } from '@/stores/resultsStore';
import { useSamplingStore } from '@/stores/samplingStore';
import {
  cancelSampling,
  disposeSampling,
  isSamplingSourceLive,
  startSampling,
} from '@/workers/samplingManager';
import SamplingResults from './SamplingResults';

const ASSUMPTION_SUMMARY =
  'D-最优采样时间设计：以当前拟合的收敛参数为名义参数，在离散候选网格上最大化 log det F（Fisher 信息行列式），' +
  '局部正态近似下等价于最小化参数联合置信椭球体积。结果是有限网格上的近似局部最优，不是全局最优保证；' +
  '名义参数偏离真实参数时最优性可能失效。各物种测量 σ 必须由用户按仪器/先验显式声明并确认，绝不由残差估计。' +
  '搜索为 Worker 内同步计算：无百分比进度，仅真实阶段事件与耗时；取消立即终止 Worker 线程。';

export default function SamplingDesignPanel() {
  const dataset = useDatasetStore((s) => s.dataset);
  const fitResult = useResultsStore((s) => s.fitResult);
  const fitDataset = useResultsStore((s) => s.fitDataset);

  const status = useSamplingStore((s) => s.status);
  const phase = useSamplingStore((s) => s.phase);
  const result = useSamplingStore((s) => s.result);
  const error = useSamplingStore((s) => s.error);
  const source = useSamplingStore((s) => s.source);
  const config = useSamplingStore((s) => s.config);
  const setConfig = useSamplingStore((s) => s.setConfig);
  const suspectAcknowledgedForFit = useSamplingStore((s) => s.suspectAcknowledgedForFit);
  const setSuspectAcknowledged = useSamplingStore((s) => s.setSuspectAcknowledged);
  const resetSuspectAcknowledgment = useSamplingStore((s) => s.resetSuspectAcknowledgment);
  const startedAt = useSamplingStore((s) => s.startedAt);
  const finishedAt = useSamplingStore((s) => s.finishedAt);

  const model = useMemo(() => {
    if (!fitResult) return null;
    const r = getModel(fitResult.modelId);
    return r.ok ? r.value : null;
  }, [fitResult]);

  const configKey = useMemo(
    () =>
      designConfigKey({
        modelId: fitResult ? fitResult.modelId : '',
        observedSpecies: config.observedSpecies,
        sigma: config.sigma,
        tRange: config.tRange,
        budget: config.budget,
        candidateCount: config.candidateCount,
        minTimeSeparation: config.minTimeSeparation,
        maxIterations: config.maxIterations,
      }),
    [fitResult, config],
  );

  // §5.4 layer 1: active invalidation. A stale source is REALLY cancelled
  // first (worker terminated), then invalidated; user config (latest σ values
  // and current confirmations) is preserved by invalidate(). The manager's
  // three-layer onDone verification remains the authoritative receive layer.
  useEffect(() => {
    const s = useSamplingStore.getState();
    if (!s.source) return;
    if (!isSamplingSourceCurrent(s.source, { dataset, fit: fitResult, fitDataset, configKey })) {
      if (s.status === 'running') cancelSampling();
      useSamplingStore.getState().invalidate();
    }
  }, [dataset, fitResult, fitDataset, configKey]);

  // UI hygiene only: a new fit reference clears the risk checkbox display.
  // Gate ④'s reference check is the authority, never this effect's timing.
  useEffect(() => {
    resetSuspectAcknowledgment();
  }, [fitResult, resetSuspectAcknowledgment]);

  // Unmount cleanup terminates any running worker; idle-safe under StrictMode.
  useEffect(() => () => disposeSampling(), []);

  // Default species suggestion = dataset.species ∩ model.species, with the
  // 0.01 σ suggestion prefilled (never confirmed). Runs only on fit/dataset
  // identity changes, never re-fills a selection the user deliberately emptied.
  useEffect(() => {
    if (!fitResult || !dataset || !model) return;
    const st = useSamplingStore.getState();
    if (st.config.observedSpecies.length > 0) return;
    const suggestion = dataset.species.filter((sp) => model.species.includes(sp));
    if (suggestion.length === 0) return;
    const sigma: Record<string, number> = {};
    for (const sp of suggestion) {
      if (st.config.sigma[sp] === undefined) sigma[sp] = DEFAULT_SIGMA;
    }
    st.setConfig({
      observedSpecies: suggestion,
      ...(Object.keys(sigma).length > 0 ? { sigma } : {}),
    });
  }, [fitResult, dataset, model]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status]);

  const precheckInput = useMemo<SamplingDesignConfig | null>(
    () =>
      fitResult
        ? {
            modelId: fitResult.modelId,
            initialState: fitResult.initialState,
            params: fitResult.params,
            observedSpecies: config.observedSpecies,
            sigma: config.sigma,
            tRange: config.tRange,
            budget: config.budget,
            candidateCount: config.candidateCount,
            minTimeSeparation: config.minTimeSeparation,
            maxIterations: config.maxIterations,
          }
        : null,
    [fitResult, config],
  );
  const precheckError = useMemo(
    () => (precheckInput ? validateSamplingDesign(precheckInput) : null),
    [precheckInput],
  );
  const fieldError = (field: SamplingField): string | null =>
    precheckError && precheckError.details?.field === field ? precheckError.message : null;

  const timeUnit = dataset?.units.time ?? 's';
  const sourceMismatch = Boolean(fitResult && (!fitDataset || !dataset || fitDataset !== dataset));
  const quality = fitResult?.quality.status ?? null;
  const suspectOk = quality !== 'suspect' || suspectAcknowledgedForFit === fitResult;
  const sigmaOk =
    config.observedSpecies.length > 0 &&
    config.observedSpecies.every((sp) => {
      const s = config.sigma[sp];
      return s !== undefined && Number.isFinite(s) && s > 0 && config.sigmaConfirmed[sp] === true;
    });
  const canStart =
    Boolean(dataset && fitResult && fitResult.converged) &&
    quality !== 'invalid' &&
    !sourceMismatch &&
    suspectOk &&
    sigmaOk &&
    precheckError === null &&
    status !== 'running';

  // Render-time authority: even before the invalidation effect has run, a
  // stale completed result must not render as current (no old-result flash).
  const sourceLive = isSamplingSourceLive();
  // `now` is a mount-time snapshot until the first running tick, so it can
  // predate startedAt; clamp to keep the start-of-run elapsed non-negative.
  const elapsedMs = startedAt === null ? 0 : Math.max(0, (finishedAt ?? now) - startedAt);

  const onStart = () => {
    const r = startSampling(validateSamplingDesign);
    if (!r.ok) message.error(r.error.message);
  };

  // Click-time re-verification (not just render-time disabled state): a source
  // that went stale between render and click must produce NO file. Exports use
  // the frozen source.provenance snapshot, never current confirmation flags.
  const onDownload = (format: 'json' | 'csv') => {
    const s = useSamplingStore.getState();
    if (s.status !== 'completed' || !s.result || !s.source || !isSamplingSourceLive()) {
      message.warning('采样设计结果已失效（数据/拟合/数学配置已变化），请重新运行后再导出');
      return;
    }
    const config = reconstructSamplingDesignConfig(s.source.fit, s.config);
    if (format === 'json') {
      downloadTextFile(
        'sampling-design.json',
        samplingDesignToJson(s.result, s.source.fit, s.source.dataset, config, s.source.provenance),
        'application/json',
      );
    } else {
      downloadTextFile(
        'sampling-times.csv',
        '\uFEFF' +
          samplingTimesToCsv(s.result, s.source.fit, s.source.dataset, config, s.source.provenance),
        'text/csv',
      );
    }
  };

  const fieldText = (field: SamplingField) => {
    const text = fieldError(field);
    return text ? (
      <Typography.Text type="danger" style={{ display: 'block' }}>
        {text}
      </Typography.Text>
    ) : null;
  };

  return (
    <Card size="small" title="P4 · 采样时间优化（D-最优设计）">
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {ASSUMPTION_SUMMARY}
        </Typography.Paragraph>

        {!dataset && (
          <Alert type="info" showIcon title="尚未载入数据：请先在数据分析页导入 CSV 或选择示例数据" />
        )}
        {dataset && !fitResult && (
          <Alert
            type="info"
            showIcon
            title="采样设计需要当前数据集的一次成功拟合"
            description={
              <span>
                请先在 <Link to="/comparison">模型比较页</Link> 完成拟合，再回到本页进行采样设计。
              </span>
            }
          />
        )}
        {fitResult && sourceMismatch && (
          <Alert
            type="warning"
            showIcon
            title="无法确认当前拟合来源于当前数据集"
            description="请对当前数据集重新拟合后再设计（数据切换/清除后旧拟合不可用作名义参数）。"
          />
        )}
        {fitResult && !fitResult.converged && (
          <Alert
            type="error"
            showIcon
            title="拟合未收敛，不能作为采样设计的名义参数"
            description="请检查模型与初值后重新拟合。"
          />
        )}
        {fitResult && quality === 'invalid' && (
          <Alert
            type="error"
            showIcon
            title="拟合质量无效，不能用于采样设计"
            description={fitResult.quality.reasons.join('；')}
          />
        )}
        {fitResult && quality === 'suspect' && (
          <Alert
            type="warning"
            showIcon
            title="该拟合存在科学疑点（收敛 ≠ 科学可靠）"
            description={
              <Space orientation="vertical" size={4}>
                <span>{fitResult.quality.reasons.join('；')}</span>
                <Checkbox
                  checked={suspectAcknowledgedForFit === fitResult}
                  onChange={(e) => setSuspectAcknowledged(e.target.checked)}
                >
                  我已知晓上述疑点，仍同意以当前拟合结果作为名义参数（确认绑定本次拟合，重新拟合后须重新确认）
                </Checkbox>
              </Space>
            }
          />
        )}
        {fitResult && quality === 'ok' && fitResult.converged && !sourceMismatch && (
          <Typography.Text type="secondary">
            名义参数来源：当前拟合 <Tag color="green">质量 ok</Tag>
            <Tag color="green">已收敛</Tag>（模型 {fitResult.modelId}）
          </Typography.Text>
        )}

        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Space wrap>
            <Typography.Text>观测物种</Typography.Text>
            <Select
              mode="multiple"
              style={{ minWidth: 220 }}
              placeholder="选择要测量的物种（每个选中时刻均测量）"
              value={config.observedSpecies}
              disabled={!model}
              onChange={(species: string[]) => {
                const st = useSamplingStore.getState();
                const sigma: Record<string, number> = {};
                for (const sp of species) {
                  if (st.config.sigma[sp] === undefined) sigma[sp] = DEFAULT_SIGMA;
                }
                st.setConfig({
                  observedSpecies: species,
                  ...(Object.keys(sigma).length > 0 ? { sigma } : {}),
                });
              }}
              options={(model?.species ?? []).map((sp) => ({ label: sp, value: sp }))}
            />
          </Space>
          {fieldText('observedSpecies')}
        </Space>

        {config.observedSpecies.length > 0 && (
          <Card size="small" title="各物种测量 σ（mol/L）——仪器/先验声明的测量误差，非残差估计">
            <Space orientation="vertical" size={8} style={{ width: '100%' }}>
              {config.observedSpecies.map((sp) => {
                const confirmed = config.sigmaConfirmed[sp] === true;
                const isSuggestion = config.sigma[sp] === DEFAULT_SIGMA && !confirmed;
                return (
                  <Space key={sp} wrap>
                    <Typography.Text style={{ width: 32 }}>{sp}</Typography.Text>
                    <InputNumber
                      min={0}
                      step={0.001}
                      value={config.sigma[sp]}
                      onChange={(v) => v !== null && setConfig({ sigma: { [sp]: v } })}
                    />
                    <Checkbox
                      checked={confirmed}
                      onChange={(e) => setConfig({ sigmaConfirmed: { [sp]: e.target.checked } })}
                    >
                      确认该 σ 为仪器/先验声明的测量误差
                    </Checkbox>
                    {!confirmed && (
                      <Typography.Text type="warning">
                        {isSuggestion ? '建议值（示例），须确认' : '须显式确认后方可启动'}
                      </Typography.Text>
                    )}
                  </Space>
                );
              })}
              {fieldText('sigma')}
              <Typography.Text type="secondary">
                修改 σ 数值将使该物种确认失效并使旧结果失效；仅勾选/取消勾选不失效已有结果（下次启动时重新强制确认）。
              </Typography.Text>
            </Space>
          </Card>
        )}

        <Space wrap>
          <Typography.Text>时间范围（{timeUnit}）</Typography.Text>
          <InputNumber
            value={secondsToTime(config.tRange[0], timeUnit)}
            onChange={(v) =>
              v !== null && setConfig({ tRange: [timeToSeconds(v, timeUnit), config.tRange[1]] })
            }
          />
          <Typography.Text>—</Typography.Text>
          <InputNumber
            value={secondsToTime(config.tRange[1], timeUnit)}
            onChange={(v) =>
              v !== null && setConfig({ tRange: [config.tRange[0], timeToSeconds(v, timeUnit)] })
            }
          />
          <Typography.Text type="secondary">
            tMin &lt; tMax，且 tMin ≥ 拟合初始时刻 t0（内部规范单位 s）
          </Typography.Text>
        </Space>
        {fieldText('tRange')}

        <Space wrap>
          <Typography.Text>采样预算</Typography.Text>
          <InputNumber
            min={SAMPLING_LIMITS.budget.min}
            max={SAMPLING_LIMITS.budget.max}
            precision={0}
            value={config.budget}
            onChange={(v) => v !== null && setConfig({ budget: v })}
          />
          <Typography.Text>候选网格数</Typography.Text>
          <InputNumber
            min={SAMPLING_LIMITS.candidateCount.min}
            max={SAMPLING_LIMITS.candidateCount.max}
            precision={0}
            value={config.candidateCount}
            onChange={(v) => v !== null && setConfig({ candidateCount: v })}
          />
          <Typography.Text>最小时间间隔（{timeUnit}）</Typography.Text>
          <InputNumber
            min={0}
            value={secondsToTime(config.minTimeSeparation, timeUnit)}
            onChange={(v) => v !== null && setConfig({ minTimeSeparation: timeToSeconds(v, timeUnit) })}
          />
          <Typography.Text>最大迭代数</Typography.Text>
          <InputNumber
            min={SAMPLING_LIMITS.maxIterations.min}
            max={SAMPLING_LIMITS.maxIterations.max}
            precision={0}
            value={config.maxIterations}
            onChange={(v) => v !== null && setConfig({ maxIterations: v })}
          />
        </Space>
        {fieldText('budget')}
        {fieldText('candidateCount')}
        {fieldText('minTimeSeparation')}
        {fieldText('maxIterations')}
        {precheckError &&
          !['budget', 'candidateCount', 'minTimeSeparation', 'maxIterations', 'tRange', 'observedSpecies', 'sigma'].includes(
            String(precheckError.details?.field),
          ) && (
            <Alert type="error" showIcon title="输入未通过预检" description={precheckError.message} />
          )}

        <Space wrap>
          <Button type="primary" disabled={!canStart} onClick={onStart}>
            开始采样设计
          </Button>
          {status === 'running' && (
            <Button danger onClick={cancelSampling}>
              取消计算
            </Button>
          )}
          {startedAt !== null && (
            <Typography.Text type="secondary">耗时 {(elapsedMs / 1000).toFixed(1)} s</Typography.Text>
          )}
        </Space>

        {status === 'running' && (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Space>
              <Spin size="small" />
              <Typography.Text>
                {phase === 'searching'
                  ? 'Worker 已进入同步搜索（真实 started 事件）'
                  : '正在创建计算 Worker…'}
              </Typography.Text>
            </Space>
            <Typography.Text type="secondary">
              搜索为同步计算，无法提供百分比进度（250,000 次评分是安全上限而非总工作量）；
              上方耗时每 0.5 s 真实刷新。取消将立即终止 Worker 线程，不产生任何结果。
            </Typography.Text>
          </Space>
        )}

        {status === 'cancelled' && (
          <Alert
            type="warning"
            showIcon
            title="已取消：计算 Worker 已被终止，未产生任何采样设计结果（不计为失败）"
          />
        )}

        {status === 'error' && error && (
          <Alert
            type="error"
            showIcon
            title={`采样设计失败（${error.code}）`}
            description={
              <Space orientation="vertical" size={4}>
                <span>{describeError(error)}</span>
                <Typography.Text type="secondary">引擎原文：{error.message}</Typography.Text>
              </Space>
            }
          />
        )}

        {status === 'completed' && result && source && sourceLive && (
          <>
            <Space wrap>
              <Button onClick={() => onDownload('json')}>导出设计 JSON（含启动溯源快照）</Button>
              <Button onClick={() => onDownload('csv')}>导出采样时间 CSV</Button>
              <Typography.Text type="secondary">
                导出记录启动时冻结的确认快照与来源；此后的勾选变化不影响导出内容。
              </Typography.Text>
            </Space>
            <SamplingResults result={result} source={source} />
          </>
        )}
      </Space>
    </Card>
  );
}