# P6-4-G · 最终发布审计（Final Release Audit）

- 生成日期：2026-11-29
- 分支：`feat/p6-4-coverage-monte-carlo`；审计前 HEAD `74166ff`（P6-4-F 结项）；`main` `f754512`（**未改动**）
- 阶段定位：P6-4-A…F 研究**冻结**；本阶段**不新增统计功能、不修改统计算法、不重跑主实验**，仅做 G8 裁决、S10 随机数审计、原始数据归档与发布一致性核验
- 配套交付：`P6-4_G8_Decision.md`、`P6-4_Raw_Archive_Manifest.json`、`SHA256SUMS.txt`

---

## 0. 结论摘要（先看这里）

| 维度 | 结论 |
|---|---|
| 原始数据完整性（16 臂） | **已通过**：48 文件、43,407,580 字节、16,100 条 trial，索引连续、种子/配置一致（§4） |
| 独立审计 A–H + 嵌套 | **已通过**：16/16 `ok`，false 检查 0，issue 0（§5.4） |
| 提交链完整 / main 未动 | **已通过**：P6-4 链 `b77b4b7→…→74166ff`；main 为 HEAD 祖先、未修改（§5.1） |
| 报告↔图表↔数据一致 | **已通过**（附 1 处标签不一致 & 2 处已披露派生值，见 §5.3） |
| 复现命令可执行 | **已通过**：tsc/lint/build/vitest 全绿；只读审计门禁实跑通过并原样还原（§5.2、§6） |
| G8 覆盖率子判据 | **已通过（边界）**：流 b 恰为 1/200 = 0.005（§2） |
| G4（BCa 可用率 ≥0.95） | **未通过**：S1 0.597、S4 0.896（冻结结论，不放宽 D8） |
| G8 端点子判据 | **不可验证**：统计量定义未在预登记固定；(A) 不通过 /(B) 通过 /(C) 部分（§2） |
| G8 复合判定 | **不可验证**：不许事后挑选更宽松定义，待用户裁定端点口径 |
| 已发表端点派生值 4.02e-3 等 | **未验证**：无法从原始字节复现 |

> 一句话：**数据与工程链路全部通过；G4 是确定性不通过的科学结论；G8 因端点统计量定义歧义而不可验证，须人工裁决后方可锁定。**

> **G8 最终结论（统一口径，五份文档一致）**：Coverage 子判据：通过（边界值 1/200 = 0.005）。Endpoint 子判据：不可验证，原因是预登记未固定统计量定义。Composite G8：不可验证。不得事后挑选 A/B/C 中更容易通过的定义。

---

## 1. 范围与冻结约束

本阶段严格遵守 P6-4 治理约束：不增加统计功能、不改统计算法、不重跑主实验、不覆盖/删除失败证据、独立审计先于聚合、不预设某方法最优、**不修改冻结统计定义**、不擅自挑选更宽松口径。所有结论均可在原始 JSONL 上逐字节复算。

## 2. 工作流 1：G8 最终裁决材料

完整裁决见独立文件 [P6-4_G8_Decision.md](file:///D:/图片/workspace/P6-4_G8_Decision.md)。要点：

- **定义来源**：[P6-4_Preregistration.md:178](file:///D:/图片/workspace/P6-4_Preregistration.md#L178)（逐字引用）。
- **唯一实现/测试**：[src/engine/analysis/monteCarlo/mcS10PreregAudit.gated.test.ts](file:///D:/图片/workspace/src/engine/analysis/monteCarlo/mcS10PreregAudit.gated.test.ts)（`MC_S10AUDIT=1`）。全仓库无第二处 G8 实现。
- **两路独立复算一致**：门控测试产物 + 完全独立脚本（不 import 项目模块）从原始 JSONL 重算，结果逐项吻合。
- **覆盖率子判据**：Wald 恒 0；Percentile 流 a 0、流 b `1/200 = 0.005`（k1 185→184、k2 189→190，方向相反），按整数精确算术"≤0.005"成立 → **通过（边界）**。
- **端点子判据（三读法，分母 199 个可用配对）**：

  | 流/参数 | (A) 每 trial 较差值中位 | (B) 合并差值中位 | (C) 端点中位水平差（下/上） |
  |---|---|---|---|
  | a/k1 | 1.466e-2 ✗ | 8.458e-3 ✓ | 8.91e-4 / 7.86e-4 ✓ |
  | a/k2 | 1.504e-2 ✗ | 8.840e-3 ✓ | 3.44e-3 / 4.87e-4 ✓ |
  | b/k1 | 1.534e-2 ✗ | 9.352e-3 ✓ | 8.62e-3 / **1.137e-2 ✗** |
  | b/k2 | 1.553e-2 ✗ | 8.777e-3 ✓ | 8.56e-4 / 3.75e-3 ✓ |

  (A) 四格全 >0.01；(B) 四格全 <0.01；(C) 仅 b/k1 上端 >0.01。
- **已发表端点值 4.02e-3 / 1.83e-3 / 3.99e-4 / 3.18e-3**：无脚本可逐字节复现、比任一读法小约一个量级 → **未验证派生值**。
- **复合裁决**：**不可验证（as frozen）**。覆盖子判据通过，但端点子判据依赖未登记的统计量定义；不得为"通过"而选 (B)/(C)，也不得单方面按 (A) 判"不通过"。
  - 若用户裁定 (B) 或 (C)：G8 = 通过；
  - 若用户裁定 (A)：G8 = 不通过，按规定须标注"需 B=2000 复核"，升级需人工批准。

## 3. 工作流 2：S10 随机数设计审计

### 3.1 当前设计（冻结实现，字节级核验）

- **单一 master seed** `20261129`；四流标签 `data/boot/boot-alt/opt`（[seeds.ts](file:///D:/图片/workspace/src/engine/analysis/monteCarlo/seeds.ts)）。
- `deriveTrialSeed(K, stream, r) = mix32(mix32(mix32(fnv1a32(K)^master) ^ tag(stream)) ^ imul(r+1, 0x9e3779b1))`。
- `replicateSeed(boot, b)`（[resample.ts:12](file:///D:/图片/workspace/src/engine/uncertainty/resample.ts#L12)）**只依赖 `(boot, b)`**。
- S10 四臂 `{B=1000,2000}×{boot,boot-alt}`，同数据（`K='S1'`, r=0..199），仅 `bootStream`/`B` 不同（[scenarios.ts:371-418](file:///D:/图片/workspace/src/engine/analysis/monteCarlo/scenarios.ts#L371)）。

**独立脚本字节级复核（全部 200 trial）**：

| 检查 | 结果 |
|---|---|
| 存储的 `seeds.data / .boot(A) / .boot(B)` 是否等于预登记派生公式 | 0 / 0 / 0 失配 |
| 同流内 B=1000 与 B=2000 的 boot master 是否相同 | 0 失配 |
| B=1000 的 1000 个 `replicateSeed` 是否为 B=2000 严格前缀 | 0 失配 |
| 跨流 a/b 的 boot master 是否碰撞 | 0 |
| 流 a 与流 b 前 1000 个重复种子集合是否重叠（trial 0） | 0（完全不相交） |

样例（trial 0）：boot master a=`4137251434`、b=`2008017730`；首批重复种子互不相同。

### 3.2 当前设计 vs 预登记 vs Backlog

- 预登记 §3 冻结为"**单 master + 两条 boot 子流**"（`boot`/`boot-alt`）。
- Backlog P6-4-07 字面写作"2 个 master seed"。二者**不构成统计等价**，须严格区分两种"独立"：
  - **A. 固定数据集下的独立 Bootstrap 子流**：同一 `dataSeed` 数据集、两条独立 `boot` 主种子（a/b），各自重抽 B 次——**这是 S10 直接验证的对象**；
  - **B. 完整实验层面的独立 master-seed 重复**：每次重新生成数据集并重拟合，数据层与 bootstrap 层方差一同重抽——**S10 不验证 B**（四臂共享同一批数据）。
  两条子流与两个 master 都提供两条独立 bootstrap 实现（覆盖 A 层），但只有"两 master"额外重抽数据层（B 层）。因此这是就 A 层而言的**术语收敛**，不能据"两子流 = 两 master"而声称等价或覆盖 B 层。此为 P6-4-H 统一后的严格术语，原始 S10 数据未改、未重跑。
- **机器产物旧措辞（superseded）**：生成产物 `summary/S10_prereg_audit.json` 的 `backlogSuperseded` 字段与 `mcS10PreregAudit.gated.test.ts` 仍含旧字面"…statistically equivalent…"。按 P6-4-H 限制（不改分析代码、不重跑审计），本轮未修改二者，仅声明其被本节的 A/B 严格术语取代；该审计的数值计算不受影响。彻底消除该字面需在允许改分析代码并重跑审计的后续任务中处理。

### 3.3 两种设计对 Monte Carlo 方差的含义

- **在流内（B=1000 vs B=2000）**：因 B=1000 是 B=2000 的**严格前缀**，二者之差只度量"再加入 1000 个尾部重复副本"的**有限 B 截断效应**，**不是**独立重抽；这正是 G8"B=1000 是否足够"所要测的对象，且因共享同一批数据，数据抽样方差在配对差中相消。
- **跨流（a vs b）**：才是 bootstrap RNG 实现的独立差异；但仅 2 条子流（df=1），只能作粗略稳定性检查，**不能当作方差估计**。
- **不可估计项**："两个独立 B=1000 重抽之差"需要不相交的重复种子或多个 master，**不在冻结 G8 判据内**。

### 3.4 是否需要补充实验 —— 结论：不需要

- 补跑**无法改变**"前缀嵌套"这一设计性质，也**不消除**端点统计量定义歧义；G8 的不确定来自**判据定义**而非 RNG 方差。
- 若用户另有需求（估计"独立 B=1000 重抽方差"），那是**新的实验**（多独立 master），超出冻结范围，须**人工批准**后另立。本轮**不修改任何原始 S10 结果**。

## 4. 工作流 3：原始实验数据长期归档

- 清单：[P6-4_Raw_Archive_Manifest.json](file:///D:/图片/workspace/P6-4_Raw_Archive_Manifest.json)
- 校验：[SHA256SUMS.txt](file:///D:/图片/workspace/SHA256SUMS.txt)（`sha256sum -c` 兼容）

| 汇总项 | 值 |
|---|---|
| 臂数 | 16（S0–S11 + S9-A/S9-B + S10 四臂） |
| 文件数 | 48（每臂 `config.json` + `meta.json` + `trials.jsonl`） |
| 总字节 | 43,407,580 |
| 总 trial 行 | 16,100 |
| 引擎 git SHA | `b77b4b7511412c143a1f90df89d68d175640e81b` |
| master seed / studyVersion | `20261129` / `1` |
| 运行环境 | node `v24.21.0`，`win32-x64` |
| 跨臂不变量 | 同引擎 SHA、同 master、同版本、同运行时：全部 `true` |

**逐臂核验（全部 0 问题）**：文件存在、`trials.jsonl` 行数 = 场景 R、`trialIndex` 从 0 连续无重复、`meta.R/B` 与 `scenario.R/B` 一致、`scenarioId` 一致。R/B 一览：S0 200/200、S1–S6 2000/1000、S7 1000/1000、S8 1000/1000、S9-A/B 300/1000、S10-1000-a/b 200/1000、S10-2000-a/b 200/2000、S11 500/1000。

**归档位置与可获取性**：原始数据位于 `artifacts/p6-4/raw/<arm>/`，被 `.gitignore` 排除，**不随 Git 分发**；本清单与 `SHA256SUMS.txt` 作为**权威完整性记录**随仓库提交。恢复：在同机 `sha256sum -c SHA256SUMS.txt`；跨机用门控运行器 `MC_STUDY=1` 重生成后比对哈希（详见清单 `archive.regeneration`）。**未删除任何原始数据**。诚实界定：种子流为跨平台确定性整数运算，bootstrap/数据抽样处处可复现；但拟合/Profile 浮点输出仅在记录的运行时（win32-x64 / node v24.21.0）保证逐字节一致，跨平台不保证，故以 SHA-256 清单为准。

**灾难恢复（P6-4-I 最终验收，结论：已满足；`DISASTER_RECOVERY_STATUS = VERIFIED`）**：16 臂归档 `P6-4_Raw_Archive_20261129.tar.gz`（结构 `P6-4_Raw_Archive/<arm>/{config.json,meta.json,trials.jsonl}` + `SHA256SUMS.txt` + 清单快照；未压缩 43,407,580 → 压缩 6,722,858 字节，占比 15.49%，节省 84.51%；SHA-256 `2fedafb6e0927560c802215a28a699a78c7cddda55e25370e85a69a392bc9bad`）。
- **外部独立副本**：用户提供的外部 USB 设备 `E:` 承载副本 `E:\P6-4_Raw_Backup\P6-4_Raw_Archive_20261129.tar.gz`；该卷为 **Disk #1（USB SanDisk 3.2Gen1，可移动，序列号 `03022226092125183256`，123,041,963,520 字节，FAT32）**；`Win32_LogicalDiskToPartition` 显示 `Disk #1, Partition #0 -> E:`，而原始数据位于 `Disk #0`（`C:`/`D:` 同一内部 NVMe），**确属不同物理磁盘**，且位于外部设备而非原工作目录的另一个文件夹。
- **副本校验（直接读自 E:）**：文件大小 6,722,858 字节；SHA-256 `2fedafb6e0927560c802215a28a699a78c7cddda55e25370e85a69a392bc9bad`，与冻结值完全一致。
- **外部独立恢复演练**：从 E: 归档解压至全新临时目录，**全 16 臂**通过：48/48 文件哈希、16,100 trial、JSON/JSONL 解析、`trialIndex` 0..R-1 连续、`meta.R/B`、`config.masterSeed`、`meta.gitSha` 全部 OK（S11 抽查 500 行通过）；日志 `P6-4_Raw_Archive_Restore_Log.json`（标记为 external-device restore）。
- 结论：**原始文件完整性、本地归档完整性、外部独立副本完整性、外部设备恢复验证均通过，最终灾难恢复状态 = `VERIFIED`。** 未改动原始数据、未修改任何统计结论。

## 5. 工作流 4：最终发布审计

### 5.1 完整提交链

P6-4 研究链（线性，无 P6-4 内部 merge）：

```
b77b4b7  P6-4-A: Monte Carlo infrastructure and deterministic trial engine   ← 生成 raw 的冻结引擎
1dd18d5  P6-4-B: Wald bootstrap and BCa coverage experiments
09948d2  P6-4-C: Profile likelihood coverage experiments
a6ce5d7  P6-4-D: coverage analysis and final validation
0e967f2  P6-4-E: paired audits, misspecification and profile-state analysis
7389226  P6-4-E: disclose Wald interval divergence under weak identifiability
a56657f  P6-4-F: final statistical report and six traceable figures
74166ff  P6-4-F: record delivery commit and final gate summary
```

- `main = f754512`（`Merge pull request #9 … feat/p5-2-second-order-models`），是 HEAD 的**祖先**；全阶段**未修改 main**。
- **冻结引擎核验**：`b77b4b7..HEAD` 之间 `src/engine` 仅有 16 个 `analysis/monteCarlo/*` 新增文件与 1 个门控测试 `uncertainty/profileBoundLimited.gated.test.ts`（测试，不改生产）；**无任何生产统计模块（uncertainty/fitting/models/random）被修改**，故 raw 与当前引擎产出一致。

### 5.2 复现命令可执行性

- **已实跑（本轮）**：`tsc --noEmit`（0）、`npm run lint`（0）、`npx vitest run`（118 通过 / 12 门控跳过；1849 通过 / 20 跳过）、`npm run build`（0）、`MC_S10AUDIT=1` 与 `MC_AUDIT=1`（各 1 通过；仅改写各自 JSON 的 `generatedAt`，已原样还原，统计内容不变）。
- **未重跑（按约束）**：`MC_STUDY`（主实验重跑）——本阶段禁止；S8 Jackknife 重放（约 20 分钟）——非必需。
- **命令清单**（与 `P6-4_Coverage_Results.md` §13 一致）：`MC_STUDY / MC_AGGREGATE / MC_AUDIT / MC_FIGURES / MC_DIAG / MC_S9AUDIT / MC_S10AUDIT / MC_GRIDTEST / MC_BOUNDTEST / MC_WALDAUDIT / MC_FINALFIG`，对应门控测试均被 vitest 识别（全量运行中显示为 skipped）。

### 5.3 报告↔图表↔数据一致性

- **图表**：`artifacts/p6-4/figures/` 含 P6-4-D 三图（coverage/width/availability）+ P6-4-F 六图 + `figures_manifest.json`；manifest 的六图 `plottedCells`（joint 150、s9 2、s8 21、s5 2、s5wald 2、grid 4）对应文件均存在。
- **数据**：`summary.csv` 150 行 = 16 臂；joint 图 150 单元与 summary 行数一致。
- **交叉核对（抽样，均吻合）**：S1 BCa 可用率 `0.597`(1194/2000)、S4 BCa `0.8955`(≈0.896)、S1 Wald k1 条件覆盖 `0.9549`、S10-1000-b Percentile k1 `0.925`(185/200)→S10-2000-b `0.92`(184/200)、k2 `189→190`——与报告及 G8 审计一致。

**一致性例外清单（如实披露，不擅自改冻结文本）**：

| 项 | 现象 | 处置 |
|---|---|---|
| G8 总标签 | `P6-4_Coverage_Results.md:21` 与 `:451` 曾把 G8 标为"通过"；而 `:552`、`P6-4_Final_Research_Summary.md:165` 曾标为"端点待裁决" | **已由 P6-4-H 统一**：五份文档（Coverage Results / Final Research Summary / Implementation Report / 本审计 / G8 Decision）均改为"Coverage 通过（边界 1/200=0.005）；Endpoint 不可验证（定义未固定）；Composite G8 不可验证" |
| 端点派生值 4.02e-3 等 | 无法逐字节复现 | 已标"未验证派生值"，不作 G8 依据 |
| S9 归因 | P6-4-E 曾述"初值策略 + multiStart 两因素" | 已在 P6-4-F 自查**撤回**，确认为"仅 multiStart 不同"（41/41 翻转确定性复现，见 `S9B_attribution.json`） |

### 5.4 独立审计（16 臂 × A–H + 嵌套）

`artifacts/p6-4/summary/audit.json`：16 场景，`status` 全 `ok`，检查 `A-trial-ids / A-seeds-match / B-complete-R / C-dataset-and-params / D-unconditional-denominator / E-bca-rejections-separate / F-profile-statuses-separate / G-finite-numbers / H-coverage-identity / nesting` 全 `true`，`crossCheckIssues` 空，`issues` 空。

### 5.5 通过 / 未通过 / 未验证 分类矩阵（发布级）

| 分类 | 条目 |
|---|---|
| **已通过** | 原始数据完整性（16 臂/48 文件/16,100 行/索引连续/种子一致）；独立审计 A–H+嵌套 16/16；聚合与图表可复现且 SVG↔CSV 可追溯；提交链完整、引擎冻结、main 未动；复现命令可执行；G1、G2、G3、G5、G6、G7；G8 覆盖率子判据（边界）；S10 配置/种子/数据配对一致性；S10 RNG 派生/前缀/流独立；原始数据哈希清单 |
| **未通过** | **G4**（BCa 可用率 ≥0.95：S1 0.597、S4 0.896）——确定性科学结论，不放宽 D8；G8 端点子判据**在最严读法 (A) 下**（四格 >0.01） |
| **未验证** | G8 复合判定（端点统计量定义未固定，(A)/(B)/(C) 结论冲突）；已发表端点派生值 4.02e-3 等（不可复现）；"独立 B=1000 重抽方差"（不在冻结 G8 范围、未估计） |

## 6. 全量门禁（本轮实测）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx tsc --noEmit` | **通过**（exit 0） |
| Lint | `npm run lint` | **通过**（exit 0） |
| 单元/集成 | `npx vitest run` | **通过**：118 文件通过 / 12 门控跳过；1849 测试通过 / 20 跳过 |
| 构建 | `npm run build` | **通过**（exit 0，2233 模块，23.77s） |
| S10 预登记审计 | `MC_S10AUDIT=1 …mcS10PreregAudit` | **通过**（1/1） |
| 独立审计 | `MC_AUDIT=1 …mcAudit` | **通过**（1/1） |
| 工作区洁净 | `git diff --check` | 仅 CRLF 提示，无空白错误 |

> 说明：审计门禁会重写各自 JSON 的 `generatedAt` 时间戳（统计内容由原始数据决定、不变）；本轮已从快照原样还原，工作区 `artifacts/` 对 HEAD 无差异。

## 7. 交付物

| 文件 | 内容 |
|---|---|
| `P6-4_Final_Release_Audit.md` | 本文件（发布审计总报告） |
| `P6-4_G8_Decision.md` | G8 独立裁决记录（通过/不通过/不可验证 + 三读法） |
| `P6-4_Raw_Archive_Manifest.json` | 16 臂原始数据统一清单（SHA-256、R/B、configHash、引擎 SHA、恢复方式） |
| `SHA256SUMS.txt` | 48 个原始文件的 SHA-256（`sha256sum -c` 兼容） |

## 8. Git 状态与交付声明

- 本阶段仅创建**独立本地提交**，纳入上述 4 个交付物。
- **不修改 main、不 Push、不创建 PR、不 Merge**。
- 原始数据（`artifacts/p6-4/raw/`）被 Git 忽略、未删除，完整性以 `SHA256SUMS.txt` 为准。
- 完成后**停止，等待人工审核**，特别是：**G8 端点统计量口径的最终裁决**。
