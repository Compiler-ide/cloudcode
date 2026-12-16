# Changelog

格式遵循 Keep a Changelog 的简化版；版本号遵循 `VERSION` 规则（预览版 v0.0.x / 测试版 v0.1.x / 正式版 v1.x）。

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
