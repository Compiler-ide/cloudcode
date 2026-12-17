# Changelog

格式遵循 Keep a Changelog 的简化版；版本号遵循 `VERSION` 规则（预览版 v0.0.x / 测试版 v0.1.x / 正式版 v1.x）。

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
