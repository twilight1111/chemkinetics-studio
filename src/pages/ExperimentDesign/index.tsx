import { Space, Typography } from 'antd';
import SamplingDesignPanel from '@/components/design/SamplingDesignPanel';
import UncertaintyDisplayPanel from '@/components/design/UncertaintyDisplayPanel';

export default function ExperimentDesign() {
  return (
    <div>
      <Typography.Title level={4}>实验设计</Typography.Title>
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        <UncertaintyDisplayPanel />
        <SamplingDesignPanel />
      </Space>
    </div>
  );
}
