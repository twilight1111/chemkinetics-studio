import { Typography } from 'antd';

export default function Analysis() {
  return (
    <div>
      <Typography.Title level={4}>数据分析</Typography.Title>
      <Typography.Paragraph type="secondary">
        CSV 导入与校验、初始状态面板、数据表格、浓度-时间曲线与导出将在 P1-C
        阶段实现（当前为 P1-A 工程骨架，无计算功能）。
      </Typography.Paragraph>
    </div>
  );
}