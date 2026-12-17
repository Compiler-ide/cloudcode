# Changelog

格式遵循 Keep a Changelog 的简化版；版本号遵循 `VERSION` 规则（预览版 v0.0.x / 测试版 v0.1.x / 正式版 v1.x）。

## [v0.0.7] — 2026-12-17 — 上线工程基线（Alembic / SSE 断线续传 / 压测）

### 新增
- **Alembic 正式数据库迁移**（`alembic 1.20.1`，MIT）
  - `alembic.ini`（纯 ASCII，规避 Windows configparser 按 GBK 读 UTF-8 注释报错）、`migrations/env.py`（异步引擎 + `Base.metadata` + SQLite batch）、`migrations/versions/3c57010feb7a_initial_schema_v0_0_7.py`（7 表 + 索引/唯一约束基线）
  - `app/db.py:init_db()` 改为启动自动 `upgrade head`（worker 线程执行）；旧库（有表无 `alembic_version`）先补 `conversations.updated_at` 再 `stamp head`；已在 head 时快速路径跳过迁移；移除 `create_all` + PRAGMA 手改列
  - `backend.Dockerfile` 复制 `alembic.ini` 与 `migrations/`
  - 新增 `tests/test_migrations.py`（2 项：建表/索引/唯一约束/版本记录/幂等/downgrade base/`init_db` 幂等）
- **SSE 断线续传（Last-Event-ID）**
  - `SyncHub`：每账号 256 条事件环形缓冲（`MAX_REPLAY_EVENTS`）、`latest_seq()` / `replay()`、`instance_id`（重启检测）、SSE 帧带 `id: <seq>` 行
  - `routers/sync.py`：`Last-Event-ID` 头 / `?last_event_id=` 解析；`connected` 增加 `latest_seq`/`instance`/`resumed_count`；连接后先补发遗漏事件（队列中已补发 seq 跳过）
  - Web `src/sync.ts`、手机 `app.js`：`lastSeq`/`serverInstance` 游标、重连带 `last_event_id`、按 seq 去重、实例变化/seq 回退重置
  - 新增 `tests/test_sync.py` 2 项（环形上限与账号隔离、SSE 头续传补发）
- **轻量压测脚本与基线报告**
  - `scripts/loadtest.py`（httpx asyncio，注册/登录/建项目/SSE/读写/树/项目概览；`--users/--duration/--out`）
  - `08_测试与质量/04_performance/02_压测报告_v0.0.7.md` + `loadtest_v0.0.7.json`（6 VU × 8s：581 请求 ≈41 req/s，SSE 文件事件 226，错误 0）
- **文档**：`04_接口契约/07_上线工程基线_v0.0.7.md`；`05_多端同步与设备协议` 追加断线续传章节；路线图/技术来源矩阵（0701/0702/0703）更新

### 验证
- 后端 `uv run python -m pytest` → **46 passed**（42 + test_migrations 2 + test_sync 2）
- Alembic CLI 实测：空库 `alembic upgrade head` → 7 业务表 + alembic_version；`alembic downgrade base` 清空
- 压测：独立 DATA_DIR 启动 uvicorn，`scripts/loadtest.py --users 6 --duration 8` → error_count=0
- 前端 `npx tsc --noEmit` 0 error；`vite build` 成功并更新 `dist/`
- 桌面端 `cargo build --release` 重建（嵌入最新 dist）并验证可启动
- 仓库迁移：本地与远端切换为 SHA-1 仓库 `Compiler-ide/cloudcode`（原 `Compiler-ide/ide` 已删除）

### 已知限制
- SSE 重放缓冲 / SyncHub / Agent 运行缓冲仍为进程内单实例；多实例需 Redis Pub/Sub
- Alembic 基线仅覆盖当前 7 表；后续模型变更必须走 `revision --autogenerate`
- 压测为本机/NAS+SQLite 冒烟基线，不代表 ECS + PG + Redis 生产容量

## [v0.0.6] — 2026-12-17 — 代码智能 / 副驾驶 / 文件历史 / 管理后台 / 跨端 AI 与断线补齐

### 新增
- **副驾驶（本地工具优先，模型兜底）**：`app/routers/copilot.py`（`POST /api/v1/ai/copilot`、`GET /ai/copilot/tools`）
  - 本地只读工具（不调用模型、无需 Key）：`polish_text`、`code_stats`、`count_words`（同时登记进 Agent 工具白名单）
  - 模型动作：`explain / improve / test / refactor / comment / fix`；无 Key 或上游失败时降级为本地规则建议（`mode=offline`）
  - IDE 面包屑新增「统计」「润色」快捷按钮与结果面板（润色可一键应用到编辑器）
- **文件历史与版本回滚（替代 Git 面板的最小实现）**：`app/services/file_history.py`、`app/routers/history.py`
  - 写/删/改名**前**自动保存旧内容快照（`data/workspaces/{id}/.cloudcode_history/`，`.cloudcode_history` 加入忽略名单）
  - 接口：`GET /files/history?path=`、`GET /files/history/{snap_id}`、`GET /files/history/{snap_id}/diff`、`POST /files/restore`（恢复前再存快照 + 广播 `file.updated`）
  - 前端 `HistoryPanel`（活动栏 GitBranch 图标 + 编辑器"历史"按钮）
- **跨端 AI 与断线补齐**
  - 账号级 BYOK 共享（仅进程内存）：`POST/GET /api/v1/sync/ai-settings`；解析顺序 请求头 > 服务端 .env > 账号共享缓存（`services/ai_settings.py:resolve_ai`）；网页端保存 AI 设置时自动上报
  - `/ai/chat` 客户端断开即停止上游且不落库半截回答；新增 `AI_MAX_TOKENS` 配置
  - `DELETE /api/v1/ai/conversations/{id}`；`conversations.updated_at` 轻量列迁移（`db.init_db`）
  - SSE 重连补齐：手机端按 `changes` 游标增量合并 + 重载当前文件；网页端 `onReconnected` 刷新树并重载干净标签
  - 手机端 AI 对话面板（复用 `/ai/chat` SSE，支持停止、自动加载最近会话）
  - `GET /api/v1/agent/runs/{run_id}/events`；AI 面板据 `meta.run_id` 恢复步骤时间线
- **Agent 增强**：同轮多个只读 `tool_call` 批量执行；多端接续管理端 `GET/POST /api/v1/agent/admin/runs`、`/runs/{id}/events|resume`（每用户 20 次）
- **配额与运营**
  - 工作区配额 `WORKSPACE_MAX_FILES=200`、`WORKSPACE_MAX_BYTES=20MB`，超限 413；上传改为先缓冲再校验
  - 管理后台 `GET /api/v1/admin/stats`（`ADMIN_EMAILS` 白名单）+ `01_客户端多端/05_admin/` 页面（`/admin`）
- **部署**：`backend.Dockerfile` 复制 `03_mobile/mobile-web`（`MOBILE_WEB_DIR`）；Compose 增加配额与 `AI_MAX_TOKENS`；Nginx 为 `/api/v1/sync/stream` 关缓冲并长超时、透传 `/mobile`
- **依赖**：前端 `highlight.js`（MIT）用于 AI 面板代码块高亮（已登记技术来源矩阵）
- **桌面端（Tauri 2 壳）可编译 + 可连接服务器**
  - Rust 工具链（1.99.1 msvc）+ Tauri 2.13.1：`cargo check` / `cargo build` / `cargo build --release` 全部通过，产出 `cloudcode-desktop.exe`
  - 修复：`icons/icon.png` RGB → RGBA（Tauri codegen 要求），同步重做 `icon.ico`；`Cargo.toml` 开启 `tauri` 的 `tray-icon` feature（托盘 API 需要）
  - 新增桌面端服务器地址配置：`src/server.ts`（`apiUrl`/`wsUrl`/`isDesktopShell`），`App.tsx` 首次启动「连接 CloudCode 服务器」引导页 + 登录页「切换服务器」；`api.ts`/`sync.ts`/`IdeScreen`/`TerminalPanel` 所有 `fetch` 与 WebSocket 统一走基址解析
  - 后端 `CORS_ORIGINS` 默认放行 Tauri origin（`http://tauri.localhost` / `https://tauri.localhost` / `tauri://localhost`）
  - `02_desktop/README.md` 更新构建与连接服务器说明
- **品牌图标**：深石板黑 `#0F172A` 单色底 + 白色云轮廓/`</>` 图形（源 `00_产品与架构设计/品牌/图标/cloudcode-icon-slate.png`）；同步替换网页端 `public/icon.png` 与 `dist/icon.png`、管理后台、手机端 `icon.png`、桌面端 RGBA `icons/icon.png` + 多尺寸 `icons/icon.ico`；新增手机端 `icon-192.png`/`icon-512.png`（manifest 按尺寸声明）与桌面托盘单色蒙版 `icons/tray.png`（`trayIcon.iconPath` 改指 `icons/tray.png`，适配 `iconAsTemplate`）

### 修复
- `upload` 路由：配额校验前先缓冲全部文件，避免 `UploadFile` 二次读取为空
- `init_db`：旧库缺 `conversations.updated_at` 时自动 `ALTER TABLE` 补齐

### 验证
- 后端 `pytest` → **41 passed**（新增 `tests/test_copilot.py` 8 项 + 多只读工具/共享 AI 测试）
- 前端 `tsc --noEmit` → 0 error；`vite build` 成功（本地产物 93 资源），`dist/` 已更新
- 真实 uvicorn：`/api/v1/health` → `0.0.6`；`/mobile`、`/admin`、`/admin/admin.js` → 200；copilot 本地工具 `mode=local`、无 Key 模型动作 `mode=offline`；`/admin/stats` 返回统计与最近事件

### 已知限制
- 文件历史每文件最多 40 个快照（非 git 提交图）；账号级 BYOK 共享为进程内缓存（多实例需 Redis）
- 管理后台仅统计页；手机端终端仍为单命令执行
- 桌面端已编译通过，但未生成安装包（未装 Tauri CLI）；本地文件夹模式（v0.0.3）仍未实现

## [v0.0.5] — 2026-12-17 — 多端划分 + 账号级跨端同步（浏览器/桌面/手机）+ 开发框架复用规则

### 新增
- **多端划分与对应实现**
  - 浏览器端 `01_客户端多端/01_web`（主端，全功能 IDE + 同步）
  - 手机端 `01_客户端多端/03_mobile/mobile-web`：零构建 H5（`index.html`/`app.js`/`styles.css`/`manifest.webmanifest`/`sw.js`），由后端 `/mobile` 托管；登录、项目列表、文件/变更记录/在线设备、编辑（带版本）、运行（复用终端 WS）、上传、新建
  - 桌面端 `01_客户端多端/02_desktop`（Tauri 2 壳，`src-tauri/`：Cargo.toml / tauri.conf.json / src/main.rs / icons）：加载同一份 `01_web/dist`，原生托盘、关闭到托盘、deep-link `cloudcode://`；本机无 Rust 工具链未编译
  - 共享约定 `01_客户端多端/06_shared/README.md`
- **账号级多端同步（后端）**
  - `app/services/sync.py`：`SyncHub` 账号级事件总线（订阅队列、回显 origin、队列上限、设备在线/超时、心跳）；`file_version()` 内容哈希
  - `app/routers/sync.py`：`GET /api/v1/sync/stream`（SSE，`?token=` 或 Bearer）、`POST /api/v1/sync/presence`、`GET /api/v1/sync/devices|status`、`GET /api/v1/sync/projects`、`GET /api/v1/sync/projects/{id}/changes?since=`（增量）
  - 新表 `project_events`（"项目记录"）：文件写/建/改/删/传、`ai.chat`、`agent.run` 落库；工作区删除时清理
  - 文件写操作广播：`file.updated / created / renamed / deleted / uploaded`；工作区：`workspace.created / renamed / deleted`
  - 文件版本乐观锁：`GET /files/content` 返回 `version`；`PUT /files/content` 支持 `expected_version`，不匹配返回 **409**（含 `current_version`）
  - 所有写请求识别 `X-Device-Id` / `X-Device-Name` 头（`encodeURIComponent` 编码）用于审计与回显抑制
  - 限流：`/sync/presence` 240 次/分
- **多端同步（前端）**
  - `src/device.ts`：设备 ID / 平台识别（web|desktop|mobile）/ 设备名；`src/sync.ts`：SSE 客户端（断线指数退避重连 + 20s 心跳）
  - `IdeScreen`：顶部"同步条"（在线设备列表 + 本机标记）、状态栏"多端同步 · n 台在线"、远端更新提示条、冲突条（载入最新 / 覆盖保存 / 暂不处理）；本地干净自动刷新标签，未保存时提示冲突；文件树随事件自动刷新
  - `Dashboard`：右上角在线端数；工作区卡片显示文件数/变更数/在线端数/最近变更
  - `api.ts`：`X-Device-Id` 自动注入、`readFile` 返回 `version`、`saveFile` 支持 `expectedVersion`
- **开发框架**：`06_开发框架/01_分层开发与工程结构.md` 新增 §7 **技术选型与复用优先（硬规则）**：仓库内可复用 → 开源库/SDK/标准协议 → 平台内置能力 → 才自研；附落库要求、常见误判、示例；§8 多端与同步约定
- **文档**：`04_接口契约/05_多端同步与设备协议_v0.0.5.md`、`openapi_v0.0.5.json`；`02_技术来源矩阵` 增加 0601/0801/同步行

### 修复（同步过程中暴露）
- `services/files.record_file_meta`：同一会话内对同一路径连续记录会触发 `(workspace_id, path)` 唯一约束；改为批量 `DELETE ... + flush`
- `services/files.rename_entry`：工作区根目录下重命名拼出 `"/name"` 被判为绝对路径 400；新增 `_join_rel` 修复
- `routers/files` 删除/改名/上传/创建均加入 `X-Device-Id` 头与广播

### 验证
- 后端 `uv run python -m pytest` → **31 passed**（新增 `tests/test_sync.py` 8 项）
- 真实 uvicorn 端到端：电脑端 + 手机端同账号并发订阅 SSE；电脑保存 → 手机收到 `file.updated` 并看到同一内容；手机旧版本保存 → 409；手机基于最新版本保存 → 电脑收到 `file.updated`；`/sync/projects` 与 `/sync/devices` 一致
- 前端 `npx tsc --noEmit` → 0 error；`vite build` 成功；`/mobile`（index/app.js/manifest）均 200
- 版本统一：`VERSION=0.0.5`、`APP_VERSION`、`User-Agent: CloudCode/0.0.5`、`pyproject.toml`、`uv.lock`、`tauri.conf.json`、`Cargo.toml`

### 已知限制
- `SyncHub` 与 `AgentRuntime` 为进程内单实例实现；多实例需 Redis Pub/Sub + Postgres saver
- 未做字符级实时协同（同文件同时编辑靠版本冲突兜底）；Yjs 保留 v0.1 备选
- 桌面端源码就绪但本机无 Rust 工具链未编译；`updater` 未启用
- 手机端暂未接入 AI 面板/Agent

## [v0.0.4] — 2026-12-17 — Agent 工具调用（LangGraph）+ 人工确认

### 新增
- **Agent 工具调用（后端）**
  - `app/services/agent/tools.py`：白名单 6 工具（`list_files`/`read_file` 只读自动执行；`write_file`/`create_file`/`delete_file`/`run_command` 需人工确认），风险分级表、Pydantic 参数校验、写前 unified diff / 命令预览（不落盘），路径一律经 `services/files.py:safe_resolve`、命令经 `services/sandbox.py`
  - `app/services/agent/llm.py`：OpenAI-compatible 非流式上游客户端，解析 `tool_calls`（含模型把 tool_calls 当文本输出的回退解析）
  - `app/services/agent/graph.py`：LangGraph `StateGraph`（`prepare → think → gate → confirm → exec → finalize`）+ `interrupt()` 人工确认 + `MemorySaver` 检查点；全 `Command` 路由避免恢复重放重复执行；事件经 LangGraph custom stream 去重（`sent_events`）；上限 8 轮 / 连续失败 3 次 / 每轮 6 个工具调用
  - `app/services/agent/runtime.py`：run 缓冲、`thread_id`、事件队列、运行状态
  - `app/routers/agent.py` 新端点：`POST /api/v1/agent/runs`（SSE）、`POST /api/v1/agent/runs/{run_id}/resume`（SSE，`approve` 布尔 + `call_id` 校验）、`GET /api/v1/agent/runs/{run_id}`、`GET /api/v1/agent/runs`；未配置 Key 时 400（演示模式不支持 Agent）；审计 `agent.run`
  - 网关限流：`/agent/runs` 20 次/分、`/agent/runs/{id}/resume` 60 次/分；`/system/status.ai.tool_calling` 置为 `true`
- **Agent 前端**
  - `AiPanel.tsx`：Agent/对话模式切换（需已配置模型 Key）、步骤时间线、审批卡片（diff/命令预览 + 允许/拒绝）、确认后续跑、写文件成功后自动刷新文件树
  - 新增 `AgentCard.tsx`（`AgentSteps`、`ApprovalCard`）与 `.agent-*`/`.approval-*` 样式
  - `api.ts`：`streamAgentRun` / `streamAgentResume`（fetch + SSE 解析，支持 AbortController）
- **文档**：新增 `00_产品与架构设计/04_AI能力层/02_Agent编排设计_v0.0.4.md`（图拓扑、工具表、SSE 事件表、状态与恢复、已知限制）
- **依赖**：后端新增 `langgraph>=1.0`（MIT，已登记技术来源矩阵）

### 安全与一致性
- 写工具/命令**只在**人工确认后执行；拒绝后不重放同一操作（把拒绝结果注入消息并明确要求模型不要重试）
- 未知工具不进审批、不执行，直接记为失败回写模型
- 确认前磁盘不发生任何修改（`tests/test_agent.py::test_write_requires_confirmation_then_applies` 断言）

### 验证
- 后端 `uv run python -m pytest` → 23 passed（新增 `tests/test_agent.py` 13 项、`tests/test_agent_e2e.py` 3 项）
- 前端 `npx tsc --noEmit` → 0 error；`vite build` 成功（经本地临时目录构建，规避 NAS `Z:` Vite 路径解析问题）
- 版本统一：`VERSION=0.0.4`、`APP_VERSION`、`User-Agent: CloudCode/0.0.4`、`pyproject.toml`、`uv.lock`

### 已知限制
- Resume 缓冲与 checkpointer 为进程内（单实例）；多实例需改 Redis/Postgres
- 单次只执行模型返回的第一个 `tool_call`；未含 token 计费与文件快照回滚
- 前端刷新后不恢复历史时间线（可后续用 `GET /agent/runs/{id}`）

## [v0.0.3] — 2026-12-17 — Docker 沙箱终端修复 + 线上部署

### 修复
- `DockerSandbox.exec_line`：`asyncio.to_thread(worker)` 之前只保存协程未调度，导致生产环境命令在 60s 超时后才真正执行且输出丢失；现改为 `asyncio.create_task(asyncio.to_thread(worker))` 在读取队列前启动后台线程，超时路径回调回收线程，正常路径 5s 内等待收尾
- `config.py`：`REPO_ROOT` 在容器布局（`/app/app`，父目录不足两级）下触发 `IndexError`，改为降级取 `BACKEND_DIR`
- 前端版本占位默认值统一为动态状态值（回退 `0.0.3`）

### 测试
- 新增 `tests/test_sandbox_docker.py`：假 docker 客户端验证 exec_line 立即流式输出 stdout/stderr 且 `cd` 不触达 Docker
- 后端 `pytest` → 7 passed

### 部署
- 阿里云 us-east-1 ECS（`8.221.110.22` / `i-0xi75dgk8dc1scxuwx7x`）Docker Compose：PostgreSQL 16 + Redis 7.2 + backend + sandbox 镜像（2C/2G/256PIDs）
- 域名 `ide.nanyuai.top` A → `8.221.110.22`（阿里云云解析，TTL 600），Let's Encrypt 证书自动签发，Nginx HTTPS 反代（SSE/WS 独立超时）
- 生产 `.env` 配置 OpenCodeGo 默认模型 `deepseek-v4.1-flash`

## [v0.0.2] — 2026-12-17 — AI 多服务商接入 + 阿里云部署

### 新增
- **AI 服务商预设与诊断**
  - 后端 `app/services/ai_providers.py`：内置 自定义 / DeepSeek / 通义千问（DashScope 兼容）/ OpenRouter / OpenCode Go 预设；`upstream_headers()` 统一附加 `User-Agent: CloudCode`，对 `opencode.ai` 自动附带 `x-opencode-session` 会话头（OpenCode Go 必需），对 OpenRouter 附带 `X-Title`
  - 新端点：`GET /api/v1/ai/providers`、`GET /api/v1/ai/models`（上游模型清单）、`POST /api/v1/ai/test`（最小非流式连通性测试）；`/ai/chat` SSE `meta` 与 `/system/status.ai` 增加 `provider`
  - 限流新增：`/ai/test` 20 次/分、`/ai/models` 30 次/分（按登录令牌计数）
  - 前端「AI 设置」弹窗重做：服务商预设卡片、Base URL/模型自动填充、获取模型列表（datalist）、测试连接（成功/失败反馈）、状态栏展示当前模型
  - 实测 OpenCode Go（`oc_sk_` Key）：模型列表 37 个；`/ai/test` 成功 `reply=OK`（≈2.4s）；`/ai/chat` SSE live 回复正常
- **文档**：`00_产品与架构设计/04_接口契约/04_AI服务商与BYOK_v0.0.2.md`
- **部署**：阿里云美国（us-east-1）ECS 部署 CloudCode（见部署手册新增章节）；云解析 DNS 增加 `ide.nanyuai.top`

### 验证
- 后端 `pytest` → 5 passed（新增服务商预设、缺少 Key 校验、上游头构造测试）
- 前端 `tsc --noEmit` 0 error；`vite build` 成功
- 无头 Chrome E2E：服务商切换 / 37 模型列表 / 连接成功提示 / live SSE 对话，console 0 错误

## [v0.0.1] — 2025-06-01 — 第一版 MVP（预览版）

### 新增
- **后端（FastAPI 模块化单体，Python 3.13 + uv）**
  - 配置与降级：`app/config.py`、`app/db.py`（PG→SQLite 自动降级）、`app/cache.py`（Redis→MemoryCache 降级）、`app/services/sandbox.py`（Docker→LocalSandbox 降级，`auto|docker|local`）
  - 认证：注册/登录/me，scrypt 密码哈希 + PyJWT HS256；演示账号种子 `demo@cloudcode.dev / cloudcode123`
  - 工作区：列表/创建/详情/重命名/删除，模板 blank/python/c/web，目录 + 容器生命周期
  - 文件：树（≤2000 节点）/读（≤2MB 文本、NUL 拒 415）/写/创建/重命名/删除/上传（≤10MB）/下载/ZIP 导出（中文文件名 RFC 5987）
  - 终端：`/ws/terminal/{id}` WebSocket，流式输出、`cd` 会话、`clear`、60s 超时、160KB 截断、`ping/pong`
  - AI：`POST /api/v1/ai/chat` SSE（`meta/delta/done/error`），OpenAI-compatible 上游流式 + BYOK 请求头覆盖 + 无 Key 演示模式；会话与消息持久化、上下文拼接
  - 平台：网关中间件（TraceID、限流 登录30/注册20/AI30 每分钟、安全响应头、访问日志）、审计日志、`/api/v1/health`、`/api/v1/system/status`、SPA 静态托管与 fallback
  - 测试：`tests/test_api.py` 3 个集成测试（健康/状态、全链路含 SSE 与 WS、注册与鉴权）
- **前端（React 18 + TS strict + Vite 6）**
  - 基座：`types.ts`、`api.ts`（含 fetch SSE 解析、401 全局事件、文件上传下载）、`monaco.ts`（本地 worker，无 CDN）、`styles.css`（Design Token）
  - 界面：`AuthScreen`（登录/注册/演示账号一键进入/运行时状态胶囊）、`Dashboard`（工作区卡片、模板新建、环境四格、降级横幅）、`IdeScreen`（资源管理器、Monaco 多标签、xterm 终端、AI 面板、拖拽上传遮罩、状态栏、运行按钮、快捷键）、`Modals`（输入/确认/AI 设置 BYOK）
  - 构建产物：`01_客户端多端/01_web/dist/`（单端口 8000 直接访问）
- **工程与交付**
  - 文档 20+ 份：PRD、功能拆分树、用户旅程决策树、视觉规范、总体架构、技术来源矩阵、ADR-001~004、部署拓扑与成本、API 契约、时序图、WS/SSE 协议、ER 图、Agent 流程决策树与编排设计、数据库流程决策树、System Prompt 基线、开发框架 3 篇、测试计划与报告、部署手册、运维手册、迭代计划
  - OpenAPI：`00_产品与架构设计/04_接口契约/openapi_v0.0.1.json`（`uv run python -m app.export_openapi` 生成）
  - 部署配置：`02_接入与安全层/01_api_gateway/nginx/cloudcode.conf`、`09_工程化与CI_CD/01_docker/{docker-compose.yml,backend.Dockerfile,sandbox.Dockerfile,.env.prod.example}`、`09_工程化与CI_CD/03_github_actions/ci.yml`、`09_工程化与CI_CD/02_scripts/{dev.sh,build.sh}`
  - 根目录：`README.md`、`AGENTS.md`、`CHANGELOG.md`、`VERSION`、`.env.example`、`.gitignore`

### 验证
- `uv run python -m pytest` → 3 passed
- `npx tsc --noEmit` → 0 error；`npm run build` → dist 成功
- `GET /api/v1/health` → `{"status":"ok","version":"0.0.1"}`
- 浏览器（Chromium 内核无头）实机链路见 `08_测试与质量/01_测试计划与报告.md`

### 已知限制
- 未安装 Docker/PG/Redis：Docker 沙箱、PostgreSQL、Redis 路径仅代码与配置就绪，未实机运行
- 未配置真实模型 API Key：仅验证演示模式 SSE，上游调用逻辑未连真实服务
- 本地文件夹模式（桌面桥）与 Agent 工具调用分别在 v0.0.3、v0.0.2
- 未推送到 GitHub 远端（无凭据/网络）
