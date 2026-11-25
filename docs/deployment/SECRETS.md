# GitHub Environments / Secrets / Variables 配置清单（I2-R）

所有值由仓库管理员在 GitHub 界面或 `gh secret set` 配置，**不得**出现在仓库、Issue、聊天或日志中。

## 1. Environments（安全边界的第一道硬控制）

| Environment | 用途 | 必须设置 |
| --- | --- | --- |
| `production` | 生产部署 job | Deployment branches **仅 `main`**；Required reviewers ≥1（套餐支持时）；secrets 仅本环境 |
| `preview` | 预览部署 job | Deployment branches **仅 `main`**；限制触发人；secrets 仅本环境 |

关键点：

- **Deployment branches = main 是真正的硬控制**。workflow 里的 `if: github.ref == 'refs/heads/main'` 只是第二道保护；即使有人从 dev 分支触发，环境保护也必须拒绝 deploy job 读取 Secrets。
- Environment 保护是**必要条件而非充分条件**：服务器侧还必须使用独立部署账户与 750 目录隔离（§2、§5），否则两个环境仍可互相读写。
- 两个 Environment 各自保存独立凭据，**不要**在仓库级 Secrets 存放 deploy 凭据；仓库级 Secrets 不能替代 Environment Secrets。
- 仓库 Settings → Actions 中禁止 fork/PR 工作流访问 Secrets；不得使用 `pull_request_target`。
- 上线前必须在 Settings → Environments 实际确认并截图留档；代码无法证明这些设置。

若套餐不支持 Environment protection / Deployment branches / Environment Secrets：

- **默认退回到「CI 自动构建 + 人工安全上传部署」**：workflow 只构建并上传 artifact，运维下载后经受控通道核对 `version.json` 与 SHA，再执行服务器脚本；
- 不得把仓库级 Secrets 当作与 Environment Secrets 等价；
- 需在交付说明中明确写出该降级及补偿措施。

## 2. Environment Secrets（每个 Environment 各一套）

| Secret | 说明 | 约束 |
| --- | --- | --- |
| `DEPLOY_HOST` | 服务器地址或 IP | 不含协议/端口；与 known_hosts 条目一致 |
| `DEPLOY_PORT` | SSH 端口 | 通常 `22`；自定义端口需匹配 known_hosts 的 `[host]:port` |
| `DEPLOY_USER` | 部署账号 | production 用 `ckdeploy-prod`，preview 用 `ckdeploy-prev`；非 root、无 sudo；同一账号服务两个环境不构成隔离 |
| `DEPLOY_SSH_PRIVATE_KEY` | 专用私钥全文 | 每个 Environment 单独一套；ed25519；不设 passphrase |
| `DEPLOY_KNOWN_HOSTS` | 服务器主机公钥行 | `ssh-keyscan` 后人工核对指纹；禁止关闭校验 |
| `PREVIEW_AUTH_USER` | Preview Basic Auth 用户名（仅 preview） | 与服务器 htpasswd 一致 |
| `PREVIEW_AUTH_PASSWORD` | Preview Basic Auth 密码（仅 preview） | 仅用于 CI 公网冒烟；与 htpasswd 一致 |

Production Environment 不配置 `PREVIEW_AUTH_*`。Preview 的 `DEPLOY_*` 必须使用独立密钥与独立账号；同机时两个账号各自的 `<env>` 目录为 750（属主为该账号、组为 Web 服务器组），彼此不可遍历。仅“使用不同 SSH key”但登录同一账号**不是**隔离。

`version.json` 只是制品一致性校验（run/环境/SHA 自洽），**不是**构建可信的独立证明；真正的信任边界是 Environment 分支策略、仅 deploy job 持有凭据，以及 Production 只部署 main、Preview 只部署 origin 上可达的完整 SHA。

## 3. Variables（非敏感）

| Variable | 作用域 | 说明 | 默认 |
| --- | --- | --- | --- |
| `PRODUCTION_DEPLOY_ENABLED` | repository 或 production | push main 自动部署开关；**必须显式等于 `true`** 才启用；缺失/空/其他值一律关闭 | 未设置（关闭） |
| `PUBLIC_BASE_URL` | production | 生产公网地址，用于部署后冒烟 | 必须配置 |
| `PREVIEW_BASE_URL` | preview | Preview 安全通道地址，**必须为 `https://`**（SSH 隧道/VPN/HTTPS 反代端点）；配置后才执行公网冒烟；明文 HTTP 会被预检拒绝 | 可选 |
| `DEPLOY_SITE_BASE` | repository | 服务器站点根目录 | `/var/www/chemkinetics-studio` |

示例：

- production：`PUBLIC_BASE_URL=https://chem.example.org`
- preview：`PREVIEW_BASE_URL=https://preview.example.org`（必须 HTTPS 或等价安全通道）
- `PRODUCTION_DEPLOY_ENABLED` 在首次人工部署与服务器验收完成前保持未设置；用户明确授权后才设为 `true`。

## 4. 触发与凭据的对应关系

| workflow | 触发 | 运行所用 workflow 定义 | 可读取 Secrets 的 job |
| --- | --- | --- | --- |
| `deploy-production.yml` | push main（门控变量为 `true`）/ 在 main 上 dispatch + `DEPLOY-PRODUCTION` | main | 仅 `deploy`（`environment: production`） |
| `deploy-preview.yml` | 在 main 上 dispatch + `DEPLOY-PREVIEW`，输入分支/SHA | main | 仅 `deploy`（`environment: preview`） |
| `deploy-rollback.yml` | 在 main 上 dispatch + `ROLLBACK` | main | `rollback`（目标 Environment） |
| `infra-deploy-selftest.yml` | PR/push main（路径 `deploy/**`）/ dispatch | 触发分支 | **无**（无 Environment、无 Secrets） |

Preview 的分支只是源码输入：build job 按冻结 SHA checkout，但 workflow 逻辑始终来自 main。dev 分支修改自己的 workflow 文件不会影响 main 上运行的部署逻辑。

resolve job 的 `fetch-depth: 0` 已包含全部 origin 分支，因此不再执行额外认证 `git fetch`；checkout 使用 job 级、`contents: read` 的 `GITHUB_TOKEN` 且不持久化，token 不会进入后续步骤或被构建的开发分支代码使用。若未来必须额外 fetch，只能在该 resolve job 内使用受控只读凭据，不得输出或持久化。

## 5. 服务器侧对应配置（非 GitHub Secret）

- `/etc/chemkinetics-studio/deploy.conf`（root:root, 0644，不含凭据）：`DEPLOY_USER_PRODUCTION`、`DEPLOY_USER_PREVIEW`、`SITE_BASE`、`KEEP_RELEASES`、`LOCK_TIMEOUT`、`SMOKE_URL_PRODUCTION`、`SMOKE_URL_PREVIEW=http://127.0.0.1:18081`。
- `/etc/nginx/chemkinetics-preview.htpasswd`（root:nginx 组, 0640）：`htpasswd -B` 生成；内容不进仓库。
- `/var/lib/ckdeploy-prod/.ssh/authorized_keys` 与 `/var/lib/ckdeploy-prev/.ssh/authorized_keys`：分别只放对应 Environment 的 CI 公钥，带 `no-agent-forwarding,no-port-forwarding,no-x11-forwarding`；可固定出口 IP 时加 `from=`。
- `/var/www/chemkinetics-studio/<env>`：750，属主为对应部署账户，组为 `www-data`/`nginx`；两账户互相不可遍历。脚本在取锁前校验登录账户与目录属主，不匹配即拒绝。

## 6. 轮换与撤销

- 私钥泄露：服务器删除对应 `authorized_keys` 行 → 更新该 Environment Secret → 重新生成部署。两个环境的密钥独立轮换。
- Preview 密码轮换：更新 htpasswd 与 `PREVIEW_AUTH_PASSWORD`，重跑冒烟。
- 人员变动：移除 Environment 访问权限、部署 key 与服务器账号；两个部署账户分别处理。
- 每次轮换后确认旧凭据已失效，并检查 Actions 日志无凭据回显。

## 7. 禁止事项

- 禁止把私钥/密码写入仓库、构建产物、`version.json`、日志、README、Issue。
- 禁止在聊天中索要或粘贴密码/私钥；由管理员直接在 GitHub/服务器录入。
- 禁止 root 登录供 Actions 使用。
- 禁止两个 Environment 共用同一部署账号或同一把私钥并宣称“已隔离”；不同 key 共用账户不构成隔离。
- 禁止把 `version.json` 当作构建可信证明或代码审查的替代品。
- 禁止 `StrictHostKeyChecking=no`，禁止未核对指纹的 `ssh-keyscan` 结果。
- 禁止以仓库级 Secrets 替代 Environment Secrets，除非按第 1 节降级方案并书面披露。