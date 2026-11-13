import { Card, InputNumber, Space, Typography } from 'antd';
import type { KineticModel } from '@/engine';
import { useModelStore } from '@/stores/modelStore';

interface Props {
  model: KineticModel;
}

export default function ParameterPanel({ model }: Props) {
  const params = useModelStore((s) => s.params);
  const bounds = useModelStore((s) => s.bounds);
  const setParam = useModelStore((s) => s.setParam);

  return (
    <Card size="small" title="参数设置（用于曲线预览）">
      <Space orientation="vertical" style={{ width: '100%' }}>
        {model.parameters.map((p) => {
          const [lo, hi] = bounds[p.id] ?? [p.lower, p.upper];
          return (
            <Space key={p.id} wrap>
              <Typography.Text>
                {p.label}（{p.unit}）
              </Typography.Text>
              <InputNumber
                value={params[p.id] ?? p.initial}
                min={lo}
                max={hi}
                step={p.initial / 10 || 0.01}
                onChange={(v) => v !== null && setParam(p.id, v)}
              />
              <Typography.Text type="secondary">
                范围 [{lo}, {hi}]
              </Typography.Text>
            </Space>
          );
        })}
        <Typography.Text type="secondary">
          由数据反演参数的拟合功能在「模型比较」页提供（P1-D）。
        </Typography.Text>
      </Space>
    </Card>
  );
}