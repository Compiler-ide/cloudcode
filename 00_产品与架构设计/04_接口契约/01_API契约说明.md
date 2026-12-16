# API 契约说明（v0.0.1）

> 文档版本：v0.0.1 ｜ 状态：预览版 ｜ 更新：2026-12-17 ｜ 对应发布：v0.0.1
> 机器可读契约：运行 `uv run python -m app.export_openapi` 可生成 `openapi_v0.0.1.json`（本目录已提供），在线文档 `GET /api/docs`。
> WS / SSE 协议见 `03_WS_SSE协议.md`；前后端时序见 `02_时序图.md`。

## 1. 通用约定

- Base URL：同源 `/api/v1`（本地 Vite 通过代理，生产经 Nginx）。
- 认证：`Authorization: Bearer <JWT>`（HS256，7 天）。除 `/health`、`/system/status`、`/auth/login`、`/auth/register` 外均需登录。
- 请求体：`application/json`（上传为 `multipart/form-data`）。UTF-8。
- 错误格式：`{"detail": "中文错误说明"}`；参数校验错误 `detail` 为数组。
- 响应头：`X-Trace-Id`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`。
- 限流（429，`Retry-After`）：登录 IP 30 次/分；注册 IP 20 次/分；AI Chat 按令牌 30 次/分。
- 资源归属：工作区必须属于当前用户，否则 404（不暴露是否存在）。

## 2. 端点清单

### 系统

| 方法 | 路径 | 鉴权 | 说明 | 响应 |
|---|---|---|---|---|
| GET | `/api/v1/health` | 否 | 健康检查 | `{status:"ok", version}` |
| GET | `/api/v1/system/status` | 否 | 运行时状态与降级标志 | 见下 |

`/system/status` 响应字段：`name, version, env, database{engine,demo_fallback}, cache{engine,demo_fallback}, sandbox{provider,fallback?,warning?,image?,limits?}, ai{mode,model,base_url,byok,tool_calling}, limits{max_upload_mb,max_editable_mb}, demo_account{email,password}|null`。

### 认证

| 方法 | 路径 | 请求体 | 响应 | 错误 |
|---|---|---|---|---|
| POST | `/api/v1/auth/register` | `{email, password(≥6), name?}` | 201 `{token, user{id,email,name}}` | 400 邮箱格式；409 已注册 |
| POST | `/api/v1/auth/login` | `{email, password}` | 200 `{token, user}` | 401 邮箱或密码错误；429 频繁 |
| GET | `/api/v1/auth/me` | — | 200 `user` | 401 |

注册会自动创建一个 Python 起步工作区（若沙箱初始化失败则跳过，不阻塞注册）。

### 工作区

| 方法 | 路径 | 请求 | 响应 | 说明 |
|---|---|---|---|---|
| GET | `/api/v1/workspaces` | — | `Workspace[]` | 按更新时间倒序 |
| POST | `/api/v1/workspaces` | `{name, template: blank\|python\|c\|web, mode: cloud}` | 201 `Workspace` | `mode=local` 返回 400（v0.0.3 提供） |
| GET | `/api/v1/workspaces/{id}` | — | `Workspace` | — |
| PATCH | `/api/v1/workspaces/{id}` | `{name}` | `Workspace` | 重命名 |
| DELETE | `/api/v1/workspaces/{id}` | — | `{ok, id}` | 清理会话/消息/文件元数据/文件目录/沙箱 |

`Workspace`：`{id, name, template, mode, status, sandbox, created_at, updated_at}`。

### 文件

前缀 `/api/v1/workspaces/{workspace_id}/files`

| 方法 | 路径 | 请求 | 响应 | 说明 |
|---|---|---|---|---|
| GET | `/tree` | — | `{root, entries: TreeNode[]}` | 目录优先排序；忽略 `.git/node_modules/.venv/__pycache__`；最多 2000 节点 |
| GET | `/content?path=` | — | `{path, content}` | 文件 > 2MB 返回 413；二进制 415；不存在 404；路径越界 400 |
| PUT | `/content` | `{path, content}` | `{path, size, updated_at}` | 自动建父目录；> 2MB 返回 413；记录 FileMeta + 审计 |
| POST | `/create` | `{path, is_dir}` | 201 `{path, is_dir}` | 同名 409；支持多级路径 |
| POST | `/rename` | `{path, new_name}` | `{path}` | 仅改名，不换目录；目标已存在 409 |
| DELETE | `?path=` | — | `{ok, path}` | 目录递归删除 |
| POST | `/upload` | multipart：`files`（可多个）、`dir` | `{saved: string[]}` | 单文件 ≤ 10MB；重名文件覆盖；重名目录 409 |
| GET | `/download?path=` | — | 单文件字节流或 `application/zip` | `path` 为空/目录 → ZIP；文件名 RFC 5987 UTF-8 |

错误码：400 非法路径/名称、404 不存在、409 冲突、413 超限、415 二进制禁止在线编辑。

### AI

前缀 `/api/v1/ai`

| 方法 | 路径 | 请求 | 响应 | 说明 |
|---|---|---|---|---|
| POST | `/chat` | `ChatRequest` | `text/event-stream` SSE | 见下与 `03_WS_SSE协议.md` |
| GET | `/conversations?workspace_id=` | — | `[{id,title,created_at}]` | 最近 30 条 |
| GET | `/conversations/{id}/messages` | — | `[{id,role,content,created_at}]` | 仅 user/assistant |

`ChatRequest`：`{workspace_id, message(1..8000), conversation_id?, context_path?, context_content?, context_selection?}`。
可选请求头（BYOK，不落库）：`X-AI-Api-Key`、`X-AI-Base-Url`、`X-AI-Model`。

SSE 事件（`data: {JSON}\n\n`）：

| type | 字段 | 说明 |
|---|---|---|
| `meta` | `conversation_id, mode(meta:"live"|"demo"), model` | 首事件 |
| `delta` | `text` | 增量文本，前端追加 |
| `done` | — | 正常结束；后端已落库 assistant 消息 |
| `error` | `message` | 上游失败/异常，中文提示；前端标红显示，可重试 |

## 3. 数据与约束汇总

| 约束 | 值 | 位置 |
|---|---|---|
| 在线可编辑文件 | ≤ 2MB，非二进制 | `services/files.py` |
| 单文件上传 | ≤ 10MB | `routers/files.py` |
| 对话输入 | 1–8000 字符 | `schemas.py` |
| 历史消息装配 | 最近 12 条 | `routers/ai.py` |
| 文件上下文 | ≤ 14000 字符；选中片段 ≤ 4000 字符 | `routers/ai.py` |
| JWT 有效期 | 7 天（10080 分钟） | `config.py` |
| 终端命令 | ≤ 2000 字符；超时 60s；输出 ≤ 160KB | `terminal.py` / `sandbox.py` |
