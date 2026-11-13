# ChemKinetics Studio — 技术架构设计

| 项 | 内容 |
|---|---|
| 文档版本 | v0.1（架构评审稿） |
| 日期 | 2026-11-13 |
| 状态 | **待审核** |
| 关联文档 | [PRD.md](./PRD.md) |

---

## 1. 设计原则

1. **引擎与 UI 彻底分离**：`src/engine/` 是纯 TypeScript 科学计算库，零 React、零 DOM、零网络依赖，可独立测试、未来可移入 Web Worker 或 Node。
2. **浏览器端计算**：无 Python 后端、无云数据库、无外部 AI API；产物为纯静态 SPA。
3. **诚实优先**：未实现功能返回/展示明确的 `NOT_IMPLEMENTED`，绝不以模拟文字或伪造数值冒充计算结论；合成数据显式标注。
4. **类型驱动**：数据格式、模型接口、参数配置、结果、错误全部有显式类型；引擎 API 使用 `Result<T, EngineError>` 而非裸异常。
5. **可验证**：每个数值模块都有解析解对照 / 守恒律 / 收敛阶等可量化测试。
6. **渐进交付**：接口先行、实现分阶段；每阶段有独立验收标准。

## 2. 技术选型

> 版本号在阶段 1 创建骨架时锁定为当时的最新稳定版，并提交 lockfile。

| 类别 | 选型 | 理由 | 备选（放弃原因） |
|---|---|---|---|
| 框架 | React 19.x + TypeScript 5.x（strict） | 任务指定；生态成熟 | — |
| 构建 | Vite 7.x | 任务指定；dev 快、配置少 | — |
| UI 组件库 | **Ant Design（最新稳定大版本）** | 桌面优先的数据密集型应用；Table/Form/Upload/Alert 成熟；中文文档完善 | shadcn/ui + Tailwind（需自行组装大量数据组件）；MUI（风格偏移动） |
| 科学可视化 | **ECharts 6.x**（直接使用 echarts + 自封装 React hook，不引第三方 wrapper） | 交互（缩放/图例/tooltip）完善；体积 ~1 MB；残差图、置信带可用 custom series/markArea 实现；中文文档好 | Plotly.js（原生 error bar 但包体 >3 MB）；uPlot（性能极佳但 API 低层、开发成本高）；Recharts（科学图能力弱） |
| ODE 求解 | **自研纯 TS：RK4 + Dormand–Prince RK5(4)** | 无依赖、可测试、与解析解对照验证；预设模型非刚性 | odex-js（Gragg–Bulirsch–Stoer，留作刚性场景后备） |
| 状态管理 | Zustand 5.x | 轻量、无 boilerplate、引擎结果与 UI 解耦 | Redux Toolkit（对本项目过重）；纯 Context（跨页共享易失控） |
| 路由 | React Router 7.x | 四页 SPA 标准方案 | — |
| CSV 解析 | PapaParse 5.x | 健壮（引号/BOM/分隔符嗅探）、流式、久经考验 | 手写 split（边界情况多） |
| 测试 | Vitest（最新稳定版） | Vite 原生、TS 零配置、快 | Jest（TS/ESM 配置繁琐） |
| Lint/格式 | ESLint 9.x（flat config）+ Prettier 3.x | 统一风格 + **引擎边界规则**（见 §11） | — |
| 包管理器 | npm（环境已有 Node 24） | 零额外安装 | pnpm（若团队偏好可切换，见决策 D4） |
| 随机数 | 自实现 mulberry32（种子化） | 合成数据与 Bootstrap 可复现 | Math.random（不可复现） |

## 3. 分层架构与依赖规则

```
┌────────────────────────────────────────────────────────┐
│  UI 层  src/pages + src/components                      │
│  React / Ant Design / ECharts 封装                      │
│  只负责展示与交互，不含科学计算逻辑                       │
├────────────────────────────────────────────────────────┤
│  状态层  src/stores (Zustand)                           │
│  datasetStore / modelStore / resultsStore               │
│  持有数据与结果；调用引擎；不做数值运算                    │
├────────────────────────────────────────────────────────┤
│  引擎层  src/engine （纯 TypeScript，无 React/DOM）      │
│  types │ models │ solver │ fitting* │ uncertainty* │    │
│  design* │ data(csv/synthetic/validate) │ errors        │
│  （* = 阶段 2/3/4 实现，第一轮仅接口 + NOT_IMPLEMENTED 桩）│
└────────────────────────────────────────────────────────┘
依赖方向：UI → stores → engine；engine 不反向依赖任何上层。
ESLint no-restricted-imports 强制 engine 目录禁止 import
react*、@/pages/*、@/components/*、@/stores/*。
```

## 4. 项目目录结构

```
workspace/                        # 项目根（决策 D5）
├── docs/
│   ├── PRD.md
│   └── ARCHITECTURE.md
├── public/
├── src/
│   ├── main.tsx                  # 入口
│   ├── App.tsx                   # Layout + 路由出口
│   ├── router.tsx                # 路由表
│   ├── engine/                   # ★ 纯 TS 计算引擎
│   │   ├── index.ts              # 引擎公共出口（唯一对外入口）
│   │   ├── types/
│   │   │   ├── data.ts           # 数据集/数据点/单位
│   │   │   ├── model.ts          # KineticModel / ParameterSpec
│   │   │   ├── solver.ts         # SolverOptions / SolverResult
│   │   │   ├── fitting.ts        # FitConfig / FitResult / 指标
│   │   │   ├── uncertainty.ts    # BootstrapConfig / UncertaintyResult
│   │   │   └── errors.ts         # EngineError / EngineErrorCode / Result
│   │   ├── models/
│   │   │   ├── registry.ts       # 模型注册表（get/list）
│   │   │   ├── firstOrderDecay.ts        # A→B（含解析解）
│   │   │   ├── firstOrderDecay.test.ts
│   │   │   ├── consecutiveFirstOrder.ts  # A→B→C（含解析解与 k1=k2 退化）
│   │   │   └── consecutiveFirstOrder.test.ts
│   │   ├── solver/
│   │   │   ├── rk4.ts            # 定步长 RK4
│   │   │   ├── rk4.test.ts
│   │   │   ├── dopri5.ts         # 自适应 Dormand–Prince 5(4)
│   │   │   ├── dopri5.test.ts
│   │   │   └── index.ts          # solveOde 统一入口
│   │   ├── fitting/
│   │   │   ├── levenbergMarquardt.ts     # 阶段 2；第一轮 NOT_IMPLEMENTED 桩
│   │   │   ├── levenbergMarquardt.test.ts
│   │   │   ├── metrics.ts        # SSE/RMSE/R²/AIC/AICc/BIC（纯公式，可先实现）
│   │   │   └── metrics.test.ts
│   │   ├── uncertainty/
│   │   │   ├── bootstrap.ts      # 阶段 3；第一轮 NOT_IMPLEMENTED 桩
│   │   │   └── bootstrap.test.ts
│   │   ├── design/
│   │   │   ├── sampling.ts       # 阶段 4；第一轮 NOT_IMPLEMENTED 桩
│   │   │   └── sampling.test.ts
│   │   ├── data/
│   │   │   ├── csv.ts            # PapaParse 封装 → ExperimentDataset
│   │   │   ├── csv.test.ts
│   │   │   ├── validate.ts       # 数据集校验
│   │   │   ├── validate.test.ts
│   │   │   ├── synthetic.ts      # 解析解 + 种子噪声生成示例数据
│   │   │   ├── synthetic.test.ts
│   │   │   └── units.ts          # 单位换算（s/min/h；mol/L/mmol/L）
│   │   └── random/
│   │       ├── mulberry32.ts     # 种子化 PRNG + 高斯采样
│   │       └── mulberry32.test.ts
│   ├── presets/
│   │   └── datasets.ts           # 预置示例数据集（synthetic: true）
│   ├── stores/
│   │   ├── datasetStore.ts
│   │   ├── modelStore.ts
│   │   └── resultsStore.ts
│   ├── pages/
│   │   ├── Workbench/            # A 实验工作台
│   │   ├── Analysis/             # B 数据分析
│   │   ├── ModelComparison/      # C 模型比较（第一轮占位）
│   │   └── ExperimentDesign/     # D 实验设计（第一轮占位）
│   ├── components/
│   │   ├── layout/               # AppLayout（侧边栏/移动端抽屉）
│   │   ├── charts/               # useECharts hook + ConcentrationChart 等
│   │   ├── DataTable/            # 可编辑数据表
│   │   └── NotImplemented/       # 统一"未实现"标注组件（Alert + 阶段标签）
│   └── styles/
├── index.html
├── package.json / package-lock.json
├── tsconfig.json                 # strict: true，路径别名 @/ → src/
├── vite.config.ts
├── vitest.config.ts
├── eslint.config.js              # 含引擎边界规则
├── .prettierrc / .gitignore
└── README.md                     # 运行/测试/构建说明
```

## 5. 核心类型与接口（引擎契约）

### 5.1 标准数据输入格式

**CSV 规范**（宽表）：

```csv
time,A,B
0,1.000,0.000
10,0.905,0.095
20,0.819,0.181
```

规则：
- UTF-8（容忍 BOM），逗号分隔（PapaParse 自动嗅探兜底）；
- 首列表头必须为 `time`（大小写不敏感），其余列为物种名（如 `A,B,C`）；
- 空单元格 = 缺失值（允许）；非数值内容 = 错误；
- 时间 ≥ 0；排序后必须严格递增（重复时间报错）；至少 2 行数据、至少 1 个物种列；
- 单位在导入 UI 声明（时间 s/min/h，浓度 mol/L/mmol/L），导入边界统一换算为 **s 与 mol/L**（引擎内部唯一单位制）。

```ts
// engine/types/data.ts
export type SpeciesId = string;
export type TimeUnit = 's' | 'min' | 'h';
export type ConcentrationUnit = 'mol/L' | 'mmol/L';
export type DataSource = 'preset' | 'csv-import';

export interface DataPoint {
  t: number;                                        // 规范单位：s
  concentrations: Partial<Record<SpeciesId, number>>; // 规范单位：mol/L；缺失物种省略
}

export interface ExperimentDataset {
  id: string;
  name: string;
  source: DataSource;
  synthetic: boolean;          // true = 模拟示例数据，UI 必须显著标注
  species: SpeciesId[];
  points: DataPoint[];         // 按 t 升序
  units: { time: TimeUnit; concentration: ConcentrationUnit }; // 原始声明单位（展示用）
  meta?: Record<string, string | number>;  // 温度、描述、seed 等
}
```

### 5.2 动力学模型接口与参数配置

```ts
// engine/types/model.ts
export interface ParameterSpec {
  id: string;          // 'k1'
  label: string;       // '速率常数 k₁'
  unit: string;        // 's⁻¹'
  initial: number;     // 默认初值
  lower: number;       // 下界（拟合用）
  upper: number;       // 上界
  fixed?: boolean;     // 是否固定不拟合
  logScale?: boolean;  // 阶段 2：在对数空间拟合以保证正性
}

/** 状态向量 y 的顺序与 model.species 一致；params 顺序与 model.parameters 一致 */
export type RhsFunction = (
  t: number,
  y: readonly number[],
  params: readonly number[],
) => number[];

export interface KineticModel {
  id: string;               // 'first-order-decay' | 'consecutive-first-order'
  name: string;             // 'A → B（一级）'
  description: string;
  species: SpeciesId[];     // 如 ['A','B']
  parameters: ParameterSpec[];
  rhs: RhsFunction;         // dy/dt = f(t, y, params)
  /** 解析解（若存在）：用于测试验证与合成数据生成，非所有模型必备 */
  analytical?: (t: number, y0: readonly number[], params: readonly number[]) => number[];
}

// engine/models/registry.ts
export function listModels(): KineticModel[];
export function getModel(id: string): EngineResult<KineticModel>; // 未知 id → MODEL_UNKNOWN
```

### 5.3 求解器接口与结果

```ts
// engine/types/solver.ts
export interface OdeProblem {
  rhs: RhsFunction;   // 求解器与化学模型解耦：只认 RHS
  t0: number;
  y0: number[];
  params: number[];
}

export interface SolverOptions {
  method: 'rk4' | 'dopri5';   // 默认 'dopri5'
  tEnd?: number;              // 与 tEval 二选一
  tEval?: number[];           // 指定输出时刻（升序，含 t0 可选）
  rtol?: number;              // 默认 1e-8（dopri5）
  atol?: number;              // 默认 1e-10
  fixedStep?: number;         // rk4 步长；缺省自动取 (tEnd-t0)/1000
  maxSteps?: number;          // 默认 100_000
}

export interface SolverResult {
  t: number[];                // 输出时刻
  y: number[][];              // y[时刻索引][物种索引]
  steps: number;              // 实际步数（诊断用）
}

// engine/solver/index.ts
export function solveOde(problem: OdeProblem, options: SolverOptions): EngineResult<SolverResult>;
```

### 5.4 拟合接口与结果（阶段 2 实现，第一轮定义契约 + 桩）

```ts
// engine/types/fitting.ts
export interface FitConfig {
  modelId: string;
  paramOverrides?: Partial<Record<string, { initial?: number; fixed?: boolean }>>;
  weights?: 'none' | 'relative';        // relative: 1/|y_obs| 加权（阶段 2 细化）
  speciesMask?: SpeciesId[];            // 参与拟合的物种（默认全部有数据的物种）
  solver?: Partial<SolverOptions>;
  maxIterations?: number;               // 默认 200
  tolerance?: number;                   // 默认 1e-10（相对 SSE 变化）
}

export interface FitMetrics {
  sse: number;
  rmse: number;
  r2: number | null;       // 常数数据时为 null
  aic: number;
  aicc: number | null;     // n ≤ p+1 时为 null
  bic: number;
  n: number;               // 参与拟合的观测数
  p: number;               // 自由参数个数
}

export interface FitResult {
  modelId: string;
  params: Record<string, number>;       // 参数 id → 估计值
  paramStdErr?: Record<string, number>; // 阶段 2：由协方差对角线得出
  residuals: { t: number; species: SpeciesId; observed: number; predicted: number; residual: number }[];
  metrics: FitMetrics;
  iterations: number;
  converged: boolean;
}

// engine/fitting/levenbergMarquardt.ts
export function fitModel(
  dataset: ExperimentDataset,
  config: FitConfig,
): EngineResult<FitResult>;   // 第一轮返回 { ok:false, error:{ code:'NOT_IMPLEMENTED', ... } }
```

### 5.5 不确定度接口（阶段 3 实现，第一轮契约 + 桩）

```ts
// engine/types/uncertainty.ts
export interface BootstrapConfig {
  method: 'residual' | 'parametric';
  nResamples: number;        // 默认 500
  seed: number;              // 必填，保证可复现
  confidence?: number;       // 默认 0.95
}

export interface UncertaintyResult {
  paramIntervals: Record<string, [number, number]>;   // 百分位置信区间
  predictionBands?: { species: SpeciesId; t: number[]; lower: number[]; upper: number[] }[];
  nSuccessful: number;       // 成功重拟合次数（失败样本剔除并报告）
}

export function bootstrapUncertainty(
  dataset: ExperimentDataset,
  fit: FitResult,
  config: BootstrapConfig,
): EngineResult<UncertaintyResult>;   // 第一轮 NOT_IMPLEMENTED
```

### 5.6 错误对象与 Result 类型

```ts
// engine/types/errors.ts
export type EngineErrorCode =
  // 数据
  | 'DATA_EMPTY' | 'DATA_INVALID' | 'DATA_MISSING_TIME_COLUMN'
  | 'DATA_DUPLICATE_TIME' | 'DATA_NEGATIVE_TIME' | 'DATA_NO_SPECIES'
  // 模型/参数
  | 'MODEL_UNKNOWN' | 'PARAM_COUNT_MISMATCH' | 'PARAM_OUT_OF_BOUNDS'
  // 求解
  | 'SOLVER_INVALID_OPTIONS' | 'SOLVER_MAX_STEPS' | 'SOLVER_DIVERGED'
  // 拟合/不确定度/设计
  | 'FIT_NOT_CONVERGED' | 'FIT_SINGULAR_JACOBIAN'
  // 通用
  | 'NOT_IMPLEMENTED';

export interface EngineError {
  code: EngineErrorCode;
  message: string;                    // 面向开发者（英文），含定位信息
  details?: Record<string, unknown>;  // 如行号、参数 id、阈值
}

export type EngineResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: EngineError };
```

**约定**：引擎函数是"全函数"——所有可预期失败都走 `EngineResult`，不向调用方抛异常；UI 层维护 `code → 中文友好提示` 映射表。`NOT_IMPLEMENTED` 的高层语义由 UI 的 `NotImplemented` 组件统一呈现。

## 6. 引擎模块设计

### 6.1 solver（P0）

- **dopri5**：Dormand–Prince 5(4) 显式 RK，FSAL 7 级；嵌入式 4 阶误差估计；
  步长控制 `h' = h · clamp(0.9·(tol/err)^{1/5}, 0.2, 5)`，`tol = atol + rtol·max(|y|,|y_new|)`；
  误差超限则拒步重试；输出时刻通过**步长截断精确落点**（第一轮不做稠密插值，足够且更简单）；
  非有限值检测 → `SOLVER_DIVERGED`；步数耗尽 → `SOLVER_MAX_STEPS`。
- **rk4**：定步长经典 4 阶 RK，教学对照 + 收敛阶测试用；同样精确落在输出时刻。
- **刚性说明**：两个预设模型在合理参数域（k ∈ [1e-4, 1e3] s⁻¹ 量级、比值 ≤ 1e4）非刚性，显式方法足够；接口与模型解耦，未来可无缝替换隐式方法/odex。

### 6.2 models（P0）

**M1 `first-order-decay`：A →B，速率常数 k**
- ODE：`dA/dt = −kA`，`dB/dt = kA`
- 解析解：`A(t) = A₀e^{−kt}`，`B(t) = B₀ + A₀(1 − e^{−kt})`
- 参数：`k`（initial 0.1，bounds [1e-6, 1e3]，logScale）

**M2 `consecutive-first-order`：A →B →C，速率常数 k₁、k₂**
- ODE：`dA/dt = −k₁A`，`dB/dt = k₁A − k₂B`，`dC/dt = k₂B`
- 解析解（k₁ ≠ k₂）：
  `A(t) = A₀e^{−k₁t}`；
  `B(t) = B₀e^{−k₂t} + A₀·k₁/(k₂−k₁)·(e^{−k₁t} − e^{−k₂t})`；
  `C(t) = (A₀+B₀+C₀) − A(t) − B(t)`（守恒）。
- 退化情形 k₁ = k₂ = k：`B(t) = (B₀ + A₀kt)e^{−kt}`；实现中以相对差 `|k₁−k₂| ≤ 1e-12·max(k₁,k₂)` 判定切换，避免除零。
- 参数：`k1`、`k2`（initial 0.1 / 0.05，bounds [1e-6, 1e3]，logScale）。

### 6.3 fitting（阶段 2；第一轮仅桩 + metrics）

- **LM**：残差 `r = (y_obs − y_pred)`（按 weights 加权）；迭代解 `(JᵀJ + λ·diag(JᵀJ))δ = Jᵀr`；
  Jacobian 用中心差分（h = 1e-6·max(1,|p|)），logScale 参数在对数空间求导；
  收敛判据：相对 SSE 变化 < tolerance 或 ‖δ‖ 足够小；失败 → `FIT_NOT_CONVERGED` / `FIT_SINGULAR_JACOBIAN`。
- 协方差 ≈ σ²(JᵀJ)⁻¹ → 参数标准误；支持多起点（阶段 2 后期）。
- **metrics.ts 为纯公式函数，第一轮即可实现并测试**：SSE、RMSE、R²、AIC = n·ln(SSE/n)+2p、AICc 修正、BIC = n·ln(SSE/n)+p·ln n。

### 6.4 uncertainty（阶段 3；第一轮仅桩）

- 残差 Bootstrap：中心化残差重采样 → 重构伪观测 → 重拟合 B 次 → 百分位 CI；
- 参数化 Bootstrap：以拟合参数 + 估计噪声 σ 生成新数据 → 重拟合；
- 预测带：参数系综逐时刻分位数；种子化 mulberry32 保证可复现；失败重拟合剔除并计数报告。

### 6.5 design（阶段 4；第一轮仅桩）

- 候选时间网格上的 Fisher 信息矩阵 `FIM = JᵀJ/σ²`；D-最优目标 `log det FIM`；
- 贪心/交换算法选点，约束：最小采样间隔、总时长、点数预算；输出建议时刻 + 相对均匀采样的信息增益。

### 6.6 data（P0）

- **csv.ts**：PapaParse 解析 → 表头/单位/数值校验 → 换算规范单位 → `ExperimentDataset`；所有失败映射到 §5.6 数据类错误码（含行号 details）。
- **validate.ts**：数据集结构校验（排序、非负时间、物种一致性），供导入与拟合前复用。
- **synthetic.ts**：`generateSyntheticDataset(model, y0, params, tGrid, noiseSd, seed)` —— 解析解 + 种子化高斯噪声；`synthetic: true` 写入元数据；用于预置示例与测试。
- **units.ts**：时间/浓度换算纯函数。

## 7. 错误处理策略

| 层 | 策略 |
|---|---|
| 引擎 | 全函数 + `EngineResult<T>`；错误码枚举 + 英文开发者消息 + details；不抛异常、不 console |
| 状态层 | 保存 `error: EngineError \| null`；不吞错、不伪造成功态 |
| UI | `code → 中文提示` 映射（如 DATA_DUPLICATE_TIME → "第 {row} 行时间与前面重复，请修改后重新导入"）；AntD Alert/message 呈现；未实现功能用 `NotImplemented` 组件（含阶段标签），相关按钮禁用 |

## 8. 前端架构

### 8.1 路由与页面

| 路径 | 页面 | 第一轮状态 |
|---|---|---|
| `/` | A 实验工作台 | 完整实现 |
| `/analysis` | B 数据分析 | 完整实现 |
| `/comparison` | C 模型比较 | 骨架 + 参数配置表单可用；拟合/参数表/残差图/比较指标区域全部 `NotImplemented`（阶段 2） |
| `/design` | D 实验设计 | 骨架；采样优化与不确定度区域 `NotImplemented`（阶段 4 / 阶段 3） |

布局：AntD Layout，桌面左侧导航；移动端（<768 px）折叠为抽屉/顶部菜单；图表容器 ResizeObserver 自适应；表格横向滚动。

### 8.2 状态（Zustand）

```ts
datasetStore: { dataset, importError, loading, setDataset, clear }
modelStore:   { selectedModelIds, paramOverrides, solverOptions, ... }
resultsStore: { preview: SolverResult | null, fits: Record<modelId, FitResult>, uncertainty, ... }
```

页面不直接互相传数据，统一经 store；引擎调用集中在 store action 中（阶段 2 起可平滑切换到 Worker 代理）。

### 8.3 图表封装

- `useECharts(containerRef, option)`：初始化/更新/resize/dispose 生命周期管理；
- `ConcentrationChart`（P0）：多物种折线、缺失断点、缩放、tooltip、模拟数据水印标签；
- `ResidualChart`（P2）、`ConfidenceBandChart`（P3）：接口先定义，第一轮不渲染假数据。

### 8.4 诚实性组件约定

`NotImplemented({ feature, phase })`：统一 Alert 样式 + "未实现 · 计划阶段 N" 标签。任何占位区域**只放说明文字与禁用控件，不放任何数字、曲线或结论**。

## 9. 关键数据流

1. **CSV 导入**：文件 → PapaParse → validate/units → `ExperimentDataset` → datasetStore → DataTable + ConcentrationChart；失败 → importError → Alert。
2. **求解预览（P0，工作台/分析页）**：model + y0（取数据首点或用户输入）+ params + tEval（数据时刻或均匀网格）→ `solveOde` → preview → 曲线叠加（模型曲线与观测点同图，标注"模型预览"）。
3. **拟合（P2）**：dataset + FitConfig → `fitModel` → FitResult → 参数表/残差图/指标表；多模型并行比较。
4. **不确定度（P3）**：FitResult + BootstrapConfig → `bootstrapUncertainty` → CI/预测带。
5. **实验设计（P4）**：模型 + 当前参数估计 + 设计约束 → `suggestSampling` → 建议时刻 + 信息增益解释。

## 10. 测试策略（Vitest，测试与源码同目录）

| 模块 | 关键断言 |
|---|---|
| dopri5 | 两模型 × k∈{0.01,0.1,1,10}：vs 解析解 max abs err ≤ 1e-6（rtol 1e-8/atol 1e-10）；守恒 ≤ 1e-9；k1=k2 退化；maxSteps/发散/非法选项 → 对应错误码 |
| rk4 | 同上精度放宽；收敛阶：步长减半误差比 ≈ 16（±20%） |
| models | rhs 与解析解导数一致（数值微分对照）；registry 未知 id → MODEL_UNKNOWN |
| csv/validate | 合法样例；≥6 类非法输入（空文件、缺 time 列、非数值、负时间、重复时间、无物种列）→ 精确错误码 + 行号 |
| units | s/min/h、mol/L/mmol/L 换算往返一致 |
| synthetic | 同种子完全一致；噪声均值≈0（统计容差）；synthetic 标记为 true |
| mulberry32 | 确定性、值域 [0,1) |
| metrics | 与手工公式核算一致；n≤p+1 时 AICc=null |
| fitting/uncertainty/design 桩（P1） | 返回 `NOT_IMPLEMENTED`，不抛异常、不返回假数据 |
| fitting（P2） | 合成数据参数回收 ≤5% 相对误差；不收敛/奇异 → 错误码 |
| bootstrap（P3） | 同种子可复现；CI 覆盖率合理 |

运行：`npm test`（CI 模式）/ `npm run test:watch`。数值容差全部显式写入断言，禁止"看起来差不多"式测试。

## 11. 工程规范

- **TypeScript**：`strict: true`；路径别名 `@/ → src/`；引擎内避免 `any`。
- **ESLint 边界规则**（flat config 节选）：
  ```js
  { files: ['src/engine/**'], rules: { 'no-restricted-imports': ['error', {
      patterns: ['react*', '@/pages/*', '@/components/*', '@/stores/*'] }] } }
  ```
- **Git**：阶段 1 在项目根初始化；`.gitignore`（node_modules/dist/coverage/.vite）；约定式提交（feat/fix/docs/test/chore）；每阶段里程碑打 tag。
- **README**：项目简介、环境要求（Node ≥ 20）、`npm install / dev / build / preview / test / lint` 说明、目录结构、阶段状态表（明确哪些功能未实现）。
- **命令**：
  | 命令 | 作用 |
  |---|---|
  | `npm run dev` | 本地开发（Vite） |
  | `npm run build` | 类型检查 + 产物构建（tsc -b && vite build） |
  | `npm run preview` | 预览构建产物 |
  | `npm test` | Vitest 全量（CI 模式） |
  | `npm run lint` / `format` | ESLint / Prettier |

## 12. 阶段计划与验收标准

| 阶段 | 交付物 | 验收（详见 PRD §9） |
|---|---|---|
| P0（当前） | PRD + ARCHITECTURE + 决策清单 | 用户审核通过 |
| P1 | 脚手架；types/errors；solver(rk4+dopri5)+测试；两模型+解析解测试；csv/validate/synthetic/units+测试；metrics+测试；fitting/uncertainty/design 桩+测试；A/B 页面完整；C/D 占位；README；Git 初始提交 | 流水线全绿；数值误差/守恒/收敛阶断言通过；非法输入全覆盖；无伪造数值 |
| P2 | LM 拟合 + 参数表 + 残差图 + AIC/BIC 比较 + Web Worker | 合成数据参数回收 ≤5%；指标核算一致；失败类型化 |
| P3 | Bootstrap + CI + 预测带 | 种子可复现；覆盖率合理 |
| P4 | D-最优采样建议 + 解释 | 信息增益可验证 |
| P5 | 打磨 + Qoder Sites 发布 | 公开可访问；移动端核心流程走通 |

## 13. 需要确认的关键决策

| # | 决策 | 推荐 | 备选 | 影响 |
|---|---|---|---|---|
| D1 | UI 组件库 | **Ant Design**：数据密集桌面应用最省力，Table/Upload/Form 成熟 | shadcn/ui+Tailwind（更现代但需自行组装）；MUI | 影响全部页面开发速度与风格 |
| D2 | 可视化库 | **ECharts**：交互/体积/文档均衡，置信带可实现 | Plotly.js（科学图原生但 >3 MB）；uPlot（快但低层） | 影响图表能力上限与包体 |
| D3 | ODE 求解器 | **自研纯 TS（RK4+DOPRI5）**：零依赖、可验证、可进 Worker | odex-js（现成但引入依赖与黑盒） | 影响引擎可信度与工作量（自研约 +1 天，测试兜底） |
| D4 | 包管理器 | **npm**（Node 24 已就绪） | pnpm（更快省盘，需额外安装） | 仅工程习惯 |
| D5 | 项目根目录 | **当前工作区根 `D:/图片/workspace`**（docs/ 已建于此） | 子目录 `chemkinetics-studio/` | 影响后续所有路径与 Sites 发布配置 |
| D6 | UI 语言 | **中文优先**（赛事与用户语境），代码标识符英文 | 中英双语 i18n（第一轮不建议，增加成本） | 影响文案与组件选型 |
| D7 | 示例数据 | **解析解+固定种子噪声的合成数据，显著标注"模拟"**；欢迎提供真实实验数据替换/并列 | 等待真实数据（会阻塞 A/B 页面演示） | 涉及"数据诚实"原则的落地方式 |
| D8 | Git 初始化 | **阶段 1 在工作区根 `git init` 并初始提交**（当前工作区非 Git 仓库） | 暂不初始化（不满足技术要求 7） | 需确认工作区根可作为仓库根 |

## 14. Qoder Sites 发布预留（P5，本轮不执行）

- 产物为 `vite build` 的纯静态 SPA，符合 Sites 静态托管形态；
- 深链接路由风险：静态托管若无 rewrite 支持，BrowserRouter 刷新 404 → P5 验证后必要时切换 HashRouter；
- 无后端、无环境变量密钥需求；发布流程在 P5 通过 Qoder Sites 工具执行并验证公开 URL。

## 15. 本轮交付与下一步

**本轮（P0）交付**：本架构文档 + PRD + 决策清单（即本文档与 PRD.md）。不创建代码、不部署、不发布。

**审核通过后的 P1 执行清单**：
1. 按 D1–D8 确认结果初始化脚手架与 Git；
2. 落地 types/errors → solver → models → data → metrics → 桩模块（含全部测试）；
3. 实现 A/B 页面与 C/D 占位；
4. README + 全量验收（PRD §9 P1）；
5. 提交里程碑，汇报验收证据，进入 P2 评审。

---

*请审核本架构。确认 §13 决策（可直接回复"全部按推荐"或逐项调整）后，再开始创建代码骨架。*