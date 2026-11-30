# ChemKinetics Studio

面向本科化学实验与早期科研的交互式化学动力学工作台（Qoder 高校创造力大赛项目）。
全部科学计算在浏览器端完成：**无 Python 后端、无云数据库、无外部 AI API**。

![ChemKinetics Studio 宣传图](docs/promo/hero-1920x1080.png)

## 界面预览

| 实验工作台 | 数据分析 |
| --- | --- |
| ![实验工作台](docs/screenshots/01-workbench.png) | ![数据分析](docs/screenshots/02-analysis.png) |
| **模型比较** | **实验设计** |
| ![模型比较](docs/screenshots/03-comparison.png) | ![实验设计](docs/screenshots/04-design.png) |

![四个页面，一条完整工作流](docs/promo/overview-1920x1500.png)

## 功能与当前状态

| 页面 | 状态 | 说明 |
| --- | --- | --- |
| 实验工作台 | ✅ P1 已实现 | 预设反应卡片、示例数据、实验概览、**一键模拟实验**（载入数据 → 确认初始状态 → 预览曲线 → 拟合；成功后直达模型比较页，失败时留在本页显示具体错误） |
| 数据分析 | ✅ P1 已实现 | CSV 导入（全有或全无 + 文件行号错误 + 结构/单位元数据严格校验）、单位换算、初始状态面板（显式确认）、参数设置、DOPRI5 浓度曲线预览、数据表格（P1 只读）、CSV 导出 |
| 模型比较 | ✅ P2 拟合升级 | A→B 有界 k 拟合（Brent）与 A→B→C 双参数拟合（对数参数化 + 界投影 + 多种子起点 LM）；OLS/WLS 加权（分物种测量 σ）；参数 SE / 95% CI（Student-t）、JᵀWJ 条件数/秩/可辨识性诊断、分物种残差统计（SSE/RMSE/MAE/R²/均值/标准差/lag-1 自相关）、残差-时间图与残差-预测值图、优化器收敛/终止原因展示；结果 JSON 与残差 CSV 导出 |
| 模型比较 | ✅ P3 已实现 | 多模型比较：在同一数据集、同一已确认初始状态下从零重新拟合，要求共享完全一致的有效观测集，给出 OLS 高斯似然下的 AIC / AICc / BIC 排名（BIC 单列展示、不参与权重）；另有 Bootstrap（Parametric / Residual，Percentile / BCa）与 Profile likelihood 不确定度面板 |
| 实验设计 | ✅ P3/P4 已实现 | P7 不确定度展示：Wald / Bootstrap / 预测带（Delta 方法，95% 逐点预测区间）；P4 D-最优采样设计：在离散候选网格上最大化 log det F（Fisher 信息行列式），Web Worker 内计算，结果附近似最优说明 |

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

- 必须包含 `time` 列（大小写不敏感）与至少一个物种列（如 `A,B`）；表头列名不得为空或重复。
- `#` 开头为注释/元数据行；`synthetic=true` 标记会在导入后保留并显著展示。
- 缺失值留空：保留为缺失，不参与计算，**不会被静默删除或填补**。
- **每行字段数必须与表头一致**：多字段或少字段的行都会报错（不会把缺字段当作缺失值、也不会忽略多余字段）；引号未闭合等解析错误同样整体拒收。
- 导入时在界面选择时间单位（s/min/h）与浓度单位（mol/L/mmol/L），内部统一换算为 **s / mol/L**。
- **单位元数据强制一致**：若文件含 `# time_unit` / `# concentration_unit`，必须与界面所选单位一致，否则拒绝导入并提示如何修正（不做静默换算）。
- 导入为**全有或全无**：任何非法行（非法数值、负时间、负浓度、重复时间等）都会拒绝整个文件，并给出文件行号；原始数据不被修改。
- 导出的 CSV 统一使用 s / mol/L，头部注释注明单位与来源，可再次导入（round-trip 有测试保证）。

## 科学计算约定

- **单位**：内部一律 s / mol/L；速率常数 k 单位 s⁻¹；换算只发生在导入/导出边界。
- **初始条件与观测严格分离**：t₀ 与各物种初始浓度必须由用户显式指定并确认；系统绝不把第一条观测当作 t=0 的精确初始值（从数据预填仅为建议，确认前不参与任何计算）。
- **求解器**：RK4（定步长）与 DOPRI5（自适应 5(4) 阶，默认 rtol=1e-8 / atol=1e-10），输出时间点精确落点。
- **解析解**：A→B 与 A→B→C 均有解析解；A→B→C 对 k₁≈k₂ 一致数值稳定（按 Δ=k₂−k₁ 符号分支 + expm1，无任意阈值），通过相等/近相等/跨数量级/非零 B₀ 测试矩阵。
- **拟合（P1/P2）**：A→B 单自由参数 k 用 64 点对数粗扫描 + Brent 抛物线/黄金分割最小化；A→B→C（k₁、k₂）用对数参数化 + 界投影 + 多种子起点（默认 seed=42，3 起点）的 Levenberg–Marquardt，Jacobian 优先解析（A→B）、其余中心差分数值回退。均为有界拟合（默认 [1e-6, 1e3] s⁻¹，可修改）；预测由 DOPRI5（rtol=1e-10 / atol=1e-12）从用户确认的初始状态积分得到。`maxEvaluations` 是**总目标函数评估预算**。优化器返回收敛状态、终止原因、迭代数与起点数；**收敛不等同于拟合质量合格**。
- **加权（P2）**：默认 OLS（等权）；可选 WLS，最小化 SSE_w=Σ[(obs−pred)/σ]²，σ 为**用户声明的测量误差**（须来自仪器规格或先验知识，分物种可不同，引擎校验正且有限）。**不得把拟合残差标准差冒充仪器测量误差**；s²=SSE_w/(n−p) 是噪声尺度估计而非仪器误差本身。
- **不确定度与诊断（P2，轻量）**：参数标准误 SE 与 95% CI（Student-t 分位数，小样本感知；logScale 参数给对数空间非对称区间），基于局部正态近似与 JᵀWJ；条件数/秩/可辨识性诊断（`identifiable` 要求满秩、κ<1e8 且 n>p）；分物种残差统计与 lag-1 自相关。
- **不确定度与实验设计（P3/P4）**：Bootstrap（Parametric / Residual；Percentile 一阶精度 / BCa 偏差与加速度校正）、Profile likelihood、Delta 方法 95% 逐点预测带，以及 D-最优采样设计（离散候选网格上最大化 log det F，Web Worker 计算）。Bootstrap 结果按可靠性分级（reliable / caution / unreliable）并说明原因；干净近纯数据的残差由浮点与优化器容差主导，按相对浓度尺度判定。
- **可辨识性优先于收敛**：A₀=0、有效观测仅落在 t₀、或目标函数在整个界内平坦（尺度归一化判断）时，显式返回 `FIT_NOT_IDENTIFIABLE` 拒绝拟合；统计层面秩亏/病态/n≤p 时给出警告并将 SE/CI 置空——数值收敛不代表参数可估计。
- **统计假设**：观测噪声独立；OLS 等权（A 与 B 同权），WLS 按用户声明 σ 加权；AIC/AICc/BIC 基于高斯似然 n·ln(SSE/n)。缺失观测显式计数剔除（`observations.excludedMissing`）。**注意**：内置模拟数据使用*相对*噪声（σ 正比于浓度），与等权最小二乘的同方差*绝对*误差假设不一致；低浓度点因此被相对高权重，参数估计仍一致但非最优加权，RMSE/AIC 的绝对数值解释需谨慎（可用 WLS 声明分物种 σ 改善）。
- **模拟数据**：固定种子（mulberry32 + Box–Muller）可复现；永远携带 `synthetic=true` 并在 UI 显著标注"模拟数据，非真实实验"。

## 项目结构

```
src/
  engine/          # 纯 TypeScript 科学计算引擎（禁止 import React/DOM/UI，ESLint 强制）
    types/         # 数据/模型/求解器/拟合/不确定度契约 + EngineResult 错误体系
    solver/        # RK4、DOPRI5
    models/        # first-order-decay、consecutive-first-order、注册表
    data/          # 单位换算、校验、CSV 导入、模拟数据生成、导出
    fitting/       # Brent、通用有界 LM、Jacobian、加权、统计指标/残差诊断、SE/CI/条件数、A→B 单参数拟合
    uncertainty/   # Bootstrap（Parametric/Residual）、Profile likelihood、预测带、Fisher 信息
    design/        # D-最优采样设计（有限候选网格，Worker 计算）
    random/        # 种子随机数
  pages/           # 四个页面：工作台 / 数据分析 / 模型比较 / 实验设计
  components/      # 图表（ECharts）、表格、初始状态/参数面板、布局
  stores/          # Zustand 状态 + 工作流动作（预览/拟合/一键演示）
  presets/         # 预置模拟数据集（携带已知真值，仅用于演示）
  lib/ hooks/      # 下载助手、错误码中文映射、useECharts
docs/              # PRD 与架构设计（PRD v0.3，含 P0 / P1-R1 审核反馈追溯表）
```

## 测试

`npm test` 运行全量测试（1900+，具体数量随迭代增长，以 CI 为准），覆盖：

- 求解器精度（对解析解 ≤1e-6）、质量守恒（≤1e-9）、k₁≈k₂ 稳定性矩阵、错误路径；
- **求解器入口校验**：非有限 rtol/atol、负初始浓度拒收；全零浓度无 NaN；极端小步长触发步数上限、极端大步长仍精确落点；
- RK4 四阶收敛比；模型解析解连续性与导数一致性；
- CSV 导入 35 例（≥11 类非法输入、行号断言、BOM、注释元数据、round-trip；**字段数不一致/空表头/引号错误拒收；单位元数据冲突阻断与导出回导；表头整体唯一性（含重复 time，大小写不敏感）**）；
- 模拟数据固定种子确定性、零均值噪声、零值保持；
- **拟合验收**：无噪声数据恢复预设 k（误差 ≤1e-6）；1% 噪声固定种子恢复 ≤5% 且完全可重复；非零 B₀ / 非零 t₀；缺失显式计数；边界约束；全部错误码路径；**可辨识性回归（A₀=0、仅 t₀ 观测拒收）；评估预算上限与非法配置拒收**；
- **预测与残差导出审计**：任意合法模型 t=0 数值解等于 y₀（DOPRI5/RK4，容差 1e-12）；A₀=1/B₀=0/k=0.1 解析对照（≤1e-6）与质量守恒；物种顺序置换（[B,A] 与 CSV 表头 time,B,A）按名映射不串位；残差 CSV 与计算结果/UI 一致（residual=observed−predicted、t₀ 预测等于已确认 IC、含 IC/参数/指标溯源元数据）；上传数据独立拟合（局部 SSE 最优、解析一致、残差无系统偏差，参考值不硬编码）；**初始状态与数据尺度严重失配或 R²<0 时给出警告（收敛≠正确），合法低浓度实验不误报**；
- **一键演示工作流**：成功返回 null 并产出拟合结果；不可辨识数据返回具体错误（不跳转）；
- **P2 拟合升级**：加权校验（正/有限/分物种 σ）与 OLS/WLS 目标值；解析 Jacobian 对中心差分（含近零参数/跨数量级）；通用 LM 多起点恢复 k₁/k₂（无噪声 ≤1e-4、1% 噪声 ≤5%、近边界/退化 k₁≈k₂/非零 B₀C₀）；Brent 与 LM 对 A→B 一致（≤1e-6）；
- **P2 不确定度**：SE/CI 闭式对照（线性参数与 logScale delta 方法）、精确共线→秩亏/κ=∞/SE 置空、近共线→病态警告、n≤p→不可辨识、20 种子 CI 覆盖率 ≥15/20、SE 随 n 收缩；
- **P2 验收套件**：n=5/8/10/20/50 小样本恢复（容差随信息量递减）、异方差 OLS vs WLS（WLS 误差显著更小且 s²≈1）、多起点一致性、模型失配（A→B 拟合 A→B→C 数据：R²>0.95 但残差均值/自相关显式告警）、CSV round-trip 精确一致；
- 未实现的接口必须显式返回错误码（禁止伪造数值结果）。

## 已知限制

- A→B 与 A→B→C 拟合、多模型比较（一致观测集上的 AIC/AICc/BIC）、Bootstrap / Profile likelihood 不确定度、D-最优采样设计均已实现。TRR 优化器仅预留接口；D-最优结果为**有限候选网格上的近似局部最优**，不是全局最优保证。收敛不等于拟合质量合格：以警告、残差结构与可辨识性诊断为准。
- **数据表格 P1 为只读**：行编辑/删除延期至阶段 2（PRD FR-2.2），需先设计编辑后预览/拟合结果失效与重算联动，避免静默改数后沿用旧结果。
- OLS 等权与模拟数据的相对噪声假设不一致（见"科学计算约定"）；P2 已提供 WLS（用户声明分物种测量 σ）改善加权，但 σ 必须由用户给出，系统不从残差反推仪器误差。
- 计算负载：Bootstrap、Profile、多模型比较与采样优化通过 Web Worker 执行（仅阶段事件、无逐点进度）；单次 A→B→C 多种子 LM 拟合在 UI 线程，可达数秒。
- 依赖版本选择生态兼容的稳定主线：TypeScript 5.9 / Vite 7 / ESLint 9 / Vitest 4 / React 19 / antd 6 / ECharts 6（未采用各自的最新大版本）。
- 生产包已按 react / antd / echarts 分包；antd 体积仍较大，后续可做按需加载。
- 无用户账户、无持久化存储（刷新后状态清空）；数据仅存在于浏览器内存。

## 开发流程

- 仓库：`twilight1111/chemkinetics-studio`；`main` 保持不动，P1 开发在 `feat/p1-minimal-workflow`，P2 拟合升级在 `feat/p2-fitting-upgrade`（独立 Draft PR）。
- 约定式提交（conventional commits）；不 force push。
- CI：`.github/workflows/ci.yml` 在 PR（及 main push）上运行 `npm ci` → `npm run lint` → `npm test` → `npm run build`。
- P1 完成后提交人工审核；**不自动进入 P2/P3/P4，不擅自部署或发布 Qoder Sites**。