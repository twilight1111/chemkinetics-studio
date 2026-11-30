# ChemKinetics Studio — P1–P7 全开发线路报告

> 本报告按开发顺序完整记录 P1 → P7 的能力演进，而非以某一阶段为中心。所有代码、测试、合并与桌面交付信息均以仓库实际状态为依据；未核验项明确标注。

| 项目 | 值 |
| --- | --- |
| 仓库 | `twilight1111/chemkinetics-studio` |
| 报告日期 | 2026-11-30 |
| 当前 main | `8e1dc01`（Merge PR #15，UI 视觉升级） |
| P7 合并 | `a075b0e`（PR #14） |
| 桌面交付分支 | `feat/windows-installer-delivery` @ `65a56b6`（已推送，待 CI 与合并） |
| 产品版本 | 0.1.0 |
| 安装包 | `release/ChemKinetics Studio-Setup-0.1.0.exe` |
| 安装包大小 | 122,400,090 字节（约 116.73 MiB） |
| 安装包 SHA-256 | `fa99fa33c5135a9e187889b6a5d0e0c9eaba1a8b38bbfdc13bf1c19a7a001391` |
| 测试基线（P7 最终字节） | 122 文件通过 + 12 gated 跳过；1898 用例通过 + 20 跳过 |

---

## 1. 摘要与项目定位

ChemKinetics Studio 是一个面向化学动力学实验数据的科学计算工作台，端到端覆盖：

**数据导入/合成 → 动力学模型拟合 → 残差诊断与科学质量判定 → 参数不确定度 → 模型比较 → 实验采样设计 → 结果与溯源导出。**

目标用户包括化学专业本科生、动力学研究人员，以及需要数值拟合与不确定度分析的科研人员。

项目坚持一条核心原则：**收敛不等于科学有效，拒绝伪造结果**。所有区间、诊断与比较都携带显式假设、可靠性状态与拒绝原因；方法不成立时返回明确原因码，而不是编造端点。

P1–P7 的演进主线：

| 阶段 | 主题 | 关键增量 |
| --- | --- | --- |
| P1 | 最小可用工作流 | 求解器、A→B 拟合、数据校验、四页面骨架 |
| P2 | 拟合加固 | 有界 LM、WLS、诊断、科学质量与可辨识性 |
| P3 | 参数化 Bootstrap | Worker 栈、可靠性状态、Percentile CI、导出 |
| P4 | 实验设计 | Fisher 信息、D-最优采样、Sampling Worker 与 UI |
| P5 | 模型扩展 | 7 个动力学模型、可辨识性门控、独立数值参考 |
| P6 | 比较与统计研究 | 多模型比较、Profile、BCa/Jackknife、Monte Carlo 覆盖研究 |
| P7 | 残差重采样与披露 | 残差 Bootstrap、三方法展示、预测区间、F1–F4 |
| 交付 | Windows 桌面版 | Electron + NSIS 安装包、快捷方式、用户数据保留 |

---

## 2. 技术栈与分层架构

| 维度 | 内容 |
| --- | --- |
| 前端 | React 19.3.1、Ant Design 6.7、ECharts 6.1、Zustand 5.1、React Router 7.18 |
| 视觉 | PR #15 的 linear-dark 外壳、动效导航与图表缩放（最终 UI） |
| 构建/语言 | Vite 7.3.8、TypeScript 5.9.3（strict）、ESLint、Prettier、Vitest 4.1 |
| 引擎 | `src/engine/` 纯 TS：数据、求解器、模型、拟合、不确定度、比较、设计、导出 |
| 并行 | `src/workers/` 四套 Worker：bootstrap / comparison / profile / sampling |
| 状态 | `src/stores/`：dataset / model / results / bootstrap / comparison / profile / sampling |
| 页面 | Workbench、Analysis、ModelComparison、ExperimentDesign |
| 依赖规则 | engine ← workers ← stores/components ← pages；引擎不依赖 React/浏览器 |
| 桌面 | Electron 45.5.0 + electron-builder 26.18.0（NSIS x64） |

端到端数据流：

```mermaid
flowchart LR
    A["数据导入 / 合成"] --> B["模型 + 求解器"]
    B --> C["拟合：Brent / LM / OLS / WLS"]
    C --> D["诊断与科学质量"]
    D --> E["不确定度：Wald / Fisher"]
    E --> F["Bootstrap：参数化 / 残差"]
    F --> G["Percentile / BCa / Jackknife"]
    E --> H["Profile Likelihood"]
    D --> I["多模型比较：AIC / AICc / BIC"]
    D --> J["实验设计：D-optimal"]
    E --> K["预测区间：Delta method"]
    F --> K
    G --> L["导出：JSON / CSV + 溯源"]
    H --> L
    I --> L
    J --> L
    K --> L
```

文档基线：`docs/PRD.md`、`docs/ARCHITECTURE.md`、`README.md`。

---

## 3. P1 — 最小可用工作流与科学计算内核

| 能力 | 实现 | 关键文件 |
| --- | --- | --- |
| 数值积分 | 固定步长 RK4 + 自适应 Dormand–Prince 5(4)，显式容差与错误契约 | `src/engine/solver/rk4.ts`、`dopri5.ts` |
| 模型契约 | 物种、参数、速率与雅可比接口；解析导数 + 数值回退 | `src/engine/types/model.ts`、`src/engine/fitting/jacobian.ts` |
| 首个模型 | A→B 一级反应解析解（数值稳定形式） | `src/engine/models/firstOrderDecay.ts` |
| 数据层 | CSV 严格校验、单位换算、缺失值语义、合成数据、导出 | `src/engine/data/validate.ts`、`units.ts`、`synthetic.ts`、`export.ts` |
| 拟合 | A→B 单参数有界 Brent（全局括根） | `src/engine/fitting/brent.ts`、`firstOrderFit.ts` |
| 指标/诊断 | R²、RMSE、MAE、分物种统计、残差序列 | `src/engine/fitting/metrics.ts`、`diagnostics.ts` |
| UI | 四页面、一键演示、数据表、拟合配置/结果、残差图、诚实错误显示 | `src/pages/` |
| 明确边界 | 未实现模型/优化器返回 `NOT_IMPLEMENTED` | `src/engine/fitting/index.ts` |

P1 建立了后续所有阶段的契约：`FitResult`、单位语义、错误码与页面骨架。

---

## 4. P2 — 拟合加固、WLS 与“收敛≠科学有效”

| 能力 | 实现 | 关键文件 |
| --- | --- | --- |
| 通用有界 LM | 多参数有界 Levenberg–Marquardt，多起点，尺度归一化与平坦性回退 | `src/engine/fitting/levenbergMarquardt.ts` |
| 雅可比 | 解析导数，缺失时数值差分回退 | `src/engine/fitting/jacobian.ts` |
| 加权 | OLS/WLS、每物种 σ、相对下限、零/溢出防护 | `src/engine/fitting/weights.ts` |
| 科学质量 | `valid/suspect/invalid` + 警告；秩/条件数可辨识性 | `src/engine/fitting/fitQuality.ts`、`uncertainty.ts` |
| 输入加固 | 负/零/非有限浓度、IC 不一致、重复 time 表头、单位冲突一律拒绝 | `src/engine/data/validate.ts`、`units.ts` |
| 回归夹具 | M01–M04B：干净、噪声、非零初始、近退化、A-only 不可辨识 | `src/engine/data/__fixtures__/p2/` |
| UI | WLS 配置、诊断展示、初始猜测输入 | `src/pages/`、`src/components/` |

P2 确立了贯穿项目的方法论：拟合收敛只是必要条件，科学有效性由独立质量门控判定。

---

## 5. P3 — 参数化 Bootstrap、Worker 与可靠性

| 能力 | 实现 | 关键文件 |
| --- | --- | --- |
| Bootstrap 核心 | 参数化高斯重采样、确定性种子、复制记账、Percentile CI（type-7） | `src/engine/uncertainty/bootstrap.ts`、`resample.ts`、`bootstrapStats.ts` |
| 预检门控 | 不可辨识、噪声尺度不可用、未收敛、质量 invalid、噪声退化 → `not-executed` | `src/engine/uncertainty/bootstrap.ts` |
| 可靠性 | `reliable/caution/unreliable/not-executed` + 机器原因码 | `src/engine/types/uncertainty.ts` |
| Worker 栈 | 真实取消、进度上报、陈旧 taskId 丢弃、Worker 内重拟合 | `src/workers/bootstrap*.ts` |
| UI | 配置/进度/结果/图表、P2 vs P3 方法对照 | `src/components/bootstrap/` |
| 导出 | JSON + 逐复制/逐参数 CSV，含种子、方法、可靠性、假设 | `src/engine/data/bootstrapExport.ts` |

---

## 6. P4 — Fisher 信息与 D-最优实验设计

| 子阶段 | 能力 | 关键文件 |
| --- | --- | --- |
| P4-1 | Fisher 信息 JᵀWJ（W=(1/σ)²）、特征值/Cholesky log-det、秩与条件数、置信椭球语义 | `src/engine/uncertainty/fisher.ts`、`fisherDiagnostics.ts` |
| P4-2 | D-最优设计：候选网格、rank-first 贪心 + Fedorov 单点交换、均匀基线对照、显式 σ 要求 | `src/engine/design/sampling.ts` |
| P4-3 | Sampling Worker 栈、store、校验/展示/图表、页面接线、JSON/CSV 导出 | `src/workers/sampling*.ts`、`src/stores/samplingStore.ts`、`src/components/design/`、`samplingExport.ts` |

验收记录：真实浏览器 E01–E17、竞态 R1–R4、数据集不可变性测试。

---

## 7. P5 — 动力学模型扩展与可辨识性

当前注册 7 个模型（`src/engine/models/registry.ts`）：

| modelId | 名称 | 自由参数 |
| --- | --- | --- |
| `first-order-decay` | A → B（一级） | k |
| `consecutive-first-order` | A → B → C（连串一级） | k1, k2 |
| `reversible-first-order` | A ⇌ B（可逆一级） | kf, kr |
| `parallel-first-order` | A → B / A → C（平行一级） | k1, k2 |
| `second-order-decay` | A → B（二级） | k |
| `bimolecular-second-order` | A + B → C（二级） | k |
| `reversible-bimolecular` | A + B ⇌ C（可逆双分子） | kf, kr |

| 工程能力 | 实现 | 关键文件 |
| --- | --- | --- |
| 数值稳定 | 稳定函数复用、稳定三重积、各模型解析雅可比 | `src/engine/models/relaxation.ts`、`secondOrderNumerics.ts` |
| 可辨识性 | 拟合前平坦性门控 + 拟合后秩/条件数 + 相对标准误诊断 | `src/engine/fitting/uncertainty.ts`、`src/engine/uncertainty/fisher.ts` |
| 独立参考 | P5-2 对 A/B/Jacobian 的独立高精度（Decimal）参考与守恒测试 | `src/engine/fitting/*.test.ts`、`src/engine/models/*.test.ts` |

---

## 8. P6 — 比较、Profile、BCa 与覆盖率研究

### 8.1 P6-1 多模型比较

| 能力 | 实现 |
| --- | --- |
| 信息准则 | 高斯 AIC/AICc/BIC，方差参数按剖面处理（K=p+1）；SSE=0 返回 null |
| 可比性 | 观测集指纹与一致性检查，仅同观测集比较，排除项显式记录 |
| 引擎/Worker/UI | 候选拟合、排除原因、排序；Comparison Worker、store、多模型叠加图、JSON/CSV |

关键文件：`src/engine/comparison/ic.ts`、`observationSet.ts`、`multiModel.ts`、`src/workers/comparison*.ts`、`src/components/comparison/MultiModelComparisonPanel.tsx`。

### 8.2 P6-2 Profile Likelihood

网格 + 端点细化；状态 `closed/bound-limited/unbracketed/disconnected/incomplete/unavailable`；结果携带 assumptions/warnings，不使用 Wald 近似替代。关键文件：`src/engine/uncertainty/profile.ts`、`src/workers/profile*.ts`、`src/components/profile/ProfileLikelihoodPanel.tsx`。

### 8.3 P6-3 BCa 与 Jackknife

| 能力 | 实现 |
| --- | --- |
| 正态分位 | Φ 与 Φ⁻¹（`src/engine/uncertainty/normal.ts`） |
| BCa | z₀、加速度、调整分位数、显式拒绝原因（非有限、比例退化、加速度退化、α 越界、区间倒置） |
| Jackknife | 逐标量 `(t, species)` 观测删除，失败分类（fit-error / not-converged / invalid-quality / bound-hit） |
| D8 规则 | 任一删除失败即拒绝 BCa；Percentile 不受影响 |

### 8.4 P6-4 Monte Carlo 覆盖率研究

- 预登记冻结设计：16 条实验臂、16,100 次 trial、约 16,340,000 次 Bootstrap 重拟合，单机约 87.5 分钟。
- 主结果摘录：

| 场景 | 方法 | 可用率 | 条件覆盖 | 无条件覆盖 |
| --- | --- | --- | --- | --- |
| S1 良态 | BCa | 0.597 | k1 0.9514 / k2 0.9464 | 0.568 / 0.565 |
| S4 良态 | BCa | 0.896 | kf 0.9509 / kr 0.9531 | 0.851 / 0.853 |
| S5 弱可辨识 | Wald | 0.980 | 0.968（过覆盖） | 0.9490 / 0.9481 |
| S5 弱可辨识 | Profile(closed) | kf 0.252 / kr 0.113 | 0.976 / 1.000 | 0.2455 / 0.1130 |
| S7 权重错设 | Wald | 0.994 | k2 0.8883 | 0.883 |
| S8 模型错设 | BCa | 0.000 | NA | 0.000 |

- 结论要点：良态场景四方法接近名义 0.95；恒等式 `C_uncond = Availability × C_cond` 成立；失败分层 Fit-valid ⊇ Wald/Bootstrap ⊇ BCa；错设主导 S7/S8；G4 不通过（BCa 可用率），不放宽冻结的 D8；G8 判定为不可验证；S10 仅验证固定数据集下的独立 Bootstrap 子流，不构成实验层面独立重复。
- 独立核验：16/16 臂审计与记账一致，S8 995/995 trial 重放一致，六张最终图逐值可追溯、二次渲染 SHA-256 一致。
- 资产：`P6-4_*.md`、`artifacts/p6-4/**`；P7 与本轮均未修改、未重跑。

---

## 9. P7 — 残差 Bootstrap、不确定度展示与预测区间

### 9.1 P7-0 基线审计

从合并前 origin/main `62e9fad` 切出，审计既有 Bootstrap/BCa/Jackknife/Worker/导出契约，确定在同一编排内新增残差分支，不另起管线；冻结 8 项设计决策（OLS-only、按物种分池、硬下限 5/软阈值 10、D8 不放宽、确定性种子、`synthetic: true`、仅观测范围、不动 P6-4）。

### 9.2 P7-1 残差 Bootstrap

| 维度 | Parametric | Residual |
| --- | --- | --- |
| 噪声来源 | 高斯噪声 | 拟合残差（经验分布） |
| 分布形状 | 强制正态 | 保留偏斜/厚尾 |
| 权重支持 | OLS 与 WLS | **仅 OLS**；WLS 拒绝（`wls-not-supported`） |

算法：按物种 `j` 建池并中心化，`e^{c}_{ij} = e_{ij} − ē_j`；第 `b` 次复制从本物种池有放回抽取叠加到预测值；用相同模型/边界/权重/初值重拟合。随机数由 `replicateSeed(masterSeed, index)` 确定，与分块顺序无关。

门控与拒绝：

- 硬下限 `MIN_RESIDUAL_POOL = 5`：任一物种池 < 5 拒绝（`insufficient-residual-pool`）。
- 软阈值 `RESIDUAL_POOL_CAUTION_THRESHOLD = 10`：`5 ≤ n_j < 10` 照常计算，但 `caution` + 物种级警告；不改变端点、`intervalsReliable` 与 BCa 规则。
- 非有限残差拒绝；未收敛/质量 invalid/不可辨识/噪声不可用沿用 P3 原因码。

BCa 集成：z₀ 来自成功残差复制；加速度来自原始数据逐标量 Jackknife；D8 任一删除失败即拒绝 BCa。

关键文件：`src/engine/uncertainty/resample.ts`、`bootstrap.ts`、`bca.ts`、`jackknife.ts`、`bootstrapStats.ts`、`src/engine/types/uncertainty.ts`、`src/workers/bootstrap*.ts`、`src/engine/data/bootstrapExport.ts`。

### 9.3 P7-2 不确定度展示与预测区间

- 三方法对照：Wald、Bootstrap Percentile、BCa；结果卡展示池大小、种子、成功率、失败分类、触界比例、假设与局限。
- 预测区间（Delta method）：

$$
\Sigma_{uv}=\rho_{uv}\,\mathrm{SE}_u\,\mathrm{SE}_v,\quad
V_{\text{param}}(t)=g(t)^{\top}\Sigma\,g(t),\quad
V_{\text{pred}}(t)=V_{\text{param}}(t)+\sigma^2
$$

$$
\hat y_s(t)\pm t_{0.975,\nu}\sqrt{V_{\text{pred}}(t)},\qquad \nu=n-p
$$

- OLS 的 `σ² = SSE/(n−p)`；WLS 使用声明 σ²（由 `w=1/σ²` 反推），且同物种权重必须一致。
- 仅观测时间范围、逐点而非同时；未知模型、物种不匹配、未收敛、协方差缺失、负方差等均返回明确拒绝原因。
- 陈旧结果防护：`fitConfigKey` + 数据集/拟合引用相等；渲染期隐藏与当前来源不匹配的旧结果。

### 9.4 F1–F4

| 编号 | 内容 | 行为 |
| --- | --- | --- |
| F1 | WLS 预测区间用 Student-t 而非 z | 显式披露，不得表述为严格已知-σ 精确推断 |
| F2 | 跨物种独立假设 | 披露相关误差未建模，宽度可能低估 |
| F3 | 小残差池 | <5 拒绝；5–9 照常但 caution，不改变端点 |
| F4 | 陈旧结果 | 数据集/拟合/配置变化后首帧隐藏 |

---

## 10. 质量与测试台账

| 时点 | 门禁结果 |
| --- | --- |
| P6-4 最终字节 | tsc/eslint/build/diff-check 0；118 文件通过 / 12 gated 跳过；1849 通过 / 20 跳过 / 0 失败 |
| P7 最终字节 | tsc/eslint/build/diff-check 0；122 文件通过 / 12 gated 跳过；1898 通过 / 20 跳过；vitest 153.23 s；vite build 34.84 s |
| 桌面交付分支 `65a56b6` | 依赖安装成功；`tsc --noEmit && vite build` 通过（14.59 s）；打包构建见 §12 |
| 打包运行时冒烟 | Electron win-unpacked + CDP：标题、5 个同源资源、Worker 可用、刷新正常 |
| 真实浏览器验收 | OLS/WLS 区间、残差 Bootstrap、BCa、小池警告、物种切换、陈旧结果隐藏共 8 项（前期记录） |

12 个 gated 测试文件（20 用例）由环境变量开启（`MC_*`、`BOOTSTRAP_COVERAGE` 等），默认跳过是设计行为，不是失败。

---

## 11. Git 与 PR 编年

| 顺序 | PR | 分支 | 阶段 | merge commit |
| --- | --- | --- | --- | --- |
| 1 | #1 | `feat/p2-fitting-upgrade` | P2 | `cebcf33` |
| 2 | #2 | `feat/p3-bootstrap-core` | P3 | `776fe92` |
| 3 | #3 | `feat/p4-1-fisher-information` | P4-1 | `acf4333` |
| 4 | #4 | `feat/p4-2-d-optimal-sampling` | P4-2 | `621a195` |
| 5 | #5 | `feat/p4-3-sampling-design-ui` | P4-3 | `01b41f0` |
| 6 | #6 | `fix/bootstrap-elapsed-time` | P3 修复 | `161fdbf` |
| 7 | #7 | `feat/p5-1-first-order-models` | P5-1 | `b6b385f` |
| 8 | #9 | `feat/p5-2-second-order-models` | P5-2 | `f754512` |
| 9 | #10 | `feat/p6-1-multi-model-comparison` | P6-1 | `c2a157c` |
| 10 | #8 | `chore/infra-01-dual-environment-deployment` | 部署基础设施 | `acd1f0a` |
| 11 | #11 | `feat/p6-2-profile-likelihood` | P6-2 | `9756373` |
| 12 | #12 | `feat/p6-3-bca` | P6-3 | `6a9dc84` |
| 13 | #13 | `feat/p6-4-coverage-monte-carlo` | P6-4 | `62e9fad` |
| 14 | #14 | `feat/p7-residual-bootstrap-uncertainty` | P7 | `a075b0e` |
| 15 | #15 | `feat/ui-linear-dark` | 最终 UI 视觉升级 | `8e1dc01` |
| 16 | 待合并 | `feat/windows-installer-delivery` | Windows 桌面交付 | `65a56b6` |

P1 为初始阶段，早于 PR #1。P7 分支 HEAD `88d5961` 是 `a075b0e` 的祖先，无强推、无历史改写。PR #15 由朋友完成，包含 linear-dark 外壳、动效导航、图表缩放、README 与截图更新；本报告与网站均以其为最终视觉基线，不覆盖该设计。

---

## 12. Windows 桌面交付

### 12.1 方案

- 否决 Vite 开发服务器（需要 Node/命令行）与 Electron `file://`（Worker 受限）。
- 采用 Electron + 内嵌 `node:http` 静态服务：同源环境，Worker/刷新/SPA 路由与浏览器一致；不依赖系统 Node.js。

### 12.2 运行时与配置

- `electron/main.cjs`：临时端口静态托管 `app.asar/dist`；路径穿越防护、SPA 回退、MIME、`no-cache`；`nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`；无菜单、拒绝新窗口、限制导航；退出关闭服务。
- NSIS：每用户安装、可改目录、桌面/开始菜单快捷方式、卸载保留用户数据、产物命名 `${productName}-Setup-${version}.${ext}`、asar 仅含 `dist/electron/package.json`。

### 12.3 构建产物（最终 UI）

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| 安装包 | `122,400,090` 字节（约 116.73 MiB） | `fa99fa33c5135a9e187889b6a5d0e0c9eaba1a8b38bbfdc13bf1c19a7a001391` |
| `app.asar` | `2,946,014` 字节（约 2.81 MiB） | — |

安装包未签名；图标为临时占位（`build/icon.png`），正式发布前需替换。

### 12.4 安装与启动

- P7 阶段旧 UI 安装包已由用户实际安装并启动成功（安装于 `D:\图片\workspace\tst\ChemKinetics Studio`），安装器退出码 0。
- 本节产物为在最新 UI（main `8e1dc01`）上重新构建的安装包；`tsc --noEmit && vite build` 与 electron-builder 打包均通过（exit 0）。
- 新 UI 安装包的安装/启动链路尚未重新人工验证（构建成功不等于运行验收），升级通过新版本安装包覆盖安装；正式发布前应完成一次安装冒烟测试。

---

## 13. 统计假设与局限

1. **WLS 预测区间用 Student-t 而非 z**：σ 由用户声明，语义上属已知方差；本实现沿用 `t_{0.975,ν}`，不得表述为严格已知-σ 精确推断，相对 z 口径偏保守。
2. **跨物种独立同分布假设**：残差 Bootstrap 与区间宽度假设物种间误差独立；仪器漂移、稀释误差、共享内标、检测器漂移等相关误差未建模，真实宽度可能失真（通常低估）。
3. **残差可交换性**：仅 OLS 有意义；WLS 残差不可交换，故明确拒绝；同物种内仍假设残差可交换。
4. **软阈值仅是提示**：`RESIDUAL_POOL_CAUTION_THRESHOLD = 10` 只产生 caution，不改变端点，不是可靠性保证。
5. **逐点而非同时**：预测区间是单点 95% 覆盖；整条曲线同时覆盖未实现。
6. **Percentile 为一阶近似**：极端分位数（小样本、近边界）稳定性较差。
7. **BCa 依赖 Jackknife 全部成功**：任一次删除失败即拒绝（D8），是有意的保守设计。
8. **模拟负浓度**：复制数据为 `synthetic: true`，不截断，也不是真实测量。
9. **不外推**：预测区间只覆盖观测时间范围。

未实现能力：同时置信带/预测带、相关误差协方差、WLS 残差 Bootstrap、严格已知-σ 的精确推断、时间外推、Block/robust bootstrap、把软阈值当可靠性保证。

---

## 14. 当前状态与后续

| 项目 | 状态 |
| --- | --- |
| P1–P7 科学功能 | 已实现、已测试、已合并 |
| 最终 UI（PR #15） | 已合并；作为网站与安装包的视觉基线 |
| Windows 交付物 | 已推送 `65a56b6`，待 CI 与人工合并 |
| 新 UI 安装包 | 已构建成功（122,400,090 字节，见 §12.3）；安装冒烟测试待执行 |
| 正式图标与代码签名 | 未完成（临时图标、unsigned） |
| 产品网站 | 基于本报告与真实截图创建，预览后等待人工审核发布 |
| P6-4 资产 | 完整保留，未重跑、未修改 |

后续建议：合并桌面交付分支 → 重新执行全量门禁与安装验证 → 替换正式图标并签名 → 网站审核发布。
