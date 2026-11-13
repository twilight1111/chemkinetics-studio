# ChemKinetics Studio

面向本科化学实验与早期科研的交互式化学动力学工作台（Qoder 高校创造力大赛项目）。
全部科学计算在浏览器端完成：**无 Python 后端、无云数据库、无外部 AI API**。

## 功能与当前状态

| 页面 | 状态 | 说明 |
| --- | --- | --- |
| 实验工作台 | ✅ P1 已实现 | 预设反应卡片、示例数据、实验概览、**一键模拟实验**（载入数据 → 确认初始状态 → 预览曲线 → 拟合，无需用户数据） |
| 数据分析 | ✅ P1 已实现 | CSV 导入（全有或全无 + 文件行号错误）、单位换算、初始状态面板（显式确认）、参数设置、DOPRI5 浓度曲线预览、数据表格、CSV 导出 |
| 模型比较 | ✅ P1 单参数拟合 | A→B 有界 k 拟合（Brent 最小化）、拟合曲线叠加、残差图/残差表、SSE/RMSE/R²/AIC/AICc/BIC、结果 JSON 与残差 CSV 导出 |
| 模型比较 | ⛔ 阶段 2 未实现 | 多参数 LM 拟合、多模型比较（一致观测集 + 统计假设 + 可辨识性诊断）；入口禁用并明确标注 |
| 实验设计 | ⛔ 阶段 3/4 未实现 | Bootstrap 不确定度（CI/预测带）、D-最优采样优化；引擎桩返回 `NOT_IMPLEMENTED`，页面明确标注 |

## 快速开始

要求：Node.js ≥ 20（开发验证使用 v24），npm。

```bash
npm install      # 安装依赖
npm run dev      # 开发服务器，默认 http://localhost:5173
npm test         # 运行全部单元测试（Vitest）
npm run lint     # ESLint 检查
npm run build    # 类型检查 + 生产构建（输出 dist/）
npm run preview  # 预览生产构建
```

## CSV 数据格式

```csv
# name=我的实验
# time_unit=s
# concentration_unit=mol/L
time,A,B
0,1.0,0.0
10,0.367,0.632
20,0.135,0.865
```

- 必须包含 `time` 列（大小写不敏感）与至少一个物种列（如 `A,B`）。
- `#` 开头为注释/元数据行；`synthetic=true` 标记会在导入后保留并显著展示。
- 缺失值留空：保留为缺失，不参与计算，**不会被静默删除或填补**。
- 导入时在界面选择时间单位（s/min/h）与浓度单位（mol/L/mmol/L），内部统一换算为 **s / mol/L**。
- 导入为**全有或全无**：任何非法行（非法数值、负时间、负浓度、重复时间等）都会拒绝整个文件，并给出文件行号；原始数据不被修改。
- 导出的 CSV 统一使用 s / mol/L，头部注释注明单位与来源，可再次导入（round-trip 有测试保证）。

## 科学计算约定

- **单位**：内部一律 s / mol/L；速率常数 k 单位 s⁻¹；换算只发生在导入/导出边界。
- **初始条件与观测严格分离**：t₀ 与各物种初始浓度必须由用户显式指定并确认；系统绝不把第一条观测当作 t=0 的精确初始值（从数据预填仅为建议，确认前不参与任何计算）。
- **求解器**：RK4（定步长）与 DOPRI5（自适应 5(4) 阶，默认 rtol=1e-8 / atol=1e-10），输出时间点精确落点。
- **解析解**：A→B 与 A→B→C 均有解析解；A→B→C 对 k₁≈k₂ 一致数值稳定（按 Δ=k₂−k₁ 符号分支 + expm1，无任意阈值），通过相等/近相等/跨数量级/非零 B₀ 测试矩阵。
- **拟合（P1）**：A→B 单自由参数 k，有界（默认 [1e-6, 1e3] s⁻¹，可修改），等权最小二乘；64 点对数粗扫描 + Brent 抛物线/黄金分割最小化；预测由 DOPRI5（rtol=1e-10 / atol=1e-12）从用户确认的初始状态积分得到。
- **统计假设**：观测噪声独立、等权（A 与 B 同权）；AIC/AICc/BIC 基于高斯似然 n·ln(SSE/n)。缺失观测显式计数剔除（`observations.excludedMissing`）。
- **模拟数据**：固定种子（mulberry32 + Box–Muller）可复现；永远携带 `synthetic=true` 并在 UI 显著标注"模拟数据，非真实实验"。

## 项目结构

```
src/
  engine/          # 纯 TypeScript 科学计算引擎（禁止 import React/DOM/UI，ESLint 强制）
    types/         # 数据/模型/求解器/拟合/不确定度契约 + EngineResult 错误体系
    solver/        # RK4、DOPRI5
    models/        # first-order-decay、consecutive-first-order、注册表
    data/          # 单位换算、校验、CSV 导入、模拟数据生成、导出
    fitting/       # Brent、统计指标、A→B 单参数拟合、LM 桩（阶段 2）
    uncertainty/   # Bootstrap 桩（阶段 3）
    design/        # 采样优化桩（阶段 4）
    random/        # 种子随机数
  pages/           # 四个页面：工作台 / 数据分析 / 模型比较 / 实验设计
  components/      # 图表（ECharts）、表格、初始状态/参数面板、布局
  stores/          # Zustand 状态 + 工作流动作（预览/拟合/一键演示）
  presets/         # 预置模拟数据集（携带已知真值，仅用于演示）
  lib/ hooks/      # 下载助手、错误码中文映射、useECharts
docs/              # PRD 与架构设计（v0.2，含审核反馈追溯表）
```

## 测试

`npm test` 运行 115 个测试，覆盖：

- 求解器精度（对解析解 ≤1e-6）、质量守恒（≤1e-9）、k₁≈k₂ 稳定性矩阵、错误路径；
- RK4 四阶收敛比；模型解析解连续性与导数一致性；
- CSV 导入 18 例（含 ≥11 类非法输入、行号断言、BOM、注释元数据、round-trip）；
- 模拟数据固定种子确定性、零均值噪声、零值保持；
- **拟合验收**：无噪声数据恢复预设 k（误差 ≤1e-6）；1% 噪声固定种子恢复 ≤5% 且完全可重复；非零 B₀ / 非零 t₀；缺失显式计数；边界约束；全部错误码路径；
- 阶段 2/3/4 桩必须返回 `NOT_IMPLEMENTED`（防止假结果）。

## 已知限制

- 仅 A→B 单参数拟合可用；A→B→C 拟合、多模型比较、Bootstrap、实验设计**未实现**（桩 + 页面标注，不展示任何伪造数值）。
- 计算在主线程执行（P1 单参数 ≤ 数百次 ODE 求解，耗时 < 1 s）；阶段 2 起计划 Web Worker。
- 依赖版本选择生态兼容的稳定主线：TypeScript 5.9 / Vite 7 / ESLint 9 / Vitest 4 / React 19 / antd 6 / ECharts 6（未采用各自的最新大版本）。
- 生产包已按 react / antd / echarts 分包；antd 体积仍较大，后续可做按需加载。
- 无用户账户、无持久化存储（刷新后状态清空）；数据仅存在于浏览器内存。

## 开发流程

- 仓库：`twilight1111/chemkinetics-studio`；`main` 保持不动，开发在 `feat/p1-minimal-workflow` 分支。
- 约定式提交（conventional commits）；不 force push。
- P1 完成后提交人工审核；**不自动进入 P2/P3/P4，不擅自部署或发布 Qoder Sites**。