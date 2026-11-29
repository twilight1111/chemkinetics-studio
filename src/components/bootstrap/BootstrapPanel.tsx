import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  InputNumber,
  Progress,
  Radio,
  Select,
  Space,
  Switch,
  Typography,
  message,
} from 'antd';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import {
  bootstrapBcaToCsv,
  bootstrapJackknifeToCsv,
  bootstrapParamsToCsv,
  bootstrapReplicatesToCsv,
  bootstrapResultToJson,
} from '@/engine';
import { fitConfigKey, isBootstrapSourceCurrent } from '@/lib/bootstrapSource';
import { useBootstrapStore } from '@/stores/bootstrapStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import {
  cancelBootstrap,
  disposeBootstrap,
  startBootstrap,
} from '@/workers/bootstrapManager';
import BootstrapCharts from './BootstrapCharts';
import BootstrapResults from './BootstrapResults';
import MethodComparison from './MethodComparison';
import { BCA_DISCLOSURE } from './bcaDisplay';

const ASSUMPTION_SUMMARY =
  '参数化 Bootstrap：以原始拟合预测值为真值均值，按噪声模型重采样高斯噪声并重复拟合，得到参数的经验分布。' +
  'OLS 假设同方差，噪声尺度 s=√(SSE/(n−p)) 由残差估计；WLS 使用用户声明的测量 σ（不由残差估计）。' +
  '纯净/近纯净数据的残差由浮点与求解器/优化器容差主导：按相对浓度尺度判定（无绝对浓度阈值），数值精度主导时区间降级为 unreliable，灰区降级为 caution 并说明来源与局限。' +
  '局限：百分位区间为一阶精度，对偏态/有偏分布可能失准；参数触界会截断区间；失败抽样若非随机会使区间有偏；' +
  '这是全局重采样诊断，与 P2 的局部正态近似（JᵀWJ）本质不同。Bootstrap 区间不是无条件可靠的真实参数区间。';

export default function BootstrapPanel() {
  const dataset = useDatasetStore((s) => s.dataset);
  const fitResult = useResultsStore((s) => s.fitResult);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const bounds = useModelStore((s) => s.bounds);
  const weightMode = useModelStore((s) => s.weightMode);
  const speciesSigma = useModelStore((s) => s.speciesSigma);
  const fitInitialParams = useModelStore((s) => s.fitInitialParams);

  const status = useBootstrapStore((s) => s.status);
  const progress = useBootstrapStore((s) => s.progress);
  const result = useBootstrapStore((s) => s.result);
  const error = useBootstrapStore((s) => s.error);
  const config = useBootstrapStore((s) => s.config);
  const setConfig = useBootstrapStore((s) => s.setConfig);
  const startedAt = useBootstrapStore((s) => s.startedAt);
  const finishedAt = useBootstrapStore((s) => s.finishedAt);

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

  // Dataset/model/fit-config changes invalidate old results; a running task
  // whose source just became stale is really cancelled (worker terminated).
  useEffect(() => {
    const s = useBootstrapStore.getState();
    if (!s.source) return;
    if (!isBootstrapSourceCurrent(s.source, { dataset, fit: fitResult, configKey })) {
      if (s.status === 'running') cancelBootstrap();
      useBootstrapStore.getState().invalidate();
    }
  }, [dataset, fitResult, configKey]);

  // Unmount cleanup terminates any running worker; idle-safe under StrictMode.
  useEffect(() => () => disposeBootstrap(), []);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status]);

  const canStart = Boolean(dataset) && Boolean(fitResult) && status !== 'running';
  const elapsedMs = startedAt === null ? 0 : Math.max(0, (finishedAt ?? now) - startedAt);
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;

  const onStart = () => {
    const r = startBootstrap();
    if (!r.ok) message.error(describeError(r.error));
  };

  return (
    <Card size="small" title="P3 · Bootstrap 不确定度分析（Parametric）">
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
            title="Bootstrap 需要当前数据集的一次 P2 拟合结果：请先在本页完成拟合"
          />
        )}

        <Space wrap>
          <Typography.Text>方法</Typography.Text>
          <Radio.Group
            optionType="button"
            defaultValue="parametric"
            options={[
              { label: 'Parametric（已实现）', value: 'parametric' },
              { label: 'Residual（NOT_IMPLEMENTED）', value: 'residual', disabled: true },
            ]}
          />
          <Typography.Text>抽样次数</Typography.Text>
          <InputNumber
            min={1}
            max={100000}
            step={50}
            precision={0}
            value={config.nResamples}
            disabled={status === 'running'}
            onChange={(v) => v !== null && setConfig({ nResamples: v })}
          />
          <Typography.Text>随机种子</Typography.Text>
          <InputNumber
            precision={0}
            value={config.seed}
            disabled={status === 'running'}
            onChange={(v) => v !== null && setConfig({ seed: v })}
          />
          <Typography.Text>置信水平</Typography.Text>
          <Select
            style={{ width: 90 }}
            value={config.confidence}
            disabled={status === 'running'}
            onChange={(v) => setConfig({ confidence: v })}
            options={[
              { label: '90%', value: 0.9 },
              { label: '95%', value: 0.95 },
              { label: '99%', value: 0.99 },
            ]}
          />
          <Typography.Text>Parametric BCa</Typography.Text>
          <Switch
            checked={config.includeBca}
            disabled={status === 'running'}
            checkedChildren="启用"
            unCheckedChildren="关闭"
            onChange={(v) => setConfig({ includeBca: v })}
          />
        </Space>

        {config.includeBca && (
          <Alert
            type="info"
            showIcon
            title="Parametric BCa 方法假设（逐项披露）"
            description={
              <>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {BCA_DISCLOSURE.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <Typography.Text strong>
                  BCa 区间不是不依赖模型假设的置信区间；任一删除重拟合失败即拒绝 BCa，Percentile
                  区间不受影响。
                </Typography.Text>
              </>
            }
          />
        )}

        <Space wrap>
          <Button type="primary" disabled={!canStart} onClick={onStart}>
            开始 Bootstrap
          </Button>
          {status === 'running' && (
            <Button danger onClick={cancelBootstrap}>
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
              已完成 {progress.completed} / {progress.total} 步（Bootstrap 复制 + Jackknife
              删除重拟合）—— 进度来自 Worker 的真实逐次报告；取消将立即终止 Worker 线程。
            </Typography.Text>
          </Space>
        )}

        {status === 'cancelled' && (
          <Alert
            type="warning"
            showIcon
            title="已取消：计算 Worker 已被终止，未产生任何 Bootstrap 结果"
            description={
              progress
                ? `取消前已完成 ${progress.completed} / ${progress.total} 次抽样。该进度仅为过程记录，不构成完整结果，也不计入抽样失败统计。`
                : '任务在产生进度前即被取消。'
            }
          />
        )}

        {status === 'error' && error && (
          <Alert type="error" showIcon title="Bootstrap 计算失败" description={describeError(error)} />
        )}

        {status === 'completed' && result && (
          <>
            <BootstrapResults result={result} />
            {fitResult && <MethodComparison fit={fitResult} result={result} />}
            <BootstrapCharts result={result} />
            {fitResult && dataset && (
              <Space wrap>
                <Button
                  size="small"
                  onClick={() =>
                    downloadTextFile(
                      'bootstrap-result.json',
                      bootstrapResultToJson(result, fitResult, dataset, {
                        method: result.method,
                        nResamples: result.nResamples,
                        seed: result.seed,
                        confidence: result.confidence,
                        includeBca: result.bcaMethod === 'parametric-bca',
                      }),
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
                      'bootstrap-replicates.csv',
                      `\uFEFF${bootstrapReplicatesToCsv(result, fitResult, dataset)}`,
                      'text/csv',
                    )
                  }
                >
                  导出抽样记录 CSV（含失败）
                </Button>
                <Button
                  size="small"
                  onClick={() =>
                    downloadTextFile(
                      'bootstrap-params.csv',
                      `\uFEFF${bootstrapParamsToCsv(result, fitResult, dataset)}`,
                      'text/csv',
                    )
                  }
                >
                  导出参数汇总 CSV
                </Button>
                {result.jackknife && (
                  <>
                    <Button
                      size="small"
                      onClick={() =>
                        downloadTextFile(
                          'bootstrap-bca.csv',
                          `\uFEFF${bootstrapBcaToCsv(result, fitResult, dataset)}`,
                          'text/csv',
                        )
                      }
                    >
                      导出 BCa 汇总 CSV
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        downloadTextFile(
                          'bootstrap-jackknife.csv',
                          `\uFEFF${bootstrapJackknifeToCsv(result, fitResult, dataset)}`,
                          'text/csv',
                        )
                      }
                    >
                      导出 Jackknife CSV
                    </Button>
                  </>
                )}
              </Space>
            )}
          </>
        )}
      </Space>
    </Card>
  );
}