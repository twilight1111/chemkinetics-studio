import { useMemo } from 'react';
import { Card, Col, Row, Typography } from 'antd';
import type { BootstrapParameterStats, BootstrapResult } from '@/engine';
import { useECharts } from '@/hooks/useECharts';
import {
  bootstrapHistogramOption,
  bootstrapScatterOption,
  successfulPairs,
  successfulValues,
} from '@/components/charts/bootstrapChartOptions';

function Histogram({ result, stats }: { result: BootstrapResult; stats: BootstrapParameterStats }) {
  const option = useMemo(
    () =>
      bootstrapHistogramOption(stats, successfulValues(result, stats.id), result.reliability.status),
    [result, stats],
  );
  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height: 280 }} />;
}

function JointScatter({
  result,
  x,
  y,
}: {
  result: BootstrapResult;
  x: BootstrapParameterStats;
  y: BootstrapParameterStats;
}) {
  const option = useMemo(
    () => bootstrapScatterOption(x, y, successfulPairs(result, x.id, y.id)),
    [result, x, y],
  );
  const ref = useECharts(option);
  return <div ref={ref} style={{ width: '100%', height: 320 }} />;
}

interface Props {
  result: BootstrapResult;
}

/** Distribution charts: successful refits only; failures are disclosed in the stats panel. */
export default function BootstrapCharts({ result }: Props) {
  if (result.status !== 'completed' || result.parameters.length === 0) return null;
  const [x, y] = result.parameters;
  const corr = x && y ? (result.correlation[x.id]?.[y.id] ?? null) : null;
  return (
    <Row gutter={[16, 16]}>
      {result.parameters.map((p) => (
        <Col xs={24} lg={result.parameters.length > 1 ? 12 : 24} key={p.id}>
          <Card size="small" title={`${p.id} Bootstrap 分布（仅成功抽样，n=${p.n}）`}>
            <Histogram result={result} stats={p} />
          </Card>
        </Col>
      ))}
      {x && y && (
        <Col xs={24}>
          <Card
            size="small"
            title={`联合散点图：${x.id} vs ${y.id}（仅成功抽样）· 经验相关性 ρ = ${corr === null ? '—（零方差或样本不足）' : corr.toPrecision(3)}`}
          >
            <JointScatter result={result} x={x} y={y} />
          </Card>
        </Col>
      )}
      <Col xs={24}>
        <Typography.Text type="secondary">
          直方图与散点图仅使用成功重拟合的参数样本；失败抽样（共 {result.nFailed} 次）不参与分布统计，
          其数量与原因分类见上方统计面板。参考线：黑色实线为原始拟合估计，虚线为 Bootstrap 百分位 CI
          （不可靠/存疑区间以红色/橙色标注；被抑制的区间不绘制）。
        </Typography.Text>
      </Col>
    </Row>
  );
}