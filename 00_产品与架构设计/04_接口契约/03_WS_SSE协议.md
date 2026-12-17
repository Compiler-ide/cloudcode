# WebSocket 与 SSE 协议说明

> **文档版本**：v0.0.1　|　**状态**：已同步实现　|　**更新**：2025-06-01　|　**对应发布**：v0.0.1

配套：`01_API契约说明.md`、`02_时序图.md`。实现位置：`app/routers/terminal.py`、`app/routers/ai.py`、`app/gateway.py`；前端消费：`src/api.ts`、`src/components/TerminalPanel.tsx`、`src/components/AiPanel.tsx`。

## 1. 终端 WebSocket 协议

- 地址：`ws(s)://<host>/ws/terminal/{workspace_id}?token=<JWT>`（Vite 开发代理 `/ws` → `ws://127.0.0.1:8000`）
- 文本帧：JSON（`send_json`）。关闭码：`4401` 未认证/无效 JWT；`4404` 工作区不存在或不属于当前用户；`1011` 服务端异常。

### 1.1 客户端 → 服务端

| type | 字段 | 说明 |
|---|---|---|
| `command` | `command: string` | 待执行命令行（trim 后为空忽略；上限 2000 字符，超限回 `output` 错误并 `exit code=1`） |
| `ping` | — | 心跳，回 `pong` |

其它 `type` 被忽略。内置命令：`clear` / `cls` → `clear` 事件 + `exit code=0`。

### 1.2 服务端 → 客户端

| type | 字段 | 触发 |
|---|---|---|
| `ready` | `provider: "docker" \| "local-process"`, `fallback: boolean`, `cwd: string` | 连接建立并通过鉴权后首帧 |
| `output` | `data: string` | 命令输出片段（含 ANSI 与 `\r\n`） |
| `exit` | `code: number`, `cwd: string` | 命令结束（超时 `124`） |
| `clear` | — | 清屏 |
| `pong` | — | 心跳应答 |

### 1.3 执行语义（沙箱服务 `Sandbox.exec_line`）

- `cd <dir>` 由服务端解析并更新会话 `cwd`（相对路径越界被拒绝，返回错误文本），不真正起子进程。
- 输出上限 160KB，超出截断；默认超时 60s，超时 `code=124`。
- 环境变量白名单：`PATH`（前置当前 Python 解释器目录）、`HOME`、`LANG`、`TERM`、`PYTHONIOENCODING`、`PYTHONUTF8` 等；不继承宿主敏感变量。
- Docker 模式：命令进入 `cloudcode-ws-{workspace_id}` 容器（`/workspace` 挂载工作区卷，2 vCPU / 2GB / 256 PIDs，`cap_drop=ALL`、`no-new-privileges`），经 `exec_run(stream=True)` 流式回传。
- 本地降级模式：Windows 优先 Git Bash（`bash -lc`），否则 PowerShell（带 UTF-8 输出前缀）；类 Unix 用 `/bin/bash -lc`。

### 1.4 前端行为

- 连接时拼接当前 token；断开后 2s 自动重连。
- Enter 发送、退格编辑当前输入行、Ctrl+C / Ctrl+L 透传；`ResizeObserver` + FitAddon 自适应尺寸。

## 2. AI 对话 SSE 协议

- 接口：`POST /api/v1/ai/chat`，响应 `Content-Type: text/event-stream`，头 `Cache-Control: no-cache`、`X-Accel-Buffering: no`。
- 请求体（JSON）：`{workspace_id, message(1..8000), conversation_id?, context_path?, context_content?, context_selection?}`。
- BYOK 请求头（可选）：`X-AI-Api-Key`、`X-AI-Base-Url`、`X-AI-Model`。优先级：请求头 > 服务端 `.env` > 演示模式。Key **不落库、不写日志、不回显**。
- 帧格式：`data: <JSON>\n\n`（UTF-8，不转义中文）。错误时 HTTP 仍为 200，以流内 `error` 事件表达。
- 上游：`POST {base_url}/chat/completions`，`stream=true`、`temperature=0.2`，超时 connect 10s / read 120s；仅转发 `choices[0].delta.content`。

### 2.1 事件表

| type | 字段 | 说明 |
|---|---|---|
| `meta` | `conversation_id`, `mode: "live" \| "demo"`, `model` | 首事件；demo 时 model=`cloudcode-demo` |
| `delta` | `text: string` | 文本增量（可能被拆成多帧） |
| `done` | — | 正常结束（此时 assistant 全文已写入数据库） |
| `error` | `message: string` | 上游错误或网络失败（中文可读提示） |

### 2.2 上下文与持久化

- 服务端组装 system prompt：内置角色规则 + 工作区名/模板 + 当前文件路径 + 文件内容（截断 14000 字符）+ 选中片段（截断 4000 字符）。
- 历史取当前会话最近 12 条 `user/assistant` 消息。
- 用户消息与 `audit_log(ai.chat)` 在开流前提交；助手完整消息在流结束后用独立 Session 写入。
- 前端 `streamChat` 用 `fetch` + `ReadableStream` 逐行解析 `data:`，支持 `AbortController` 停止生成；历史通过 `GET /api/v1/ai/conversations` 与 `/conversations/{id}/messages` 读取。

## 3. 限流与可观测

| 规则（`app/gateway.py`） | 方法 | 阈值 | 计数键 |
|---|---|---|---|
| `/api/v1/auth/login` | POST | 30 次 / 60s | 客户端 IP |
| `/api/v1/auth/register` | POST | 20 次 / 60s | 客户端 IP |
| `/api/v1/ai/chat` | POST | 30 次 / 60s | Bearer token 哈希，缺省回退 IP |

超限返回 `429 {"detail":"请求过于频繁，请稍后再试"}`。缓存后端异常时放行（降级安全）。所有响应带 `X-Trace-Id`，访问日志记录方法、路径、状态码、耗时、TraceID。

## 4. Agent 工具调用 SSE 协议（v0.0.4）

- 接口：`POST /api/v1/agent/runs`（启动）与 `POST /api/v1/agent/runs/{run_id}/resume`（人工确认后继续），响应 `text/event-stream`，头同 §2。
- 请求体（JSON）：
  - `/runs`：`{workspace_id, message(1..8000), context_path?, context_content?}`
  - `/resume`：`{approve: boolean, call_id?: string}`（`call_id` 与待确认调用不一致返回 409；不是等待确认状态返回 409）
- BYOK 头同 §2；未配置 Key 返回 400 `{"detail":"未配置模型 API Key…演示模式不支持 Agent"}`。
- 事件（`data: <JSON>\n\n`）：

| type | 字段 | 说明 |
|---|---|---|
| `meta` | `run_id`, `mode`, `model`, `provider`, `workspace_id` | `/runs` 首个事件 |
| `run_started` | `run_id` | 图开始 |
| `tool_proposed` | `call_id`, `tool`, `label`, `risk`, `summary`, `args` | 选中工具 |
| `approval_required` | `run_id`, `call_id`, `tool`, `label`, `risk`, `summary`, `args`, `preview` | 需人工确认；`preview` 含 `diff` / `diff_truncated` / `command` / `existed` / `bytes` 等 |
| `resuming` | `run_id`, `approve` | `/resume` 首个事件 |
| `tool_approved` / `tool_rejected` | `call_id`, `tool`, `summary` | 人工决定 |
| `tool_started` / `tool_finished` | `call_id`, `tool`, `status`, `summary`, `duration_ms` | 执行生命周期；`tool_finished.status` = `ok` \| `error` |
| `delta` | `text` | 最终回答（整段） |
| `done` | `run_id` | 正常结束 |
| `error` | `message` | 模型/图异常 |

- 流程：`/runs` 流到 `approval_required` 即会挂起等待确认（HTTP 连接结束）；调用 `/resume` 后继续推 `tool_approved → tool_started → tool_finished → … → done`。
- 状态查询：`GET /api/v1/agent/runs/{run_id}` 返回 `{id, workspace_id, status, model, final, error, pending, tool_runs, messages}`；`GET /api/v1/agent/runs` 返回当前用户最近 20 条。
- 限流：`/agent/runs` 20 次/分、`/agent/runs/{id}/resume` 60 次/分（Bearer 令牌哈希计数）。
- 说明：模型调用为多轮（每轮 1 次非流式上游调用），回答文本在结束时一次性以 `delta` 下发；工具步骤通过 `tool_*` 事件实时推送。
