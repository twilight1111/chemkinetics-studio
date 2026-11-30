import { useRef, useState } from 'react';
import { Alert, Button, Card, Col, Descriptions, Row, Space, Tag, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { RocketIcon, type RocketIconHandle } from 'lucide-animated';
import { getModel, type EngineError } from '@/engine';
import { describeError } from '@/lib/errorMessages';
import { DEMO_DATASET, PRESET_DATASETS, type PresetDataset } from '@/presets/datasets';
import { loadPreset, runOneClickDemo } from '@/stores/actions';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import EmptyState from '@/components/ui/EmptyState';

export default function Workbench() {
  const navigate = useNavigate();
  const dataset = useDatasetStore((s) => s.dataset);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const confirmed = useModelStore((s) => s.initialState.confirmed);
  const preview = useResultsStore((s) => s.preview);
  const [demoError, setDemoError] = useState<EngineError | null>(null);
  const demoIcon = useRef<RocketIconHandle>(null);

  const modelRes = getModel(selectedModelId);
  const modelName = modelRes.ok ? modelRes.value.name : selectedModelId;

  const handleLoad = (preset: PresetDataset) => {
    loadPreset(preset);
    navigate('/analysis');
  };
  const handleDemo = () => {
    const error = runOneClickDemo(DEMO_DATASET);
    setDemoError(error);
    if (!error) navigate('/comparison');
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title="数据导入、曲线预览、最小二乘拟合（含 Bootstrap / Profile / 多模型比较）与 D-最优实验设计均已可用。"
        description="所有示例数据均为模拟数据（synthetic=true），仅用于演示与数值验证，不是真实实验测量。"
      />

      {demoError && (
        <Alert
          type="error"
          showIcon
          closable
          onClose={() => setDemoError(null)}
          title="一键模拟实验失败（未跳转，数据与错误详情如下）"
          description={describeError(demoError)}
        />
      )}

      <Typography.Title level={5} style={{ margin: 0 }}>
        预设反应与示例数据
      </Typography.Title>
      <Row gutter={[16, 16]}>
        {PRESET_DATASETS.map((preset) => (
          <Col key={preset.id} xs={24} md={8}>
            <Card
              size="small"
              title={preset.label}
              extra={<Tag color="purple">模拟数据</Tag>}
              style={{ height: '100%' }}
            >
              <Typography.Paragraph type="secondary" style={{ minHeight: 88 }}>
                {preset.description}
              </Typography.Paragraph>
              <Space wrap>
                {preset.id === DEMO_DATASET.id && (
                  <Button
                    type="primary"
                    icon={<RocketIcon ref={demoIcon} size={15} animateOnHover={false} />}
                    onMouseEnter={() => demoIcon.current?.startAnimation()}
                    onMouseLeave={() => demoIcon.current?.stopAnimation()}
                    onClick={handleDemo}
                  >
                    一键模拟实验
                  </Button>
                )}
                <Button onClick={() => handleLoad(preset)}>载入并前往分析</Button>
              </Space>
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small" title="当前实验概览">
        {dataset ? (
          <Descriptions
            size="small"
            column={{ xs: 1, sm: 2, lg: 3 }}
            items={[
              {
                key: 'name',
                label: '数据集',
                children: (
                  <Space>
                    {dataset.name}
                    {dataset.synthetic && <Tag color="purple">模拟数据</Tag>}
                  </Space>
                ),
              },
              {
                key: 'source',
                label: '来源',
                children: dataset.source === 'preset' ? '内置示例' : 'CSV 导入',
              },
              { key: 'species', label: '物种', children: dataset.species.join(', ') },
              { key: 'points', label: '观测点数', children: dataset.points.length },
              {
                key: 'range',
                label: '时间范围 (s)',
                children: `${dataset.points[0].t} – ${dataset.points[dataset.points.length - 1].t}`,
              },
              {
                key: 'units',
                label: '声明单位',
                children: `${dataset.units.time} / ${dataset.units.concentration}（内部统一 s / mol/L）`,
              },
              { key: 'model', label: '当前模型', children: modelName },
              {
                key: 'ic',
                label: '初始状态',
                children: confirmed ? <Tag color="green">已确认</Tag> : <Tag color="orange">未确认</Tag>,
              },
              {
                key: 'preview',
                label: '预览曲线',
                children: preview ? `已计算（${preview.steps} 步）` : '未计算',
              },
            ]}
          />
        ) : (
          <EmptyState description="尚未载入数据：选择上方示例数据，或前往「数据分析」导入 CSV" />
        )}
        <Space style={{ marginTop: 12 }} wrap>
          <Button type="primary" onClick={() => navigate('/analysis')}>
            前往数据分析
          </Button>
          <Button onClick={() => navigate('/comparison')}>前往模型比较</Button>
        </Space>
      </Card>
    </Space>
  );
}