# 线上部署记录 · ide.nanyuai.top（v0.0.3）

> **文档版本**：v0.0.3　|　**状态**：已上线运行　|　**更新**：2026-12-17　|　**对应发布**：v0.0.3

> 本文不含任何密钥/密码明文。生产密钥仅位于服务器 `/opt/cloudcode/repo/09_工程化与CI_CD/01_docker/.env.prod`（权限 600）。

## 1. 资源清单

| 项 | 值 |
|---|---|
| 云厂商 / 账号 | 阿里云（RAM 用户 `nanyu`，主账号 ID `1286587815261634`） |
| 地域 / 实例 | `us-east-1`（美国东部）`i-0xi75dgk8dc1scxuwx7x`，规格 `ecs.e-c1m1.large`（2 vCPU / 2 GB），Ubuntu 24.04.5，公网 `8.221.110.22` |
| 域名 | `ide.nanyuai.top`（A 记录 → `8.221.110.22`，TTL 600，阿里云云解析；RecordId `2133367385292847104`） |
| HTTPS | Let's Encrypt，`/etc/letsencrypt/live/ide.nanyuai.top/`（有效期至 2027-03-17；certbot 位于 `/opt/qicaitong-certbot/bin/certbot`） |
| 入口 | Nginx（宿主机）/etc/nginx/conf.d/cloudcode-ide.conf：80→HTTPS 308；443 反代 `127.0.0.1:8000`；`/ws/` Upgrade；`/api/v1/ai/chat` 关闭缓冲；`client_max_body_size 12m` |
| 部署目录 | `/opt/cloudcode/repo`（仅部署所需子集：后端 `app/`+`pyproject/uv.lock`、前端 `dist`、`09_工程化与CI_CD/01_docker`） |
| 数据目录 | `/opt/cloudcode/data`（属主 10001:10001，与容器内路径一致，供 Docker 沙箱按同路径挂载） |
| 密钥文件 | `.env.prod`（含 `POSTGRES_PASSWORD`、`JWT_SECRET`、`AI_API_KEY`＝OpenCodeGo `oc_sk_…`，`chmod 600`） |
| 管理账号 | `admin@nanyuai.top`（线上注册；密码不在仓库记录，见交付消息；可自行在登录页注册新账号） |

> 同机还有「器材通（qicaitong）」测试栈（独立容器/网络/端口 18469/18468/18471 等），CloudCode 使用独立 compose 项目 `cloudcode`、独立网络与卷，未改动其容器与配置；仅在宿主机 Nginx 新增 `cloudcode-ide.conf`。

## 2. 运行拓扑

```text
浏览器 ──HTTPS(443)──> 宿主机 Nginx (cloudcode-ide.conf)
                         ├─ /                → 127.0.0.1:8000 (cloudcode-backend-1)
                         ├─ /api/v1/ai/chat  → 同上（SSE 不缓冲）
                         └─ /ws/             → 同上（WebSocket Upgrade）
cloudcode-backend-1（容器, python:3.13-slim, uid 10001, group_add docker GID=111）
   ├─ PostgreSQL 16   cloudcode-postgres-1（独立 volume cloudcode_pg_data，shared_buffers=64MB）
   ├─ Redis 7.2       cloudcode-redis-1（maxmemory=64mb，AOF）
   ├─ 前端静态         /app/frontend_dist（镜像内置，v0.0.3 dist）
   └─ Docker SDK ──> /var/run/docker.sock ──> 每工作区沙箱容器 cloudcode-ws-{workspace_id}
                                              镜像 cloudcode-sandbox:latest（非 root sandbox 用户，2C/2G/256PIDs，cap_drop=ALL）
```

资源实测（2026-12-17）：内存 total 1740MB / used ≈1080MB / available ≈650MB，swap 3GB 未使用；磁盘剩余约 20GB。

## 3. 部署/更新命令（已实际执行流程）

```bash
# 本地构建前端（UNC 盘无法直接 vite build 时在本地盘构建后拷回）
# 打包部署子集（约 3.2MB）
tar czf v003-update.tar.gz -C <repo> --exclude='__pycache__' --exclude='*.pyc' \
  "03_业务服务集群/01_core_api/app" "01_客户端多端/01_web/dist" "09_工程化与CI_CD/01_docker"
scp -i <deploy_key> v003-update.tar.gz root@8.221.110.22:/opt/cloudcode/repo/
ssh -i <deploy_key> root@8.221.110.22 '
  cd /opt/cloudcode/repo && tar xzf v003-update.tar.gz
  docker compose -f 09_工程化与CI_CD/01_docker/docker-compose.yml \
    --env-file 09_工程化与CI_CD/01_docker/.env.prod -p cloudcode up -d --build backend'
```

首次部署另需：

```bash
# 沙箱镜像
docker build -f 09_工程化与CI_CD/01_docker/sandbox.Dockerfile -t cloudcode-sandbox:latest /opt/cloudcode/repo
# 启动全栈
docker compose -f .../docker-compose.yml --env-file .../.env.prod -p cloudcode up -d --build
```

运维常用：

```bash
C="docker compose -f /opt/cloudcode/repo/09_工程化与CI_CD/01_docker/docker-compose.yml --env-file /opt/cloudcode/repo/09_工程化与CI_CD/01_docker/.env.prod -p cloudcode"
$C ps; $C logs --tail=100 backend; $C restart backend
docker ps --filter name=cloudcode-ws-            # 沙箱容器
docker logs cloudcode-backend-1 --tail 50
nginx -t && systemctl reload nginx
tail -50 /var/log/nginx/cloudcode.error.log
```

## 4. 线上验收记录

| 检查 | 结果 |
|---|---|
| `GET https://ide.nanyuai.top/api/v1/health` | `{"status":"ok","version":"0.0.3"}`，TLS 校验通过（`ssl_verify_result=0`），本地直连约 1.6s |
| `/api/v1/system/status` | `env=production`；`database=postgresql`；`cache=redis`；`sandbox=docker`；`ai.mode=live`、`provider=opencodego`、`model=deepseek-v4.1-flash`；`demo_account=null` |
| 账号 | 注册 `admin@nanyuai.top` 201，自动创建默认工作区（Docker 沙箱） |
| OpenCodeGo | `/ai/models` 37 个；`/ai/test` 200 `reply=OK`（境外直连约 0.5–2.4s）；`/ai/chat` SSE `meta.mode=live` 回复正常 |
| 沙箱容器 | `cloudcode-ws-*` 已启动，容器内 `whoami=sandbox`、`/workspace` 有 `main.py/README.md`、Python 3.13.18 / Node 20.19.2 / gcc 14.2 |
| 终端 WebSocket | 容器内直连 `ws://127.0.0.1:8000/ws/terminal/{id}`：`ready.provider=docker`；执行 `echo cloudcode-prod-ok && python main.py && whoami && pwd` 输出 `cloudcode-prod-ok / Hello, CloudCode! / fib(10)=[...] / sandbox / /workspace`，`exit.code=0` |
| 浏览器 E2E（无头 Chrome，公网） | 登录页 → 真实表单登录 → 仪表盘（PostgreSQL/Redis/Docker 运行环境四格）→ 工作区 → IDE（Monaco 打开 `main.py`、Docker 沙箱状态、AI 服务端模型 `deepseek-v4.1-flash`）→ AI 设置（预设 5 项、OpenCodeGo 自动填充、测试连接 `连接成功 · 495 ms · 回复：OK`）→ 发送消息得真实回复「线上可用」；console 0 错误 |

## 5. 已知注意事项

1. 本机为 2GB 内存共享测试机，已对 PG/Redis/backend 加 `mem_limit`；不要在同机再叠加构建 Docker 大镜像，构建最好放在低峰或换机。
2. 重新部署前端务必重建 backend 镜像（dist 在镜像内），并保持 `.env.prod` 的 `CLOUDCODE_DATA_DIR` 与挂载路径一致。
3. 证书续期沿用机器现有 certbot 机制；如续期失败可手动：`/opt/qicaitong-certbot/bin/certbot renew --cert-name ide.nanyuai.top --deploy-hook "systemctl reload nginx"`。
4. 线上注册开放，限流（登录 30/分、注册 20/分、AI 30/分、AI 测试 20/分）由应用网关在 Redis 中计数；未开邮件验证。
5. 域名 `nanyuai.top` 其他解析记录（`qicaitong`、`yiwangtong` 等）保持原样；变更解析请用精确 `RR` 参数并核对 RecordId。
