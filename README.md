# ChemKinetics Studio

[![CI](https://github.com/twilight1111/chemkinetics-studio/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/twilight1111/chemkinetics-studio/actions/workflows/ci.yml)

**在浏览器内完成化学动力学建模、拟合、不确定度分析与实验设计，并把“拟合收敛”与“科学结论成立”分开判断。**

所有科学计算都在本机浏览器完成：无 Python 后端、无云数据库、不调用外部 AI 接口，数据不离开本机。

> 核心理念：**收敛不等于科学有效**。数值解是否正确、参数能否被估计、区间与模型比较是否可信，是三件不同的事。方法不成立时，系统返回明确原因，而不是编造一个看起来成功的端点。

![ChemKinetics Studio](docs/promo/hero-1920x1080.png)

## 快速获取

环境要求：Node.js 24。首次获取并启动：

```bash
git clone https://github.com/twilight1111/chemkinetics-studio.git
cd chemkinetics-studio
npm ci
npm run dev
```

详细环境、测试与构建命令见「快速开始」。

## 教师快速审阅（3–5 分钟）

| 如果你想看…… | 建议入口 | 说明 |
| --- | --- | --- |
| 这个项目解决什么问题 | 本页「项目定位」与「功能范围」 | 三个层次的问题与对应能力 |
| 实际界面与真实运行结果 | 本页「界面预览」「快速演示」 | 四张真实截图；两套可复现演示 |
| 2–4 页技术摘要 | [docs/PROJECT_SUMMARY.md](docs/PROJECT_SUMMARY.md) | 问题、方法、验证、局限 |
| 完整开发过程（P1–P7） | [P1–P7 开发报告](ChemKinetics_Studio_P1-P7_Development_Report.md) | 按阶段记录能力演进、关键文件、测试台账与 PR 编年 |
| 架构与核心算法 | 本页「技术架构」「核心算法与数据结构」 | 每条算法给出已核对的源码路径 |
| 独立安装、运行与测试 | 本页「快速开始」「测试与验证」 | `npm ci` → `test` → `lint` → `build` |
| 科学边界与未验证项 | 本页「已知局限与科学边界」 | G4 历史 FAIL 记录保留、教师评审后按原配置重跑改判为通过；G8 仍不可验证；Profile 全局最优性未验证 |
| 课程完整报告与验证附件 | 随课程提交包提供（未收入本仓库） | 仓库内不提供指向仓库外文件的链接，避免失效路径 |

## 界面预览

| 实验工作台 | 数据分析 |
| --- | --- |
| ![实验工作台](docs/screenshots/01-workbench.png) | ![数据分析](docs/screenshots/02-analysis.png) |
| **模型比较** | **实验设计** |
| ![模型比较](docs/screenshots/03-comparison.png) | ![实验设计](docs/screenshots/04-design.png) |

四页完整工作流总览：

![四页工作流总览](docs/promo/overview-1920x1500.png)

## 项目定位

化学动力学实验通常只有一组带噪声的浓度–时间数据。学生需要回答三个不同层次的问题：

| 层次 | 问题 | 本项目的回答方式 |
| --- | --- | --- |
| 数值 | 常微分方程解得对不对？ | RK4 与 DOPRI5 双求解器；解析解对照；守恒与收敛阶测试 |
| 估计 | 参数能不能被估出来？ | 拟合前可辨识性门控；秩、条件数、相对标准误；不可辨识时拒绝拟合 |
| 可信度 | 区间与比较是否可信？ | SE/Wald、Bootstrap Percentile/BCa、Profile likelihood、AIC/AICc/BIC，全部携带可靠性状态 |
| 设计 | 下一批实验点采哪里？ | Fisher 信息与离散候选网格上的 D-最优采样（局部近似） |

目标不是“跑出一个数”，而是让每个数都带上假设、失败路径与适用范围。

## 功能范围

| 页面 | 路由 | 已实现能力 |
| --- | --- | --- |
| 实验工作台 | `/` | 预设反应卡片、示例数据、实验概览；一键模拟实验依次载入数据、确认初始状态、预览曲线并拟合；失败时留在原地显示具体错误 |
| 数据分析 | `/analysis` | CSV 全有或全无导入（错误带行号）、单位换算、初始状态确认、参数设置、DOPRI5 曲线预览、只读数据表、CSV 导出 |
| 模型比较 | `/comparison` | A→B 的 Brent 拟合与多参数 LM 拟合（对数参数化、界投影、多起点）；OLS/WLS；SE、95% CI、条件数、秩、可辨识性；分物种残差统计与图；JSON/CSV 导出；AIC/AICc/BIC 多模型比较；Bootstrap（Parametric/Residual，Percentile/BCa）；Profile likelihood |
| 实验设计 | `/design` | Wald / Bootstrap / 预测带三种不确定度视图；D-最优采样在离散候选网格上最大化 log det F（Worker 计算，明确标注为网格上的近似局部最优） |

### 已注册的 7 个动力学模型

| modelId | 反应 | 物种 | 自由参数 |
| --- | --- | --- | --- |
| `first-order-decay` | A → B（一级） | A, B | k（s⁻¹） |
| `consecutive-first-order` | A → B → C（连串一级） | A, B, C | k₁, k₂（s⁻¹） |
| `reversible-first-order` | A ⇌ B（可逆一级） | A, B | kf, kr（s⁻¹） |
| `parallel-first-order` | A → B / A → C（平行一级） | A, B, C | k₁, k₂（s⁻¹） |
| `second-order-decay` | A → B（二级） | A, B | k（L·mol⁻¹·s⁻¹） |
| `bimolecular-second-order` | A + B → C（二级） | A, B, C | k（L·mol⁻¹·s⁻¹） |
| `reversible-bimolecular` | A + B ⇌ C（可逆双分子） | A, B, C | kf（L·mol⁻¹·s⁻¹）, kr（s⁻¹） |

模型清单与参数界以 [`src/engine/models/registry.ts`](src/engine/models/registry.ts) 及各模型文件为准。

## 快速演示

### 主案例：`demo-ab` 一键模拟实验

1. 打开实验工作台，选择 **A → B 模拟实验（一键演示）**。
2. 点击 **一键模拟实验**：载入 31 个数据点（0–60 s、1% 相对噪声、seed 42），展示并确认初始状态 `{t₀: 0, A: 1, B: 0}`，用 DOPRI5 预览曲线并拟合一阶速率常数 k。
3. 成功后自动进入模型比较页，查看 k̂、SE、95% CI、SSE/RMSE/R²、秩与条件数、残差图与分物种诊断。
4. 导出残差 CSV 与结果 JSON；检查文件头中的单位、模型、初始状态与种子等溯源信息。
5. 到实验设计页切换 Wald / Bootstrap / 预测带视图，比较三种不确定度表述。

可复现结果：真值 k = 0.1 s⁻¹，拟合结果约 **0.09947 s⁻¹**（相对误差约 0.53%），R² ≈ **0.9997**。

> 一键演示把预设真值同时用作初值与初始状态，目的是确定性展示算法链路；它不代表未知参数下的自动初始化能力。

### 扩展案例：`preset-abc` 连串反应

1. 在数据分析页载入 **A → B → C 模拟数据**（51 点、0–100 s、1% 噪声、seed 7，真值 k₁ = 0.1、k₂ = 0.05 s⁻¹）。
2. 首行预填的 A₀ 只是建议，确认初始状态前不参与计算；确认后预览并拟合。
3. 在模型比较页查看 k₁、k₂、参数相关性、条件数与残差；再用多模型比较查看 AIC/AICc/BIC 排名。
4. 用 Bootstrap / Profile 查看区间；到实验设计页运行 D-最优采样，比较优化前后的 log det F。

可复现结果：k₁ ≈ **0.09859 s⁻¹**、k₂ ≈ **0.04898 s⁻¹**，R² ≈ **0.9985**。

> UI 路径使用首行预填的 A₀（约 1.02759），与引擎以 A₀ = 1 运行的结果略有差异，属正常现象。

## 技术架构

| 维度 | 选型 |
| --- | --- |
| UI | React 19.3、Ant Design 6.7、ECharts 6.1、React Router 7.18 |
| 语言与构建 | TypeScript 5.9（strict）、Vite 7.3 |
| 状态 | Zustand 5.1 |
| 测试 | Vitest 4.1（与源码同目录的 `*.test.ts`） |
| CSV | PapaParse 5.7 |
| 并行 | 4 套 Web Worker：bootstrap / comparison / profile / sampling |
| 桌面 | Electron 45.5 + electron-builder 26.18（NSIS x64） |

```text
src/
  engine/          # 纯 TypeScript 科学计算引擎（ESLint 禁止 import React/DOM/UI）
    types/         # 数据、模型、求解器、拟合、不确定度、比较契约 + EngineResult 错误体系
    solver/        # RK4、DOPRI5
    models/        # 7 个动力学模型、稳定数值辅助与注册表
    data/          # 单位换算、校验、CSV 导入、模拟数据生成、CSV/JSON 导出
    fitting/       # Brent、有界 LM、Jacobian、加权、指标/残差诊断、SE/CI/条件数
    uncertainty/   # Bootstrap、BCa/Jackknife、Profile、预测带、Fisher 信息
    design/        # D-最优采样设计
    comparison/    # 多模型信息准则比较
    analysis/      # Monte Carlo 研究层（不进入普通工作流）
    random/        # 种子随机数
  pages/           # 工作台 / 数据分析 / 模型比较 / 实验设计
  components/      # 图表（ECharts）、表格、初始状态/参数面板、布局
  stores/          # Zustand 状态与工作流动作
  workers/         # Worker 协议、编排、取消与陈旧结果防护
  presets/         # 预置模拟数据集（携带已知真值，仅用于演示）
  lib/ hooks/      # 下载助手、错误码中文映射、useECharts
docs/              # PRD、架构设计、项目摘要、文档索引、部署候选方案、截图
```

依赖方向为 `pages → stores/components → workers → engine`；`src/engine` 不依赖 React、DOM 或页面状态。Bootstrap、Profile、模型比较与采样优化在 Worker 中运行，主线程保持可交互。

桌面封装使用 Electron 内嵌静态 HTTP 服务，使 Worker、刷新与 SPA 路由和浏览器一致：

```bash
npm run desktop:start   # 启动桌面壳
npm run desktop:build   # 构建 NSIS x64 安装包（release/）
```

首次启动或 `dist` 不存在时，需要先运行 `npm run build`，再运行 `npm run desktop:start`。

**状态说明**：桌面构建脚本与 Electron 入口已合入 `main`。Windows NSIS x64 安装包已在独立 Windows 电脑上完成人工安装、启动、核心功能和卸载验收；macOS/Squirrel 尚未验证。安装包未签名，图标为临时占位，正式分发前需补齐。

## 核心算法与数据结构

| 主题 | 实现要点 | 源码 |
| --- | --- | --- |
| 自适应积分 | Dormand–Prince 5(4)，FSAL，自适应步长，输出时刻精确落点 | [`src/engine/solver/dopri5.ts`](src/engine/solver/dopri5.ts) |
| 定步长积分 | 经典 RK4，教学对照与四阶收敛测试 | [`src/engine/solver/rk4.ts`](src/engine/solver/rk4.ts) |
| 一维优化 | 64 点对数网格预扫 + Brent（黄金分割 + 抛物线插值），预算 266 次评估 | [`src/engine/fitting/brent.ts`](src/engine/fitting/brent.ts) |
| 单参数拟合 | A→B 的 k 拟合；DOPRI5 预测；缺失观测显式计数 | [`src/engine/fitting/firstOrderFit.ts`](src/engine/fitting/firstOrderFit.ts) |
| 多参数拟合 | 有界 Levenberg–Marquardt，对数参数化、界投影、多起点、平坦性回退 | [`src/engine/fitting/levenbergMarquardt.ts`](src/engine/fitting/levenbergMarquardt.ts) |
| 雅可比与加权 | 解析导数优先、中心差分回退；OLS/WLS 按物种声明 σ | [`src/engine/fitting/jacobian.ts`](src/engine/fitting/jacobian.ts)、[`weights.ts`](src/engine/fitting/weights.ts) |
| 可辨识性 | 秩、条件数、相对标准误、拟合前平坦性门控；失败返回 `FIT_NOT_IDENTIFIABLE` | [`src/engine/fitting/uncertainty.ts`](src/engine/fitting/uncertainty.ts)、[`fitQuality.ts`](src/engine/fitting/fitQuality.ts) |
| Bootstrap | Parametric / Residual；确定性 `replicateSeed(master, index)`；残差按物种分池并中心化，仅 OLS | [`src/engine/uncertainty/bootstrap.ts`](src/engine/uncertainty/bootstrap.ts)、[`resample.ts`](src/engine/uncertainty/resample.ts) |
| BCa / Jackknife | 偏差与加速度校正；任一 Jackknife 删除失败即拒绝 BCa（D8） | [`src/engine/uncertainty/bca.ts`](src/engine/uncertainty/bca.ts)、[`jackknife.ts`](src/engine/uncertainty/jackknife.ts) |
| Profile likelihood | 网格扫描 + 端点细化；局部重优化 nuisance 参数 | [`src/engine/uncertainty/profile.ts`](src/engine/uncertainty/profile.ts) |
| Fisher 信息 | `JᵀWJ`、特征值、Cholesky log-det、秩与条件数 | [`src/engine/uncertainty/fisher.ts`](src/engine/uncertainty/fisher.ts) |
| 模型比较 | 高斯 AIC/AICc/BIC；一致观测集检查；Akaike 权重 | [`src/engine/comparison/ic.ts`](src/engine/comparison/ic.ts)、[`multiModel.ts`](src/engine/comparison/multiModel.ts) |
| D-最优设计 | 候选网格、rank-first 贪心 + 单点交换、最终复评 | [`src/engine/design/sampling.ts`](src/engine/design/sampling.ts) |
| CSV 与校验 | 全有或全无导入、行号错误、单位元数据冲突拒收 | [`src/engine/data/csv.ts`](src/engine/data/csv.ts)、[`validate.ts`](src/engine/data/validate.ts) |

核心数据结构：

| 类型 | 作用 | 定义 |
| --- | --- | --- |
| `DataPoint` / `ExperimentDataset` | 时间点、按物种浓度、单位与来源；缺失物种不填 0 | [`src/engine/types/data.ts`](src/engine/types/data.ts) |
| `InitialState` | t₀ 与各物种初值，必须由用户确认 | [`src/engine/types/data.ts`](src/engine/types/data.ts) |
| `KineticModel` / `ParameterSpec` | 物种顺序、参数界、RHS 与可选解析解 | [`src/engine/types/model.ts`](src/engine/types/model.ts) |
| `FitConfig` / `FitResult` | 拟合输入、参数、残差、指标、观测计数 | [`src/engine/types/fitting.ts`](src/engine/types/fitting.ts) |
| `BootstrapConfig` / `UncertaintyResult` | 重采样方法、可靠性状态、区间与原因码 | [`src/engine/types/uncertainty.ts`](src/engine/types/uncertainty.ts) |
| `EngineResult<T>` | `ok` / `error` 判别联合，贯穿引擎 API | [`src/engine/types/errors.ts`](src/engine/types/errors.ts) |

复杂度与设计取舍的详细口径（计数口径而非实测基准）见 [P1–P7 开发报告](ChemKinetics_Studio_P1-P7_Development_Report.md) 与源码注释。

## 数据与单位约定

- 引擎内部只认 **s** 与 **mol/L**；一级速率常数单位为 s⁻¹，二级为 L·mol⁻¹·s⁻¹。换算只发生在导入/导出边界。
- CSV 必须有 `time` 列（大小写不敏感）和至少一个物种列；空单元格表示缺失，不参与计算，也不会被静默删除或补值。
- 导入是全有或全无：数值非法、负时间、负浓度、重复时间、字段数与表头不一致、引号未闭合等都会整份拒收，错误带文件行号。
- `#` 开头为注释或元数据；文件中的单位元数据必须与界面选择一致，否则拒绝导入。
- 初始状态与观测严格分离：预填只是建议，用户确认前不参与任何计算。
- 预置数据带 `synthetic: true`，界面显著标注“模拟数据，非真实实验”。

## 快速开始

环境：**Node.js 24** 与 npm（CI 使用 Node 24；本页与测试数字均在 Node 24 环境验证）。浏览器端无需后端服务。

首次获取与运行：

```bash
git clone https://github.com/twilight1111/chemkinetics-studio.git
cd chemkinetics-studio
npm ci           # 严格按 package-lock.json 安装
npm run dev      # 开发服务器，默认 http://localhost:5173
```

安装完成后，以下验证命令可直接逐条复制：

```bash
npm test         # 全量非门控测试（vitest run）
npm run lint     # ESLint
npm run build    # tsc --noEmit + vite build（输出 dist/）
npm run preview  # 预览生产构建
```

若只需静态预览：先 `npm run build`，再 `npm run preview`。

## 测试与验证

测试分三层，不能相互替代，也不能把定向测试数相加冒充全量。

以下为清理前已完成的既有实测记录；SEC-Final-3 未安装依赖、未重跑 npm 测试。

| 层级 | 命令/内容 | 既有实测记录（SEC-Final-3 未重跑） |
| --- | --- | --- |
| 全量非门控测试 | `npm test` | 134 个文件：122 通过 / 12 跳过；1918 个用例：**1898 通过 / 20 跳过 / 0 失败**；142.77 s；退出码 0 |
| 静态检查 | `npm run lint` | 退出码 0 |
| 类型与构建 | `npm run build`（内含 `tsc --noEmit`） | 退出码 0 |
| 变更检查 | `git diff --check` | 无输出 |
| 定向算法验证 | 解析解对照、参数恢复、Profile 验收、CSV round-trip 等 | 见测试源码与 P1–P7 报告 |
| 统计研究 | P6-4 Monte Carlo 覆盖率（16,100 trials） | SEC-Final-3 未重跑；失败结论原样保留（教师评审后已按原配置完整重跑，见修订记录） |

门控测试（`*.gated.test.ts`）默认跳过，由环境变量开启；跳过是设计行为，不是失败。SEC-Final-3 未运行 npm 测试、Monte Carlo 或门控昂贵实验。

教师评审后（PR #17/#18 已由维护者合并入 `main`；本交付线以 cherry-pick 集成同一 head 提交，未推送 `main`）在 Node 24 上重跑：`npm test` 136 个文件（124 通过 / 12 跳过）、1928 个用例（**1908 通过 / 20 跳过 / 0 失败**，163.91 s，退出码 0），`npm run lint` 与 `npm run build` 退出码 0；P6-4 的 16 臂 16,100 trial 按原配置完整重跑，旧新对照与门控重判见 [docs/Post_Review_Revision_Record.md](docs/Post_Review_Revision_Record.md)。上表为清理前的既有记录，不因本次重跑而改写。

代表结果：

| 验证项 | 结果 |
| --- | --- |
| A→B 数值解 vs 解析解 | 最大误差约 `2.17e-12` |
| A→B→C 数值解 vs 解析解 | 约 `4.32e-12`–`5.92e-12` |
| `demo-ab` 一键演示 | k̂ ≈ 0.09947 s⁻¹（真值 0.1），R² ≈ 0.9997 |
| `preset-abc` | k₁ ≈ 0.09859、k₂ ≈ 0.04898 s⁻¹，R² ≈ 0.9985 |
| 不可辨识数据 | 拟合前返回 `FIT_NOT_IDENTIFIABLE`，不输出伪收敛结果 |

## P1–P7 开发历程

完整阶段记录、关键文件、测试台账与 PR 编年见
**[ChemKinetics_Studio_P1-P7_Development_Report.md](ChemKinetics_Studio_P1-P7_Development_Report.md)**。

> 该报告成稿于 Windows 桌面分支合并前（当时 `main` 为 `8e1dc01`，这是明确标注的历史记录，不是当前提交）；之后 PR #16 已合入桌面封装。桌面交付状态以本页「技术架构」为准。

| 阶段 | 主题 | 关键增量 |
| --- | --- | --- |
| P1 | 最小可用工作流 | RK4/DOPRI5、A→B 拟合、CSV 校验、四页面骨架 |
| P2 | 拟合加固 | 有界 LM、WLS、残差诊断、科学质量与可辨识性 |
| P3 | 参数化 Bootstrap | Worker 栈、可靠性状态、Percentile CI、导出 |
| P4 | 实验设计 | Fisher 信息、D-最优采样、Sampling Worker 与 UI |
| P5 | 模型扩展 | 7 个动力学模型、可辨识性门控、独立数值参考 |
| P6 | 比较与统计研究 | 多模型比较、Profile、BCa/Jackknife、Monte Carlo 覆盖研究 |
| P7 | 残差重采样与披露 | 残差 Bootstrap、三方法展示、预测区间、F1–F4 |
| 交付 | Windows 桌面封装 | Electron + NSIS；NSIS x64 已在独立 Windows 电脑完成安装/启动/核心功能/卸载验收；macOS/Squirrel 未验证 |

## AI 协作与学术诚信

| 工具 | 参与范围 |
| --- | --- |
| Qoder | 代码实现、测试编写与运行、文档起草、数值复算 |
| ChatGPT | 任务规划、理论讨论、审查建议 |

工作边界：

- AI 执行的复算不冒充作者亲自审计；关键科学判断、阶段验收与最终提交由人工决定。
- 测试、截图、导出与引用均来自真实运行或可追溯来源；未编造数据、结果或协作记录。
- 失败结论（BCa 可用率不足、G8 不可验证、Profile 全局最优性未验证等）原样保留，不因展示需要而删除。
- 课程要求的完整 AI 使用声明与确认页随课程提交包提供；本仓库不代替作者签署。

## 已知局限与科学边界

- **收敛不等于模型正确**：质量标记 `ok` 只表示未触发无效规则；失配需人工查看残差。
- **没有自动失配检测器**：无残差正态性/独立性检验、交叉验证或拟合优度检验。
- **单次区间覆盖真值不构成 95% 覆盖率验证**：覆盖率结论以 P6-4 Monte Carlo 研究为准。
- **P6-4 G4**：原判 FAIL（BCa 可用率不足）作为历史记录保留；教师评审修复收敛误判后按原配置重跑、按原标准改判为通过（S1 可用率 0.998、S4 1.000），冻结的 D8 规则未放宽。
- **P6-4 G8 不可验证**：端点统计量未固定，复合结论不可验证（教师评审后重跑仍为不可验证）。
- **初始浓度不确定性未解决**：以首行观测作为初始浓度会使区间偏窄、覆盖率下降；PR #18 仅增加界面风险提示（不改变拟合数值与质量判定），未实现初始浓度联合拟合。
- **Profile likelihood 全局最优性 NOT VERIFIED**：实现为局部重优化，不保证 nuisance 参数全局最优；弱可辨识下大量区间不可用。
- **Wald 依赖局部二次近似**：弱可辨识或权重错设时可能过覆盖或欠覆盖。
- **模拟噪声与 OLS 假设不完全一致**：预置数据使用相对噪声，OLS 假设同方差绝对误差；可用 WLS 声明分物种 σ，但 σ 必须来自仪器规格或先验知识。
- **D-最优是离散网格上的近似局部最优**：不保证全局最优。
- **一键演示使用已知真值初值**：A→B→C 的 UI 路径使用首行预填 A₀，与引擎 A₀ = 1 的结果不同属正常。
- **数据表只读**：无账户、无持久化，刷新后状态清空。
- **Windows 安装包**：NSIS x64 安装包已在独立 Windows 电脑上完成人工安装、启动、核心功能和卸载验收；macOS/Squirrel 尚未验证。安装包未签名，图标为临时占位。
- **LICENSE 缺失**：公开分发前需确认许可方式。

## 项目文档

| 文档 | 内容 |
| --- | --- |
| [docs/PROJECT_SUMMARY.md](docs/PROJECT_SUMMARY.md) | 2–4 页技术摘要 |
| [docs/INDEX.md](docs/INDEX.md) | 文档与代码阅读索引 |
| [docs/PRD.md](docs/PRD.md) | 产品需求（历史基线，2026-11-13） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 分层架构与引擎契约（历史基线，2026-11-13；最终实现以源码为准） |
| [docs/deployment/](docs/deployment/) | 双环境部署候选方案；Deploy Production 的 Build and verify 构建 job 成功，Deploy to production server job skipped；Environment/Secrets 未配置，未观察到实际生产部署 |
| [P1–P7 开发报告](ChemKinetics_Studio_P1-P7_Development_Report.md) | 完整开发历程 |
| [docs/Post_Review_Revision_Record.md](docs/Post_Review_Revision_Record.md) | 教师评审后修订记录：PR #17/#18 变更、按原配置重跑的旧新对照与门控重判 |

外部框架与库（React、Vite、Vitest、antd、ECharts 等）按各自许可证使用。仓库当前没有 LICENSE 文件；如公开分发，需先确认许可方式。

## 开发约定

- 约定式提交；不 force push。
- CI 在 PR 与 `main` push 上运行 `npm ci` → `npm run lint` → `npm test` → `npm run build`。
- `src/engine` 禁止依赖 React/DOM；科学结论与 UI 状态分离。
- 阶段完成后提交人工审核，不自动进入下一阶段。
