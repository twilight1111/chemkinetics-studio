# 教师评审后修订记录（Post-Review-Final）

| 项 | 值 |
|---|---|
| 记录日期 | 2027-01-02 |
| 原课程交付 commit | `7480846107a3a19c482358c6ad4b2091c4d898a6`（tag `course-final-2026`，未移动、未删除、未覆盖） |
| 修订集成 lineage | `7480846107a3a19c482358c6ad4b2091c4d898a6` → `a87716fe017c59499e35cadd80d47ce48369be9d`（PR #17 head `c23d964ec648bcd50332fea113ccc4fef84f8940`，cherry-pick -x）→ `b5c5333593a42a40a9ae4d7d2df65b569aa9c53d`（PR #18 head `4043016e601d260b54718171ef6bec2005f6bedb`，cherry-pick -x） |
| 上游合并状态 | PR #17 与 PR #18 已由维护者合并入 `main`（合并提交 `712d6a873e7eadf17cee4c8b7296dcd3e53df6f3`、`e2ee01296e18d694bd89a70dc2da560201e395d9`）；本交付线集成的是同一 head 提交 |
| 集成差异 | 相对 `7480846…` 共 10 个文件，+313 / −24，全部位于 `src/`（含测试与界面提示），未改动 `package.json` / `package-lock.json` |
| 冻结提交 | 本提交（docs-only：`README.md`、`docs/INDEX.md`、本记录）；计算相关文件与 `b5c5333…` 逐字节一致 |
| 独立标签 | `course-final-2026-revised`（annotated；不移动、不删除、不覆盖 `course-final-2026`） |
| 与 `main` 的差异 | `main` 另含文档改动，并移除了 `package.json` 的 `overrides`（`package-lock.json` 随之变化）；该依赖状态未在本轮验证，故发布基线采用已验证的交付线 |

本文件是**追加的修订记录**：不覆盖、不删除历史 P6-4 原始数据与汇总，原课程报告的结论与失败记录原样保留。

## 1. 代码变更范围

- PR #17（`c23d964…`，已合并入 `main`，合并提交 `712d6a8…`）：LM 在“无被接受步”终止时按缩放梯度判定 `converged` / `stalled`（`GRADIENT_TOL = 1e-8`），影响全部 LM 主拟合与全部 Bootstrap / Jackknife 热启动重拟合。
- PR #18（`4043016…`，已合并入 `main`，合并提交 `e2ee012…`）：新增撞界与数值残差风险提示（`cautions.ts`），命中时拟合质量标记为 `suspect`、可信度为 false；新增“初始状态与首行观测完全相同”的界面提示（`initialStateSource.ts`），仅界面提示，不改变拟合数值、质量标记或可信度判定；**未实现初始浓度联合拟合**。
- 教师修复不计入作者独立成果。本轮未修改任何科学计算逻辑、阈值、种子或样本量，未升级依赖，未执行 `npm audit fix`，未重新生成锁文件。

## 2. 本轮验证（Node v24.21.0 / npm 11.19.0 / Windows 10.0.26300 x64）

| 项 | 结果 |
|---|---|
| `npm ci` | 退出 0；`package.json` / `package-lock.json` 哈希前后一致 |
| `npm test` | 136 个文件：124 通过 / 12 跳过；1928 个用例：**1908 通过 / 20 跳过 / 0 失败**；163.91 s；退出 0 |
| `npm run lint` | 退出 0 |
| `npm run build`（含 `tsc --noEmit`） | 首次因 esbuild 内存不足失败（`VirtualAlloc … errno=1455`），重试退出 0（30.49 s） |
| 浏览器冒烟 | 22 项检查全部通过；页面异常 0；控制台仅 1 条 `/favicon.ico` 404 |
| 定向 PR #17/#18 测试 | 5 个文件 / 89 个用例通过 |
| 旧代码 + 新测试（对照） | 2 失败 / 29 通过（`levenbergMarquardt.test.ts` 期望 `converged` 实得 `stalled`；`jackknife.test.ts` 期望 `{}` 实得 `{'not-converged':3}`） |
| 首行提示对照（`b2_firstrow_old`） | 旧代码 + 新测试无法构建，未取得对照结果（如实记录） |

## 3. 按原配置完整重跑（16 臂 / 16,100 trial）

模型、真值、场景、采样、噪声、重复数 R、B、种子、置信水平与统计判据均沿用原实验配置；未减少样本数、未改变种子、未修改阈值、未排除失败案例。新原始数据独立落盘于仓库外的 `Post-Review-Final/experiments/p6-4/raw`，历史归档与原始提交目录未被覆盖或删除。

| 臂 | R | B | 拟合有效率 旧→新 | Bootstrap 平均重拟合成功率 旧→新 | BCa 无条件可用率 旧→新 | BCa 每参数 ok / rejected / notAttempted（新） | BCa 拒绝原因（新） |
|---|---|---|---|---|---|---|---|
| S0 | 200 | 200 | 1.0000→1.0000 | 0.9947→1.0000 | 0.7850→0.9950 | 199 / 1 / 0 | jackknife-failure 1 |
| S1 | 2000 | 1000 | 0.9970→1.0000 | 0.9976→1.0000 | 0.5970→0.9980 | 3992 / 8 / 0 | jackknife-failure 8 |
| S2 | 2000 | 1000 | 0.9970→1.0000 | 0.9979→0.9997 | 0.8395→0.9825 | 3930 / 70 / 0 | jackknife-failure 70 |
| S3 | 2000 | 1000 | 0.9885→1.0000 | 0.9988→1.0000 | 0.8270→1.0000 | 4000 / 0 / 0 |  |
| S4 | 2000 | 1000 | 1.0000→1.0000 | 0.9976→1.0000 | 0.8955→1.0000 | 4000 / 0 / 0 |  |
| S5 | 2000 | 1000 | 0.9800→0.9805 | 0.9343→0.9345 | 0.8850→0.9065 | 3626 / 296 / 0 | jackknife-failure 296；zero-proportion 1 |
| S6 | 2000 | 1000 | 1.0000→1.0000 | 0.9974→1.0000 | 0.6060→0.9985 | 3994 / 6 / 0 | jackknife-failure 6 |
| S7 | 1000 | 1000 | 0.9940→1.0000 | 0.9987→0.9999 | 0.7650→0.9970 | 1994 / 6 / 0 | jackknife-failure 6 |
| S8 | 1000 | 1000 | 0.9950→0.9950 | 0.9853→0.9857 | 0.0000→0.0000 | 0 / 995 / 0 | jackknife-failure 995 |
| S9-A | 300 | 1000 | 0.9933→1.0000 | 0.9976→1.0000 | 0.6400→1.0000 | 600 / 0 / 0 |  |
| S9-B | 300 | 1000 | 0.9933→1.0000 | 0.9975→1.0000 | 0.5700→1.0000 | 600 / 0 / 0 |  |
| S10-1000-a | 200 | 1000 | 0.9950→1.0000 | 0.9977→1.0000 | 0.0000→0.0000 | 0 / 0 / 0 |  |
| S10-1000-b | 200 | 1000 | 0.9950→1.0000 | 0.9976→1.0000 | 0.0000→0.0000 | 0 / 0 / 0 |  |
| S10-2000-a | 200 | 2000 | 0.9950→1.0000 | 0.9976→1.0000 | 0.0000→0.0000 | 0 / 0 / 0 |  |
| S10-2000-b | 200 | 2000 | 0.9950→1.0000 | 0.9977→1.0000 | 0.0000→0.0000 | 0 / 0 / 0 |  |
| S11 | 500 | 1000 | 0.9980→1.0000 | 0.9975→1.0000 | 0.6040→1.0000 | 1000 / 0 / 0 |  |

说明：S10 四臂按预登记只跑拟合与 Percentile（`includeBca: false`），不产生 BCa 区间，其 ok / rejected / notAttempted 为 0 / 0 / 0 属「未尝试」，不代表 BCa 被拒绝；S8 的 0.0000 则是 995 个 trial 全部因 jackknife-failure 被拒。

### 3.1 BCa 覆盖率与区间宽度（每参数）

| 臂 | 参数 | 条件覆盖率 旧→新 | 无条件覆盖率 旧→新 | 中位宽度 旧→新 |
|---|---|---|---|---|
| S0 | k | 0.9554→0.9598 | 0.7500→0.9550 | 0.002894→0.002890 |
| S1 | k₁ | 0.9514→0.9454 | 0.5680→0.9435 | 0.002362→0.002352 |
| S1 | k₂ | 0.9464→0.9474 | 0.5650→0.9455 | 0.000618→0.000613 |
| S2 | k₁ | 0.9464→0.9430 | 0.7945→0.9265 | 0.011689→0.011679 |
| S2 | k₂ | 0.9381→0.9389 | 0.7875→0.9225 | 0.003065→0.003061 |
| S3 | k₁ | 0.9365→0.9365 | 0.7745→0.9365 | 0.003096→0.003086 |
| S3 | k₂ | 0.9317→0.9310 | 0.7705→0.9310 | 0.002173→0.002165 |
| S4 | kf | 0.9509→0.9515 | 0.8515→0.9515 | 0.031134→0.031144 |
| S4 | kr | 0.9531→0.9545 | 0.8535→0.9545 | 0.010572→0.010608 |
| S5 | kf | 0.9435→0.9426 | 0.8350→0.8545 | 0.253875→0.252294 |
| S5 | kr | 0.9452→0.9443 | 0.8365→0.8560 | 0.561283→0.558949 |
| S6 | k₁ | 0.9406→0.9394 | 0.5700→0.9380 | 0.002344→0.002340 |
| S6 | k₂ | 0.9513→0.9439 | 0.5765→0.9425 | 0.000530→0.000530 |
| S7 | k₁ | 0.9307→0.9318 | 0.7120→0.9290 | 0.004733→0.004730 |
| S7 | k₂ | 0.8850→0.8847 | 0.6770→0.8820 | 0.001238→0.001238 |
| S8 | k | NA→NA | 0.0000→0.0000 | NA→NA |
| S9-A | k₁ | 0.9323→0.9400 | 0.5967→0.9400 | 0.002358→0.002354 |
| S9-A | k₂ | 0.9531→0.9500 | 0.6100→0.9500 | 0.000609→0.000609 |
| S9-B | k₁ | 0.9415→0.9400 | 0.5367→0.9400 | 0.002363→0.002354 |
| S9-B | k₂ | 0.9591→0.9500 | 0.5467→0.9500 | 0.000611→0.000609 |
| S10-1000-a | k₁ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-1000-a | k₂ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-1000-b | k₁ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-1000-b | k₂ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-2000-a | k₁ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-2000-a | k₂ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-2000-b | k₁ | NA→NA | 0.0000→0.0000 | NA→NA |
| S10-2000-b | k₂ | NA→NA | 0.0000→0.0000 | NA→NA |
| S11 | k₁ | 0.9371→0.9340 | 0.5660→0.9340 | 0.002312→0.002309 |
| S11 | k₂ | 0.9536→0.9400 | 0.5760→0.9400 | 0.000598→0.000601 |

说明：S10 四臂与 S8 没有任何可用 BCa 区间，其条件覆盖率为 NA、无条件覆盖率 0.0000 表示「无可用区间」，不是真实的覆盖率数值。

### 3.2 拟合等价性（旧新逐 trial 对照）

| 指标 | 合计 |
|---|---|
| 两侧均收敛的 trial | 16005 |
| 其中参数/目标值/迭代/评估/起点/可辨识性/条件数/秩/自由度/残差方差逐项相同 | 16005 |
| 旧判未收敛、新判收敛且参数完全相同 | 51 |
| 旧判收敛、新判未收敛 | 0 |
| 两侧均未收敛 | 44 |
| Wald 区间逐项相同 / 可比 | 30815 / 30815 |
| 闭式 Profile 区间逐项相同 / 可比 | 25959 / 25959 |
| 数据集哈希不一致 | 0 |
| 种子不一致 | 0 |

### 3.3 审计、完整性与确定性重放

- 独立审计：16/16 臂 status=ok，跨臂问题 0，问题条目 0。
- 原始数据完整性校验：16/16 臂通过（`integrity_all_arms.json`）。
  - S1：meta.gitSha is null; provenance established by byte-identical replay in p6-4-replay/raw (gitSha b5c5333593a42a40a9ae4d7d2df65b569aa9c53d, 2000 trials compared excluding timingsMs)
- 确定性重放 S0：两次独立运行 200/200 trial 除 `timingsMs` 外逐字节一致（差异 0）。
- 确定性重放 S1：两次独立运行 2000/2000 trial 除 `timingsMs` 外逐字节一致（差异 0）。

## 4. 预登记门控按原标准重判

| 门控 | 判据 | 本轮裁决 |
|---|---|---|
| G1 | Wald/Pct/BCa conditional coverage CP contains 0.95 (S1,S4) | PASS |
| G2 | Profile(closed) conditional coverage CP contains 0.95 (S1,S4) | PASS |
| G3 | median SE_boot/SE_local in [0.85,1.15] per parameter (S1,S4) | PASS |
| G4 | BCa unconditional availability >= 0.95 AND rejection rate < 5% (S1,S4) | PASS |
| G5 | fit-valid rate >= 0.90 (S1-S5) | PASS |
| G6 | fit-valid rate >= 0.70 (S6) | PASS |
| G7 | accounting identities + nested exact + same-seed replay consistent (all) | PASS |
| G8 | S10: /delta uncond coverage/ <= 0.005 AND endpoint median diff <= 0.01 x median width (B=1000 vs 2000) | NOT VERIFIABLE (as frozen): coverage sub-criterion passes (at boundary); endpoint sub-criterion is definition-sensitive (A has failures, B all pass, C all pass); preregistration never fixed the endpoint statistic, so no single-sided verdict may be chosen post hoc |

原报告的历史裁决（G4 FAIL、G8 复合不可验证、Endpoint NOT VERIFIABLE、Composite NOT VERIFIABLE）作为历史记录保留，不因本轮重跑而删除；本轮裁决依据同一预登记标准与真实重跑数据独立得出，未为改善结论而调整阈值或定义。

## 5. 明确未解决与仍然存在的局限

- **初始浓度不确定性问题尚未根本解决**：以首行观测作为初始浓度会使区间偏窄、覆盖率下降；PR #18 只增加风险提示，未实现初始浓度联合拟合，本轮也未自行实现。
- **模型错设 S8 下 BCa 仍不可用**：995/995 trial 因 jackknife-failure 被拒，属数值方法与质量检查的真实局限，不是本轮可修复的缺陷。
- **弱可辨识 S5 的 Profile 大量不给区间**、**权重错设 S7 对 k₂ 的欠覆盖**：数据条件与统计推断限制，未被本轮修复改变。
- **G8 端点统计量定义未在预登记中固定**：覆盖子判据通过（且仍在 1/200 = 0.005 边界），端点子判据对定义敏感（A 有失败、B 与 C 全部通过），复合结论仍不可验证。
- **Node 22 浮点精度差异**：本轮以 Node 24 为正式验收环境，未额外修复教师指出的 Node 22 差异。
- GitHub Actions：本轮未触发。仓库工作流只在 `main` 的 push 与面向 `main` 的 PR 上运行（`ci.yml`、`deploy-production.yml`、`infra-deploy-selftest.yml`），冻结提交位于独立分支并以标签标注，不触发任何工作流；因此**没有可声称的 CI 通过结论**，本轮依据是第 2 节的本地验证。
- 未进行 NSIS 重新打包，未重新执行完整桌面安装验收。

## 6. 与教师复现口径的差异

教师评审给出的子样本口径结果（如 BCa 可用 S1 35/58→58/58、S2 17/21→21/21、S3 52/58→58/58、S4 104/114→114/114、S6 18/26→26/26、S8 0/23→0/23，S1 修复后覆盖 k₁ 55/58、k₂ 56/58）缺少可复现的精确子样本、种子与参数配置，本轮**未伪造**这些复现结果，改用已存在的原始实验配置做独立完整重跑（16 臂 / 16,100 trial），并在第 3 节给出旧新对照。两者口径不同，不可直接互换比较。

## 7. 证据位置

全部证据位于仓库之外（`Post-Review-Final/`），仓库内不建立指向仓库外文件的链接：

- 重跑原始数据、汇总、审计与图表：`experiments/p6-4/`（新）与原归档（未改动）
- 旧新对照与门控重判：`experiments/fit_equivalence.json`、`experiments/compare_old_new.json`、`experiments/gates_new.json`、`experiments/report_numbers.md`
- 验证日志：`logs/`（`npm ci`、lint、测试、构建、浏览器冒烟）
- 修订版课程报告与哈希清单：`Final_Submission_Revised/`（`ChemKinetics_Studio_Course_Report_Revised.md` / `.pdf`、`Revision_Change_Log.md`、`SHA256SUMS.txt`）

## 8. 冻结与发布状态

- 冻结提交即本提交，仅包含 3 个文档路径（`README.md`、`docs/INDEX.md`、本记录）；`src/`、测试、配置、实验脚本、`package.json`、`package-lock.json` 与 `b5c5333…` 逐字节一致。
- 独立 annotated 标签 `course-final-2026-revised` 标注本提交；`course-final-2026` 仍指向 `7480846107a3a19c482358c6ad4b2091c4d898a6`，未移动、未删除、未覆盖。
- 发布分支为独立分支 `docs/course-final-2026-revised`；未推送 `main`（`main` 的 push 会触发 CI 与生产部署工作流），未 force push，未重写历史，未改动 `docs/course-final-delivery-clean`。
- 本轮未合并、未关闭、未评论任何远端 PR；PR #17 / PR #18 的合并由维护者在上游完成。
- 推送与远端核验（远端 commit、标签、README 与本记录）的实际结果记录在冻结报告中。

## 9. 复现说明

环境：Node.js 24（本轮为 v24.21.0 / npm 11.19.0 / Windows x64）。

```bash
git clone https://github.com/twilight1111/chemkinetics-studio.git
cd chemkinetics-studio
git checkout course-final-2026-revised
npm ci
npm run lint
npm test
npm run build
```

- 16 臂 / 16,100 trial 重跑使用仓库内 `P6-4_Preregistration.md` 冻结的模型、真值、场景、采样、噪声、重复数、B、种子、置信水平与统计判据；执行脚本与新原始数据保存在仓库之外，未纳入 Git（本记录不建立指向仓库外文件的链接）。
- 门控测试（`*.gated.test.ts`）默认跳过，需按仓库既有环境变量开启；本轮未改变该行为。
- 本轮以 Node 24 为准，未处理 Node 22 浮点精度差异。
