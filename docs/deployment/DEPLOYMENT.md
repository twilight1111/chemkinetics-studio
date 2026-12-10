# ChemKinetics Studio 双环境部署工程（候选方案，I2-R 修订）

状态：**候选方案；部署工作流已纳入仓库，但尚未完成环境变量和 GitHub Environment 配置。SEC-Final-1 实测：Deploy Production 的 Build and verify job 成功，Deploy to production server job skipped；未观察到实际生产部署，本文件不构成部署成功声明。** 本目录已随仓库跟踪；未修改任何 P5-1 冻结文件。

## 1. 目标与边界

- 两个互相独立的站点：Production（跟随已验收的 main）与 Preview（按需部署 origin 分支的冻结 SHA）。
- 构建在 GitHub Actions 完成；服务器只提供静态文件，不运行 Node/Vite，不承担计算。
- 服务器方案：Linux + Nginx + SSH/rsync；Production 对外 8080；Preview 只监听 127.0.0.1:8081（Basic Auth）与 127.0.0.1:18081（仅本机冒烟），通过 SSH 隧道/VPN/HTTPS 反代访问。
- `dist/index.html` 使用绝对 `/assets/*`，两个站点都必须挂在根路径，不能挂在子路径；不改 `vite.config.ts` / `BrowserRouter` / `base`。
- 部署对象只有构建产物 `dist/`；服务器上没有源码、没有 `npm`、没有 `.env`。

## 2. 服务器目录布局

```
/var/www/chemkinetics-studio/
  production/
    releases/<40-hex-sha>/        # 不可变发布目录
    current -> releases/<sha>     # ln -sfn + mv -Tf 原子切换
    incoming/<40-hex-sha>/        # CI 上传暂存区（上传 ≠ 发布）
    manifests/<sha>.manifest      # 每个发布自己的原生资源清单（sha256）
    shared/assets/...             # 有界兼容池：仅保留窗口内成功发布的原生资源
    deploy-history.log            # 成功/回退/失败记录（回滚依据）
    .deploy.lock                  # flock 锁文件
  preview/                        # 同结构，完全独立
/opt/chemkinetics-studio/bin/     # root 所有、deploy 用户只读执行
/etc/chemkinetics-studio/deploy.conf
/etc/nginx/conf.d/chemkinetics-production.conf
/etc/nginx/conf.d/chemkinetics-preview.conf
/etc/nginx/snippets/chemkinetics-preview-locations.conf
/etc/nginx/chemkinetics-preview.htpasswd
```

- release ID 必须是完整 40 位小写 commit SHA，贯穿 `version.json`、目录名与冒烟校验。
- Nginx 文档根为 `.../<env>/current`，每次请求解析符号链接。
- `releases/` 只保留最近 `KEEP_RELEASES`（默认 5）个成功发布，当前活动发布永不删除；兼容池同步收缩。
- **账户隔离**：`production/` 与 `preview/` 分别为 750，属主是各自部署账户（`ckdeploy-prod` / `ckdeploy-prev`），组为 Web 服务器组（`www-data`/`nginx`）。两个账户彼此不能遍历对方目录；仅用不同 SSH key 但共用账户不构成隔离。
- 只有构建 job 的 checkout 会隐式使用 job 级、`contents: read` 的 `GITHUB_TOKEN`，且不持久化；resolve job 的 `fetch-depth: 0` 已包含全部 origin 分支，因此不再执行额外带凭据的 `git fetch`，token 不会传给构建开发分支的步骤。

## 3. 版本清单 version.json

构建 job 在 `dist/version.json` 生成（随产物部署，不提交仓库）：

```json
{
  "application": "chemkinetics-studio",
  "environment": "production",
  "commitSha": "<40-hex>",
  "sourceRef": "refs/heads/main",
  "buildTime": "2026-01-01T00:00:00.000Z",
  "workflowRunId": "...",
  "workflowRunAttempt": "...",
  "repository": "twilight1111/chemkinetics-studio",
  "assets": {
    "entry": "/assets/index-XXXX.js",
    "css": "/assets/index-XXXX.css",
    "bootstrapWorker": "/assets/bootstrap.worker-XXXX.js",
    "samplingWorker": "/assets/sampling.worker-XXXX.js"
  }
}
```

- 不含密钥、主机名、服务器路径。
- 服务器脚本用 grep/sed 解析，不依赖 jq/python。
- 激活前校验：`commitSha` 与目录名一致、`environment` 与目标环境一致、`index.html` 引用的每个 `/assets/*` 存在、`version.json` 四个资产键存在且以 `/assets/` 开头、拒绝 `..` 路径。
- **`version.json` 只是一致性校验**（防止制品串用、环境写错、run 不符），不是独立的构建可信证明：它由构建 job 自身生成，能通过校验只说明“这份产物与本次 run 的元数据自洽”。真正的构建信任来自 Environment 分支策略 + 仅 deploy job 持有凭据 + 只部署经审查的 main/可达分支 SHA。

## 4. 信任边界（R01）

本节是安全模型的核心，代码只是执行它。

| 概念 | 绑定对象 | 说明 |
| --- | --- | --- |
| workflow 定义 ref | 触发时所在分支的 workflow 文件 | `push main` 与 `workflow_dispatch`（在 main 上触发）都使用 main 的 workflow 定义；Preview 的 `workflow_dispatch` 也必须从 main 触发（job 级 `if: github.ref == 'refs/heads/main'` 仅是第二道保护，不能当作唯一控制） |
| 源码构建 ref | `resolve` 冻结的完整 40-hex SHA | Preview 的 dev 分支只作为“源码输入”，不控制任何部署逻辑 |
| 凭据持有 job | 仅 `deploy` job（`environment: preview` / `production`） | build job 无 Secrets，`persist-credentials: false`，token 只有 `contents: read` |
| 服务器允许的操作 | root 安装的固定脚本 | `deploy-release.sh` / `rollback-release.sh` 只接受 `<production|preview>` + 40-hex SHA，不做任意命令 |
| 制品来源 | artifact 名称绑定 `${{ github.sha }}` + version.json 绑定 run id/attempt | deploy job 下载后逐项校验，拒绝过期/串用制品 |

必须由 GitHub 设置保证（代码无法证明，上线前人工确认并截图留档）：

1. **Environments `production` / `preview` 的 Deployment branches 仅允许 `main`**。这是真正的硬控制：即使有人从 dev 分支触发 workflow，环境保护也会拒绝 deploy job 取得 Secrets；这是必要条件，但不能因此放松服务器侧账户/目录隔离。
2. **凭据只放在 Environment Secrets**，不放在仓库级 Secrets；`DEPLOY_*`、`PREVIEW_AUTH_*` 各自环境独立。仓库级 Secrets 不能替代 Environment Secrets。
3. **服务器账户隔离**：两个环境各用独立登录账户（`DEPLOY_USER` 在该 Environment 中取值不同）且目录属主匹配；仅使用不同 SSH key 但共用账户**不构成**隔离。部署脚本在取锁前校验登录账户与 `<env>` 属主。
4. `production` 配置 Required reviewers（若套餐支持）；`preview` 限制触发人。
5. 仓库 Settings → Actions 中不允许 fork/PR 工作流访问 Secrets。
6. 未经审查的开发分支不是可信发布内容：Preview 只接受 origin 上可达的完整 SHA，Production 只跟随 main。

若实际账号无法实现上述 Environment 隔离（例如套餐不支持 Deployment branches / Environment Secrets）：

- **默认退回到「CI 自动构建 + 人工安全上传部署」**：workflow 只构建并上传 artifact，运维从 Actions 下载后经受控通道（scp/rsync，人工核对 `version.json` 与 SHA）执行 `deploy-release.sh`；
- 不得把仓库级 Secrets 视为与 Environment Secrets 等价；
- 不得使用 `pull_request_target`、不得在 PR/fork 触发的 workflow 中引用任何部署凭据。

`workflow_dispatch` 的 ref 行为：从 main 的分支选择器触发时，运行的是 main 上的 workflow 定义；Preview 仍只把分支名/SHA 作为输入，并把 `github.ref == refs/heads/main` 作为 job 级保护。dev 分支即使能改自己的 workflow 文件，也无法让 main 上运行的部署逻辑读取 Secrets。

## 5. Production（`deploy-production.yml`）

触发：`push main` 或人工 `workflow_dispatch`（在 main 上）。

**启用门控（R02）**：

- 仓库/Environment 变量 `PRODUCTION_DEPLOY_ENABLED` 必须**显式**等于字符串 `true` 才允许 push 触发部署；缺失、空串、`True`、`1` 等一律视为关闭。
- 人工触发必须输入 `DEPLOY-PRODUCTION` 确认。
- `ci.yml` 与部署门控无关，保持原样。
- 首次上线必须先走人工触发；服务器验收通过、用户明确授权后，才可设置 `PRODUCTION_DEPLOY_ENABLED=true` 开启 push 自动发布。

流程：

1. build job：checkout（`persist-credentials: false`）→ Node 24 → `npm ci` → `lint` → `test` → `build` → 生成 `version.json` → 产物完整性检查 → artifact `production-dist-${{ github.sha }}`（retention 3）。
2. deploy job（唯一持有 Secrets）：预检配置（host/port/user/SITE_BASE/URL 正则、拒绝 `..`）→ 下载 artifact → 校验 application/commitSha/environment/repository/runId/runAttempt → 受限 SSH（固定 known_hosts、host alias `ckdeploy`）→ rsync 到 `incoming/<sha>` → 远程复核 `index.html`/`version.json` → 记录 previous（必须是 40-hex 或 `none`）→ 调用 `deploy-release.sh production <sha>` 并要求输出精确的 `DEPLOYED_RELEASE=<sha>` 或 `ALREADY_DEPLOYED=<sha>` → 公网冒烟 → 失败时调用服务器端受锁恢复事务。

## 6. Preview（`deploy-preview.yml`）

触发：仅 `workflow_dispatch`，输入 `ref`（origin 分支名）或完整 `commit`，必须输入 `DEPLOY-PREVIEW`；job 级 `if: github.ref == 'refs/heads/main'`。

1. resolve job：checkout main 时 `fetch-depth: 0` 已拉取全部 origin 分支，直接使用 `refs/remotes/origin/*` 冻结完整 SHA；不再执行额外认证 `git fetch`（避免 token 进入后续步骤）；`commit` 必须可达于某个 origin 分支（未推送/PR ref 拒绝），`refs/pull/*` 拒绝；ref 字符白名单、拒绝 `..`、`//`、尾 `/`。
2. build job：按冻结 SHA checkout（`persist-credentials: false`），同样的 lint/test/build/完整性检查，`environment=preview`，artifact `preview-dist-<sha>`。
3. deploy job（`environment: preview`）：同一套上传/激活/冒烟流程，脚本参数固定 `preview`，`SITE_BASE` 固定 `preview/`，无法触碰生产目录。
4. 公网冒烟是可选步骤：配置 `PREVIEW_BASE_URL` 时执行（并强制要求 `PREVIEW_AUTH_USER/PASSWORD`），未配置时明确提示“仅服务器侧冒烟”。
5. `PREVIEW_BASE_URL` **必须是 `https://`**（SSH 隧道/VPN/HTTPS 反代端点）；公网明文 HTTP + Basic Auth 被预检直接拒绝。本机访问请用 SSH 隧道，而不是把 8081 映射到公网。

## 7. Rollback（`deploy-rollback.yml`）

人工选择环境，可指定 40 位 release SHA；未指定时回退到历史中最近一个「成功且不是当前、且目录仍存在」的发布。目标必须存在成功部署记录，否则拒绝；切换后冒烟失败自动切回原发布。workflow 要求 `github.ref == refs/heads/main` 且输入 `ROLLBACK`，与部署 workflow 使用相同 `deploy-<env>` concurrency group，不会与进行中的部署竞态。

### 公网冒烟失败后的恢复（F4）

workflow **不再直接 `rm current`**，统一调用服务器端受锁事务：

```
rollback-release.sh <env> --recover-failed <failed-sha> <previous-sha|none>
```

- 取与部署相同的环境锁；仅当 `current` 仍指向 `<failed-sha>` 时动作，否则输出 `RECOVERY_NOT_APPLICABLE=current:<actual>` 并退出 0（并发新部署获胜，不覆盖）。
- `<previous-sha>` 仍在磁盘且有成功记录 → 回退并冒烟，记 `role=recovery status=success ... reason=public-smoke`。
- 上一版本已被 prune 或未记录 → 自动选择磁盘上最新的其它成功版本；仍无目标（首次部署）→ 清除 `current`、删除失败发布目录/manifest、清理兼容池，记 `role=recovery status=discarded`。
- 所有动作都在锁内完成，不存在“检查后被并发部署插入”的窗口。

同一 SHA 的重复/并发上传：workflow 的 `deploy-<env>` concurrency 串行化同一环境的部署；`deploy-release.sh` 在锁内按同 SHA 语义消费 `incoming/<sha>`（成功且激活 → `ALREADY_DEPLOYED`；成功但未激活 → 复用目录；失败残留 → 删除后重部署）。绕过 workflow 的人工并发上传不在支持范围内。

## 8. 有界资源保留（R03）

旧方案用 `cp -an` 递归继承，会随“保留窗口 × 每版资源”无界增长，且同名不同内容时静默保留旧文件。现改为：

- 每个发布首次激活时写 `<env>/manifests/<sha>.manifest`：记录本发布 `assets/` 下每个原生文件的 sha256（`asset\t<sha256>\t<relpath>`）。
- `<env>/shared/assets/` 兼容池只增量复制**成功发布的原生资源**；已存在同名文件必须 `cmp` 一致，否则部署失败（拒绝静默覆盖）。
- 部署/回滚成功后按保留窗口 `prune-releases.sh` 清理 release 目录、manifest 与兼容池；活动发布与其资源永不删除。
- Nginx `location ^~ /assets/` 先查 `current`，未命中再查 `shared`，仍未命中返回真实 404，绝不回退 HTML。
- 磁盘上界 ≈ `KEEP_RELEASES × 单发布大小`（release）+ `KEEP_RELEASES × 原生 assets 大小`（shared）+ 固定开销；旧页面在保留窗口内仍可加载旧哈希资源，窗口外明确 404。

## 9. 事务、锁与失败语义（R04）

- **环境级互斥**：`deploy-release.sh`、`rollback-release.sh`、`prune-releases.sh` 在改动 `<env>` 前都必须取得 `<env>/.deploy.lock`（Linux `flock`；非 Linux 验证机用原子 `mkdir` + 失效 pid 检测，**不是**生产机制）。锁不可重入：deploy/rollback 直接调用内部 prune 函数，不递归调用 `prune-releases.sh`。
- **上传 ≠ 发布**：上传到 `incoming/` 不改变 `current`；只有切换后冒烟成功并写入 history 才算发布。
- **同 SHA 语义**：已激活且成功 → `ALREADY_DEPLOYED`（退出 0，不改历史）；成功但未激活 → 复用不可变目录重新激活；失败残留 → 删除后重部署；已激活但无成功记录 → 拒绝覆盖。
- **失败矩阵关键结果**：

| 场景 | current | 上一成功版本 | incoming | release | history | 重试 |
| --- | --- | --- | --- | --- | --- | --- |
| 预检失败 | 不变 | 可访问 | 保留（人工清理） | 未创建 | 不变 | 允许 |
| 上传中断 | 不变 | 可访问 | 部分文件残留 | 未创建 | 不变 | 允许（覆盖 incoming） |
| 已上传未发布 | 不变 | 可访问 | 保留 | 未创建 | 不变 | 允许 |
| 切换后冒烟失败 | 自动切回 | 恢复并复核 | 已消费 | 删除+manifest 删除 | `status=reverted` | 允许（同 SHA 重部署） |
| 首次部署失败 | 锁内移除 current | 无 | 已消费 | 删除 | `reason=smoke-first-deploy` | 允许 |
| 公网冒烟失败（有上一版） | 锁内切回上一版 | 恢复并复核 | 已消费 | 失败版保留在窗口内 | `role=recovery status=success` | 允许 |
| 公网冒烟失败（首次部署） | 锁内清 current | 无 | 已消费 | 删除失败版+manifest | `role=recovery status=discarded` | 允许 |
| 公网冒烟失败（并发新部署） | 不变 | 可访问 | — | — | 不变 | `RECOVERY_NOT_APPLICABLE` |
| 公网冒烟失败（上一版已 prune） | 锁内回退到磁盘上最新成功版 | 恢复并复核 | 已消费 | 失败版保留 | `role=recovery status=success` | 允许 |
| history 写入失败 | 切回并复核 | 恢复 | 已消费/保留 | 删除 | `status=reverted` 尽力记录 | 允许 |
| Actions 重跑（同 SHA 已成功） | 不变 | 可访问 | 删除 | 复用 | 不变 | 允许 |
| 并发 deploy+deploy | 串行、最终一个 | 可访问 | 串行消费 | 两个都保留（受窗口） | 两条成功 | — |
| 并发 deploy+rollback | 串行 | 可访问 | 串行 | 受窗口 | 两条记录 | — |
| 并发 deploy+prune | 串行 | 可访问 | 串行 | 受窗口 | 不变 | — |
| dangling `current` | 拒绝并提示 | 仍可从 releases 恢复 | 保留 | 未创建 | 不变 | 修复后允许 |
| 磁盘满 | 写入失败即中止 | 可访问 | 可能残留 | 不完整则清理 | 不变 | 释放空间后允许 |
| 非法 release ID / 路径穿越 | 拒绝 | 可访问 | 不消费 | 未创建 | 不变 | 修正输入 |
| 制品含异常符号链接/FIFO | 拒绝 | 可访问 | 保留 | 未创建 | 不变 | 修正制品 |

## 10. Nginx 与认证（R05）

- Production：8080，无认证；`/assets/` 先 current 再 shared；`version.json`/`index.html`/SPA 回退 `no-store`；资源 `immutable`；缺失资源真实 404；安全头 `nosniff`/`X-Frame-Options: DENY`/`Referrer-Policy: no-referrer`。
- Preview：**没有 localhost 免认证**。`127.0.0.1:8081` 对每一请求都要求 Basic Auth；另设 `127.0.0.1:18081` 仅监听回环、无认证，专供 `smoke-check.sh`；HTTPS 反代模板只允许转发 8081，明确规定不得转发 18081。公网入口必须是 HTTPS（反代/隧道）；明文 HTTP 不作为支持通道。
- 两个环境目录为 750（属主为各自部署账户，组为 Web 服务器组），Nginx 以组身份读取；另一个部署账户无法遍历。
- 两个站点都不通过 Nginx 暴露 `incoming/`、`deploy-history.log`、`manifests/`、`releases/` 列表：根目录仅 `current`，`autoindex off`。
- Basic Auth 凭据不会写入 Nginx access log（默认 combined 不含 Authorization）；仍建议限制日志访问权限。
- 反代边界：若在前面放 CDN/反代，必须在反代层再次启用认证或仅允许私网，不能假设源站 8081 的认证覆盖公网入口。

## 11. 验证与 Linux 测试（R06）

本地（Windows）验证只作为快速反馈：

- `bash -n` 全部脚本；js-yaml 解析 4 个 workflow；
- `validation/simulate-deploy.sh`：20 组可靠性场景（含 10 次连续部署的有界性、同 SHA、上传未发布、FIFO/符号链接拒绝、并发 deploy/deploy、deploy/prune、rollback/prune）；
- `validation/check-real-dist.sh`：真实 `dist/` 的 23 项 HTTP 契约。

**Windows shim 结果不被视为 Linux 验收**。Linux 原生验收由：

- `deploy/tests/linux-integration.sh`：临时目录、回环端口、真实 `ln -s`/`mv -Tf`/`flock`、10+ 次连续部署、脚本层失败矩阵、公网冒烟失败的受锁恢复事务（并发已推进、上一版存在、上一版已 prune、首次部署丢弃、与并发部署竞态）；若安装 nginx，则用候选配置（仅重写路径/端口/htpasswd 路径）执行 `nginx -t`、真实 HTTP 契约、Preview 401/200 与 18081 冒烟监听；
- `.github/workflows/infra-deploy-selftest.yml`：GitHub 托管 Ubuntu runner，无 Secrets、无 Environment、无真实服务器，`REQUIRE_NGINX=1` 强制 nginx 层执行。

本机（Windows）未运行 Linux 层，状态为 **NOT RUN**；执行计划见 ACCEPTANCE-CHECKLIST.md 的 F 节。

## 12. 落地顺序建议

1. P5-1 合并到 main、PR/CI 验收完成后；
2. 新建 `chore/infra-01-dual-environment-deployment` 分支，仅加入白名单文件；
3. 服务器执行 `init-server.sh --with-nginx`，配置 htpasswd、SSH key 与 Preview 安全通道；
4. GitHub 创建 `production` / `preview` Environments，设置 **Deployment branches = main**、Environment Secrets/Variables（见 SECRETS.md），`PRODUCTION_DEPLOY_ENABLED` 保持未设置；
5. 首次部署全部走 `workflow_dispatch`（Production 需输入 `DEPLOY-PRODUCTION`），按验收清单逐项确认；
6. 服务器验收通过并获得用户明确授权后，才设置 `PRODUCTION_DEPLOY_ENABLED=true` 启用 push 自动发布。
