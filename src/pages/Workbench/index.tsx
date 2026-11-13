import { Typography } from 'antd';

export default function Workbench() {
  return (
    <div>
      <Typography.Title level={4}>实验工作台</Typography.Title>
      <Typography.Paragraph type="secondary">
        预设反应卡片、示例数据选择、实验概览与一键模拟实验将在 P1-C 阶段实现（当前为 P1-A
        工程骨架，无计算功能）。
      </Typography.Paragraph>
    </div>
  );
}