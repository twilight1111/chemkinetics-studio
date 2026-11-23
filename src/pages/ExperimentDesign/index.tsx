import { Space, Typography } from 'antd';
import NotImplemented from '@/components/NotImplemented';
import SamplingDesignPanel from '@/components/design/SamplingDesignPanel';

export default function ExperimentDesign() {
  return (
    <div>
      <Typography.Title level={4}>实验设计</Typography.Title>
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        <NotImplemented feature="不确定度展示（参数置信区间 / 预测带）" phase={3} />
        <SamplingDesignPanel />
      </Space>
    </div>
  );
}