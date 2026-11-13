import { Route, Routes } from 'react-router-dom';
import AppLayout from '@/components/layout/AppLayout';
import Workbench from '@/pages/Workbench';
import Analysis from '@/pages/Analysis';
import ModelComparison from '@/pages/ModelComparison';
import ExperimentDesign from '@/pages/ExperimentDesign';

export default function App() {
  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<Workbench />} />
        <Route path="/analysis" element={<Analysis />} />
        <Route path="/comparison" element={<ModelComparison />} />
        <Route path="/design" element={<ExperimentDesign />} />
      </Routes>
    </AppLayout>
  );
}