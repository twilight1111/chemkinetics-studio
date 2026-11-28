# 服务器操作手册（协作者执行，I2-R）

目标：在一台 Linux 服务器上建立两个互不影响的静态站点。以下命令需要 root 或 sudo；部署账号本身**不需要** sudo。

## 0. 前置条件（人工确认，不由脚本安装）

- Linux（Debian/Ubuntu 或 RHEL 系），systemd；
- `nginx`、`curl`、`rsync`、`openssh-server`、`apache2-utils`（htpasswd）已安装；
- 服务器可被 GitHub Actions runner 通过 SSH 访问（公司网络需放行）；
- 明确是否已有其他 Nginx 站点/反代，避免端口与 `default_server` 冲突；
- Preview 安全通道已确定：SSH 隧道、VPN 或 HTTPS 反代（**不能**直接公网暴露 8081）。

```bash
nginx -v
curl --version | head -n1
rsync --version | head -n1
command -v htpasswd
command -v flock
```

## 1. 上传候选包并初始化

把本目录（`nginx/`、`server/`、`workflows/`、`tests/`、`docs/`）上传到服务器临时目录，例如 `/root/infra-01-deployment`。

```bash
sudo bash /root/infra-01-deployment/server/init-server.sh
```

该脚本会：

- 创建两个系统用户/组：`ckdeploy-prod`（生产）与 `ckdeploy-prev`（预览），均无密码，home 在 `/var/lib/<user>`；
- 创建 `/var/www/chemkinetics-studio/{production,preview}/{releases,incoming,manifests,shared}`；两个环境目录为 **750**，属主为各自部署账户，组为 Web 服务器组（自动检测 `www-data`/`nginx`，可用 `WEB_GROUP=` 指定）；
- 把 `lib.sh` 与部署脚本安装到 `/opt/chemkinetics-studio/bin`（root 所有，部署用户只读执行）；
- 写入 `/etc/chemkinetics-studio/deploy.conf`（若不存在；含 `DEPLOY_USER_PRODUCTION`、`DEPLOY_USER_PREVIEW`、`LOCK_TIMEOUT=600`、`SMOKE_URL_PREVIEW=http://127.0.0.1:18081`；root:root 0644，不含凭据）；
- **不**安装软件、不修改防火墙、不碰其他站点。

若确实只能使用一个账户，可设置 `DEPLOY_USER=<account>`；脚本会明确警告这**不构成**账户隔离，仅目录权限仍勉强分隔。

安装 Nginx 站点配置（首次）：

```bash
sudo bash /root/infra-01-deployment/server/init-server.sh --with-nginx
sudo nginx -t && sudo systemctl reload nginx
```

或 `--with-nginx --reload`。该步骤同时安装：

- `/etc/nginx/conf.d/chemkinetics-production.conf`
- `/etc/nginx/conf.d/chemkinetics-preview.conf`
- `/etc/nginx/snippets/chemkinetics-preview-locations.conf`（Preview 共享 location，必须安装，否则 `nginx -t` 失败）

已有同名文件默认不覆盖；确认后加 `--force-configs`。

## 2. 配置部署公钥（每环境一套）

为两个环境各生成一把专用密钥（管理员本地执行，不提交仓库）：

```bash
ssh-keygen -t ed25519 -C "chemkinetics-deploy-production" -f chemkinetics_deploy_prod -N ""
ssh-keygen -t ed25519 -C "chemkinetics-deploy-preview"    -f chemkinetics_deploy_prev -N ""
```

分别写入对应账户（禁止把同一把公钥放进两个账户）：

```bash
sudo -u ckdeploy-prod tee -a /var/lib/ckdeploy-prod/.ssh/authorized_keys <<'EOF'
no-agent-forwarding,no-port-forwarding,no-x11-forwarding ssh-ed25519 AAAA... chemkinetics-deploy-production
EOF
sudo -u ckdeploy-prev tee -a /var/lib/ckdeploy-prev/.ssh/authorized_keys <<'EOF'
no-agent-forwarding,no-port-forwarding,no-x11-forwarding ssh-ed25519 AAAA... chemkinetics-deploy-preview
EOF
sudo chmod 700 /var/lib/ckdeploy-prod/.ssh /var/lib/ckdeploy-prev/.ssh
sudo chmod 600 /var/lib/ckdeploy-prod/.ssh/authorized_keys /var/lib/ckdeploy-prev/.ssh/authorized_keys
```

私钥写入对应的 GitHub Environment Secret（production / preview 各一套）。主机公钥：

```bash
ssh-keyscan -p <ssh-port> <host>
```

人工核对指纹后写入 `DEPLOY_KNOWN_HOSTS`；**不要**关闭 host key 校验。

## 3. 配置 Preview 认证与安全通道

```bash
sudo htpasswd -B /etc/nginx/chemkinetics-preview.htpasswd <preview-user>
sudo chgrp www-data /etc/nginx/chemkinetics-preview.htpasswd   # RHEL: nginx
sudo chmod 640 /etc/nginx/chemkinetics-preview.htpasswd
sudo nginx -t && sudo systemctl reload nginx
```

同一凭据写入 Environment `preview` 的 `PREVIEW_AUTH_USER` / `PREVIEW_AUTH_PASSWORD`（仅用于 CI 公网冒烟）。

访问方式（三选一，必须保持认证）：

1. **SSH 隧道**：`ssh -L 8081:127.0.0.1:8081 <user>@<host>`，本地浏览器访问 `http://127.0.0.1:8081`（仍需 Basic Auth 凭据）；
2. **VPN/内网**：只让受控网段访问服务器 8081；
3. **HTTPS 反代**：启用 `chemkinetics-preview.conf` 末尾的 8443 模板，证书与域名就绪后取消注释；反代只转发 8081，**绝不能**转发 18081。

`127.0.0.1:8081` 没有 localhost 免认证：任何请求都必须带凭据。`127.0.0.1:18081` 仅回环、无认证，专供 `smoke-check.sh`，不得映射到公网或反代。

## 4. 防火墙与端口

- Production：对外 `8080`。
- Preview：`8081` 与 `18081` 都只监听 `127.0.0.1`，**不要**在防火墙或云安全组开放；外部通过隧道/VPN/HTTPS 反代进入。
- 更推荐：独立子域名 + HTTPS（443），保留认证。
- 不要改动与本项目无关的防火墙规则、现有站点与证书。
- CI 公网冒烟的 `PUBLIC_BASE_URL`（Production）与 `PREVIEW_BASE_URL`（Preview，可选）必须指向实际可访问的安全地址；**Preview 必须是 `https://`**（反代或隧道端点），明文公网 HTTP 不被 workflow 接受。

## 5. 首次部署（门控默认关闭）

1. GitHub 创建 `production` / `preview` Environments：
   - **Deployment branches 仅允许 `main`**；
   - 录入 Environment Secrets/Variables（见 SECRETS.md）；
   - `PRODUCTION_DEPLOY_ENABLED` **保持未设置**。
2. 手动触发 `Deploy Production`（在 main 上），输入 `DEPLOY-PRODUCTION`，确认：
   - build 的 lint/test/build 全绿；
   - deploy 的 `preflight → artifact 校验 → upload → verify → deploy-release.sh → public smoke` 全绿；
   - `curl <PUBLIC_BASE_URL>/version.json` 的 `commitSha` 等于本次 main SHA；
   - 输出含精确的 `DEPLOYED_RELEASE=<sha>`。
3. 手动触发 `Deploy Preview`，输入分支名与 `DEPLOY-PREVIEW`，确认：
   - 经安全通道访问需要认证（未带凭据 401，正确凭据 200）；
   - `version.json` 的 `environment=preview`、`sourceRef` 为指定分支；
   - Production 的 `current` 与 `version.json` 完全未变。
4. 服务器验收通过并取得用户明确授权后，才设置 `PRODUCTION_DEPLOY_ENABLED=true`，启用 push main 自动发布。

## 6. 日常操作

### 查看状态

```bash
readlink -f /var/www/chemkinetics-studio/production/current
readlink -f /var/www/chemkinetics-studio/preview/current
cat /var/www/chemkinetics-studio/production/deploy-history.log
curl -s http://127.0.0.1:8080/version.json
```

### 手动回滚

```bash
sudo -u ckdeploy-prod /opt/chemkinetics-studio/bin/rollback-release.sh production
sudo -u ckdeploy-prev /opt/chemkinetics-studio/bin/rollback-release.sh preview <40-hex-sha>
```

只接受历史中成功部署过且目录存在的 release；切换后冒烟失败会自动切回原发布。脚本与部署共用同一把环境锁。GitHub 侧使用 `Rollback Deployment`（要求 main + `ROLLBACK`）。

### 公网冒烟失败后的恢复（CI 自动执行）

CI 不会直接删除 `current`，而是调用同一把锁内的恢复事务：

```bash
sudo -u ckdeploy-prod /opt/chemkinetics-studio/bin/rollback-release.sh production --recover-failed <failed-sha> <previous-sha|none>
```

- `current` 已指向别的发布 → 输出 `RECOVERY_NOT_APPLICABLE=current:<sha>`，不做任何修改；
- 上一版存在 → 输出 `ROLLED_BACK_TO=<sha>`；
- 首次部署失败 → 输出 `DISCARDED_CURRENT=<sha>`，无需人工 `rm`。
- 同一环境的手工操作也应使用上述模式，不要绕过锁直接改 `current`。

### 手动冒烟

```bash
/opt/chemkinetics-studio/bin/smoke-check.sh http://127.0.0.1:8080 <sha> production
/opt/chemkinetics-studio/bin/smoke-check.sh http://127.0.0.1:18081 <sha> preview
```

Preview 的认证冒烟（从服务器本机经隧道端点）才使用 8081 并设置 `SMOKE_AUTH_USER` / `SMOKE_AUTH_PASS`。

### 保留策略、兼容池与磁盘

- 默认保留 5 个成功发布（`KEEP_RELEASES`）；活动发布永不删除。
- 每个发布有 `<env>/manifests/<sha>.manifest`（原生资源 sha256）。
- `<env>/shared/assets/` 是有界兼容池，只含保留窗口内成功发布的原生资源；同名不同内容会拒绝部署。
- 手动清理（需与部署串行，脚本自动加锁）：

```bash
sudo -u ckdeploy-prod /opt/chemkinetics-studio/bin/prune-releases.sh production 5
sudo -u ckdeploy-prev /opt/chemkinetics-studio/bin/prune-releases.sh preview 5
```

- `incoming/` 中预检失败的残留不参与发布，可人工清理：

```bash
find /var/www/chemkinetics-studio/*/incoming -mindepth 1 -maxdepth 1 -type d -mtime +2 -print
# 确认后删除
```

## 7. 日志与排障

| 位置 | 内容 |
| --- | --- |
| `/var/log/nginx/chemkinetics-production.*.log` | 生产访问/错误 |
| `/var/log/nginx/chemkinetics-preview.*.log` | 预览访问/错误（8081 与 18081 分开） |
| `.../<env>/deploy-history.log` | 部署/回滚结果 |
| GitHub Actions 运行日志 | 上传、激活、公网冒烟 |

常见问题：

- **401/403（Preview）**：htpasswd 未配置或凭据不匹配。18081 冒烟应通过；8081 必须 401/正确凭据 200。
- **新版页面 404 资源**：确认资源是否属于本发布原生文件、是否仍在保留窗口内；检查 `manifests/` 与 `shared/`；不要用 `cp -an` 手工继承。CDN/反代缓存 `index.html` 也会导致旧索引。
- **`current` 指向不存在目录**：部署脚本会拒绝并提示。先确认目标 release 存在，再执行 `rollback-release.sh` 或重新部署；不要手工 `rm`。
- **部署脚本权限错误**：脚本属主 root、模式 755；各自账户对 `$SITE_BASE/<env>` 可写、对 `/etc/chemkinetics-studio` 只读。若出现 “must be operated by …” 或 “owned by …, expected …”，说明登录账户与目标环境不匹配（这正是隔离生效），不要用 `sudo -u` 绕过。
- **Nginx 403/404 但文件存在**：检查 `<env>` 是否为 750 且组是 `www-data`/`nginx`；`WEB_GROUP` 设置错误时重跑 `init-server.sh`。
- **`flock` 超时**：另一个部署/回滚/prune 正在运行（`LOCK_TIMEOUT=600`）；检查进程，不要删除 `.deploy.lock`。
- **SSH 主机校验失败**：重新核对指纹并更新 `DEPLOY_KNOWN_HOSTS`（非 22 端口用 `[host]:port`）。

## 8. Linux 自测（无需服务器）

正式入库后，`.github/workflows/infra-deploy-selftest.yml` 会在 Ubuntu runner 上运行 `deploy/tests/linux-integration.sh`（无 Secrets、无 Environment、临时目录与回环端口）。本地 Linux 也可直接运行：

```bash
sudo apt-get install -y nginx   # 或使用已有 nginx
bash deploy/tests/linux-integration.sh
```

`REQUIRE_NGINX=1` 可在缺少 nginx 时强制失败。Windows shim 结果不作为 Linux 验收。

## 9. 禁止操作

- 不要用 root 账号作为 `DEPLOY_USER`；不要两个环境共用同一部署账户还声称已隔离；
- 不要在服务器运行 `npm`/Vite dev server；
- 不要手工修改 `releases/<sha>` 内文件（发布不可变）；
- 不要 `rm -rf` 整个站点根目录或 `current` 指向的目录；公网冒烟失败的恢复必须使用 `--recover-failed` 事务，不要手工删除 `current`；
- 不要删除 `.deploy.lock` 或绕过锁执行部署/回滚/prune；
- 不要把 8081/18081 映射到公网；18081 不得出现在任何反代配置中；
- 不要为图省事设置 `chmod -R 777`；
- 不要改动无关站点、证书、防火墙与全局 Nginx 配置。