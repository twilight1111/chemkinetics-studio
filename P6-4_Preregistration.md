# P6-4 预登记：Monte Carlo 统计覆盖率验证

- 版本：1.0（冻结）
- 日期：2026-11-29
- 基线提交：`6a9dc84`（`feat/p6-4-coverage-monte-carlo` 分支起点，包含 P6-3 最终提交 `b878070`）
- 依据：`P6-4-0_Technical_Plan.md`、`P6-4_Backlog.md`
- 状态：**本文件在 S1–S11 任何正式 trial 运行之前写定。** 此后不得根据实验结果修改场景、R/B、种子、网格、分母、状态映射或验收门槛。任何偏离只能作为新增的、单独标注的探索性分析报告，不覆盖本预登记结论。

---

## 0. 科学问题与不做的事

问题：当 R 组数据集由已知真实参数生成时，四类名义 95% 区间（Wald、Percentile Bootstrap、Parametric BCa、Profile Likelihood）的实际覆盖率是多少？不可用时用户会得到什么？失败是否与方法难度相关？

不做：

1. 不修改任何生产统计代码、阈值、分位数定义或默认参数；
2. 不依据覆盖率结果调整公式、B、R、分母或门槛；
3. 不把不可用 trial 从无条件分母中删除；
4. 不把两个边际 95% 区间称为 95% 联合区域；
5. 不构造 BCa 或 Profile 的联合区域；
6. 不把单侧/边界受限 Profile 区间混入双侧覆盖分母。

---

## 1. 冻结的科学决策

| 决策 | 内容 |
|---|---|
| D1 | 主实验噪声为**不截断**的加性高斯：`y_i = f(t_i;θ*) + ε_i`，负观测保留。截断生成只作为 S11 独立敏感性臂。生成分布、拟合噪声假设、真实观测模型三者分开表述。 |
| D2 | 正式实验的拟合初值**数据无关且固定**（不取真值），`multiStart=1`（S9-B 臂除外）。S9 单独量化初值/多起点影响。 |
| D3 | S8 为模型错设：CFO 生成、仅观测 A/B、拟合 FO。目标参数 π_k 为伪真值，按拟合目标（OLS SSE 的期望）确定性计算，与 MC 样本无关，并做独立网格扫描校验；若校验失败则 S8 只作描述性报告，不作覆盖验收。 |
| D4 | 主分析为逐参数**边际**覆盖。仅 S4/S5（2 参数）做次级联合分析：Wald `χ²₂` 椭圆（名义 95%）与"同时边际"矩形（明确标注不是 95% 联合）。不构造 BCa/Profile 联合区域。 |
| D5 | Profile `closed` 进入双侧覆盖分母；`bound-limited` 单独计数并单独报告（含真实值是否落在其有限区间内）；`unbracketed`/`disconnected`/`incomplete`/`unavailable`/`error` 一律计为不可用，不删除。 |
| D6 | 主矩阵 R=2000、B=1000；S0 冒烟 R=200、B=200；S7/S8 R=1000、B=1000；S9 300×2；S10 200×4 臂；S11 500。主实验不降低 B 或 R 后仍称为正式结果。 |
| D7 | 原始 JSONL 写入 `artifacts/p6-4/raw/`（不入 Git）；汇总 CSV/JSON、图表、报告入库；每次运行记录配置 SHA-256、种子、git commit、Node/Vitest 版本、产物 SHA-256。 |

---

## 2. 数据生成过程（DGP）

所有场景固定 `t0 = 0`，单位 s 与 mol/L。生成器为独立闭式实现（不调用被检验模型的 `analytical`）：

- FO：`A = A0·e^(-kt)`，`B = B0 + A0·(1−e^(-kt))`；
- CFO：`A = A0·e^(-k1 t)`，`B` 用稳定分支（`expm1`，含 `k2→k1` 极限），`C = A0+B0+C0−A−B`；
- RFO：`A = A∞ + (A0−A∞)·e^(-λt)`，`A∞ = kr(A0+B0)/(kf+kr)`，`λ = kf+kr`，`B = A0+B0−A`。

噪声：

- 绝对：`ε_i ~ N(0, σ²)`；WLS 场景按物种 σ（拟合时 `w=1/σ²`）；
- 相对：`ε_i ~ N(0, (ρ·|f_i|)²)`（S7），拟合仍用 OLS；
- 主实验不截断，允许负观测；S11 用 `max(0, y)` 截断。

独立性与校验：MC-U2 在多点、多参数、`k1≈k2` 极限下比较独立 DGP 与引擎 `analytical`，误差 ≤ `1e-12`；该校验只用于实现正确性，不参与覆盖判定。

---

## 3. 随机数与种子（冻结）

- 顶层 master seed：`20261129`。
- trial 索引 `r`（0 起）与场景种子键 `K`（默认等于场景 ID；S9/S10/S11 复用 S1 数据集时 `K='S1'`）派生三条独立流：

```
h0 = FNV1a32(K)
h1 = mix32(h0 ^ tag(stream))          // tag: data=0x9e3779b1, boot=0x85ebca6b,
                                       //      boot-alt=0xc2b2ae35, opt=0x27d4eb2f
seed = mix32(h1 ^ imul(r+1, 0x9e3779b1)) >>> 0
mix32(x) = splitmix32 finalizer
```

- `dataSeed`：唯一决定噪声（及截断）；`bootSeed`：bootstrap master seed；`optSeed`：优化器 `multiStart>1` 时的起点种子。禁止线性 `base+r` 或跨流共享。
- Profile 无随机性；网格在代码中固定并写入每次运行的 `config.json`。
- 要求：同一 trial 的区间只依赖 `(K, r, 场景配置, 代码提交)`；分片、并行、续跑、执行顺序不得改变结果。

---

## 4. 场景矩阵（冻结）

每个 trial：一次数据生成、一次 `fitModel`；Wald 取 `fit.uncertainty`；一次 `bootstrapUncertainty({includeBca:true})` 同时给出 percentile 与 BCa（同一批 B 次重复）；Profile 在同一 `fit` 上逐参数计算。禁止为某方法重复生成或重复拟合。

Profile：confidence 0.95，81 点几何网格（端点为闭区间，见下表），引擎自动插入点估计；所有网格值位于拟合 bounds 内。

| ID | 模型 / 拟合 | 真值 | IC | 采样时间（s） | 观测 | 噪声 | 拟合配置 | 网格（参数） | R | B | BCa | Profile |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| S0 | FO（Brent） | k=0.1 | A0=1,B0=0 | 0:3:60（21 点） | A,B | 绝对 σ=0.01 | OLS；初值 k=0.15（Brent 忽略初值，见 §4.2） | k∈[0.05,0.2] | 200 | 200 | 是 | 是 |
| S1 | CFO（LM） | k1=0.08,k2=0.025 | (1,0,0) | 0:3:60（21 点） | A,B,C | 绝对 σ=0.01 | OLS；init (0.1,0.05)；multiStart=1 | k1∈[0.04,0.2]；k2∈[0.012,0.06] | 2000 | 1000 | 是 | 是 |
| S2 | CFO（LM） | 同 S1 | 同 S1 | 同 S1 | A,B,C | 绝对 σ=0.05 | 同 S1 | 同 S1 | 2000 | 1000 | 是 | 是 |
| S3 | CFO（LM） | 同 S1 | 同 S1 | 0:4:24（7 点） | A,B,C | 绝对 σ=0.01 | 同 S1 | 同 S1 | 2000 | 1000 | 是 | 是 |
| S4 | RFO（LM,WLS） | kf=0.5,kr=0.05 | A0=1,B0=0 | [0,1,2,5,10,20,40] | A,B | σ=0.01（按物种声明） | WLS；init (0.3,0.1)；multiStart=1 | kf∈[0.15,1.0]；kr∈[0.02,0.15] | 2000 | 1000 | 是 | 是 |
| S5 | RFO（LM,WLS） | kf=0.1,kr=0.2 | A0=0.33,B0=0.13 | [0,0.5,1,2,4,8] | A,B | σ=0.005（按物种声明） | WLS；init (0.2,0.1)；multiStart=1 | kf∈[0.03,0.6]；kr∈[0.05,0.8] | 2000 | 1000 | 是 | 是 |
| S6 | CFO（LM） | k1=0.08,k2=0.021 | (1,0,0) | 同 S1 | A,B,C | 绝对 σ=0.01 | OLS；bounds k1∈[0.05,0.15], k2∈[0.02,0.05]；init (0.1,0.03)；multiStart=1 | k1∈[0.0505,0.1495]；k2∈[0.0202,0.0498] | 2000 | 1000 | 是 | 是 |
| S7 | CFO（LM） | 同 S1 | 同 S1 | 同 S1 | A,B,C | **相对 5%**（不截断） | OLS（噪声模型错设）；init 同 S1 | 同 S1 | 1000 | 1000 | 是 | 是 |
| S8 | 生成 CFO（k1=0.3,k2=0.02）；拟合 FO（Brent） | 伪真值 π_k（§4.1） | (1,0,0) | 同 S1 | **仅 A,B** | 绝对 σ=0.01 | OLS；init k=0.2（Brent 忽略初值） | k∈[0.02,1.0] | 1000 | 1000 | 是 | 是 |

敏感性臂（独立产物，不进入主矩阵结论）：

| ID | 内容 | 数据 | R/臂 | B | 方法 |
|---|---|---|---|---|---|
| S9-A | 固定初值 + multiStart=1（=S1 配置） | S1 的前 300 组数据（`K='S1'`, r=0..299） | 300 | 1000 | 四方法 |
| S9-B | 模型默认初值 + multiStart=3（`seed=optSeed`） | 同上，同一组数据 | 300 | 1000 | 四方法 |
| S10-1000-a | B=1000，boot master 流 `boot` | S1 的前 200 组数据（`K='S1'`, r=0..199） | 200 | 1000 | 仅 fit + percentile |
| S10-1000-b | B=1000，boot master 流 `boot-alt` | 同上 | 200 | 1000 | 仅 fit + percentile |
| S10-2000-a | B=2000，流 `boot` | 同上 | 200 | 2000 | 仅 fit + percentile |
| S10-2000-b | B=2000，流 `boot-alt` | 同上 | 200 | 2000 | 仅 fit + percentile |
| S11 | 同 S1，但生成值 `max(0, y)` 截断 | S1 的前 500 组数据（`K='S1'`, r=0..499） | 500 | 1000 | 四方法 |

### 4.1 S8 伪真值 π_k 的冻结定义

π_k 是使期望 OLS 目标最小的 FO 参数：

```
π_k = argmin_k Σ_{i∈A,B 观测} ( m_i − f_FO(t_i; k, IC) )²
```

其中 `m_i` 为 CFO 真值参数的**无噪声**均值。计算方式：用无噪声均值构造数据集，以 `k=0.2`（数据无关）为起点运行引擎 FO 拟合，得到 π_k；同时用 2001 点几何网格 `[0.02,1.0]` 直接扫描同一目标函数，要求 `|π_k − 网格最优| / π_k ≤ 1e-3`，否则 S8 降级为描述性分析。π_k 与校验值写入 `config.json` 与报告。

### 4.2 初值与 Brent 的披露

FO（S0、S8）默认走 Brent 有界标量搜索，`optimizer.initialParams` 不被 Brent 使用（64 点粗扫描 + 有界 Brent）。因此 S0/S8 的"初值"仅为记录字段，不参与估计；报告中明确披露。CFO/RFO 走 LM，初值被实际使用且与真值不同。

---

## 5. 覆盖、可用性与分母（冻结）

- 覆盖指示 `C = 1{θ*_j ∈ I_j}`，可用指示 `A = 1{I_j 可用}`；
- **条件覆盖** `Ĉ_cond = ΣC/ΣA`（方法给出区间时的标定）；**无条件覆盖** `Ĉ_uncond = ΣC/R`（用户实际可依赖频率）；**可用率** `Â = ΣA/R`；
- 恒等式 `Ĉ_uncond = Â·Ĉ_cond` 必须在浮点误差内成立（会计不变量）；
- 不可用一律按"未覆盖"进入无条件分子/分母，绝不删除 trial；
- 边际覆盖为主；联合分析只按 D4 定义。

各方法"可用"的冻结定义：

| 方法 | 可用 | 覆盖判定 | 备注 |
|---|---|---|---|
| Wald | `fit.uncertainty.params[j].ci95 !== null` | 端点有限时直接比较；端点为 `null` 时该侧不等式视为成立（§技术方案 4.6），并单独计数 `nullEndpoint` | 区间越出参数界不算未覆盖，单独计数 |
| Percentile | bootstrap `status='completed'` 且 `parameters[j].ci !== null` | 真实值 ∈ `[lo,hi]` | `ci=null` 含成功次数不足 |
| BCa | `parameters[j].bca.status='ok'` 且 `ci !== null` | 真实值 ∈ `[lo,hi]` | 拒绝码与拒绝样本特征单独报告；percentile 不受影响 |
| Profile（主） | `intervalStatus='closed'` 且区间非空 | 真实值 ∈ `[lo,hi]` | 单侧/边界受限不进入此分母 |
| Profile（次级） | `intervalStatus='bound-limited'` 且区间非空 | 真实值 ∈ `[lo,hi]`（边界限制区间） | 单独报告，不混入双侧 |

可用性层级（须嵌套）：Fit-valid（`fitModel` ok ∧ converged ∧ quality≠invalid）⊇ Wald-available；⊇ Bootstrap-available；Bootstrap-available ⊇ BCa-available；Profile-closed ⊆ Fit-valid。

联合（仅 S4/S5）：

1. **Wald `χ²₂` 椭圆**：工作空间（logScale 参数取 ln）下 `dᵀC⁻¹d ≤ 5.991476`（`χ²₂` 0.95），`C` 由 `fit.uncertainty.correlation` 与工作空间 SE 构成；任一分量缺失则不可用。
2. **同时边际矩形**：两参数边际区间同时覆盖；报告为"同时边际"，**不称联合 95%**；两区间都可用才进入条件分母。

---

## 6. 失败与状态分类（冻结，全部计数）

每个 trial 记录并分别计数，禁止合并成单一布尔：

- 拟合：`ok` / `error`（含引擎错误码）/ `not-converged` / `invalid-quality` / `not-identifiable`（由 `identifiable=false` 派生，用于解释下游不可用）；
- Bootstrap：`completed` / `not-executed`（记录 `notExecutedReason`）；完成时的 `nSuccessful,nFailed,successRate,failureCounts`；
- BCa：`ok` / `rejected`（记录全部 `rejectionReasons`）/ `not-attempted`；Jackknife `valid` 与失败数；
- Profile：六种引擎状态 + `error`（引擎拒绝时记录错误码）+ `not-run`（拟合无效或场景不运行 Profile）；
- 边界：估计或重采样触界不是失败，但记录 `boundHit`/`boundHitParams`，用于解释 BCa 拒绝与覆盖异常；
- 取消/未执行：运行器不把未执行 trial 写成记录；续跑补齐。绝不把未完成误记为失败。

---

## 7. 统计推断与验收门槛（预登记，结果导向报告）

- `MCSE_uncond = sqrt(Ĉ_uncond(1−Ĉ_uncond)/R)`；条件覆盖率同时给出 `MCSE_cond = sqrt(Ĉ_cond(1−Ĉ_cond)/n_available)` 作为描述；
- 95% 区间用 **Clopper–Pearson 精确区间**；门槛判定以 CP 区间为准，不以点估计单独判定；
- 多场景/多参数全部报告，不做"挑一个通过"的门控；以下门槛只适用于预先登记的少数结论：

| # | 结论 | 场景 | 预登记门槛 |
|---|---|---|---|
| G1 | Wald、Percentile、BCa 条件覆盖接近名义 95% | S1、S4 | CP 95% 区间包含 0.95 |
| G2 | Profile（closed）条件覆盖接近名义 95% | S1、S4 | CP 95% 区间包含 0.95 |
| G3 | Bootstrap SE 与局部 SE 校准 | S1、S4 | 每参数 `SE_boot/SE_local` 比值中位数 ∈ [0.85, 1.15]（沿用既有测试带宽） |
| G4 | BCa 可用性 | S1、S4 | 无条件可用率 ≥ 0.95 且 BCa 拒绝率 < 5% |
| G5 | 拟合可用性 | S1–S5 | Fit-valid ≥ 0.90 |
| G6 | 拟合可用性（近边界） | S6 | Fit-valid ≥ 0.70（单独登记；允许更低） |
| G7 | 会计与确定性 | 全部 | 恒等式与嵌套在浮点误差内精确成立；同种子重放一致 |
| G8 | B=1000 足够性 | S10 | 同数据、同 master 流下 B=1000 与 2000 的无条件覆盖差 ≤ 0.005 且端点中位差 ≤ 0.01×区间中位宽；否则结论标注"需 B=2000 复核"，升级需人工批准 |

S2（低 SNR）、S3（小样本）、S5（弱可辨识）、S6（近边界）、S7（异方差错设）、S8（模型错设）**不设"必须接近 95%"门槛**：只报告条件/无条件覆盖、宽度、失败与拒绝分布，并解释偏离。任何异常写入报告与 Backlog；本阶段不修改算法。

---

## 8. 产物、复现与版本

每次运行目录 `artifacts/p6-4/raw/<armId>/`：

```
config.json     # 场景/种子/R/B/网格/门槛 + configHash
meta.json       # git SHA、Node、Vitest、开始/结束时间、argv
trials.jsonl    # 每行一个 trial 记录（确定性字段 + timingsMs）
```

- `configHash = SHA-256(canonical JSON(config))`；续跑只接受同 hash；种子不一致立即中止；
- 原始 JSONL 不入 Git（`.gitignore`）；汇总 `artifacts/p6-4/summary/*.csv`、`all.json` 与图表入库；
- 确定性：同配置、同种子、同 Node/平台，两次运行除 `timingsMs` 外逐字节一致（S0 验证）；抽检 5 个 trial 用记录种子重放，区间端点完全一致；
- 跨平台只承诺统计结论在 MC 误差内一致，不承诺逐位一致。

---

## 9. 偏离与解释规则

1. 预登记后发现的代码缺陷：先记录、定位、评估影响；若修复改变冻结统计定义，暂停该项并单独报告，不继续用旧结果作正式结论；
2. 运行中断/预算不足：保存已完成 trial 与哈希，报告"未完成"，不把部分结果称为正式；
3. 任何事后分析必须标注"探索性"，不得替换本预登记的主结论；
4. 本文件 SHA-256 将在 `P6-4_Implementation_Report.md` 中记录；文件本身在正式运行前不再修改。
