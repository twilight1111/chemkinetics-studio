import { Alert, Button, Card, InputNumber, Space, Tag, Typography, message } from 'antd';
import { validateInitialState, type KineticModel } from '@/engine';
import { useModelStore } from '@/stores/modelStore';
import { useDatasetStore } from '@/stores/datasetStore';
import { describeError } from '@/lib/errorMessages';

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

  const handleConfirm = () => {
    const res = validateInitialState(model, {
      t0: initialState.t0,
      values: initialState.values,
    });
    if (!res.ok) {
      messageApi.error(describeError(res.error));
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
        message="初始条件必须由用户显式指定并确认；系统不会自动把第一条观测当作 t=0 的精确初始值。"
      />
      <Space direction="vertical" style={{ width: '100%' }}>
        <Space wrap>
          <Typography.Text>t₀ (s)</Typography.Text>
          <InputNumber
            value={initialState.t0}
            min={0}
            step={0.1}
            onChange={(v) => setT0(v ?? 0)}
          />
          {model.species.map((sp) => (
            <Space key={sp} size={4}>
              <Typography.Text>{sp}₀ (mol/L)</Typography.Text>
              <InputNumber
                value={initialState.values[sp]}
                min={0}
                step={0.1}
                onChange={(v) => setInitialValue(sp, v ?? 0)}
              />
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
          预填只是建议值（首行观测含噪声/误差），确认前不会用于任何计算。
        </Typography.Text>
      </Space>
    </Card>
  );
}