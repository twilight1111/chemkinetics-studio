import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { Route, Routes } from 'react-router-dom';
import AppLayout from '@/components/layout/AppLayout';
import Workbench from '@/pages/Workbench';
import Analysis from '@/pages/Analysis';
import ModelComparison from '@/pages/ModelComparison';
import ExperimentDesign from '@/pages/ExperimentDesign';
import { antdThemeConfig } from '@/theme';

export default function App() {
  return (
    <ConfigProvider theme={antdThemeConfig} locale={zhCN}>
      <AppLayout>
        <Routes>
          <Route path="/" element={<Workbench />} />
          <Route path="/analysis" element={<Analysis />} />
          <Route path="/comparison" element={<ModelComparison />} />
          <Route path="/design" element={<ExperimentDesign />} />
        </Routes>
      </AppLayout>
    </ConfigProvider>
  );
}