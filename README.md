# CloudCode · 云端网页版 VS Code（v0.0.1 MVP）

<p align="center">
  <img src="00_产品与架构设计/02_原型与视觉/brand/logo_1024.png" alt="CloudCode 图标" width="128" />
</p>

在浏览器里打开一个类 VS Code 的云端 IDE：Monaco 编辑器 + xterm.js 终端 + 文件管理 + 体积图上传/导出 + AI 编程副驾驶（OpenAI-compatible，支持 BYOK）。后端 FastAPI 模块化单体，生产可切 PostgreSQL + Redis + Docker 沙箱，本地无这些依赖时自动降级为 SQLite + 进程内缓存 + 本地进程沙箱。

- 版本：`VERSION` = `0.0.3`（预览版 · Docker 沙箱终端修复 + 线上部署）
- 线上预览：`https://ide.nanyuai.top`（阿里云 us-east-1，PostgreSQL + Redis + Docker 沙箱 + OpenCode Go，v0.0.3）
- 分支：`main`（不随意拉分支）
- 后端：Python 3.13 / uv / FastAPI
- 前端：React 18 / TypeScript / Vite 6 / Monaco / xterm.js

## 快速开始（本地预览）

```bash
# 1) 后端
cd 03_业务服务集群/01_core_api
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2) 打开 http://127.0.0.1:8000  （后端直接托管 01_客户端多端/01_web/dist）
#    演示账号：demo@cloudcode.dev / cloudcode123
```

前端开发模式（热更新，代理 `/api`、`/ws` 到 8000）：

```bash
cd 01_客户端多端/01_web
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # 产出 dist/，后端立即托管
npx tsc --noEmit     # 类型检查
```

后端测试：

```bash
cd 03_业务服务集群/01_core_api
uv run python -m pytest      # tests/test_api.py 3 passed
```

## 已实现功能（v0.0.1）

| 模块 | 功能 |
|---|---|
| 认证 | 邮箱注册/登录（scrypt 密码哈希 + JWT HS256）、注销、演示账号自动种子 |
| 工作区 | 列表/创建（模板 blank·python·c·web）/重命名/删除；工作区目录 `data/workspaces/{id}`；删除时提示确认 |
| 编辑器 | Monaco 多标签、语法高亮 8+ 语言（本地 worker，无 CDN）、未保存脏点、`Ctrl/Cmd+S`、离开页面提醒 |
| 文件 | 树视图、新建文件/文件夹、重命名、删除、下载、拖拽上传（整窗遮罩，≤10MB/文件）、工作区/目录 ZIP 导出（RFC 5987 中文名） |
| 终端 | WebSocket + xterm.js，流式输出、`cd` 会话、`clear`、超时 60s、输出上限 160KB、`ping/pong`、断线 2s 重连 |
| 运行按钮 | `.py`→python、`.js`→node、`.c`→gcc 编译并运行、`.sh`→bash；HTML 提示起本地静态服务 |
| AI 副驾驶 | SSE 流式对话；服务商预设（自定义 OpenAI 兼容 / DeepSeek / 通义千问 / OpenRouter / OpenCode Go）+ 一键获取模型列表 + 测试连接；BYOK 仅存浏览器 localStorage；无 Key 走本地"演示模式"；停止生成；会话/消息持久化；上下文携带当前文件与选区；Markdown 渲染 |
| 平台 | TraceID、访问日志、安全响应头、限流（登录 30/分、注册 20/分、AI 30/分按令牌）、审计日志（工作区/文件/AI） |
| 降级与可观测 | `/api/v1/system/status` 暴露 DB/Cache/Sandbox/AI 实际模式；UI 登录页、仪表盘、状态栏、终端条显式标注降级；OpenAPI `/api/docs` |

## 能力边界（重要）

| 项 | 现状 |
|---|---|
| Docker / PostgreSQL / Redis | 本机均未安装，**未实跑 Docker 与 PG/Redis 路径**；生产配置已备于 `09_工程化与CI_CD/01_docker` 与 `02_接入与安全层/01_api_gateway/nginx`，需在有 Docker 的机器上验证 |
| 模型 API Key | 未提供任何 Key；真实上游调用逻辑已按 OpenAI-compatible `/chat/completions` 实现，本机仅验证了**演示模式** SSE 链路。在界面"AI 设置"填 BYOK 或 `.env` 配 `AI_API_KEY` 即可切换 |
| 本地文件夹模式 | v0.0.1 未提供桌面本地桥；`POST /workspaces` body `mode=local` 返回 400 中文提示，UI 仅说明。计划 v0.0.3（Tauri 本地桥） |
| Agent 工具调用 | v0.0.1 仅对话、不读写文件/不执行命令（系统提示已声明）。v0.0.2 以 LangGraph 实现（见 `04_AI能力层/02_agent_runtime/02_Agent编排设计.md`） |
| GitHub 远端 / 云部署 | 无远端仓库凭据、无 ECS/域名；已 `git init -b main` 本地提交并打 tag；未推送 |

## 仓库结构（0–12 编号目录）

```
00_产品与架构设计/   01_产品需求 02_原型与视觉 03_技术架构(含ADR) 04_接口契约 05_数据模型 06_开发框架
01_客户端多端/       01_web(已实现) 02_desktop 03_mobile 04_miniprogram 05_admin 06_shared
02_接入与安全层/     01_api_gateway/nginx 02_security_policy 03_open_platform
03_业务服务集群/     01_core_api(已实现,含tests) 02_… 09_public_service
04_AI能力层/         01_model_gateway 02_agent_runtime 03_prompts 04_tools_mcp 05_eval
05_中间件层/         01_redis 02_queue_stream 03_tracing 04_config
06_存储层/           01_postgres 02_object_storage 03_vector 04_backup
07_安全与合规/       01_privacy 02_data_classification 03_sandbox_security 04_audit
08_测试与质量/       01_unit 02_integration 03_e2e 04_performance 05_ai_eval
09_工程化与CI_CD/    01_docker 02_scripts 03_github_actions 04_templates
10_部署上架/         01_ecs 02_domain_ssl 03_release 04_desktop_sign
11_可观测与运维/     01_metrics 02_logging 03_alerting 04_runbook
12_运营与迭代闭环/   01_analytics 02_feedback 03_badcase
data/                本地运行数据（SQLite、worktrees），已 gitignore
```

## 文档索引

| 文档 | 路径 |
|---|---|
| PRD 与能力边界 | `00_产品与架构设计/01_产品需求/01_PRD_v0.0.1.md` |
| 功能拆分树 | `00_产品与架构设计/01_产品需求/02_功能拆分树_v0.0.1.md` |
| 用户旅程决策树 | `00_产品与架构设计/02_原型与视觉/01_用户旅程决策树.md` |
| 视觉规范 Token | `00_产品与架构设计/02_原型与视觉/02_视觉规范_DesignToken.md` |
| 总体架构图 | `00_产品与架构设计/03_技术架构/01_总体架构图.md` |
| 技术来源矩阵（现成 vs 自研） | `00_产品与架构设计/03_技术架构/02_技术来源矩阵.md` |
| ADR 001–004 | `00_产品与架构设计/03_技术架构/03_ADR/` |
| 部署拓扑与成本 | `00_产品与架构设计/03_技术架构/04_部署拓扑与成本.md` |
| API 契约 / 时序 / WS·SSE / OpenAPI | `00_产品与架构设计/04_接口契约/` |
| ER 图 | `00_产品与架构设计/05_数据模型/01_ER图.md` |
| 开发框架（分层/协作/路线） | `00_产品与架构设计/06_开发框架/` |
| Agent 决策树与编排 | `04_AI能力层/02_agent_runtime/` |
| 数据库流程决策树 | `06_存储层/01_postgres/01_数据库流程决策树.md` |
| AI 服务商与 BYOK（v0.0.2） | `00_产品与架构设计/04_接口契约/04_AI服务商与BYOK_v0.0.2.md` |
| 测试计划与报告 | `08_测试与质量/01_测试计划与报告.md` |
| 部署手册 / 运维手册 / 线上记录 | `10_部署上架/01_ecs/01_部署手册.md`、`01_ecs/02_线上部署记录_ide.nanyuai.top.md`、`11_可观测与运维/04_runbook/01_运维手册.md` |
| 线上验证报告（v0.0.3） | `08_测试与质量/02_线上验证报告_v0.0.3.md` |
| Agent 交接入口 | `AGENTS.md`、`CHANGELOG.md` |

## 环境变量

复制 `.env.example` 为 `.env` 后按需填写（`.env` 已被忽略，不提交）。关键项：

| 变量 | 默认 | 说明 |
|---|---|---|
| `APP_ENV` | `local` | `production` 下禁止演示种子与降级提示 |
| `DATABASE_URL` | 空→SQLite | 生产 `postgresql+asyncpg://...` |
| `REDIS_URL` | 空→内存缓存 | 生产 `redis://redis:6379/0` |
| `JWT_SECRET` | 开发默认值 | 生产必须替换为 ≥32 字节随机串 |
| `SEED_DEMO` | `true` | 生产 `false` |
| `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` | DeepSeek 兼容默认 | Key 留空=演示模式；界面 BYOK 优先；预设含 DeepSeek/千问/OpenRouter/OpenCodeGo（见 `04_接口契约/04_AI服务商与BYOK_v0.0.2.md`） |
| `SANDBOX_PROVIDER` | `auto` | `auto|docker|local` |
| `SANDBOX_IMAGE` | `cloudcode-sandbox:latest` | 沙箱镜像 |
| `FRONTEND_DIST` | 空→仓库内 `dist` | 容器内指向 `/app/frontend_dist` |

许可证：内部项目，未定；第三方依赖见《技术来源矩阵》（MIT/Apache-2.0/BSD）。
