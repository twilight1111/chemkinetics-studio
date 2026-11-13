import { Alert } from 'antd';

interface Props {
  feature: string;
  phase: number;
}

export default function NotImplemented({ feature, phase }: Props) {
  return (
    <Alert
      type="info"
      showIcon
      message={`${feature}：未实现`}
      description={`该功能计划在阶段 ${phase} 实现。当前版本不提供任何计算结果，此区域不会展示模拟数值或结论。`}
    />
  );
}