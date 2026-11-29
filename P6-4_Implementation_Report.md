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
| `mcJackknifeDiag.gated.test.ts` | `MC_DIAG=1` 门控：全量重放 S0 捕获 BootstrapResult，逐项校验并写 `S0_jackknife_diag.json` |
| `figures.ts` | 确定性 SVG：`coverageSvg`、`widthSvg`、`availabilitySvg`；含 n/a 标记、CP 误差棒、名义 0.95 线、失败注记；不隐藏任何方法 |
| `figures.test.ts` | 图表单元测试（确定性、要素存在） |
| `mcFigures.gated.test.ts` | `MC_FIGURES=1` 门控：读持久化 aggregates+summary.csv 渲染三图，并逐项断言每个绘制标题可追溯到 CSV |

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
| `figures/{coverage,width,availability}.svg` | 三张数据图 | 是 |

---

## 3. 图表说明（P6-4-D）

三张图由 `figures.ts` 从持久化 `aggregates.json` 确定性渲染，`mcFigures.gated.test.ts` 断言每个绘制点的标题字符串（含数值与计数）出现在 `summary.csv` 对应行，从而 **SVG 与 CSV 逐项一致**。

- **coverage.svg**（67,128 bytes）：条件覆盖 + Clopper–Pearson 95% 误差棒 + 名义 0.95 虚线；不可用单元显式画为 "n/a" 方点并计数，**不隐藏**任何方法。覆盖 S0–S11 全部 (场景,参数) 列。
- **width.svg**（24,721 bytes）：可用区间中位宽度；注明跨列单位不同不可直接比较。
- **availability.svg**（16,655 bytes）：每场景 Fit-valid / Bootstrap executed / BCa accepted / Profile closed 四序列，并在底部注记失败计数（fit 失败 / bca 拒绝 / profile bound-limited）。16 臂全部呈现（含 S9-A/B、S10 四臂、S11）。

> 三者对全部 16 臂生成成功；脚本抽样确认 S0–S11 臂标签齐全（availability 图 16 个 `(R=…)` 标签）。

---

## 4. 最终质量门禁（在最终字节上实跑）

| 门禁 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 错误** |
| ESLint | `npx eslint .` | **0 错误** |
| 全量单元测试 | `npx vitest run` | **117 文件通过 / 6 gated 跳过；1843 通过 / 6 跳过 / 0 失败** |
| 生产构建 | `npx vite build` | **成功**（仅既有 chunk 体积告警，非失败） |
| 空白/冲突 | `git diff --check` | **0** |
| 独立审计 | `MC_AUDIT=1 …mcAudit.gated.test.ts` | 16/16 ok，crossIssues=0 |
| 聚合 | `MC_AGGREGATE=1 …mcAggregate.gated.test.ts` | 16/16 accountingOk |
| 图表 | `MC_FIGURES=1 …mcFigures.gated.test.ts` | 通过，SVG↔CSV 逐项一致 |
| S0 专项重放 | `MC_DIAG=1 …mcJackknifeDiag.gated.test.ts` | 200/200 重放一致 |

> 6 个跳过项为 gated 实验/覆盖率测试（需显式环境变量），属预期跳过；6 个 gated P6-4 runner 已在上面单独实跑验证。

---

## 5. 原始数据 ↔ 汇总 ↔ 代码版本对应关系

- 原始 `meta.json` 记录：`gitSha = b77b4b7511412c143a1f90df89d68d175640e81b`，`gitBranch = feat/p6-4-coverage-monte-carlo`，`node = v24.21.0`，`platform = win32-x64`。
- 当前仓库 HEAD 在实验运行时即 `b77b4b7`（P6-4-A 提交）。本阶段新增的审计/聚合/图表/专项代码均为**分析层**，不改变 trial 引擎，因此 raw 数据与当前代码版本一致可复现。
- 全部 16 臂 `meta.json` 的 R/B 与 `manifest.json`、运行日志一致；`summary.csv`/`aggregates.json` 由 `MC_AGGREGATE=1` 从 raw 重新生成，`audit.json` 由 `MC_AUDIT=1` 对 raw 与持久化 aggregates 双向核对，`S0_jackknife_diag.json` 由 `MC_DIAG=1` 全量重放核对。

---

## 6. 资源消耗

- 试验总数：**16,100**（S0 200 + S1–S6 各 2000 + S7 1000 + S8 1000 + S9 两条各 300 + S10 四臂各 200 + S11 500）。
- Bootstrap 重拟合总数：**≈16,340,000**（S1–S6 占约 1200 万；含 S10-2000 两臂各 40 万）。
- 墙钟：全部 16 臂从首个到末个 `meta.generatedAt` 跨度约 **87.5 分钟**（含一次 S9/S10-2000 复跑），单机 4–8 线程范围。
- 单机环境：Node v24.21.0 / win32-x64；无新增运行时依赖。

---

## 7. 未完成项（如实登记，见结果报告 §11）

1. G4 不通过（BCa 可用率 0.597 S1 / 0.896 S4）——属结论，非缺陷；提升需修改冻结的 D8，另立任务且需人工批准。
2. Profile 网格密度敏感性（31/81/201 点对比）未运行（Backlog P6-4-08 子项）。
3. `profile-bound-limited` 分支在全部臂 0 触发，未构造专门触发场景。
4. S10 以"同 master seed 两条 boot 子流"实现，与 Backlog 字面"2 master seed"略异，已在结果报告披露。
5. S5 Profile 条件覆盖基于很小 closed 子集，解释力有限，以可用率 + unbracketed 计数为准。

---

## 8. 交付通道

本阶段仅创建**本地提交**（P6-4-B / P6-4-C / P6-4-D），**未 Push、未创建 PR、未 Merge、未修改 main**。提交 SHA 见交付消息。
