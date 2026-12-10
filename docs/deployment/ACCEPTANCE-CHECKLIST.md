# 验收清单（候选方案，I2-R）

状态：本地 Windows 可执行部分已完成；Linux 原生层、服务器侧未执行；GitHub Actions 仅 build job 成功，deploy job skipped（未部署）。本文件不构成任何部署成功声明。

图例：PASS = 本轮实际运行并观察到结果；NOT RUN = 未执行（不得记为通过）；SKIP = 环境缺少依赖而跳过；N/A = 不适用。

## A. 脚本与配置静态检查

| 项目 | 状态 | 证据 |
| --- | --- | --- |
| 6 个服务器脚本 `bash -n` | PASS | lib/deploy/rollback/prune/smoke/init 全部通过 |
| 3 个本地验证脚本 `bash -n` | PASS | simulate-deploy / check-real-dist / shim |
| 1 个 Linux 集成测试 `bash -n` | PASS | `tests/linux-integration.sh` |
| `static-server-sim.mjs` 语法 | PASS | `node --check` |
| 4 个 workflow YAML 解析 | PASS | js-yaml 解析成功：production/preview/rollback/selftest |
| Production push 部署需 `PRODUCTION_DEPLOY_ENABLED == 'true'` | PASS | workflow `if` 结构检查；缺失/空/非 `true` 不启动 |
| Production 人工触发需 `DEPLOY-PRODUCTION` | PASS | workflow `if` 结构检查 |
| Preview/rollback 仅 main 上可执行 | PASS | job 级 `if: github.ref == 'refs/heads/main'` |
| Preview 拒绝 `refs/pull/*`、不可达提交、异常 ref 字符 | PASS | resolve job 白名单与可达性检查 |
| build job 无 Secrets、`persist-credentials: false`、`contents: read` | PASS | 结构检查 |
| 制品与 commit/run 绑定（artifact 名 + version.json 校验） | PASS | 结构检查；`version.json` 仅作一致性校验，不作为构建可信证明 |
| 用户输入不直接拼入 shell：参数白名单 + 引号；不可信表达式一律经 `env` 传入 | PASS | 三个 workflow 的全部 `run` 块；rollback Summary 亦不例外 |
| resolve job 不执行额外认证 fetch；`fetch-depth: 0` 已含全部 origin 分支 | PASS | 结构检查（F1） |
| `PREVIEW_BASE_URL` 仅接受 `https://` | PASS | preview 预检（F2） |
| 公网冒烟失败不直接删除 `current`，使用服务器端受锁恢复事务 | PASS | workflow → `rollback-release.sh --recover-failed`（F4） |
| 每环境独立部署账户 + 750 目录 + 脚本内属主/登录账户校验 | PASS（代码）/ NOT RUN（服务器） | init-server/lib/deploy/rollback/prune（F5）；真实账户需服务器验收 |
| 凭据泄漏静态扫描（私钥/密码/token 模式） | PASS | 候选包无命中（见报告 C 节） |
| Nginx 配置语法（`nginx -t`） | NOT RUN（Windows） | 无 nginx 二进制；由 Linux 自测 workflow 覆盖 |
| GitHub Actions 实际运行 | PASS（build）/ SKIP（deploy） | Deploy Production：Build and verify job 成功；Deploy to production server job skipped；未观察到实际生产部署 |

## B. 部署与可靠性模拟（本地 Windows，真实服务器脚本 + 静态服务器近似 Nginx）

`validation/simulate-deploy.sh`：20 组，全部 PASS，末尾输出 `[sim][PASS] deployment simulation completed with no failures`。

| 组 | 场景 | 状态 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 首次部署 | PASS | current 建立、manifest、shared 仅原生资源 |
| 2 | 二次部署 | PASS | 旧资源经 shared 回退、无递归继承 |
| 3 | 回滚 | PASS | 回到上一成功版本 |
| 4 | 预检失败 | PASS | current 不变、incoming 保留 |
| 5 | 切换后冒烟失败 | PASS | 自动切回、release/manifest 删除、history reverted |
| 6 | 缺少 version.json | PASS | 拒绝、线上不变 |
| 7 | Preview 首部署失败 | PASS | 无 current、不发布 |
| 8 | Preview 与 Production 独立 + Basic Auth | PASS | 公网 401、正确凭据 200、资源同样受保护、Production 无认证 |
| 9 | 保留策略 keep=2 | PASS | 旧资源按窗口 404 |
| 10 | 10 次连续部署 keep=3 | PASS | 恰好 3 releases / 3 manifests / 12 shared（有界） |
| 11 | 同 SHA 重复部署 | PASS | `ALREADY_DEPLOYED`、history 不增长、incoming 清理 |
| 12 | 已上传未发布 | PASS | current 不变；随后部署成功 |
| 13 | 冒烟失败后同 SHA 重试 | PASS | 删除残留后重新部署成功 |
| 14 | incoming 含 FIFO | PASS | 拒绝、线上不变 |
| 15 | 非法 ID / 环境名 | PASS | 拒绝 |
| 16 | dangling current | PASS | 拒绝并提示、可恢复 |
| 17 | history 路径为目录 | PASS | 预检失败、线上不变 |
| 18 | 并发 deploy + deploy | PASS | 两者均退出 0，串行成功，版本与 current 一致 |
| 19 | 并发 deploy + prune | PASS | 无死锁，保留有界 |
| 20 | 并发 rollback + prune | PASS | 无死锁，保留有界 |

说明：Windows 下无原生符号链接语义，模拟使用 `validation/shim/*` 指针文件替代 `ln/mv/readlink`。**该结果不作为 Linux 验收**。

## C. 真实构建产物 HTTP 契约（本地）

`validation/check-real-dist.sh` 对仓库 `dist/` 副本（未修改仓库）执行真实 `smoke-check.sh`：

| 检查 | 状态 | 证据 |
| --- | --- | --- |
| `/version.json` 200、字段正确、`no-store` | PASS | 23/23 检查通过 |
| `/`、`/analysis`、`/comparison`、`/design` 直连 200 且含应用根 | PASS | 同上 |
| `/index.html` `no-store` | PASS | 同上 |
| entry/css/bootstrap worker/sampling worker 200 + MIME + `immutable` | PASS | 真实哈希文件名 |
| 不存在的 `/assets/*` 返回 404，不回退 index.html | PASS | 同上 |

## D. 浏览器功能冒烟（历史轮次结果，本轮部署改动不影响前端产物）

来源：Stage E/S6 轮次的真实 Chromium 验收（`vite preview` 提供真实 `dist/`）。本轮只改候选部署包，未改前端源码与构建配置。

| 项目 | 状态 |
| --- | --- |
| 首页、三条路由直达与刷新 | PASS |
| 模型列表 4 个 | PASS |
| CSV 导入 / 一键演示 | PASS |
| 拟合、Bootstrap Worker、Sampling Worker | PASS |
| 数据集/拟合/残差/采样 JSON/CSV 导出 | PASS |
| 操作系统级下载落盘 | NOT RUN |
| 通过 Nginx 提供页面 | NOT RUN |
| 服务器上 Worker 真实执行 | NOT RUN |

## E. Linux 原生集成测试（R06）

`deploy/tests/linux-integration.sh` + `.github/workflows/infra-deploy-selftest.yml` 已交付。

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 本机运行 Linux 层 | NOT RUN | 当前为 Windows；无 `flock`/`nginx`；按规则不得以 shim 冒充 |
| GitHub 托管 Ubuntu runner 运行 | NOT RUN | workflow 已入库，尚未配置/运行；配置后由 `infra-deploy-selftest` 执行 |
| 原生 `ln -s` / `mv -Tf` 原子切换 | 代码已覆盖 | 300 次切换期间读取 current 不得出现空窗 |
| 原生 `flock` 串行化（deploy/deploy、deploy/rollback、deploy/prune） | 代码已覆盖 | 并发进程均需退出 0 且状态一致 |
| `nginx -t` + 真实 HTTP 契约 | 代码已覆盖 | 候选配置仅重写临时路径/回环端口/htpasswd 路径 |
| Preview 401/200、资源同样受保护、18081 冒烟免认证 | 代码已覆盖 | 真实 Nginx Basic Auth |
| 10 次连续部署有界保留 | 代码已覆盖 | 3 releases / 3 manifests / 15 shared |
| 公网冒烟失败恢复事务（F4） | 代码已覆盖 | 并发已推进 → NOT_APPLICABLE；上一版存在 → 恢复；上一版已 prune → 回退到其它成功版；首次部署 → 锁内丢弃；与并发部署竞态 |
| 失败注入（smoke 失败、FIFO、符号链接、dangling current、history 目录） | 代码已覆盖 | 与 B 节语义一致 |

执行计划（配置完成后）：

1. 确认白名单文件已入库（含 `deploy/tests/linux-integration.sh` 与 `.github/workflows/infra-deploy-selftest.yml`）；
2. 在 GitHub 配置 Environment/Secrets 后运行 `Infra deploy self-test (Linux)`，runner 内安装/使用 nginx，`REQUIRE_NGINX=1` 强制 HTTP 层；
3. 把 workflow 日志与 `[linux][PASS]` 汇总回填本表；
4. 若失败，按日志修复候选包后重跑，不得跳步。

## F. 服务器侧验收（授权后执行，未执行）

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 独立站点与独立目录 | NOT RUN | 需服务器 |
| 两个独立部署账户与 750 目录互相不可遍历 | NOT RUN | 需服务器；代码侧 `ck_assert_env_owner` 已就绪 |
| Environment Deployment branches = main 实际生效 | NOT RUN | 需 GitHub 设置后验证 dev 分支无法取得 Secrets |
| `version.json` commitSha 与发布一致 | NOT RUN | 需服务器 |
| Worker 文件从服务器加载并执行 | NOT RUN | 需服务器 |
| MIME / 缓存头 / 安全头由 Nginx 实际返回 | NOT RUN | 需服务器 |
| 直连与刷新无 404（Nginx SPA 回退） | NOT RUN | 需服务器 |
| Preview 8081 认证、18081 仅回环、隧道/HTTPS 通道 | NOT RUN | 需服务器 |
| Preview 更新不影响 Production，反之亦然 | NOT RUN | 需服务器 |
| 两环境独立回滚 | NOT RUN | 需服务器 |
| 上传/构建失败不破坏当前站点 | NOT RUN | 需服务器 |
| 10 次真实部署磁盘占用有界 | NOT RUN | 需服务器 |
| 公网 HTTPS/子域名方案 | NOT RUN | 需实际环境信息 |

## G. 结论

- 本地 Windows 可执行部分：A/B/C 全部 PASS；Linux 层与服务器层全部 NOT RUN。
- Windows shim 结果只用于快速反馈，**不得**作为 Linux 原子切换、flock 或 Nginx 的验收证据。
- 下一步：配置 Environment/Secrets 后先跑 `infra-deploy-selftest` 取得 Linux 证据，再在授权服务器上按 SERVER-OPERATIONS.md 执行并逐项回填 E/F 节。
