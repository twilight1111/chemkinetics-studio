import { useMemo } from 'react';
import { Alert, Button, Card, InputNumber, Space, Tag, Typography, message } from 'antd';
import { type KineticModel } from '@/engine';
import { validateInitialStateDraft } from '@/lib/initialStateDraft';
import { useModelStore } from '@/stores/modelStore';
import { useDatasetStore } from '@/stores/datasetStore';

interface Props {
  model: KineticModel;
}

export default function InitialStatePanel({ model }: Props) {
  const initialState = useModelStore((s) => s.initialState);
  const setT0 = useModelStore((s) => s.setT0);
  const setInitialValue = useModelStore((s) => s.setInitialValue);
  const confirmInitialState = useModelStore((s) => s.confirmInitialState);
  const prefillFromData = useModelStore((s) => s.prefillFromData);
  const dataset = useDatasetStore((s) => s.dataset);
  const [messageApi, contextHolder] = message.useMessage();

  // Unified validation: identical finite/non-negative rules for t0 and every
  // species, independent of whether the dataset contains that species' column.
  const validation = useMemo(
    () => validateInitialStateDraft(model, initialState),
    [model, initialState],
  );

  const handleConfirm = () => {
    if (!validation.valid) {
      messageApi.error('初始状态存在非法输入（空值、负数或非有限数值），请修正后再确认');
      return;
    }
    confirmInitialState();
    messageApi.success('初始状态已确认，可用于计算');
  };

  return (
    <Card
      size="small"
      title="初始状态（独立于观测数据）"
      extra={
        initialState.confirmed ? <Tag color="green">已确认</Tag> : <Tag color="orange">未确认</Tag>
      }
    >
      {contextHolder}
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        title="初始条件必须由用户显式指定并确认；系统不会自动把第一条观测当作 t=0 的精确初始值，也不会把负数或空值自动改为 0。"
      />
      <Space orientation="vertical" style={{ width: '100%' }}>
        <Space wrap align="start">
          <Space orientation="vertical" size={2}>
            <Typography.Text>t₀ (s)</Typography.Text>
            <InputNumber
              value={initialState.t0}
              step={0.1}
              status={validation.errors.t0 ? 'error' : undefined}
              onChange={(v) => setT0(v)}
            />
            {validation.errors.t0 && (
              <Typography.Text type="danger" style={{ fontSize: 12 }}>
                {validation.errors.t0}
              </Typography.Text>
            )}
          </Space>
          {model.species.map((sp) => (
            <Space key={sp} orientation="vertical" size={2}>
              <Typography.Text>{sp}₀ (mol/L)</Typography.Text>
              <InputNumber
                value={initialState.values[sp]}
                step={0.1}
                status={validation.errors.values[sp] ? 'error' : undefined}
                onChange={(v) => setInitialValue(sp, v)}
              />
              {validation.errors.values[sp] && (
                <Typography.Text type="danger" style={{ fontSize: 12 }}>
                  {validation.errors.values[sp]}
                </Typography.Text>
              )}
            </Space>
          ))}
        </Space>
        <Space wrap>
          <Button
            size="small"
            disabled={!dataset}
            onClick={() => dataset && prefillFromData(dataset)}
          >
            从首行数据预填（仅建议）
          </Button>
          <Button size="small" type="primary" onClick={handleConfirm}>
            确认初始状态
          </Button>
        </Space>
        <Typography.Text type="secondary">
          预填只是建议值（首行观测含噪声/误差），确认前不会用于任何计算。非法输入会保留原样并提示错误，不会被静默归零或自动恢复。
        </Typography.Text>
      </Space>
    </Card>
  );
}