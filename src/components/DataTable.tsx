import { Table, Tooltip } from 'antd';
import type { TableProps } from 'antd';
import type { DataPoint, ExperimentDataset } from '@/engine';

type ColumnsType<T> = NonNullable<TableProps<T>['columns']>;

interface Props {
  dataset: ExperimentDataset;
}

export default function DataTable({ dataset }: Props) {
  const columns: ColumnsType<DataPoint> = [
    {
      title: 't (s)',
      key: 't',
      width: 120,
      render: (_, p) => p.t.toPrecision(6),
    },
    ...dataset.species.map((sp) => ({
      title: `${sp} (mol/L)`,
      key: sp,
      width: 150,
      render: (_: unknown, p: DataPoint) => {
        const v = p.concentrations[sp];
        if (v === undefined) {
          return (
            <Tooltip title="缺失值：保留为空，不参与计算，也不会被静默删除">
              <span style={{ color: '#bbb' }}>—</span>
            </Tooltip>
          );
        }
        return v.toPrecision(6);
      },
    })),
  ];

  return (
    <Table<DataPoint>
      size="small"
      rowKey={(_, index) => String(index)}
      columns={columns}
      dataSource={dataset.points}
      pagination={{
        pageSize: 10,
        showSizeChanger: true,
        showTotal: (total) => `共 ${total} 个观测点`,
      }}
      scroll={{ x: 'max-content' }}
    />
  );
}