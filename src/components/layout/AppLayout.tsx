import { useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { UI } from '@/theme';

const NAV_ITEMS = [
  { key: '/', label: '实验工作台' },
  { key: '/analysis', label: '数据分析' },
  { key: '/comparison', label: '模型比较' },
  { key: '/design', label: '实验设计' },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <div style={{ minHeight: '100vh', background: UI.color.canvas }}>
      <header className="ck-topbar">
        <div className="ck-topbar-inner">
          <button
            type="button"
            className="ck-brand"
            onClick={() => navigate('/')}
            aria-label="ChemKinetics Studio 首页"
          >
            <span className="ck-brand-dot" aria-hidden />
            ChemKinetics Studio
          </button>
          <nav className="ck-nav" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const active = location.pathname === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`ck-nav-pill${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => navigate(item.key)}
                >
                  {active && (
                    <motion.span
                      layoutId="ck-nav-active"
                      className="ck-nav-pill-bg"
                      transition={{ type: 'spring', stiffness: 520, damping: 40 }}
                      aria-hidden
                    />
                  )}
                  <span className="ck-nav-pill-label">{item.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="ck-status-pill" title="所有计算在本机浏览器内完成，数据不出本机">
            <span className="ck-status-dot" aria-hidden />
            LOCAL · 浏览器端计算
          </div>
        </div>
      </header>
      <main className="ck-main">{children}</main>
    </div>
  );
}
