import { Layout, Menu } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';

const NAV_ITEMS = [
  { key: '/', label: '实验工作台' },
  { key: '/analysis', label: '数据分析' },
  { key: '/comparison', label: '模型比较' },
  { key: '/design', label: '实验设计' },
];

const PAGE_TITLES: Record<string, string> = {
  '/': '实验工作台',
  '/analysis': '数据分析',
  '/comparison': '模型比较',
  '/design': '实验设计',
};

export default function AppLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Sider breakpoint="lg" collapsedWidth={0} theme="light" width={220}>
        <div style={{ padding: '20px 16px', fontWeight: 700, fontSize: 16 }}>
          ChemKinetics Studio
        </div>
        <Menu
          mode="inline"
          selectedKeys={[location.pathname]}
          items={NAV_ITEMS}
          onClick={(e) => navigate(e.key)}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            background: '#fff',
            paddingInline: 24,
            fontSize: 16,
            fontWeight: 600,
            borderBottom: '1px solid #f0f0f0',
          }}
        >
          {PAGE_TITLES[location.pathname] ?? 'ChemKinetics Studio'}
        </Layout.Header>
        <Layout.Content style={{ margin: 16 }}>{children}</Layout.Content>
      </Layout>
    </Layout>
  );
}