# P6-4 实施与最终验收报告

> 配套科学结果见 `P6-4_Coverage_Results.md`；S0 Jackknife 专项见 `P6-4_S0_Jackknife_Applicability.md`。
> 本阶段遵守约束：不修改 main、不 Push、不 PR、不 Merge；不修改 P6-1/P6-2/P6-3 冻结统计定义；不删除历史文件；不放宽测试标准；不据结果反向修改预注册标准。

---

## 1. 代码交付（全部位于 `src/engine/analysis/monteCarlo/`）

| 文件 | 作用 |
|---|---|
| `types.ts` | 既有：`MCScenario`、`MCTrialRecord`、`MCAggregate` 等契约（P6-4-A 基线） |
| `seeds.ts` / `dgp.ts` / `stats.ts` | 既有：分层种子、独立 DGP、统计工具（P6-4-A） |
| `runTrial.ts` / `study.ts` 等 | 既有：确定性 trial 引擎与门控运行器（P6-4-A） |
| `aggregate.ts` | 聚合：条件/无条件覆盖、CP、MCSE、宽度、失败计数、联合单元、SE 比值、会计恒等式、`summary.csv`/`failures.csv` |
| `aggregate.test.ts` | 聚合单元测试（既有） |
| `audit.ts` | **独立**完整性审计：A 试验 ID/种子、B 完成数、C 数据集重生成+指纹+参数集、E/F BCa/Profile 分离、G 有限性、H 恒等式与宽度重算、层间嵌套；`crossCheckAggregate` 对持久化 aggregates 交叉核对 |
| `audit.test.ts` | 审计单元测试 |
| `mcAudit.gated.test.ts` | `MC_AUDIT=1` 门控：对全部臂跑审计并写 `audit.json` |
| `mcAggregate.gated.test.ts` | `MC_AGGREGATE=1` 门控：从 raw 聚合全部臂并写 summary 产物 |
| `jackknifeDiag.ts` | S0 专项纯函数：`summarizeJackknife`、`binomialBucketCounts`、`independenceDiagnostic`、`coverageAssociation` |
| `jackknifeDiag.test.ts` | 专项单元测试（10 项） |
| `mcJackknifeDiag.gated.test.ts` | `MC_DIAG=1` 门控：全量重放指定场景（S0/S8）捕获 BootstrapResult，逐项校验并写 `<scenario>_jackknife_diag.json`；S8 中合法 not-executed trial 校验"未 bootstrap/未尝试 BCa"状态而非假定存在区间 |
| `figures.ts` | 确定性 SVG：`coverageSvg`、`widthSvg`、`availabilitySvg`；含 n/a 标记、CP 误差棒、名义 0.95 线、失败注记；不隐藏任何方法 |
| `figures.test.ts` | 图表单元测试（确定性、要素存在） |
| `mcFigures.gated.test.ts` | `MC_FIGURES=1` 门控：读持久化 aggregates+summary.csv 渲染三图，并逐项断言每个绘制标题可追溯到 CSV |
| `mcS9Attribution.gated.test.ts` | `MC_S9AUDIT=1`（P6-4-F 阶段2）：解析 S9-A/B 有效配置、拟合差异分布、Jackknife 对照，并逐 trial 确定性重放 41 个可用性翻转（零失配断言）；写 `S9B_attribution.json` |
| `mcS10PreregAudit.gated.test.ts` | `MC_S10AUDIT=1`（阶段3）：从原始 JSONL 复算 S10 四臂配对、种子嵌套（B=1000 为 B=2000 前缀）、覆盖率差（精确整数比较）与端点定义敏感性；写 `S10_prereg_audit.json` |
| `mcProfileGridSensitivity.gated.test.ts` | `MC_GRIDTEST=1`（阶段4）：同数据同引用拟合、同端点重放 S1/S5 前 200 trial 的 31/81/201 点 Profile，记录状态/覆盖/宽度/成本与配对端点差；写 `profile_grid_sensitivity.json` |
| `src/engine/uncertainty/profileBoundLimited.gated.test.ts` | `MC_BOUNDTEST=1`（阶段5）：`extractIntervals` 8 状态分类矩阵 + 真实拟合单侧 `bound-limited` 触发与记账验证；写 `bound_limited_verification.json` |
| `figuresFinal.ts` | P6-4-F 最终图表纯函数：`jointAvailabilityCoverageSvg`、`s9PairedSvg`、`s8JackknifeTimeSvg`、`s5ProfileStatusSvg`、`s5WaldWidthsSvg`、`profileGridSvg`；英文图题（Times New Roman）+ 中文注释（CJK 字体栈），每个柱/点带 `<title>` 便于追溯 |
| `figuresFinal.test.ts` | 最终图表单元测试（6 项：SVG 结构、英文标题、确定性、关键数值、中文标注、无 NaN/undefined） |
| `mcS5WaldWidths.gated.test.ts` | `MC_WALDAUDIT=1`（阶段7a）：从原始 S5 trials 逐 (参数,trial) 分区为宽度分箱 / null 端点 / 不可用，断言分桶之和恒等于 R；写 `S5_wald_widths.json` 与 `.csv` |
| `mcFinalFigures.gated.test.ts` | `MC_FINALFIG=1`（阶段7b）：读 6 个已入库 JSON，渲染六图并逐项断言每个绘制值可由源数据 `<title>`/标注字符串追溯；写 `figures/fig_*.svg` 与 `figures_manifest.json` |

**零生产代码改动**：`src/engine/uncertainty/*`（Wald/BCa/Jackknife）、`src/engine/fitting/*`、`src/engine/models/*` 全部未修改。

---

## 2. 产物清单（`artifacts/p6-4/`）

| 路径 | 内容 | 入库 |
|---|---|---|
| `raw/<arm>/{config.json,meta.json,trials.jsonl}` | 原始试验证据、配置、环境元数据 | 否（gitignore） |
| `summary/<arm>/{.csv,.json}` | 每臂聚合 | 是 |
| `summary/summary.csv` | 全臂逐 (场景,方法,参数) 19 列汇总 | 是 |
| `summary/aggregates.json` | 全臂 `MCAggregate[]` | 是 |
| `summary/failures.csv` | 11237 行失败证据 | 是 |
| `summary/manifest.json` | 每臂 R/B/configHash/accounting | 是 |
| `summary/audit.json` | 独立审计结果 | 是 |
| `summary/S0_jackknife_diag.json` | S0 Jackknife 专项原始结果 | 是 |
| `summary/S8_jackknife_diag.json` | S8 失配场景逐删除点重放结果（995 trial） | 是（本轮新增） |
| `summary/S1_S2_S6_integrity.json` | S1/S2/S6 原始文件直接完整性复核 | 是（本轮新增） |
| `summary/S9B_paired.json` | S9-A/B 配对统计（McNemar、风险差、宽度/失败配对） | 是（本轮新增） |
| `summary/S5_S8_deep.json` | S5 Profile 状态分层 + S8 方法可用性/Jackknife 汇总 | 是（本轮新增） |
| `summary/S8_jk_concentration.json` | S8 失败按物种/时间/删除点聚合（集中度） | 是（本轮新增） |
| `summary/S9B_attribution.json` | S9-A/B 有效配置、拟合差异分布、Jackknife 对照与 41/41 翻转重放（P6-4-F） | 是（本轮新增） |
| `summary/S10_prereg_audit.json` | S10 预登记一致性审计：配对、种子嵌套、覆盖率差、端点定义敏感性（P6-4-F） | 是（本轮新增） |
| `summary/profile_grid_sensitivity.json` | Profile 31/81/201 点配对敏感性（S1/S5，P6-4-F） | 是（本轮新增） |
| `summary/bound_limited_verification.json` | `bound-limited` 8 状态分类矩阵 + 单侧触发与记账验证（P6-4-F） | 是（本轮新增） |
| `summary/S5_wald_widths.json` / `.csv` | S5 Wald 宽度分区（分箱恒等于 R）、null 端点/不可用/越界计数、中位与最大宽度（P6-4-F） | 是（本轮新增） |
| `figures/{coverage,width,availability}.svg` | 三张数据图（P6-4-D） | 是 |
| `figures/fig_joint_availability_coverage.svg` | 四方法可用率 × 条件覆盖联合散点（n/a 显式标出并计数） | 是（本轮新增） |
| `figures/fig_s9_pair.svg` | S9-A/B 配对 BCa 可用性变化（含 both/aOnly/bOnly/neither 与 McNemar） | 是（本轮新增） |
| `figures/fig_s8_jk_time.svg` | S8 Jackknife LOO 失败按采样时间分布（含每点失败率 q） | 是（本轮新增） |
| `figures/fig_s5_profile_status.svg` | S5 Profile 区间状态分布（closed/unbracketed/error） | 是（本轮新增） |
| `figures/fig_s5_wald_widths.svg` | S5 Wald 区间宽度分箱（含极端尾与 null 端点） | 是（本轮新增） |
| `figures/fig_profile_grid.svg` | Profile 网格密度敏感性 31/81/201 | 是（本轮新增） |
| `figures/figures_manifest.json` | 六图清单、源路径与每图绘制单元数 | 是（本轮新增） |

---

## 3. 图表说明（P6-4-D）

三张图由 `figures.ts` 从持久化 `aggregates.json` 确定性渲染，`mcFigures.gated.test.ts` 断言每个绘制点的标题字符串（含数值与计数）出现在 `summary.csv` 对应行，从而 **SVG 与 CSV 逐项一致**。

- **coverage.svg**（67,128 bytes）：条件覆盖 + Clopper–Pearson 95% 误差棒 + 名义 0.95 虚线；不可用单元显式画为 "n/a" 方点并计数，**不隐藏**任何方法。覆盖 S0–S11 全部 (场景,参数) 列。
- **width.svg**（24,721 bytes）：可用区间中位宽度；注明跨列单位不同不可直接比较。
- **availability.svg**（16,655 bytes）：每场景 Fit-valid / Bootstrap executed / BCa accepted / Profile closed 四序列，并在底部注记失败计数（fit 失败 / bca 拒绝 / profile bound-limited）。16 臂全部呈现（含 S9-A/B、S10 四臂、S11）。

> 三者对全部 16 臂生成成功；脚本抽样确认 S0–S11 臂标签齐全（availability 图 16 个 `(R=…)` 标签）。

**P6-4-F 六张最终图**（`figuresFinal.ts`，`MC_FINALFIG=1`）：英文图题使用 Times New Roman，中文注释使用 CJK 字体栈；每个柱/散点带 `<title>` 并用源 JSON 数值逐项断言。六图二次渲染 SHA-256 逐字节一致；`figures_manifest.json` 记录每图绘制单元数（joint 150 单元、S9 2 组、S8 21 时间点、S5 2 参数、S5 Wald 2 参数、grid 4 列）。S5 Wald 图的宽度分区在生成阶段即断言 `分箱 + null端点 + 其它不可用 = R`，杜绝静默丢 trial。

---

## 4. 最终质量门禁（在最终字节上实跑）

| 门禁 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 错误** |
| ESLint | `npx eslint .` | **0 错误** |
| 全量单元测试 | `npx vitest run` | **118 文件通过 / 12 gated 跳过；1849 通过 / 20 跳过 / 0 失败** |
| 生产构建 | `npx vite build` | **成功**（仅既有 chunk 体积告警，非失败） |
| 空白/冲突 | `git diff --check` | **0** |
| 独立审计 | `MC_AUDIT=1 …mcAudit.gated.test.ts` | 16/16 ok，crossIssues=0 |
| 聚合 | `MC_AGGREGATE=1 …mcAggregate.gated.test.ts` | 16/16 accountingOk |
| 图表 | `MC_FIGURES=1 …mcFigures.gated.test.ts` | 通过，SVG↔CSV 逐项一致 |
| S0 专项重放 | `MC_DIAG=1 …mcJackknifeDiag.gated.test.ts` | 200/200 重放一致 |
| S8 失配重放 | `MC_DIAG=1 …mcJackknifeDiag.gated.test.ts`（S8） | **995/995 重放一致**；5 个 invalid-quality trial 精确校验为未 bootstrap/未 BCa；41,790 次 LOO 重拟合、6,981 次失败，BCa 可用 0 |
| S1/S2/S6 直接复核 | 独立字节复核脚本（`S1_S2_S6_integrity.json`） | 3 臂 2000 行全部可解析、ID 连续唯一、configHash 一致 |
| S5 Wald 分区 | `MC_WALDAUDIT=1 …mcS5WaldWidths.gated.test.ts` | kf 1859/100/1/0/0 + 40 不可用；kr 1249/691/10/10 + 38 null + 2 其它；分桶之和 = 2000 |
| 六张最终图 | `MC_FINALFIG=1 …mcFinalFigures.gated.test.ts` | 6 图渲染成功；每个绘制值 `<title>` 可追溯；二次渲染 SHA-256 一致 |

> 12 个跳过文件为 gated 实验/覆盖率测试（需显式环境变量），属预期跳过；各 gated P6-4 runner 已在上面单独实跑验证。以上 tsc/eslint/vitest/build/diff-check 均在最终字节上实跑。

---

## 5. 原始数据 ↔ 汇总 ↔ 代码版本对应关系

- 原始 `meta.json` 记录：`gitSha = b77b4b7511412c143a1f90df89d68d175640e81b`，`gitBranch = feat/p6-4-coverage-monte-carlo`，`node = v24.21.0`，`platform = win32-x64`。
- 当前仓库 HEAD 在实验运行时即 `b77b4b7`（P6-4-A 提交）。本阶段新增的审计/聚合/图表/专项代码均为**分析层**，不改变 trial 引擎，因此 raw 数据与当前代码版本一致可复现。
- 全部 16 臂 `meta.json` 的 R/B 与 `manifest.json`、运行日志一致；`summary.csv`/`aggregates.json` 由 `MC_AGGREGATE=1` 从 raw 重新生成，`audit.json` 由 `MC_AUDIT=1` 对 raw 与持久化 aggregates 双向核对，`S0_jackknife_diag.json` 由 `MC_DIAG=1` 全量重放核对。
- 本轮另对 S1/S2/S6 做**不依赖聚合器**的直接字节复核（`S1_S2_S6_integrity.json`）：2000 行可解析、ID 连续唯一、种子派生正确且唯一、configHash 可重算一致、gitSha=b77b4b7、Node v24.21.0；S1/S2 的 6 个非收敛 trial、S8 的 5 个 invalid-quality trial 均保留为完整显式失败记录。
- 聚合与图表确定性：`MC_AGGREGATE=1` 二次输出到临时目录与正式产物**逐字节一致**；`MC_FIGURES=1` 重渲染三张 SVG 的 SHA-256 与已入库文件完全一致（availability `0daad594…`、coverage `15e86989…`、width `03c099bb…`）；`MC_AUDIT=1` 复核 16/16 ok、0 issues。

---

## 6. 资源消耗

- 试验总数：**16,100**（S0 200 + S1–S6 各 2000 + S7 1000 + S8 1000 + S9 两条各 300 + S10 四臂各 200 + S11 500）。
- Bootstrap 重拟合总数：**≈16,340,000**（S1–S6 占约 1200 万；含 S10-2000 两臂各 40 万）。
- 墙钟：全部 16 臂从首个到末个 `meta.generatedAt` 跨度约 **87.5 分钟**（含一次 S9/S10-2000 复跑），单机 4–8 线程范围。
- 单机环境：Node v24.21.0 / win32-x64；无新增运行时依赖。

---

## 7. 未完成项（如实登记，见结果报告 §11）

1. G4 不通过（BCa 可用率 0.597 S1 / 0.896 S4）——属结论，非缺陷；提升需修改冻结的 D8，另立任务且需人工批准。
2. ~~Profile 网格密度敏感性（31/81/201 点对比）未运行~~ **已在 P6-4-F 阶段 4 用配对实验关闭**：同一数据集/同一引用拟合、同端点仅改网格点数，状态/覆盖/宽度逐 trial 完全一致，端点差 ≤3.9e-12（见 Coverage Results §8.4、`summary/profile_grid_sensitivity.json`）。
3. ~~`profile-bound-limited` 分支在全部臂 0 触发，未构造专门触发场景~~ **已在 P6-4-F 阶段 5 构造并验证**：纯函数 8 状态分类矩阵 + 真实拟合单侧触发（收缩下界得上界内点、`status=bound-limited`、`boundaryLimited={lower:true,upper:false}`、`wouldCountAsClosed=false`）；`bound-limited` 与 `unbracketed` 状态互斥，且依 `trial.ts` 记账规则不计入双侧闭合覆盖率（见 Coverage Results §8.5、`summary/bound_limited_verification.json`）。
4. S10 以"同 master seed 两条 boot 子流"实现，与 Backlog 字面"2 master seed"略异。二者**不构成统计等价**：S10 直接验证的是"A. 固定数据集下的独立 Bootstrap 子流"，**不验证**"B. 完整实验层面的独立 master-seed 重复"（四臂共享同一批数据）。已在结果报告 §8.2.1 / §11.4 严格界定，原始数据未改、未重跑。
5. S5 Profile 条件覆盖基于很小 closed 子集，解释力有限，以可用率 + unbracketed 计数为准。
6. S9-A/B 的**有效初值与 bounds 完全相同**（S9-A 显式 `initialParams {k1:0.1,k2:0.05}`，S9-B 省略但模型默认同为 `{0.1,0.05}`，bounds 均为 `[1e-6,1e3]`），唯一有效差异是 multiStart（1 vs 3）；`configHash` 差异仅来自序列化。P6-4-E 曾将其表述为"打包初值策略与 multiStart 两因素"，该表述**已撤回**。确定性重放证明 41/41 可用性翻转可逐位复现（数据集哈希/拟合/JK 计数零失配），机制为引用拟合 ~1e-10 扰动经 Jackknife 热启动在 t=0 弱信息点放大对 D8 全或无阈值的敏感性（详见 Coverage Results §8.1(E) 与 `summary/S9B_attribution.json`）。不将其定义为 multiStart=3 更优。
7. S8 的覆盖真值是失配模型下的伪真值 `k=0.2413036791`，非生成器动力学常数。
8. S8 Jackknife 逐点失败分布来自独立全量重放（约 1,195 s），非原始 JSONL 自带字段；重放次数、种子与原始 trial 完全一致。
9. S8 条件覆盖在 0 个可用 BCa 区间时报告 NA，不写 0%。
10. **G8 复合判定 = 不可验证**：Coverage 子判据：通过（边界值 1/200 = 0.005）。Endpoint 子判据：不可验证，原因是预登记未固定统计量定义。Composite G8：不可验证。详见 `P6-4_G8_Decision.md` 与 Coverage Results §8.2–§8.2.1；不事后挑选更宽松的定义。

---

## 8. 八项最终统计结论索引（P6-4-F）

P6-4-F 要求在两份报告中落实的八项结论，完整论证见 `P6-4_Coverage_Results.md` §12.2（数据均来自 S0–S11 正式产物或已标注的确定性验证）：

| # | 结论 | 关键证据（结果报告定位） |
|---|---|---|
| 1 | 四方法适用条件与统计假设 | §12.2(1)、§6.1–§6.4、§9 G1/G2 |
| 2 | 条件覆盖 vs 无条件覆盖（恒等式 + 选择效应） | §12.2(2)、§5、§5.1、§7.3 |
| 3 | 可用性与失败机制（D8 方法层 / Profile 括根） | §12.2(3)、§7.4、§10、§6.5 |
| 4 | 优化器配置对 Jackknife 稳定性（仅 multiStart 差异，41/41 复现） | §12.2(4)、§8.1(E)、`S9B_attribution.json` |
| 5 | 模型/权重失配的局限（S7/S8） | §12.2(5)、§7.4、§12.1 Q2 |
| 6 | 弱可辨识下 Wald vs Profile（可用性—校准取舍） | §12.2(6)、§6.1、§6.5、§8.4 |
| 7 | BCa D8 严格拒绝的收益与代价（G4 不通过） | §12.2(7)、§6.3、§9 |
| 8 | 全部预登记偏离及其影响 | §12.2(8)、§8.2.1、§11 |

> 上述结论**不预设任何方法普遍最优**；第 7 项明确不因结果放宽冻结 D8。

## 9. 交付通道

本阶段仅创建**本地提交**（P6-4-B / P6-4-C / P6-4-D / P6-4-E / P6-4-F），**未 Push、未创建 PR、未 Merge、未修改 main**。提交 SHA 见交付消息。

- P6-4-B `1dd18d5`：Wald/Bootstrap/BCa 覆盖实验运行器与聚合基础。
- P6-4-C `09948d2`：Profile likelihood 覆盖实验。
- P6-4-D `a6ce5d7`：全臂聚合、审计、SVG 图表与最终验证。
- P6-4-E：S1/S2/S6 直接复核、S9-B 配对分析、S5/S8 专项、S8 Jackknife 逐点失败证据。
- P6-4-F `a56657f`：最终统计报告、Final Research Summary、S9/S10/网格/bound-limited 专项与六张可追溯 SVG。

> 本阶段全部门禁在最终源代码字节上实跑（§4）：tsc 0 / eslint 0 / vitest 118 文件通过、1849 通过 0 失败 / vite build 成功 / git diff --check 0（仅 CRLF 提示）；独立审计 16/16、聚合复现四文件逐字节一致、三张 P6-4-D SVG 与六张 P6-4-F SVG 二次渲染 SHA-256 逐字节一致。
