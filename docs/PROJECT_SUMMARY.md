# ChemKinetics Studio 项目摘要

- 定位：面向本科化学实验与早期科研的浏览器端化学动力学建模、拟合与不确定度分析工作台
- 核心原则：**收敛不等于科学有效**。数值解、参数可辨识性、区间可信度分开检验；方法不成立时返回明确原因，不编造端点
- 代码基线：本摘要对应仓库 `twilight1111/chemkinetics-studio` 的 `main` 线（P1–P7 与 Windows 桌面封装已合并）；详细阶段记录见 [P1–P7 开发报告](../ChemKinetics_Studio_P1-P7_Development_Report.md)（该报告成稿于桌面分支合并前，桌面状态以 README 为准）
- 文档性质：本文件是技术摘要，不替代源码、测试与原始证据；数字以可复现命令和当前代码为准

## 1. 要解决的问题

一组带噪声的浓度–时间数据，通常不足以直接回答三个层次不同的问题：

| 层次 | 问题 | 本项目对应能力 |
| --- | --- | --- |
| 数值 | 常微分方程解得对不对？ | RK4 与 DOPRI5 双求解器；解析解对照；守恒与收敛阶测试 |
| 估计 | 参数能不能被估出来？ | 拟合前可辨识性门控；秩、条件数、相对标准误；`FIT_NOT_IDENTIFIABLE` 拒绝路径 |
| 可信度 | 区间与模型比较是否可信？ | SE / Wald CI；Bootstrap Percentile / BCa；Profile likelihood；AIC/AICc/BIC；显式可靠性状态 |
| 设计 | 下一批实验点该采哪里？ | Fisher 信息与离散网格上的 D-最优采样（局部近似） |

把三层拆开后，“拟合收敛”只是优化器停止的必要条件，不再被当作科学结论成立。

## 2. 功能范围

四个页面构成一条完整工作流：

| 页面 | 路由 | 主要能力 |
| --- | --- | --- |
| 实验工作台 | `/` | 预设反应卡片、示例数据、实验概览、一键模拟实验（载入 → 确认初始状态 → 预览 → 拟合） |
| 数据分析 | `/analysis` | CSV 全有或全无导入、单位换算、初始状态确认、参数设置、DOPRI5 预览、只读数据表、CSV 导出 |
| 模型比较 | `/comparison` | Brent / LM 拟合、OLS/WLS、残差诊断、SE/CI、Bootstrap、BCa、Profile、多模型信息准则比较、JSON/CSV 导出 |
| 实验设计 | `/design` | Wald / Bootstrap / 预测带三种不确定度视图；D-最优采样（Worker 计算） |

已注册 7 个动力学模型（[`src/engine/models/registry.ts`](../src/engine/models/registry.ts)）：

| modelId | 反应 | 物种 | 自由参数 |
| --- | --- | --- | --- |
| `first-order-decay` | A → B（一级） | A, B | k（s⁻¹） |
| `consecutive-first-order` | A → B → C（连串一级） | A, B, C | k₁, k₂（s⁻¹） |
| `reversible-first-order` | A ⇌ B（可逆一级） | A, B | kf, kr（s⁻¹） |
| `parallel-first-order` | A → B / A → C（平行一级） | A, B, C | k₁, k₂（s⁻¹） |
| `second-order-decay` | A → B（二级） | A, B | k（L·mol⁻¹·s⁻¹） |
| `bimolecular-second-order` | A + B → C（二级） | A, B, C | k（L·mol⁻¹·s⁻¹） |
| `reversible-bimolecular` | A + B ⇌ C（可逆双分子） | A, B, C | kf（L·mol⁻¹·s⁻¹）, kr（s⁻¹） |

## 3. 关键设计决策

1. **引擎与界面分离**：`src/engine/` 是纯 TypeScript，不依赖 React、DOM 或页面状态；ESLint 边界规则强制执行。科学计算可以脱离 UI 单独测试，也可以整体移入 Worker。
2. **初始条件显式化**：观测数据与初始状态（t₀、各物种初始浓度）严格分离。首行数据只用于预填建议，用户确认前不参与任何计算。
3. **单位唯一制**：引擎内部只用 s 与 mol/L；换算只发生在导入和导出边界。一级速率常数单位为 s⁻¹，二级为 L·mol⁻¹·s⁻¹。
4. **全函数错误契约**：引擎返回 `EngineResult<T>`（`ok` / `error`），不抛裸异常；错误码、消息与 details（行号、物种等）由 UI 映射为中文提示。
5. **失败是显式结果**：不可辨识、未收敛、权重不支持、残差池不足等情况返回机器可读原因，不输出占位数字。
6. **重计算并行化**：Bootstrap、Profile、模型比较与采样优化在 Web Worker 中运行，主线程保持可交互；取消、进度与陈旧结果丢弃都有测试。
7. **合成数据显式标注**：所有预置数据带 `synthetic: true`，界面显著标注“模拟数据，非真实实验”。

## 4. 核心算法与数据结构

| 主题 | 实现要点 | 源码 |
| --- | --- | --- |
| 自适应积分 | Dormand–Prince 5(4)，FSAL，自适应步长，输出时刻精确落点 | [`solver/dopri5.ts`](../src/engine/solver/dopri5.ts) |
| 定步长积分 | 经典 RK4，用于教学对照与收敛阶测试 | [`solver/rk4.ts`](../src/engine/solver/rk4.ts) |
| 一维有界优化 | 64 点对数网格预扫 + Brent（黄金分割 + 抛物线插值） | [`fitting/brent.ts`](../src/engine/fitting/brent.ts) |
| 单参数拟合 | A→B 的 k 拟合，DOPRI5 预测，观测缺失显式计数 | [`fitting/firstOrderFit.ts`](../src/engine/fitting/firstOrderFit.ts) |
| 多参数拟合 | 有界 Levenberg–Marquardt，对数参数化、界投影、多起点、平坦性回退 | [`fitting/levenbergMarquardt.ts`](../src/engine/fitting/levenbergMarquardt.ts) |
| 雅可比与加权 | 解析导数优先、中心差分回退；OLS/WLS 按物种声明 σ | [`fitting/jacobian.ts`](../src/engine/fitting/jacobian.ts)、[`fitting/weights.ts`](../src/engine/fitting/weights.ts) |
| 可辨识性 | 秩、条件数、相对标准误、拟合前平坦性门控 | [`fitting/uncertainty.ts`](../src/engine/fitting/uncertainty.ts)、[`fitting/fitQuality.ts`](../src/engine/fitting/fitQuality.ts) |
| 参数化 / 残差 Bootstrap | 确定性复制种子；残差按物种分池并中心化；仅 OLS 支持残差重采样 | [`uncertainty/bootstrap.ts`](../src/engine/uncertainty/bootstrap.ts)、[`uncertainty/resample.ts`](../src/engine/uncertainty/resample.ts) |
| BCa 与 Jackknife | 偏差与加速度校正；任一 Jackknife 删除失败即拒绝 BCa | [`uncertainty/bca.ts`](../src/engine/uncertainty/bca.ts)、[`uncertainty/jackknife.ts`](../src/engine/uncertainty/jackknife.ts) |
| Profile likelihood | 网格扫描 + 端点细化；局部重优化 nuisance 参数 | [`uncertainty/profile.ts`](../src/engine/uncertainty/profile.ts) |
| Fisher 信息 | `JᵀWJ`、特征值、Cholesky log-det、秩与条件数 | [`uncertainty/fisher.ts`](../src/engine/uncertainty/fisher.ts) |
| 模型比较 | 高斯 AIC/AICc/BIC；一致观测集检查；Akaike 权重 | [`comparison/ic.ts`](../src/engine/comparison/ic.ts)、[`comparison/multiModel.ts`](../src/engine/comparison/multiModel.ts) |
| D-最优设计 | 候选网格、rank-first 贪心 + 单点交换、最终复评 | [`design/sampling.ts`](../src/engine/design/sampling.ts) |
| CSV 与校验 | 全有或全无导入、行号错误、单位元数据校验 | [`data/csv.ts`](../src/engine/data/csv.ts)、[`data/validate.ts`](../src/engine/data/validate.ts) |
| 合成数据与导出 | 固定种子噪声、`synthetic` 标记、CSV/JSON 溯源导出 | [`data/synthetic.ts`](../src/engine/data/synthetic.ts)、[`data/export.ts`](../src/engine/data/export.ts) |

主要数据结构：

| 类型 | 作用 | 定义 |
| --- | --- | --- |
| `DataPoint` / `ExperimentDataset` | 时间点、按物种浓度、单位与来源；缺失物种不填 0 | [`types/data.ts`](../src/engine/types/data.ts) |
| `InitialState` | t₀ 与各物种初值，必须由用户确认 | [`types/data.ts`](../src/engine/types/data.ts) |
| `KineticModel` / `ParameterSpec` | 物种顺序、参数界、RHS 与可选解析解 | [`types/model.ts`](../src/engine/types/model.ts) |
| `FitConfig` / `FitResult` | 拟合输入、参数、残差、指标、观测计数 | [`types/fitting.ts`](../src/engine/types/fitting.ts) |
| `BootstrapConfig` / `UncertaintyResult` | 重采样方法、可靠性状态、区间与原因码 | [`types/uncertainty.ts`](../src/engine/types/uncertainty.ts) |
| `EngineResult<T>` | `ok` / `error` 判别联合，贯穿引擎 API | [`types/errors.ts`](../src/engine/types/errors.ts) |

## 5. 验证与代表结果

验证分三层，不能相互替代：

| 层级 | 内容 | 结果 |
| --- | --- | --- |
| 全量非门控测试 | `npm test`（Vitest） | 见 [README「测试与验证」](../README.md#测试与验证) 的既有实测记录（SEC-Final-3 未重跑） |
| 静态检查与构建 | `npm run lint`、`tsc --noEmit`、`vite build` | 见 README 同节 |
| 定向算法验证 | P2 独立高精度解析参考、P5 模型/Jacobian 参考、Profile 验收 | 记录在 P1–P7 报告与测试源码中 |
| 统计研究 | P6-4 Monte Carlo 覆盖率（16,100 trials） | 结论含失败项，原样保留（见 §6） |

代表结果（按下述复现路径）：

- A→B 的 DOPRI5 数值解与解析解最大误差约 `2.17e-12`；A→B→C 约 `4.32e-12`–`5.92e-12`（P2/P5 定向验证记录）。
- `demo-ab` 一键演示：真值 k = 0.1 s⁻¹，拟合约 `0.09947 s⁻¹`（相对误差约 0.53%），R² ≈ 0.9997。
- A→B→C 扩展案例：k₁ ≈ `0.09859 s⁻¹`，k₂ ≈ `0.04898 s⁻¹`，R² ≈ 0.9985（1% 噪声、seed 7）。
- 不可辨识数据在拟合前返回 `FIT_NOT_IDENTIFIABLE`，不产生收敛假象。

说明：`preset-abc` 的代表拟合结果按照 UI 首行预填的 A₀≈1.02759 复现。若直接使用引擎初始值 A₀=1，所得拟合参数会有所不同。两者对应不同初始状态，不能混为同一组结果。

注意：单次区间覆盖真值不构成 95% 覆盖率验证；覆盖率结论以 P6-4 的 Monte Carlo 研究为准。

## 6. 科学局限与未验证项

以下限制不是“待办清单”，而是当前结论的适用边界：

- **P6-4 G4 FAIL**：BCa 可用率不足；冻结设计中的 D8 规则未放宽。
- **P6-4 G8 不可验证**：端点统计量未固定，复合结论不可验证。
- **Profile likelihood 全局最优性 NOT VERIFIED**：实现是局部重优化，不保证 nuisance 参数的全局最优；弱可辨识下大量区间不可用。
- **Wald 依赖局部二次近似**：弱可辨识或权重错设时可能过覆盖或欠覆盖。
- **没有自动失配检测器**：无残差正态性/独立性检验、交叉验证或拟合优度检验；质量标记 `ok` 只表示未触发无效规则。
- **模拟噪声与 OLS 假设不完全一致**：内置数据用相对噪声，OLS 假设同方差绝对误差；可用 WLS 声明分物种 σ 改善，但 σ 必须来自仪器规格或先验知识。
- **D-最优是离散网格上的近似局部最优**：不保证全局最优。
- **一键演示使用已知真值作为初值与初始状态**：用于确定性展示算法链路，不代表未知参数下的自动初始化能力。
- **没有账户与持久化**：刷新页面后状态清空，数据只存在浏览器内存。
- **Windows 安装包**：NSIS x64 安装包已在独立 Windows 电脑上完成人工安装、启动、核心功能和卸载验收；macOS/Squirrel 尚未验证。安装包未签名，图标为临时占位。

## 7. 复现方式

```bash
npm ci
npm run dev       # http://localhost:5173
npm test
npm run lint
npm run build     # tsc --noEmit && vite build
```

环境：Node.js 24 与 npm（CI 使用 Node 24）；浏览器端无需后端服务。完整步骤与演示路径见 [README](../README.md)。
