# ChemKinetics Studio

面向本科化学实验和早期科研的化学动力学工作台，Qoder 高校创造力大赛参赛项目。
所有科学计算都在浏览器里完成：没有 Python 后端，没有云数据库，也不调用外部 AI 接口。数据不离开你的机器。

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
| 实验工作台 | P1 已实现 | 预设反应卡片、示例数据、实验概览。一键模拟实验会依次载入数据、确认初始状态、预览曲线、拟合；跑通了直接进模型比较页，跑不通就留在原地，把具体错误给你看。 |
| 数据分析 | P1 已实现 | CSV 导入（全有或全无，错误带文件行号，结构和单位元数据严格校验）、单位换算、初始状态确认面板、参数设置、DOPRI5 浓度曲线预览、数据表（目前只读）、CSV 导出。 |
| 模型比较 | P2 拟合 / P3 比较 | A→B 有界 k 拟合（Brent）和 A→B→C 双参数拟合（对数参数化、界投影、多种子 LM）。OLS/WLS 加权（按物种声明 σ）。参数 SE、95% CI（Student-t）、JᵀWJ 条件数与秩、可辨识性诊断，分物种残差统计（SSE/RMSE/MAE/R²/均值/标准差/lag-1 自相关），残差-时间图和残差-预测图，收敛状态和终止原因。结果可导出 JSON，残差可导出 CSV。P3 加了多模型比较（同一数据、同一已确认初始状态、一致的有效观测集，按 AIC/AICc/BIC 排名，BIC 只展示不参与权重），以及 Bootstrap（Parametric/Residual，Percentile/BCa）和 Profile likelihood。 |
| 实验设计 | P3/P4 已实现 | Wald / Bootstrap / 预测带三种不确定度视图（预测带用 Delta 方法，95% 逐点）。P4 D-最优采样设计：在离散候选网格上最大化 log det F（Fisher 信息行列式），Worker 里计算，结果会注明它只是网格上的近似局部最优。 |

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

- 必须有 `time` 列（大小写不敏感），外加至少一个物种列，比如 `A,B`。表头不能有空列名或重复列名。
- `#` 开头是注释或元数据。`synthetic=true` 会保留下来，并在界面上标出来。
- 缺失值留空。空单元格按缺失处理，不参与计算，也不会被悄悄删掉或补上。
- 每行的字段数要和表头一致。多一个少一个都会报错，不会把缺字段当缺失值，也不会忽略多余字段；引号没闭合这类解析错误同样整份拒收。
- 导入时在界面选时间单位（s/min/h）和浓度单位（mol/L/mmol/L），内部统一换算成 s 和 mol/L。
- 文件里的 `# time_unit` / `# concentration_unit` 必须和界面选择一致。对不上就拒绝导入，并告诉你怎么改，系统不会替你换算。
- 导入是全有或全无。任何一行不合法（数值非法、负时间、负浓度、重复时间等），整份文件都不接收，错误信息带文件行号。原始数据不会被修改。
- 导出的 CSV 一律用 s 和 mol/L，头部注释写明单位和来源。导出文件可以再导入，round-trip 有测试保证。

## 科学计算约定

- **单位**：内部只认 s 和 mol/L，速率常数 k 的单位是 s⁻¹。换算只发生在导入和导出两个边界上。
- **初始条件和观测分开**：t₀ 和各物种初始浓度必须由你指定并确认。系统不会把第一条观测当成 t=0 的精确值；从数据预填只是建议，确认前不参与任何计算。
- **求解器**：RK4 定步长；DOPRI5 自适应 5(4) 阶，默认 rtol=1e-8、atol=1e-10，输出时间点精确落点。
- **解析解**：A→B 和 A→B→C 都有。A→B→C 在 k₁≈k₂ 时按 Δ=k₂−k₁ 的符号分支并用 expm1，数值稳定，没有拍脑袋的阈值。相等、近相等、跨数量级、非零 B₀ 都在测试矩阵里。
- **拟合**：A→B 单参数用 64 点对数粗扫描加 Brent 抛物线/黄金分割最小化；A→B→C 用对数参数化、界投影和多种子起点的 Levenberg–Marquardt（默认 seed=42、3 个起点）。Jacobian 优先用解析式（A→B），其余走中心差分。默认边界 [1e-6, 1e3] s⁻¹，可以改。预测用 DOPRI5（rtol=1e-10、atol=1e-12）从你确认的初始状态积分。`maxEvaluations` 是整个优化的目标函数评估总预算。优化器会告诉你是否收敛、为什么停、迭代几次、用了几个起点——收敛只说明它停了，拟合质量要另看。
- **加权**：默认 OLS 等权。WLS 最小化 SSE_w=Σ[(obs−pred)/σ]²，σ 是你声明的测量误差，要来自仪器规格或先验知识，可以按物种分别给，引擎会校验它是正的有限值。别拿拟合残差的标准差冒充仪器误差；s²=SSE_w/(n−p) 只是噪声尺度的估计。
- **不确定度与诊断（P2，轻量）**：SE 和 95% CI 基于 JᵀWJ 的局部正态近似，用 Student-t 分位数，小样本会自动变宽；对数参数给对数空间的不对称区间。条件数、秩和可辨识性一起给（满秩、κ<1e8 且 n>p 才算可辨识）。残差按物种统计，另带 lag-1 自相关。
- **不确定度与实验设计（P3/P4）**：Bootstrap 有 Parametric 和 Residual 两种，区间有 Percentile（一阶精度）和 BCa（偏差与加速度校正）；Profile likelihood 单独提供。Delta 方法给出 95% 逐点预测带。D-最优设计在离散候选网格上最大化 log det F，Worker 里计算。Bootstrap 结果分 reliable / caution / unreliable 三档并说明原因；干净得接近纯数据的残差，其宽度由浮点和优化器容差主导，按相对浓度尺度判断。
- **可辨识性优先于收敛**：A₀=0、有效观测全落在 t₀、或者目标函数在界内一片平坦（按尺度归一化判断）时，直接返回 `FIT_NOT_IDENTIFIABLE`，不硬拟合。统计层面秩亏、病态或者 n≤p 时给警告，SE/CI 留空。数值收敛不代表参数估得出来。
- **统计假设**：观测噪声独立；OLS 等权，WLS 按你声明的 σ 加权；AIC/AICc/BIC 用高斯似然 n·ln(SSE/n)。缺失观测显式计数（`observations.excludedMissing`）。
- **模拟数据的噪声是对不上 OLS 的**：内置模拟数据用相对噪声（σ 正比于浓度），等权最小二乘假设的是同方差的绝对误差。低浓度点因此权重偏高，参数估计仍然一致，但不是最优加权；看 RMSE 和 AIC 的绝对数值时要留个心眼。可以用 WLS 声明分物种 σ 改善。
- **模拟数据**：固定种子（mulberry32 + Box–Muller），可复现；永远带 `synthetic=true`，界面上显著标注「模拟数据，非真实实验」。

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

`npm test` 跑全量测试（1900+，数量随迭代增长，以 CI 为准）。重点覆盖：

- 求解器对解析解的误差 ≤1e-6，质量守恒 ≤1e-9；k₁≈k₂ 稳定性矩阵；错误路径。入口校验也测了：rtol/atol 非有限、负初始浓度直接拒收；全零浓度不出 NaN；极小步长触发步数上限，极大步长仍然精确落点。
- RK4 的四阶收敛比；模型解析解的连续性和导数一致性。
- CSV 导入 35 个用例，至少 11 类非法输入，断言行号、BOM、注释元数据、round-trip。字段数不一致、空表头、引号错误都会被拒；单位元数据冲突会阻断导入；表头整体唯一性（含重复 time，大小写不敏感）。
- 模拟数据固定种子可复现，噪声零均值，零值保持为零。
- 拟合验收：无噪声数据能恢复预设 k（误差 ≤1e-6）；1% 噪声用固定种子恢复误差 ≤5%，且完全可重复；非零 B₀、非零 t₀ 也能拟合；缺失观测显式计数；边界约束和全部错误码路径都有测试。可辨识性回归（A₀=0、只有 t₀ 观测）会被拒绝；评估预算上限和非法配置也会拒收。
- 预测和残差导出审计：t=0 的数值解等于 y₀（DOPRI5/RK4，容差 1e-12）；A₀=1、B₀=0、k=0.1 与解析对照 ≤1e-6 且守恒；物种顺序置换按名字映射，不串位；残差 CSV 和界面一致（residual=observed−predicted、t₀ 用已确认的 IC、附带溯源元数据）。用上传数据独立拟合时，SSE 落在局部最优、结果与解析一致、残差无系统偏差；初始状态与数据尺度严重失配或 R²<0 会给出警告，合法的低浓度实验不会误报。
- 一键演示：成功时返回 null 并产出拟合结果；不可辨识的数据返回具体错误，不跳转。
- P2 升级：加权校验（正、有限、分物种）与 OLS/WLS 目标值；解析 Jacobian 对中心差分（含近零参数和跨数量级）；LM 多起点恢复 k₁/k₂（无噪声 ≤1e-4、1% 噪声 ≤5%、近边界、退化 k₁≈k₂、非零 B₀C₀）；Brent 和 LM 对 A→B 的结果一致（≤1e-6）。
- P2 不确定度：SE/CI 闭式对照；精确共线导致秩亏、κ=∞、SE 置空；近共线给病态警告；n≤p 判定不可辨识；20 个种子的 CI 覆盖率 ≥15/20；SE 随 n 收缩。
- P2 验收套件：n=5/8/10/20/50 的小样本恢复（容差随信息量递减）；异方差下 OLS vs WLS（WLS 误差显著更小，s²≈1）；多起点一致；模型失配——用 A→B 去拟合 A→B→C 数据，R²>0.95，但残差均值和自相关会显式告警；CSV round-trip 精确一致。
- 没实现的接口必须返回显式错误码，不允许编造数值结果。

## 已知限制

- A→B、A→B→C 拟合，多模型比较（一致观测集上的 AIC/AICc/BIC），Bootstrap / Profile likelihood，D-最优采样设计都已实现。TRR 优化器只留了接口。D-最优是有限候选网格上的近似局部最优，不保证全局最优。
- 收敛不等于拟合质量合格。以警告、残差结构和可辨识性诊断为准。
- 数据表目前只读。行编辑和删除留到阶段 2（PRD FR-2.2），得先做好「编辑后旧结果失效」的联动，避免改完数据还沿用旧拟合。
- OLS 等权和模拟数据的相对噪声假设对不上，见上面「统计假设」。WLS 可以改善，但 σ 得由你给，系统不会从残差反推仪器误差。
- Bootstrap、Profile、多模型比较和采样优化都在 Web Worker 里跑，只有阶段事件、没有逐点进度。单次 A→B→C 多种子 LM 拟合在 UI 线程，可能要几秒。
- 依赖都选了生态兼容的稳定主线：TypeScript 5.9 / Vite 7 / ESLint 9 / Vitest 4 / React 19 / antd 6 / ECharts 6。
- 生产包按 react / antd / echarts 分包，antd 还是偏大，后续可以做按需加载。
- 没有账户，也没有持久化。刷新页面状态就清空，数据只存在浏览器内存里。

## 开发流程

- 仓库：`twilight1111/chemkinetics-studio`；`main` 保持不动，P1 在 `feat/p1-minimal-workflow`，P2 拟合升级在 `feat/p2-fitting-upgrade`（独立 Draft PR）。
- 约定式提交（conventional commits）；不 force push。
- CI：`.github/workflows/ci.yml` 在 PR（及 main push）上运行 `npm ci` → `npm run lint` → `npm test` → `npm run build`。
- P1 完成后提交人工审核；不自动进入后续阶段，也不擅自部署或发布 Qoder Sites。
