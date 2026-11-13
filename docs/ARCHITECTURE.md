# ChemKinetics Studio — 技术架构设计

| 项 | 内容 |
|---|---|
| 文档版本 | v0.2（落实 P0 审核反馈） |
| 日期 | 2026-11-13 |
| 状态 | P0 有条件通过，P1 开发已授权 |
| 仓库 / 分支 | `twilight1111/chemkinetics-studio` / `feat/p1-minimal-workflow` |
| 关联文档 | [PRD.md](./PRD.md) |

---

## 1. 设计原则

1. **引擎与 UI 彻底分离**：`src/engine/` 纯 TypeScript，零 React/DOM/网络依赖，可独立测试、可移入 Worker。
2. **浏览器端计算**：无 Python 后端、无云数据库、无外部 AI API；纯静态 SPA。
3. **诚实优先**：未实现 → `NOT_IMPLEMENTED`；合成数据 → `synthetic: true` 显著标注；**不静默删除/篡改数据**；缺失值保留并计数报告；无伪造结论。
4. **初始条件显式化**：初始状态（t₀, y₀）与观测数据严格分离，由用户指定/确认；**绝不默认首条观测是准确 t=0 初值**。
5. **单位唯一制**：引擎内部一律 s 与 mol/L；一级速率常数 s⁻¹；换算只发生在导入/导出边界；展示与导出均标明单位。
6. **类型驱动 + Result 错误**：引擎 API 返回 `EngineResult<T>`，不抛裸异常。
7. **可验证**：解析对照、守恒、收敛阶、k1≈k2 稳定性矩阵、无噪声参数回收、固定种子噪声测试。
8. **最小可用科研工作流**：P1 以真实跑通"数据→IC→求解→拟合→诊断→导出"为完成标准。

## 2. 技术选型（已批准）

| 类别 | 选型 | 说明 |
|---|---|---|
| 框架/构建 | React 19.x + TypeScript 5.x（strict）+ Vite 7.x | 版本在 P1-A 锁定最新稳定版并提交 lockfile |
| UI 组件库 | Ant Design（最新稳定大版本） | 桌面数据密集应用；Table/Form/Upload/Alert |
| 可视化 | ECharts 6.x + 自封装 `useECharts` hook | 不引第三方 wrapper；残差图/拟合叠加/置信带（P3） |
| ODE 求解 | 自研纯 TS：RK4 + Dormand–Prince 5(4) | 零依赖、解析对照验证 |
| 单参数拟合 | 自研 Brent 有界标量最小化 + 粗网格预扫 | P1-D；多参数 LM 留阶段 2 |
| 状态 | Zustand 5.x | dataset / model / results 三 store |
| 路由 | React Router 7.x | 四页 SPA |
| CSV | PapaParse 5.x | 健壮解析；`#` 注释行跳过 |
| 测试 | Vitest（最新稳定版） | 与源码同目录 `*.test.ts` |
| Lint/格式 | ESLint 9.x flat + Prettier 3.x | 含引擎边界规则 |
| 包管理 | npm（Node ≥ 20，环境 Node 24） | 提交 package-lock.json |
| 随机数 | mulberry32（种子化）+ Box–Muller 高斯 | 合成数据/噪声测试可复现 |

## 3. 分层架构与依赖规则

```
┌────────────────────────────────────────────────────────┐
│ UI 层  src/pages + src/components（React/AntD/ECharts） │
├────────────────────────────────────────────────────────┤
│ 状态层 src/stores（Zustand）：持有数据/IC/结果，调用引擎 │
├────────────────────────────────────────────────────────┤
│ 引擎层 src/engine（纯 TS）                              │
│ types │ models │ solver │ fitting(P1:单参数) │          │
│ uncertainty* │ design* │ data(csv/validate/units/       │
│ synthetic/export) │ random │ errors                     │
│ （* = 阶段 3/4，P1 仅接口 + NOT_IMPLEMENTED 桩）        │
└────────────────────────────────────────────────────────┘
依赖方向 UI → stores → engine；ESLint no-restricted-imports
禁止 engine 引用 react*、@/pages/*、@/components/*、@/stores/*。
```

## 4. 项目目录结构

```
chemkinetics-studio/              # 现有仓库根 = 工程根
├── docs/{PRD.md, ARCHITECTURE.md}
├── public/
├── src/
│   ├── main.tsx / App.tsx / router.tsx
│   ├── engine/
│   │   ├── index.ts              # 引擎唯一公共出口
│   │   ├── types/
│   │   │   ├── data.ts           # DataPoint / ExperimentDataset / InitialState / 单位
│   │   │   ├── model.ts          # KineticModel / ParameterSpec / RhsFunction
│   │   │   ├── solver.ts         # OdeProblem / SolverOptions / SolverResult
│   │   │   ├── fitting.ts        # FitConfig / FitResult / FitMetrics / ResidualPoint
│   │   │   ├── uncertainty.ts    # BootstrapConfig / UncertaintyResult（阶段 3）
│   │   │   └── errors.ts         # EngineErrorCode / EngineError / EngineResult
│   │   ├── models/
│   │   │   ├── registry.ts (+test)
│   │   │   ├── firstOrderDecay.ts (+test)          # A→B
│   │   │   └── consecutiveFirstOrder.ts (+test)    # A→B→C，稳定解析
│   │   ├── solver/
│   │   │   ├── rk4.ts (+test)
│   │   │   ├── dopri5.ts (+test)
│   │   │   └── index.ts          # solveOde
│   │   ├── fitting/
│   │   │   ├── brent.ts (+test)            # 有界标量最小化（通用数值工具）
│   │   │   ├── firstOrderFit.ts (+test)    # A→B 单参数拟合（P1-D 真实实现）
│   │   │   ├── levenbergMarquardt.ts (+test)  # 阶段 2；P1 为 NOT_IMPLEMENTED 桩
│   │   │   ├── metrics.ts (+test)          # SSE/RMSE/R²/AIC/AICc/BIC
│   │   │   └── index.ts                    # fitModel 分发
│   │   ├── uncertainty/{bootstrap.ts (+test)}   # 阶段 3 桩
│   │   ├── design/{sampling.ts (+test)}         # 阶段 4 桩
│   │   ├── data/
│   │   │   ├── csv.ts (+test)      # 导入解析（跳过 # 注释）
│   │   │   ├── validate.ts (+test)
│   │   │   ├── units.ts (+test)
│   │   │   ├── synthetic.ts (+test)
│   │   │   └── export.ts (+test)   # 数据 CSV / 结果 JSON / 残差 CSV
│   │   └── random/{mulberry32.ts (+test)}
│   ├── presets/datasets.ts       # 预置合成数据集（synthetic:true，含一键演示集）
│   ├── stores/{datasetStore, modelStore, resultsStore}.ts
│   ├── pages/
│   │   ├── Workbench/            # A：预设卡片/示例选择/概览/一键模拟实验
│   │   ├── Analysis/             # B：导入/IC 面板/表格/浓度图/导出
│   │   ├── ModelComparison/      # C：A→B 拟合（真实）；多参数/多模型比较占位
│   │   └── ExperimentDesign/     # D：未实现占位（阶段 3/4）
│   ├── components/
│   │   ├── layout/AppLayout.tsx
│   │   ├── charts/{useECharts, ConcentrationChart, ResidualChart}
│   │   ├── DataTable/
│   │   ├── InitialStatePanel/    # t0+各物种初值；预填仅为建议，需确认
│   │   └── NotImplemented/       # 统一"未实现·阶段 N"标注
│   └── styles/
├── index.html / package.json / package-lock.json
├── tsconfig.json / vite.config.ts / vitest.config.ts
├── eslint.config.js / .prettierrc / .gitignore
└── README.md
```

## 5. 核心类型与接口（引擎契约）

### 5.1 数据、初始状态与单位

**CSV 规范**：宽表 `time,A,B[,C...]`；UTF-8 容忍 BOM；`#` 开头为元数据注释行（导入跳过，导出携带）；空单元格=缺失（保留）；时间 ≥ 0、排序后严格递增；≥2 数据行、≥1 物种列；单位在导入 UI 声明，边界换算为 **s / mol/L**。

```ts
// engine/types/data.ts
export type SpeciesId = string;
export type TimeUnit = 's' | 'min' | 'h';
export type ConcentrationUnit = 'mol/L' | 'mmol/L';
export type DataSource = 'preset' | 'csv-import';

export interface DataPoint {
  t: number;                                          // s（规范单位）
  concentrations: Partial<Record<SpeciesId, number>>; // mol/L；缺失物种省略（不填 0）
}

export interface ExperimentDataset {
  id: string;
  name: string;
  source: DataSource;
  synthetic: boolean;              // true → UI 必须显著标注"模拟示例数据"
  species: SpeciesId[];
  points: DataPoint[];             // t 升序
  units: { time: TimeUnit; concentration: ConcentrationUnit }; // 原始声明单位（展示用）
  meta?: Record<string, string | number>;
}

/** 初始状态与观测严格分离；由用户显式指定/确认，引擎不从数据推断 */
export interface InitialState {
  t0: number;                            // s；默认建议 0，可修改
  values: Record<SpeciesId, number>;     // mol/L；必须覆盖模型全部物种且 ≥ 0
}
```

### 5.2 模型接口与参数配置

```ts
// engine/types/model.ts
export interface ParameterSpec {
  id: string;          // 'k' | 'k1' | 'k2'
  label: string;
  unit: string;        // 's⁻¹'（一级反应）
  initial: number;
  lower: number;       // 默认界 [1e-6, 1e3]
  upper: number;
  fixed?: boolean;
  logScale?: boolean;  // 阶段 2 多参数拟合用
}

export type RhsFunction = (t: number, y: readonly number[], params: readonly number[]) => number[];

export interface KineticModel {
  id: string;                 // 'first-order-decay' | 'consecutive-first-order'
  name: string;
  description: string;
  species: SpeciesId[];       // 状态向量 y 的顺序
  parameters: ParameterSpec[]; // params 向量顺序
  rhs: RhsFunction;
  analytical?: (t: number, y0: readonly number[], params: readonly number[]) => number[];
}

export function listModels(): KineticModel[];
export function getModel(id: string): EngineResult<KineticModel>;
```

### 5.3 求解器

```ts
// engine/types/solver.ts
export interface OdeProblem { rhs: RhsFunction; t0: number; y0: number[]; params: number[]; }
export interface SolverOptions {
  method?: 'rk4' | 'dopri5';   // 默认 dopri5
  tEnd?: number;
  tEval?: number[];            // 输出时刻（升序；精确落点）
  rtol?: number;               // 默认 1e-8
  atol?: number;               // 默认 1e-10
  fixedStep?: number;          // rk4
  maxSteps?: number;           // 默认 100_000
}
export interface SolverResult { t: number[]; y: number[][]; steps: number; }

export function solveOde(p: OdeProblem, o: SolverOptions): EngineResult<SolverResult>;
```

求解器只认 RHS，与化学模型解耦；y0 一律来自显式 `InitialState`。

### 5.4 拟合（P1：A→B 单参数真实实现；其余 NOT_IMPLEMENTED）

```ts
// engine/types/fitting.ts
export interface FitConfig {
  modelId: string;
  initialState: InitialState;                    // 必填，用户已确认
  bounds?: Record<string, [number, number]>;     // 缺省用 ParameterSpec 界
  solver?: Partial<SolverOptions>;               // 预测用求解器配置
  maxEvaluations?: number;                       // 默认 200
  tolerance?: number;                            // 默认 1e-12（相对区间宽度）
}

export interface ResidualPoint {
  t: number; species: SpeciesId;
  observed: number; predicted: number; residual: number; // mol/L
}

export interface FitMetrics {
  sse: number; rmse: number; r2: number | null;
  aic: number; aicc: number | null; bic: number;
  n: number; p: number;
}

export interface FitResult {
  modelId: string;
  params: Record<string, number>;        // { k: 0.1003 }
  paramUnits: Record<string, string>;    // { k: 's⁻¹' }
  initialState: InitialState;
  boundsUsed: Record<string, [number, number]>;
  residuals: ResidualPoint[];
  fittedCurve: { t: number[]; y: number[][] };   // 密集网格，供绘图
  metrics: FitMetrics;
  observations: { used: number; excludedMissing: number }; // 显式计数，不静默丢弃
  evaluations: number;
  converged: boolean;
}

export function fitModel(ds: ExperimentDataset, cfg: FitConfig): EngineResult<FitResult>;
```

**分发规则**：`first-order-decay` 且仅 k 自由 → `firstOrderFit`（真实计算）；其他模型/多自由参数 → `NOT_IMPLEMENTED`（阶段 2）。

### 5.5 不确定度（阶段 3；P1 桩）

```ts
export interface BootstrapConfig { method: 'residual' | 'parametric'; nResamples: number; seed: number; confidence?: number; }
export interface UncertaintyResult {
  paramIntervals: Record<string, [number, number]>;
  predictionBands?: { species: SpeciesId; t: number[]; lower: number[]; upper: number[] }[];
  nSuccessful: number;
}
export function bootstrapUncertainty(ds, fit, cfg): EngineResult<UncertaintyResult>; // P1: NOT_IMPLEMENTED
```

### 5.6 错误对象与 Result

```ts
export type EngineErrorCode =
  // 数据
  | 'DATA_EMPTY' | 'DATA_INVALID' | 'DATA_MISSING_TIME_COLUMN'
  | 'DATA_DUPLICATE_TIME' | 'DATA_NEGATIVE_TIME' | 'DATA_NO_SPECIES'
  | 'DATA_NEGATIVE_CONCENTRATION' | 'DATA_SPECIES_MISMATCH' | 'DATA_TIME_BEFORE_T0'
  // 初始状态
  | 'INITIAL_STATE_INVALID'          // 缺物种/负初值/t0 非法
  // 模型/参数
  | 'MODEL_UNKNOWN' | 'PARAM_COUNT_MISMATCH' | 'PARAM_OUT_OF_BOUNDS'
  // 求解
  | 'SOLVER_INVALID_OPTIONS' | 'SOLVER_MAX_STEPS' | 'SOLVER_DIVERGED'
  // 拟合
  | 'FIT_BOUNDS_INVALID' | 'FIT_NO_VALID_OBSERVATIONS'
  | 'FIT_NOT_CONVERGED' | 'FIT_SINGULAR_JACOBIAN'
  // 通用
  | 'NOT_IMPLEMENTED';

export interface EngineError { code: EngineErrorCode; message: string; details?: Record<string, unknown>; }
export type EngineResult<T> = { ok: true; value: T } | { ok: false; error: EngineError };
```

引擎为全函数：可预期失败一律走 Result；UI 维护 code→中文提示映射（含行号/物种等 details）。

## 6. 引擎模块设计

### 6.1 solver（P1-B）

- **dopri5**：Dormand–Prince 5(4)，FSAL；误差 `tol = atol + rtol·max(|y|,|y_new|)`；步长因子 `clamp(0.9·(tol/err)^{1/5}, 0.2, 5)`；拒步重试；输出时刻步长截断精确落点；非有限值 → `SOLVER_DIVERGED`；步数耗尽 → `SOLVER_MAX_STEPS`。
- **rk4**：定步长，教学对照与收敛阶测试。
- 刚性说明：预设参数域（k ∈ [1e-6,1e3]，比值 ≤1e4）显式方法可行；极端尺度测试用显式放宽容差；接口可替换隐式方法。

### 6.2 models（P1-B）——含数值稳定解析式

**M1 `first-order-decay`（A→B，k，s⁻¹）**
- ODE：`A' = −kA`，`B' = kA`
- 解析：`A = A₀e^{−kt}`，`B = B₀ + A₀(1−e^{−kt})`（用 `−expm1(−kt)` 计算 1−e^{−kt}，小 kt 稳定）

**M2 `consecutive-first-order`（A→B→C，k₁,k₂，s⁻¹）**
- ODE：`A' = −k₁A`，`B' = k₁A − k₂B`，`C' = k₂B`
- **稳定解析式**（Δ = k₂−k₁；所有 exp/expm1 的自变量 ≤ 0，无溢出、无灾难性相消，Δ→0 连续）：

```
A(t) = A₀·exp(−k₁t)
Δ = k₂ − k₁
若 Δ = 0：  B(t) = (B₀ + A₀·k₁·t)·exp(−k₁t)
若 Δ > 0：  B(t) = B₀·exp(−k₂t) − A₀·k₁·exp(−k₁t)·( expm1(−Δt) / Δ )
若 Δ < 0：  B(t) = exp(−k₂t)·( B₀ + A₀·k₁·( expm1(Δt) / Δ ) )
C(t) = (A₀+B₀+C₀) − A(t) − B(t)        // 守恒式，避免独立公式相消
```

  推导：`e^{−k₁t}−e^{−k₂t}` 按 Δ 符号提取衰减更快的因子，使 expm1 自变量恒 ≤ 0；`expm1(x)/x → 1` 保证 Δ→0 时退化为 `(B₀+A₀kt)e^{−kt}`。Δ=0 用精确退化式（无除零）；Δ 极小非零时 expm1 仍保持相对精度，**不设任意切换阈值**。
- 参数：k₁、k₂ ∈ [1e-6, 1e3]，initial 0.1 / 0.05。
- **稳定性测试矩阵**（解析 vs 数值解、解析 vs 退化极限双向对照）：
  | 情形 | 参数 |
  |---|---|
  | 精确相等 | k1=k2=0.1 |
  | 极接近 | k2=k1·(1+1e-10)、k2=k1+1e-5 |
  | 尺度分离 | k1=100,k2=0.01；k1=0.01,k2=100 |
  | 非零中间产物初值 | B0=0.3（与 B0=0 对照） |
  | 边界速率 | k2=0（长时间 t=1000 无溢出）；k1=0 |
  | 连续性 | Δ→0 时 B 收敛到退化式（相对差 <1e-8） |

### 6.3 fitting

**P1-D：`firstOrderFit`（真实实现）**
1. 校验：IC 覆盖物种且 ≥0；观测 t ≥ t0（否则 `DATA_TIME_BEFORE_T0` 列出行）；物种匹配；有效观测（A 或 B 至少一个非缺失）≥2，否则 `FIT_NO_VALID_OBSERVATIONS`；界合法（0 < lower < upper），否则 `FIT_BOUNDS_INVALID`。
2. 目标函数 `SSE(k)`：以 `solveOde(dopri5, rtol 1e-10, atol 1e-12)` 从**用户 IC** 预测到各观测时刻；残差 = 观测−预测（缺失物种跳过并计数 `excludedMissing`）；A、B 观测等权（P1 假设独立同方差高斯噪声，UI 注明）。
3. 最小化：先在 [lower, upper] 对数均匀粗网格（如 64 点）预扫定位全局最优盆地（防多峰），再 **Brent 有界标量最小化**（黄金分割+抛物线插值）精化至相对区间宽 < tolerance 或 maxEvaluations。
4. 输出：k̂、真实残差序列、密集网格拟合曲线、metrics（metrics.ts）、观测计数、评估次数、收敛标志。**无任何固定示例值**。
5. 测试：无噪声回收 k∈{0.01,0.1,1} 相对误差 ≤1e-6；固定种子 σ=1% 噪声 |k̂−k|/k ≤5% 且同种子逐位一致；界约束生效；缺失计数正确；IC≠首行观测场景正确。

**阶段 2：多参数 LM + 模型比较规范（FR-3.7）**
- LM：`(JᵀJ+λdiag(JᵀJ))δ=Jᵀr`，中心差分 Jacobian，logScale 参数对数空间；多起点；协方差→标准误。
- **一致观测集**：比较前取所有候选模型可预测且有观测的 (物种,时刻) 交集掩码，任何模型不得用不同数据子集刷指标。
- **统计假设显式化**：默认独立高斯、同方差；加权（如 relative）时 AIC/BIC 用对应似然；假设在结果与 UI 中声明。
- **可辨识性显式诊断**：JᵀJ 条件数、参数相关系数矩阵、标准误/区间无界警示；不可辨识时标注"参数不可辨识"，禁止输出误导性最优模型排名。

### 6.4 uncertainty（阶段 3；P1 桩）
残差/参数化 Bootstrap，种子化 mulberry32，百分位 CI + 预测带；失败重拟合剔除并计数。P1 返回 `NOT_IMPLEMENTED`。

### 6.5 design（阶段 4；P1 桩）
候选网格 FIM=JᵀJ/σ²，D-最优 log det，贪心/交换选点，最小间隔/时长/点数约束。P1 返回 `NOT_IMPLEMENTED`。

### 6.6 data（P1-C）

- **csv.ts**：PapaParse（跳过 `#` 注释行）→ 表头/数值/时间校验 → 单位换算 → `ExperimentDataset`。**全量校验、整体拒收**：错误含行号列表（details.rows），不静默删除/修正任何行；缺失单元格保留为缺失。
- **validate.ts**：结构校验（排序、非负时间/浓度、物种一致性、IC 匹配、t≥t0），导入与拟合前复用。
- **units.ts**：s/min/h、mol/L/mmol/L 纯函数换算（往返一致）。
- **synthetic.ts**：`generateSyntheticDataset(model, initialState, params, tGrid, noiseSd, seed, relativeNoise)` → 解析解+种子高斯噪声；`synthetic:true`；用于预置示例、一键演示与测试。
- **export.ts**（纯函数生成字符串，UI 用 Blob 下载）：
  - `datasetToCsv`：规范单位；`#` 注释行携带 name/units/source/synthetic/exportedAt；可回导（round-trip 测试）。
  - `fitResultToJson`：modelId、initialState、boundsUsed、params+paramUnits、metrics、observations 计数、residuals、solver 配置、收敛信息。
  - `fitResidualsToCsv`：`t,species,observed,predicted,residual` + 单位注释。

## 7. 错误处理策略

| 层 | 策略 |
|---|---|
| 引擎 | 全函数 + EngineResult；错误码+英文消息+details（行号/物种/阈值）；不抛异常、不 console |
| 状态层 | 保存 error；不吞错、不伪造成功态 |
| UI | code→中文提示映射（如 DATA_DUPLICATE_TIME→"第 {rows} 行时间重复，请修正后重新导入"）；AntD Alert 呈现；未实现用 NotImplemented 组件；非法输入不崩溃 |

## 8. 前端架构

### 8.1 路由与页面（P1 状态）

| 路径 | 页面 | P1 状态 |
|---|---|---|
| `/` | A 工作台 | 完整：预设卡片、示例选择、概览、**一键模拟实验** |
| `/analysis` | B 数据分析 | 完整：导入/校验、**初始状态面板**、表格（缺失标记）、浓度图+模型预览、单位、导出 |
| `/comparison` | C 模型比较 | **A→B 拟合完整可用**（界配置、拟合曲线、残差图/表、RMSE/SSE/R²、观测计数、结果导出）；A→B→C 拟合禁用+标注；多模型比较表 NotImplemented（阶段 2，注明一致观测集/假设/可辨识性规范） |
| `/design` | D 实验设计 | NotImplemented（阶段 3/4） |

布局：AntD Layout 桌面侧边导航；<768px 抽屉/顶部菜单；图表 ResizeObserver 自适应；表格横向滚动。

### 8.2 状态（Zustand）与初始状态流程

```ts
datasetStore: { dataset, importError, setDataset, clear }
modelStore:   { selectedModelId, bounds, initialState: { t0, values, confirmed }, solverOptions,
                prefillFromData(), confirmInitialState(), ... }
resultsStore: { preview, fitResult, fitError, runPreview(), runFit(), runOneClickDemo() }
```

**IC 流程（强制）**：载入数据后 `prefillFromData()` 仅生成**建议**（首行观测值，t0 建议 0），`confirmed=false`，UI 明示"首条观测含噪声/可能非 t=0，请核对确认"；用户编辑并确认后 `confirmed=true`；求解预览与拟合在 `confirmed=false` 时被阻止并提示。更换数据集 → IC 重置为未确认建议。引擎侧始终要求显式 InitialState，双重保险。

### 8.3 一键模拟实验（FR-1.5）

`runOneClickDemo()`：载入预置合成集（A→B，k=0.1 s⁻¹，A₀=1、B₀=0，t=0–60 s 步长 2，σ=1% 相对噪声，seed=42，显著"模拟"标注）→ 设置并展示 IC {t0:0, A:1, B:0}（演示配置，明示）→ 真实 solveOde 预览 + fitModel 拟合 → 跳转 `/comparison` 展示真实 k̂/残差/RMSE → 可导出。全程无用户数据准备、无伪造值。

### 8.4 图表与诚实性组件

- `useECharts`：init/update/resize/dispose；`ConcentrationChart`（观测散点+模型/拟合曲线、缺失断点、模拟数据水印标签）；`ResidualChart`（残差 vs 时间，零线，按物种）。
- `NotImplemented({feature, phase})`：统一 Alert+"未实现·阶段 N"；占位区只放说明与禁用控件，**不放任何数字/曲线/结论**。

## 9. 关键数据流

1. **导入**：文件 → csv.ts 全量校验（失败→行级错误 Alert，整体拒收）→ 单位换算 → datasetStore → IC 建议（未确认）→ 表格+曲线。
2. **预览**：确认 IC → model+params+IC → solveOde → 模型曲线叠加（标注"模型预览"）。
3. **拟合（P1）**：确认 IC + 界 → fitModel(first-order-decay) → FitResult → 参数表/拟合曲线/残差图/RMSE/观测计数 → 导出 JSON/CSV。
4. **一键演示**：预置合成集 → IC 展示 → 预览+拟合 → 结果页。
5. **阶段 2/3/4**：多参数 LM（一致观测集+诊断）→ Bootstrap CI/预测带 → D-最优采样。

## 10. 测试策略（Vitest，显式容差）

| 模块 | 关键断言 |
|---|---|
| dopri5/rk4 | 两模型常规参数 vs 解析 ≤1e-6（rtol 1e-8/atol 1e-10）；极端尺度 ≤1e-5（显式注明）；守恒 ≤1e-9；RK4 阶 4（16±20%）；maxSteps/发散/非法选项错误码 |
| consecutive 解析 | §6.2 稳定性矩阵全情形；Δ→0 连续性 <1e-8；k2=0 长时积分无溢出；非零 B0 |
| models/registry | rhs 与解析导数一致；未知 id→MODEL_UNKNOWN |
| csv/validate | 合法+round-trip；≥8 类非法（空/缺 time/非数值/负时间/重复时间/无物种/负浓度/物种不匹配）→精确错误码+行号；缺失保留 |
| units | 换算往返一致 |
| synthetic/random | 同种子逐位一致；噪声统计合理；synthetic 标记 |
| brent | 已知单峰/多峰函数全局最优；界约束；收敛评估数 |
| firstOrderFit | 无噪声回收 ≤1e-6（k∈{0.01,0.1,1}）；固定种子噪声 ≤5% 且可复现；缺失计数；IC≠首行场景；界非法/无有效观测/t<t0 错误码 |
| metrics | 公式核算一致；n≤p+1→AICc=null |
| export | CSV round-trip；JSON 字段完整；残差 CSV 与 FitResult 一致 |
| 桩（LM/bootstrap/design） | 返回 NOT_IMPLEMENTED，不抛异常、不返回假数据 |

## 11. 工程规范

- **TS**：strict；别名 `@/→src/`；引擎禁 any。
- **ESLint 边界**：`src/engine/**` 禁 import `react*`、`@/pages/*`、`@/components/*`、`@/stores/*`。
- **Git（审核意见 6）**：工程根 = 现有仓库 `twilight1111/chemkinetics-studio` 根；**不重复 init、不嵌套仓库、不 force push**；开发分支 `feat/p1-minimal-workflow`；约定式提交（feat/fix/docs/test/chore），按 P1-A~E 分阶段提交；main 仅经人工审核合并；P1 完成后推送开发分支供审核（推送前确认远端状态）。
- **README**：简介、Node≥20、install/dev/build/preview/test/lint、目录结构、**功能状态表（已实现/未实现+阶段）**、限制说明（P1 仅单参数拟合、统计假设、模型适用范围）。
- **命令**：`npm run dev | build(tsc -b && vite build) | preview | test | test:watch | lint | format`。

## 12. 阶段计划与验收

| 阶段 | 交付 | 验收 |
|---|---|---|
| P0 | 文档 v0.1→v0.2 | ✅ 有条件通过，反馈落实 |
| P1-A | 脚手架/路由/store/类型契约/配置 | 流水线跑通 |
| P1-B | 模型+稳定解析+求解器+测试 | PRD §9-2 |
| P1-C | 数据/IC/图表/表格/导出/一键入口 | PRD §9-3/4/6/7（入口） |
| P1-D | A→B 真实拟合+残差+RMSE+导出 | PRD §9-5 |
| P1-E | 实跑验收+人工全流程+README+报告 | PRD §9 全部；提交人工审核 |
| P2 | 多参数 LM+比较规范+诊断 | 一致观测集/假设/可辨识性验收 |
| P3 | Bootstrap+CI+预测带 | 可复现/覆盖率 |
| P4 | D-最优采样 | 信息增益可验证 |
| P5 | 打磨+**经批准** Sites 发布 | 公开可访问 |

每阶段报告：修改文件/已实现功能/测试命令/测试结果/未实现部分。**不自动进入 P2+，不擅自发布。**

## 13. 决策确认（2026-11-13 批准）

D1 AntD ✅ / D2 ECharts ✅ / D3 自研求解器 ✅ / D4 npm ✅ / D5 现有仓库根 ✅ / D6 中文 UI ✅ / D7 合成+标注 ✅ / D8 沿用仓库+开发分支 ✅。新增：P1 单参数拟合采用 Brent 有界最小化（审核意见 1 的实现方式，随 P1-D 交付验证）。

## 14. Qoder Sites 发布预留（P5，须人工批准，本轮不执行）

纯静态 SPA（vite build）；深链接必要时 HashRouter；无后端/密钥；发布仅在 P1~P4 审核通过后按指令执行。

## 15. 当前状态与下一步

文档 v0.2 已落实全部审核意见 → 按 P1-A→E 顺序实施 → 每阶段报告 → P1 完成提交人工审核。

---

*P1 开发进行中；未实现功能一律显式标注，无伪造计算结论。*