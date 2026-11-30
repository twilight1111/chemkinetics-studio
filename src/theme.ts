import type { ThemeConfig } from 'antd';
import { theme as antdTheme } from 'antd';

/**
 * Linear-dark design language (dev-tool aesthetic): layered zinc surfaces,
 * 1px hairline borders, indigo/violet accent, muted secondary text.
 * Palette follows the installed style-linear-dark skill.
 */
export const UI = {
  fontSans:
    "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  fontMono:
    "'JetBrains Mono', ui-monospace, SFMono-Regular, 'SF Mono', Consolas, monospace",
  color: {
    canvas: '#09090b',
    surface: '#121215',
    surfaceHover: '#18181b',
    elevated: '#202024',
    border: 'rgba(255, 255, 255, 0.10)',
    borderStrong: 'rgba(255, 255, 255, 0.20)',
    borderFaint: 'rgba(255, 255, 255, 0.06)',
    text: '#f4f4f5',
    textSecondary: '#a1a1aa',
    textMuted: '#71717a',
    accent: '#818cf8',
    accentStrong: '#6366f1',
    violet: '#a78bfa',
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444',
  },
} as const;

export const antdThemeConfig: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorPrimary: UI.color.accentStrong,
    colorInfo: UI.color.accent,
    colorSuccess: UI.color.success,
    colorWarning: UI.color.warning,
    colorError: UI.color.danger,
    colorBgBase: UI.color.canvas,
    colorBgLayout: UI.color.canvas,
    colorBgContainer: UI.color.surface,
    colorBgElevated: UI.color.elevated,
    colorText: UI.color.text,
    colorTextSecondary: UI.color.textSecondary,
    colorTextTertiary: UI.color.textMuted,
    colorTextQuaternary: '#52525b',
    colorBorder: UI.color.border,
    colorBorderSecondary: UI.color.borderFaint,
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    fontFamily: UI.fontSans,
    fontFamilyCode: UI.fontMono,
    controlHeight: 34,
  },
  components: {
    Layout: {
      headerBg: UI.color.canvas,
      bodyBg: UI.color.canvas,
      siderBg: UI.color.canvas,
    },
    Card: {
      headerBg: 'transparent',
    },
    Table: {
      headerBg: UI.color.surfaceHover,
      headerColor: UI.color.textSecondary,
      rowHoverBg: 'rgba(255, 255, 255, 0.04)',
    },
    Modal: {
      contentBg: UI.color.surface,
      headerBg: UI.color.surface,
    },
    Tabs: {
      itemSelectedColor: UI.color.text,
      inkBarColor: UI.color.accent,
    },
  },
};

export const ECHARTS_THEME_NAME = 'ck-linear-dark';

const axisTheme = {
  axisLine: { show: true, lineStyle: { color: UI.color.border } },
  axisTick: { show: false },
  axisLabel: { color: UI.color.textMuted },
  nameTextStyle: { color: UI.color.textMuted },
  splitLine: { lineStyle: { color: UI.color.borderFaint } },
  splitArea: { show: false },
};

export const echartsDarkTheme = {
  color: ['#818cf8', '#34d399', '#fbbf24', '#fb7185', '#38bdf8', '#a78bfa'],
  backgroundColor: 'transparent',
  textStyle: { color: UI.color.textSecondary },
  title: {
    textStyle: { color: UI.color.text },
    subtextStyle: { color: UI.color.textMuted },
  },
  legend: {
    textStyle: { color: UI.color.textSecondary },
    inactiveColor: '#52525b',
  },
  tooltip: {
    backgroundColor: UI.color.elevated,
    borderColor: UI.color.border,
    borderWidth: 1,
    textStyle: { color: UI.color.text },
    axisPointer: {
      crossStyle: { color: UI.color.textMuted },
      lineStyle: { color: UI.color.textMuted },
    },
  },
  valueAxis: axisTheme,
  categoryAxis: axisTheme,
  timeAxis: axisTheme,
  logAxis: axisTheme,
  dataZoom: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    dataBackground: {
      lineStyle: { color: 'rgba(255, 255, 255, 0.15)' },
      areaStyle: { color: 'rgba(255, 255, 255, 0.04)' },
    },
    selectedDataBackground: {
      lineStyle: { color: 'rgba(129, 140, 248, 0.35)' },
      areaStyle: { color: 'rgba(99, 102, 241, 0.10)' },
    },
    fillerColor: 'rgba(99, 102, 241, 0.18)',
    handleStyle: { color: '#6366f1', borderColor: 'rgba(255, 255, 255, 0.25)' },
    moveHandleStyle: { color: 'rgba(129, 140, 248, 0.55)' },
    textStyle: { color: UI.color.textMuted },
  },
};
