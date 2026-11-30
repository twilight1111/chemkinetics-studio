import { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Row,
  Select,
  Space,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import { TrendingUpIcon, type TrendingUpIconHandle } from 'lucide-animated';
import {
  datasetToCsv,
  describeUnitConversion,
  getModel,
  listModels,
  parseCsv,
  type ConcentrationUnit,
  type TimeUnit,
} from '@/engine';
import ConcentrationChart, { type CurveOverlay } from '@/components/charts/ConcentrationChart';
import DataTable from '@/components/DataTable';
import InitialStatePanel from '@/components/InitialStatePanel';
import ParameterPanel from '@/components/ParameterPanel';
import { describeError } from '@/lib/errorMessages';
import { downloadTextFile } from '@/lib/download';
import { PRESET_DATASETS } from '@/presets/datasets';
import { loadPreset, runPreview } from '@/stores/actions';
import { useDatasetStore } from '@/stores/datasetStore';
import { useModelStore } from '@/stores/modelStore';
import { useResultsStore } from '@/stores/resultsStore';
import EmptyState from '@/components/ui/EmptyState';

const TIME_UNIT_OPTIONS = [
  { value: 's', label: '秒 (s)' },
  { value: 'min', label: '分钟 (min)' },
  { value: 'h', label: '小时 (h)' },
];
const CONC_UNIT_OPTIONS = [
  { value: 'mol/L', label: 'mol/L' },
  { value: 'mmol/L', label: 'mmol/L' },
];

export default function Analysis() {
  const dataset = useDatasetStore((s) => s.dataset);
  const importError = useDatasetStore((s) => s.importError);
  const setDataset = useDatasetStore((s) => s.setDataset);
  const setImportError = useDatasetStore((s) => s.setImportError);
  const selectedModelId = useModelStore((s) => s.selectedModelId);
  const selectModel = useModelStore((s) => s.selectModel);
  const prefillFromData = useModelStore((s) => s.prefillFromData);
  const preview = useResultsStore((s) => s.preview);
  const previewError = useResultsStore((s) => s.previewError);

  const [timeUnit, setTimeUnit] = useState<TimeUnit>('s');
  const [concUnit, setConcUnit] = useState<ConcentrationUnit>('mol/L');
  const [messageApi, contextHolder] = message.useMessage();
  const previewIcon = useRef<TrendingUpIconHandle>(null);

  const modelRes = getModel(selectedModelId);
  const model = modelRes.ok ? modelRes.value : null;

  // Changing the import-unit selection never reinterprets already-loaded data;
  // surface an explicit reminder when the selection drifts from the loaded file.
  const unitSelectionDiffers =
    dataset !== null &&
    (timeUnit !== dataset.units.time || concUnit !== dataset.units.concentration);

  const overlay = useMemo<CurveOverlay | null>(
    () =>
      preview && model
        ? { t: preview.t, y: preview.y, species: model.species, label: '预览' }
        : null,
    [preview, model],
  );

  const handleFile = (file: File) => {
    file
      .text()
      .then((text) => {
        const res = parseCsv(text, { name: file.name, timeUnit, concentrationUnit: concUnit });
        if (res.ok) {
          setDataset(res.value);
          prefillFromData(res.value);
          useResultsStore.getState().clear();
          messageApi.success(
            `导入成功：${res.value.points.length} 个观测点（已换算为 s / mol/L）`,
          );
        } else {
          setImportError(res.error);
        }
      })
      .catch(() => {
        setImportError({ code: 'DATA_INVALID', message: '文件读取失败' });
      });
    return false;
  };

  const handlePreset = (id: string) => {
    const preset = PRESET_DATASETS.find((p) => p.id === id);
    if (preset) loadPreset(preset);
  };

  const handleModelChange = (id: string) => {
    selectModel(id);
    useResultsStore.getState().clear();
  };

  const handleExport = () => {
    if (!dataset) return;
    downloadTextFile(`${dataset.name}.csv`, `\uFEFF${datasetToCsv(dataset)}`, 'text/csv');
    messageApi.success('已导出 CSV（统一单位 s / mol/L，含元数据注释）');
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {contextHolder}

      <Card size="small" title="数据导入">
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Space wrap>
            <Upload
              accept=".csv,text/csv"
              showUploadList={false}
              maxCount={1}
              beforeUpload={handleFile}
            >
              <Button>选择 CSV 文件…</Button>
            </Upload>
            <Typography.Text>时间单位</Typography.Text>
            <Select
              value={timeUnit}
              onChange={setTimeUnit}
              options={TIME_UNIT_OPTIONS}
              style={{ width: 110 }}
            />
            <Typography.Text>浓度单位</Typography.Text>
            <Select
              value={concUnit}
              onChange={setConcUnit}
              options={CONC_UNIT_OPTIONS}
              style={{ width: 110 }}
            />
            <Typography.Text>或示例数据</Typography.Text>
            <Select
              placeholder="选择示例数据（模拟）"
              style={{ width: 250 }}
              options={PRESET_DATASETS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={handlePreset}
            />
          </Space>
          <Typography.Text type="secondary">
            单位选择仅作用于新导入的 CSV，导入后统一换算为 s / mol/L。若文件含 # time_unit / #
            concentration_unit 元数据，必须与所选单位一致，否则拒绝导入（不做静默换算）。CSV 需含
            time 列与至少一个物种列（如 A,B），每行字段数必须与表头一致，支持 #
            注释行，缺失值留空。导入为全有或全无：任何非法行都会拒绝整个文件并给出行号，
            不会静默删除、补齐或修改数据。
          </Typography.Text>
          {importError && (
            <Alert
              type="error"
              showIcon
              title="导入失败（文件未被接受，原数据未改动）"
              description={describeError(importError)}
            />
          )}
        </Space>
      </Card>

      {dataset && (
        <Card
          size="small"
          title="数据集信息"
          extra={
            <Button size="small" onClick={handleExport}>
              导出 CSV（s / mol/L）
            </Button>
          }
        >
          {dataset.synthetic && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              title="当前为模拟示例数据（synthetic=true），仅用于演示与验证，非真实实验测量。"
            />
          )}
          {unitSelectionDiffers && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              title="导入单位选择已更改，但不会重新解释已载入的数据"
              description={`当前选择为 ${timeUnit} / ${concUnit}，已载入数据声明单位为 ${dataset.units.time} / ${dataset.units.concentration}（内部已统一为 s / mol/L）。单位选择仅对下一次导入生效；如需按新单位导入，请重新选择 CSV 文件。`}
            />
          )}
          <Descriptions
            size="small"
            column={{ xs: 1, sm: 2, lg: 3 }}
            items={[
              { key: 'name', label: '名称', children: dataset.name },
              {
                key: 'source',
                label: '来源',
                children:
                  dataset.source === 'preset' ? (
                    <Tag color="purple">内置示例</Tag>
                  ) : (
                    <Tag>CSV 导入</Tag>
                  ),
              },
              { key: 'species', label: '物种', children: dataset.species.join(', ') },
              { key: 'points', label: '观测点数', children: dataset.points.length },
              {
                key: 'range',
                label: '时间范围 (s)',
                children: `${dataset.points[0].t} – ${dataset.points[dataset.points.length - 1].t}`,
              },
              {
                key: 'units',
                label: '声明单位',
                children: `${dataset.units.time} / ${dataset.units.concentration}`,
              },
              {
                key: 'internalUnits',
                label: '内部计算单位',
                children: 's / mol/L',
              },
              {
                key: 'conversion',
                label: '已完成换算',
                children: describeUnitConversion(dataset.units.time, dataset.units.concentration),
              },
              ...(dataset.meta?.seed !== undefined
                ? [
                    {
                      key: 'seed',
                      label: '随机种子',
                      children: String(dataset.meta.seed),
                    },
                  ]
                : []),
            ]}
          />
        </Card>
      )}

      <Card size="small" title="模型选择">
        <Space wrap>
          <Select
            value={selectedModelId}
            onChange={handleModelChange}
            options={listModels().map((m) => ({ value: m.id, label: `${m.name}（${m.id}）` }))}
            style={{ width: 340 }}
          />
          {model && <Typography.Text type="secondary">{model.description}</Typography.Text>}
          {model && (
            <Typography.Text type="secondary">
              参数单位：{model.parameters.map((p) => `${p.id}（${p.unit}）`).join('，')}
            </Typography.Text>
          )}
        </Space>
      </Card>

      {model && (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={12}>
            <InitialStatePanel model={model} />
          </Col>
          <Col xs={24} lg={12}>
            <ParameterPanel model={model} />
          </Col>
        </Row>
      )}

      <Card
        size="small"
        title="浓度-时间曲线"
        extra={
          <Button
            type="primary"
            size="small"
            disabled={!dataset}
            icon={<TrendingUpIcon ref={previewIcon} size={14} animateOnHover={false} />}
            onMouseEnter={() => previewIcon.current?.startAnimation()}
            onMouseLeave={() => previewIcon.current?.stopAnimation()}
            onClick={runPreview}
          >
            计算预览曲线（DOPRI5）
          </Button>
        }
      >
        {previewError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            title="无法计算预览曲线"
            description={describeError(previewError)}
          />
        )}
        {dataset ? (
          <Space orientation="vertical" style={{ width: '100%' }}>
            <ConcentrationChart dataset={dataset} overlay={overlay} />
            {preview && (
              <Typography.Text type="secondary">
                数值解 DOPRI5 · {preview.steps} 步 · rtol=1e-8 / atol=1e-10 ·
                曲线来自上方参数设置与已确认初始状态，不是拟合结果。
              </Typography.Text>
            )}
          </Space>
        ) : (
          <EmptyState description="暂无数据：请先导入 CSV 或选择示例数据" />
        )}
      </Card>

      {dataset && (
        <Card size="small" title="观测数据表（内部单位 s / mol/L）">
          <DataTable dataset={dataset} />
        </Card>
      )}
    </Space>
  );
}