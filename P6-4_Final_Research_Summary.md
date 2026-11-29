# P6-4 最终研究成果总结：四类区间估计的 Monte Carlo 覆盖率研究

> 本文件是 P6-4 阶段的**结项性研究成果总结**，面向交付与复核。
> 详细数据与逐场景论证见 `P6-4_Coverage_Results.md`；实施、代码与门禁见 `P6-4_Implementation_Report.md`；冻结判据见 `P6-4_Preregistration.md`；S0 Jackknife 专项见 `P6-4_S0_Jackknife_Applicability.md`。
>
> **核心立场：本总结不预设任何一种统计方法最优。** 所有结论均由 S0–S11 的正式 Monte Carlo 产物或已明确标注的确定性验证支持。

---

## 1. 研究问题

在参数真值已知、噪声模型受控的条件下，四类名义 95% 区间在**有限样本**中的实际表现如何？

1. Wald（局部 Fisher 信息 + 渐近正态）
2. Percentile Bootstrap
3. Parametric BCa（偏差校正 + 加速度，Jackknife 估计）
4. Profile Likelihood（似然比 + χ²(1) 截断）

具体回答四问：(a) 实际条件覆盖率是否接近名义 95%；(b) 区间不可用时用户得到什么；(c) 失败是否与方法难度/场景相关；(d) 条件覆盖与无条件覆盖、可用率之间的差异有多大。

**不做的事**（预登记冻结）：不修改生产统计算法、不据结果调整 R/B/分母/门槛、不删除不可用 trial、不把边际区间称为联合区域、不把单侧/边界受限 Profile 区间混入双侧覆盖。

---

## 2. 实验设计（冻结预登记）

- **主种子** `20261129`；分层种子流 `data / boot / boot-alt / opt`；`replicateSeed` 只依赖 `(master, index)`，故同流 B=1000 是 B=2000 的严格前缀。
- **每个 trial**：一次数据生成、一次 `fitModel`；Wald 取 `fit.uncertainty`；一次 bootstrap 同时给出 Percentile 与 BCa；Profile 在同一 `fit` 上逐参数计算。**禁止为某方法重复生成或重复拟合**。
- **分母定义**：条件覆盖 = 覆盖/可用；无条件覆盖 = 覆盖/R（不可用计为未覆盖，绝不删除）；可用率 = 可用/R；恒等式 `C_uncond = Availability × C_cond` 为会计不变量；95% 区间用 Clopper–Pearson。
- **Profile 状态**：`closed` 进入双侧分母；`bound-limited`（单侧）单独计数；`unbracketed / disconnected / incomplete / unavailable / error` 一律不可用。
- **BCa 冻结规则 D8**：Jackknife `valid = (nFailed === 0 ∧ n ≥ 2)`——任一 LOO 重拟合失败即拒绝。

| 臂 | 目的 | 模型 / DGP | R | B | 四方法全跑 |
|---|---|---|---|---|---|
| S0 | 冒烟（FO，较高 SNR） | first-order-decay | 200 | 200 | 是 |
| S1 | CFO 高 SNR 基准 | consecutive-first-order | 2000 | 1000 | 是 |
| S2 | CFO 低 SNR σ=0.05 | consecutive-first-order | 2000 | 1000 | 是 |
| S3 | CFO 小样本 7 点 | consecutive-first-order | 2000 | 1000 | 是 |
| S4 | RFO WLS 良态 | reversible-first-order | 2000 | 1000 | 是 |
| S5 | RFO WLS 弱可辨识 | reversible-first-order | 2000 | 1000 | 是 |
| S6 | CFO 近边界 | consecutive-first-order | 2000 | 1000 | 是 |
| S7 | 相对 5% 噪声按 OLS（权重错设） | consecutive-first-order | 1000 | 1000 | 是 |
| S8 | 模型错设：CFO 生成、仅 A/B、FO 拟合（伪真值） | first-order-decay | 1000 | 1000 | 是 |
| S9-A/B | 优化器 multiStart 1 vs 3（同 S1 数据） | CFO on S1 | 300×2 | 1000 | 是 |
| S10 ×4 | B=1000 vs 2000 × boot/boot-alt | CFO on S1 | 200×4 | 1000/2000 | 仅 fit+percentile |
| S11 | 截断生成 max(0,y) | consecutive-first-order | 500 | 1000 | 是 |

合计 **16,100 个 trial**，约 **1,634 万次 bootstrap 重拟合**；全部臂 `R_completed == R_requested`，无缺口、无重复、无损坏 JSONL。

---

## 3. 数据完整性（独立审计）

- 独立审计器 A–H（与聚合器分开实现）：**16/16 `ok=true`、`crossIssues=0`**；会计恒等式与层间嵌套逐单元成立。
- S1/S2/S6 另做**不依赖聚合器**的原始字节复核：2000 行全部可解析、trial ID 连续唯一、种子派生一致唯一、`configHash` 可重算一致、`gitSha=b77b4b7`。S1/S2 各 6 个非收敛 trial 为**完整显式失败记录**（非缺失）。
- raw 数据运行于 `b77b4b7`；此后对 `src/engine/{uncertainty,fitting,models}` 的 `git diff` 为空，冻结引擎未变，新增均为分析层代码。

---

## 4. 主结果概览

条件覆盖以"可用"为分母、无条件以全部 R 为分母。以下为最具信息量的单元（完整 150 行见 `summary.csv`）：

| 场景 | 方法 | 可用率 | 条件覆盖 | 无条件覆盖 | 说明 |
|---|---|---|---|---|---|
| S1 良态 | BCa | **0.597** | k1 0.9514 / k2 0.9464 | k1 0.568 / k2 0.565 | 条件好，无条件被可用率拉低 |
| S4 良态 | BCa | **0.896** | kf 0.9509 / kr 0.9531 | kf 0.851 / kr 0.853 | 同上，程度较轻 |
| S5 弱可辨识 | Wald | 0.980 | 0.968（过覆盖） | kf 0.9490 / kr 0.9481 | 区间宽、kr 存在不可表示端点 |
| S5 弱可辨识 | Profile(closed) | **kf 0.252 / kr 0.113** | 0.976 / 1.000 | 0.2455 / 0.1130 | 3,191/4,000 槽 unbracketed |
| S7 权重错设 | Wald | 0.994 | k2 **0.8883** | k2 0.883 | 可用≠校准 |
| S8 模型错设 | BCa | **0.000** | NA | 0.000 | 995/995 至少 1 次 LOO 失败 |
| S8 模型错设 | Wald / Pct | 0.995 | — | 0.995 | 对伪真值的宽区间平凡覆盖 |
| S8 模型错设 | Profile(closed) | 0.945 | 1.000 | 0.945 | 同上 |

**读法**：BCa 的"条件最优"与"无条件大跌"同时成立，二者都对；Profile 在弱可辨识下"条件很高"是因为大量 trial 不给区间——**条件覆盖不可脱离可用率单独解读**。

---

## 5. 八项最终结论

### 5.1 四方法的适用条件与统计假设

- **Wald**：依赖似然局部二次与良态 Fisher 信息；弱可辨识下区间发散（S5 kr 38 个端点不可表示、10 个 >1e6），权重错设下系统性失调（S7 k2 0.888）。
- **Percentile**：依赖 bootstrap 分布近似抽样分布；良态与 Wald 近似等价，低 SNR/小样本尾部略欠覆盖，对优化器起点稳健。
- **BCa**：依赖平滑统计量与"全部 LOO 重拟合收敛"（D8）；在真实 DGP 下该假设频繁不满足。
- **Profile**：依赖 Wilks 正则性与根可括；弱可辨识下大量 unbracketed 是似然面本征，非网格假象。

良态场景（S1/S4/S6）四种近似的条件覆盖 95% CI 均含名义 0.95（G1/G2 通过），说明在受控 DGP 内四法都成立；差异体现在**假设失效时的行为**。

### 5.2 条件覆盖 vs 无条件覆盖

恒等式 `C_uncond = Availability × C_cond` 在全部单元逐项成立。条件覆盖回答"给出区间时是否校准"，无条件覆盖回答"一直调用的人实际得到什么频率"。BCa（S1：0.95 条件 vs 0.568 无条件）与 Profile-closed（S5：0.98/1.00 条件 vs 0.25/0.11 无条件）是典型例证；条件优势部分来自**可用子集的选择效应**（不可用 trial 的估计误差更高）。

### 5.3 可用性与失败机制

- 层级嵌套成立：Fit-valid ⊇ Wald/Bootstrap ⊇ BCa；Profile-closed ⊆ Fit-valid。
- **BCa 失败是方法层**：S8 的 995 个可 bootstrap trial 全部至少 1 次 LOO 失败（41,790 次删除重拟合失败 6,981，invalid-quality 6,347 + not-converged 634），故 D8 下可用 0/995；同一数据 Wald/Pct 可用 995/1000、Profile-closed 945/1000。
- **Profile 失败是括根**：S5 unbracketed 3,191 槽、FIT_CONFIG_INVALID 76（40 个无效引用拟合 ×2 参数）。

### 5.4 优化器配置对 Jackknife 稳定性的影响

S9-A/B 的**有效初值与 bounds 完全相同**，唯一差异是 multiStart（1 vs 3）。41 个 BCa 可用性翻转**逐位复现**；202 个拟合相等的 trial 有 0 次 JK 失败差异，96 个拟合相差 ≤5.07e-10 的 trial 产生 50 次 JK 失败差异、41 次可用性翻转；A-only 翻转多出的 68 次失败中 **42 次落在 t=0**（全程 `not-converged`）。机制：LOO 以参考拟合热启动，~1e-10 扰动在 t=0 弱信息点改变收敛路径，被 D8 全或无规则放大。**结论：BCa 可用率不能作为优化器优劣指标，"multiStart=3 更好"不成立。**

### 5.5 模型/权重失配的局限

S7（权重错设）四方法对 k2 **一致欠覆盖**（0.882–0.888），错设主导、方法间无本质优劣。S8（模型错设）BCa 完全不可用，其余三法以极宽区间对**伪真值** π_k=0.2413036791 平凡覆盖，**不构成对生成器参数的有效推断**。结论只适用于所列 DGP。

### 5.6 弱可辨识下 Wald 与 Profile 的对照

Wald 几乎总能给出区间（S5 可用 0.980、条件 0.968 过覆盖、kr 中位宽 0.817 且有溢出端点）；Profile 多数时候**拒绝给出双侧区间**（kf 72.9% / kr 86.7% unbracketed），给出时较校准（0.976 / 1.000）但更宽（0.328 / 0.572），且是否 closed 与点误差仅弱相关。网格 31/81/201 配对证明这不是网格假象。二者是"可用性—校准"的两种取舍，**数据不支持把任一称为弱可辨识下的通用优选**。

### 5.7 BCa D8 严格拒绝的收益与代价

- 收益：凡可用时条件覆盖最接近名义（G1 通过）。
- 代价：可用率 S1 0.597、S4 0.896、S6 0.606、S2 0.840、S3 0.827、S7 0.765、S8 0.000，**G4 不通过**；无条件损失恰等于可用率损失；且不可用子集对应更高估计误差，条件覆盖会高估实践价值。
- **处置：不放宽冻结 D8 以求通过 G4**；调整属算法变更，需人工批准、另立任务。

### 5.8 全部预登记偏离及其影响

| 偏离/歧义 | 性质 | 影响与处置 |
|---|---|---|
| S9-A/B 曾描述为"两因素" | 报告文字错误 | 撤回并更正为"仅 multiStart 不同"；数据未改 |
| S10 Backlog"2 master seed" vs 预登记"单 master 两子流" | 术语收敛（仅 A 层） | 实际匹配冻结预登记；S10 只直接验证"A. 固定数据集下的独立 Bootstrap 子流"，**不验证**"B. 完整实验层面独立 master-seed 重复"，二者**不构成统计等价** |
| G8 端点统计量定义歧义、已发布端点值不可复现 | 判据定义问题 | **G8 复合判定 = 不可验证**（Coverage 通过边界；Endpoint 不可验证；Composite G8 不可验证）；严格读法端点子判据不通过，不事后挑选更宽松定义 |
| G8 覆盖 1/200 = 0.005 浮点边界 | 数值边界 | 精确整数比较判"≤0.005"成立；标注"通过（边界）" |
| 主臂 `profile-bound-limited` 0 触发 | 场景覆盖缺口 | 专门确定性场景验证分支与记账，不影响主干结论 |
| raw 运行版本 `b77b4b7` vs 当前 HEAD | 仅分析层差异 | 冻结引擎 diff 为空，不影响结果 |

除上表外未发现其他预登记偏离；S1–S11 的 R/B、种子、网格、分母、状态映射与门槛均按冻结预登记执行。

---

## 6. 方法适用性矩阵（场景 × 方法，数据驱动）

| 场景 | Wald | Percentile | BCa | Profile |
|---|---|---|---|---|
| 良态（S1/S4/S6） | 覆盖 ~0.95，几乎恒可用 | ~0.95，几乎恒可用 | 条件 ~0.95，**可用 0.60–0.90** | ~0.95，可用 ≥0.997 |
| 弱可辨识（S5） | **过覆盖 0.968**，偶发溢出 | 过覆盖，宽 | 名义，可用 0.885 | **可用 0.25/0.11**，closed 高覆盖但宽 |
| 低 SNR / 小样本（S2/S3） | 相对稳健 | k2 轻欠（0.937/0.932） | k2/k1 轻欠（0.938/0.937） | 良态 |
| 权重错设（S7） | k2 欠 0.888 | k2 欠 0.882 | k2 欠 0.885 | k2 欠 0.885 |
| 模型错设（S8） | 伪真值平凡覆盖 | 同左 | **0 可用** | 宽区间平凡覆盖 |
| 截断生成（S11） | 覆盖略降 1–2pp | 同左 | 可用 ~0.60，覆盖略降 | 可用 499/500 |

> 矩阵只陈述事实，不给出"最优方法"排序。方法选择须同时权衡**可用率、条件校准、无条件校准与区间宽度**，并明确报告所用条件。

---

## 7. 失败分类（如实保留，无静默剔除）

`failures.csv`（11,237 行）按方法级拒绝逐条保留。主要类别：S5 Profile unbracketed 3,191；BCa Jackknife 拒绝 S1 1,600、S6 1,576、S8 995、S3 646、S2 630、S7 458、S4 418、S11 394、S5 379、S9-A/B 212/254、S0 43（参数槽级条目）；S5 FIT_CONFIG_INVALID 76、S8 unbracketed 50、S5 invalid-quality 38 等。S8 的 995 个 BCa 拒绝在逐删除点层展开为 41,790 次 LOO 重拟合、6,981 次失败（独立重放，`S8_jackknife_diag.json`，未改原始口径）。

---

## 8. 门控结论（预登记 G1–G8）

| 门 | 结论 |
|---|---|
| G1 Wald/Pct/BCa 条件覆盖 CP 含 0.95（S1/S4） | 通过 |
| G2 Profile 条件覆盖 CP 含 0.95（S1/S4） | 通过 |
| G3 SE_boot/SE_local 中位 ∈[0.85,1.15]（S1/S4） | 通过（S1 1.003/0.998；S4 1.030/1.024） |
| G4 BCa 可用率 ≥0.95 且拒绝 <5% | **不通过**（S1 0.597 / S4 0.896） |
| G5 Fit-valid ≥0.90（S1–S5） | 通过 |
| G6 Fit-valid ≥0.70（S6） | 通过（1.000） |
| G7 会计恒等式 + 种子重放 | 通过（16/16） |
| G8 B=1000 足够 | **Coverage 通过（边界 1/200=0.005）；Endpoint 不可验证（统计量定义未固定）；Composite G8 不可验证** |

G4 不通过是**确定性科学结论**（BCa 在真实 DGP 下的适用性边界），不是待掩盖的缺陷。

> **G8 最终结论（统一口径）**：Coverage 子判据：通过（边界值 1/200 = 0.005）。Endpoint 子判据：不可验证，原因是预登记未固定统计量定义。Composite G8：不可验证。不得事后挑选 A/B/C 中更容易通过的定义。

---

## 9. 结论判断

**没有任何一种方法在所有场景全面占优。** 数据支持的判断是：

1. 在良态、满足假设的场景，四种方法条件覆盖都接近名义 95%，**选择应看可用率、样本成本与实现代价**，而非覆盖率差异。
2. BCa 的条件校准好，但 D8 使其可用率在真实数据上大幅下降；其"条件优势"必须与可用率和无条件覆盖**一并报告**。
3. Profile 在弱可辨识下大量不给区间；其 high conditional coverage 来自选择后的宽区间子集，不能外推。
4. Wald/Percentile 高可用，但弱可辨识下过覆盖、错设下欠覆盖——**可用不代表可靠**。
5. 错设（权重/模型）下四方法一致失准，问题在假设本身，不在某一种区间公式。

P6-4 的目标是**量化并披露**这些差异，而非选出"最佳方法"；本总结严格保持该立场。

---

## 10. 局限

- 结论仅覆盖所列 DGP（FO / CFO / RFO，绝对/相对高斯噪声，指定采样时间）；跨平台只承诺 MC 误差内一致，不承诺逐位一致。
- G8 复合判定 = 不可验证：Coverage 子判据通过（边界 1/200=0.005）；Endpoint 子判据不可验证（预登记未固定统计量定义）；Composite G8 不可验证（见 §5.8）。
- S8 使用伪真值，其覆盖不可解读为对生成器参数的有效推断。
- S5 的 Profile 条件覆盖基于很小 closed 子集，解释力有限，应以可用率 + unbracketed 计数为准。
- 主臂 `profile-bound-limited` 未自然触发，已用专门确定性场景验证逻辑（不改变主结论）。
- S8 Jackknife 逐点分布来自 ~1,195 秒确定性重放，非原始 JSONL 常驻字段。
- 灾难恢复：16 臂已打包为 `P6-4_Raw_Archive_20261129.tar.gz`（SHA-256 `2fedafb6…bc9bad`）；用户提供的外部 USB 设备 `E:`（Disk #1，独立于原始数据所在的 Disk #0）承载副本，直接读自 E: 的 SHA-256 一致，且从 E: 归档完成的**全 16 臂**独立恢复演练通过，`DISASTER_RECOVERY_STATUS = VERIFIED`。

---

## 11. 图表索引（可追溯 SVG ↔ CSV/JSON）

既有（P6-4-D）：

- `figures/coverage.svg` — Conditional coverage with Clopper–Pearson intervals by scenario and method
- `figures/width.svg` — Median interval width of available intervals (units not comparable across columns)
- `figures/availability.svg` — Availability layers by scenario: Fit-valid / Bootstrap / BCa / Profile-closed

P6-4-F 新增（英文图题，Times New Roman；数据来自对应 CSV/JSON）：

1. `figures/fig_joint_availability_coverage.svg` — Joint availability and conditional coverage by method
2. `figures/fig_s9_pair.svg` — Paired BCa availability change: S9-A (multiStart=1) vs S9-B (multiStart=3)
3. `figures/fig_s8_jk_time.svg` — S8 Jackknife failure counts over sampling time
4. `figures/fig_s5_profile_status.svg` — S5 Profile interval status distribution by parameter
5. `figures/fig_s5_wald_widths.svg` — S5 Wald interval width distribution (median vs extreme tails)
6. `figures/fig_profile_grid.svg` — Profile grid-density sensitivity (31 / 81 / 201 points)

数据来源：图 1 读 `aggregates.json`；图 2 读 `S9B_paired.json`；图 3 读 `S8_jk_concentration.json`；图 4 读 `S5_S8_deep.json`；图 5 读 `S5_wald_widths.json`（由 `mcS5WaldWidths.gated.test.ts` 从原始 S5 trials 分区生成，分桶之和恒等于 R）；图 6 读 `profile_grid_sensitivity.json`。每张图的标题、数值与计数均以 `<title>`/标注字符串镜像源数据，`mcFinalFigures.gated.test.ts` 逐项断言一致并写 `figures/figures_manifest.json`；二次渲染六图 SHA-256 逐字节一致。

---

## 12. 复现与产物

- 原始证据：`artifacts/p6-4/raw/<arm>/`（git 忽略，不随仓库分发）
- 汇总：`summary.csv`、`aggregates.json`、`failures.csv`、`manifest.json`、`audit.json`
- 专项：`S1_S2_S6_integrity.json`、`S9B_paired.json`、`S9B_attribution.json`、`S10_prereg_audit.json`、`profile_grid_sensitivity.json`、`bound_limited_verification.json`、`S5_S8_deep.json`、`S0_jackknife_diag.json`、`S8_jackknife_diag.json`、`S8_jk_concentration.json`
- 门控运行器：`MC_STUDY / MC_AGGREGATE / MC_AUDIT / MC_FIGURES / MC_DIAG / MC_S9AUDIT / MC_S10AUDIT / MC_GRIDTEST / MC_BOUNDTEST / MC_WALDAUDIT / MC_FINALFIG`（完整命令见 `P6-4_Coverage_Results.md` §13）
- 版本：raw `b77b4b7`；冻结引擎此后未改；提交链与本阶段 SHA 见 `P6-4_Implementation_Report.md` §9 与最终交付消息。
- 灾难恢复归档：`P6-4_Raw_Archive_20261129.tar.gz`（SHA-256 `2fedafb6e0927560c802215a28a699a78c7cddda55e25370e85a69a392bc9bad`，6,722,858 字节）；外部独立副本位于 `E:\P6-4_Raw_Backup\P6-4_Raw_Archive_20261129.tar.gz`（Disk #1，USB，独立于 Disk #0），状态与备份清单见 `P6-4_Raw_Archive_Manifest.json` 的 `disasterRecovery` 块（`VERIFIED`），外部设备恢复演练日志见 `P6-4_Raw_Archive_Restore_Log.json`。归档二进制不入 Git（`.gitignore` 排除）。
