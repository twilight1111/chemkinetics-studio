import { Typography } from 'antd';
import NotImplemented from '@/components/NotImplemented';

export default function ModelComparison() {
  return (
    <div>
      <Typography.Title level={4}>模型比较</Typography.Title>
      <Typography.Paragraph type="secondary">
        A→B 单参数拟合（拟合曲线、残差、RMSE、导出）将在 P1-D 阶段实现。
      </Typography.Paragraph>
      <NotImplemented feature="多参数拟合与多模型比较" phase={2} />
    </div>
  );
}