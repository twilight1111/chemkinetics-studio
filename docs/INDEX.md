# 文档索引

本索引只列出**已纳入 Git 仓库**的文档与材料，并按读者场景给出阅读顺序。仓库外的课程提交材料不在此列，也不在 README 中建立仓库内链接。

## 1. 按读者选择路线

| 读者 | 建议顺序 | 预计时间 |
| --- | --- | --- |
| 课程教师 / 评审 | [README](../README.md) → [项目摘要](PROJECT_SUMMARY.md) → [P1–P7 开发报告](../ChemKinetics_Studio_P1-P7_Development_Report.md) → 源码与测试 | 15–30 分钟 |
| 想先跑起来的人 | [README「快速开始」](../README.md#快速开始) → `npm ci` → `npm run dev` → 工作台一键演示 | 10 分钟 |
| 想读算法的人 | [项目摘要 §4](PROJECT_SUMMARY.md#4-核心算法与数据结构) → 对应源码目录 → 同目录 `*.test.ts` | 30–60 分钟 |
| 想了解需求演进 | [PRD](PRD.md) → [架构设计](ARCHITECTURE.md) → [P1–P7 开发报告](../ChemKinetics_Studio_P1-P7_Development_Report.md) | 40 分钟 |
| 部署与运维（候选方案） | [部署工程](deployment/DEPLOYMENT.md) → [服务器操作](deployment/SERVER-OPERATIONS.md) → [验收清单](deployment/ACCEPTANCE-CHECKLIST.md) | 30 分钟 |

## 2. 文档清单

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [README](../README.md) | 项目定位、功能、演示、架构、算法、运行与测试、P1–P7 历史、AI 协作与局限 | 当前入口 |
| [项目摘要](PROJECT_SUMMARY.md) | 2–4 页技术摘要：问题、方法、验证、局限 | 当前 |
| [P1–P7 开发报告](../ChemKinetics_Studio_P1-P7_Development_Report.md) | 按阶段记录能力演进、关键文件、测试台账、PR 编年与桌面交付 | 当前（位于 `main`；使用仓库相对链接） |
| [教师评审后修订记录](Post_Review_Revision_Record.md) | PR #17/#18 变更、按原配置重跑的旧新对照、门控重判与未解决项 | 当前（2027-01-02） |
| [PRD](PRD.md) | 产品需求、功能编号、验收口径 | 历史基线（v0.3，2026-11-13，P1 时点冻结） |
| [架构设计](ARCHITECTURE.md) | 分层规则、引擎契约、错误体系、测试策略 | 历史基线（v0.2，2026-11-13）；最终实现以源码与 P1–P7 报告为准 |
| [部署工程](deployment/DEPLOYMENT.md) | 双环境静态站点候选方案（Production / Preview） | **候选方案；Deploy Production 构建 job 成功、deploy job skipped；Environment/Secrets 未配置，未观察到实际生产部署** |
| [部署验收清单](deployment/ACCEPTANCE-CHECKLIST.md) | 本地可执行部分的检查记录 | 候选方案；Linux/服务器/GitHub 侧未执行 |
| [服务器操作手册](deployment/SERVER-OPERATIONS.md) | Nginx + SSH/rsync 静态托管操作步骤 | 候选方案，未在目标服务器执行 |
| [Secrets 配置清单](deployment/SECRETS.md) | GitHub Environments / Secrets / Variables 规划 | 候选方案；不含任何真实凭据 |
| [宣传图](promo/hero-1920x1080.png) / [总览图](promo/overview-1920x1500.png) | README 首页视觉素材 | 当前 |
| [界面截图](screenshots/) | 工作台、数据分析、模型比较、实验设计四页真实截图 | 当前 |

PRD 与架构设计保留其原始日期与“冻结/待复审”状态，不随后续阶段改写；当前实现能力以源码、测试与 P1–P7 报告为准。P1–P7 报告成稿于 Windows 桌面分支合并前，桌面交付状态以 [README「技术架构」](../README.md#技术架构) 为准。

## 3. 代码阅读路线

| 目标 | 入口 |
| --- | --- |
| 科学计算总出口 | [`src/engine/index.ts`](../src/engine/index.ts) |
| 数值积分 | [`src/engine/solver/dopri5.ts`](../src/engine/solver/dopri5.ts)、[`rk4.ts`](../src/engine/solver/rk4.ts) |
| 模型与注册表 | [`src/engine/models/registry.ts`](../src/engine/models/registry.ts) |
| 拟合与诊断 | [`src/engine/fitting/`](../src/engine/fitting/) |
| 不确定度 | [`src/engine/uncertainty/`](../src/engine/uncertainty/) |
| 模型比较 | [`src/engine/comparison/`](../src/engine/comparison/) |
| 实验设计 | [`src/engine/design/sampling.ts`](../src/engine/design/sampling.ts) |
| Worker 编排 | [`src/workers/`](../src/workers/) |
| 状态与工作流 | [`src/stores/`](../src/stores/) |
| 页面 | [`src/pages/`](../src/pages/) |

## 4. 不在本仓库中的材料

课程报告、课程验证证据、AI 使用声明确认表以及最终提交包属于课程交付附件，当前未纳入 Git 仓库。因此 README 与本索引不提供这些文件的仓库内链接，避免在 GitHub 上出现失效路径；需要时请以课程提交包为准。

## 5. 维护约定

- 文档中的测试数字、模型清单与命令必须能由当前仓库复现；无法复现时标注“未验证”，不沿用旧数字。
- PRD 与架构设计是历史文档，不为了“看起来最新”而改写其状态。
- 新增文档应在本索引登记；仅存在于本地、未入库的材料不登记。
