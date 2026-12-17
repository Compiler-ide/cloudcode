# Agent 编排设计（v0.0.4 已实现）

> 文档版本：v0.0.4　|　状态：已实现　|　更新：2026-12-17　|　对应发布：v0.0.4
> 配套：`03_技术架构/03_ADR/ADR-002_Agent编排选型.md`、`04_接口契约/03_WS_SSE协议.md` §4、`06_开发框架/03_任务分解与路线图.md`

## 1. 实现位置

| 模块 | 文件 | 说明 |
|---|---|---|
| 工具白名单 | `app/services/agent/tools.py` | 6 个工具 + 风险分级 + 参数校验 + 写前 diff 预览 |
| 上游客户端 | `app/services/agent/llm.py` | OpenAI-compatible 非流式 `chat/completions`，解析 `tool_calls`（含文本回退解析） |
| 图编排 | `app/services/agent/graph.py` | LangGraph `StateGraph` + `interrupt()` + `MemorySaver` |
| 运行时 | `app/services/agent/runtime.py` | run 缓冲、thread_id、事件队列、run 状态 |
| HTTP/SSE | `app/routers/agent.py` | `/api/v1/agent/runs`、`/{id}/resume`、`/{id}`、列表 |
| 前端 | `src/components/AiPanel.tsx`、`AgentCard.tsx` | Agent/对话切换、步骤时间线、审批卡片（diff/命令预览、允许/拒绝） |

依赖：`langgraph>=1.0`（MIT），已登记到 `02_技术来源矩阵.md`。

## 2. 图拓扑

```
prepare → think ──(有工具调用)──→ gate ──(只读)──→ exec ──→ think
    ▲                 │             │
    │                 │             └─(需确认)──→ confirm ──(批准)──→ exec
    │                 │                            │
    │                 │                            └─(拒绝)──────→ think（结果注入）
    │                 └─(无工具调用/达上限/出错)──→ finalize → END
```

- 所有节点用 `Command(goto=...)` 路由（无静态边）。原因：`interrupt()` 恢复时 LangGraph 会重放 confirm，若存在 `gate → exec` 静态边会重复执行已批准的工具（实测踩坑，已由 `tests/test_agent.py` 回归覆盖）。
- `MAX_ROUNDS = 8`（LLM 调用轮数）、`MAX_CONSECUTIVE_FAILURES = 3`（连续工具失败即停）、`MAX_TOOL_CALLS_PER_TURN = 6`。
- 安全：写/删/命令仅在 `exec` 执行且必须经过 `confirm`；未知工具不进审批直接记为失败；所有路径经 `services/files.py:safe_resolve`，命令经 `services/sandbox.py`。

## 3. 工具与风险分级

| 工具 | 风险 | 参数 | 行为 |
|---|---|---|---|
| `list_files` | read | `dir?` | 列工作区/子目录（忽略 `.git` 等，≤200 条） |
| `read_file` | read | `path` | 读文本（≤20000 字符回传模型，>2MB 拒） |
| `write_file` | write | `path`, `content` | 覆盖写（父目录自动创建） |
| `create_file` | write | `path` | 仅新建空文件，已存在报错 |
| `delete_file` | write | `path` | 只删文件，不删目录 |
| `run_command` | write | `command`, `cwd?` | 沙箱执行，≤60s、输出截断 |

## 4. SSE 事件协议

`POST /api/v1/agent/runs` 与 `POST /api/v1/agent/runs/{run_id}/resume` 均返回 `text/event-stream`，帧格式 `data: <JSON>\n\n`。

| type | 字段 | 说明 |
|---|---|---|
| `meta` | `run_id`, `model`, `provider`, `workspace_id` | 仅 `/runs` 首个事件 |
| `run_started` | `run_id` | 图开始 |
| `tool_proposed` | `call_id`, `tool`, `label`, `risk`, `summary`, `args` | 工具被选中 |
| `approval_required` | `run_id`, `call_id`, `tool`, `label`, `risk`, `summary`, `args`, `preview` | 需人工确认，`preview` 含 `diff`/`command` |
| `resuming` | `run_id`, `approve` | 仅 `/resume` 首个事件 |
| `tool_approved` / `tool_rejected` | `call_id`, `tool`, `summary` | 人工决定 |
| `tool_started` / `tool_finished` | `call_id`, `tool`, `status`, `summary`, `duration_ms` | 执行生命周期（`status`: `ok`/`error`） |
| `delta` | `text` | 最终文本（整段一次下发） |
| `done` | `run_id` | 结束 |
| `error` | `message` | 模型/图异常 |

请求：`POST /agent/runs {workspace_id, message(1..8000), context_path?, context_content?}`；
`POST /agent/runs/{run_id}/resume {approve: bool, call_id?}`（`call_id` 不匹配返回 409）。
BYOK 头：`X-AI-Api-Key` / `X-AI-Base-Url` / `X-AI-Model`（同 `/ai/chat`）。未配置 Key 返回 400（演示模式不支持 Agent）。

## 5. 状态与恢复

- 每次 `POST /agent/runs` 生成 `run_id`，作为 LangGraph `thread_id`；图状态保存在 checkpointer（当前进程内 `MemorySaver`）。
- 人工确认后调用 `/resume` 用同一 thread 恢复；`approve=false` 时不执行工具，把“已拒绝”结果注入消息让模型结束或改方案（模型被明确要求不要重试同一操作）。
- 运行状态 `running → approval_required → completed | error`；`GET /api/v1/agent/runs/{id}` 可查询（含 `tool_runs` 与 `messages`）。
- 事件去重：`sent_events` 记录 `event:call_id`，confirm 恢复重放不会重复发 `approval_required`/`tool_approved`。

## 6. 已知限制 / 后续

- Resume 缓冲与 checkpointer 均在进程内：多实例部署需换 Redis/Postgres（`AgentRuntime` 接口已隔离）。
- 仅支持单工具调用/轮（模型一次返回多个 `tool_calls` 时只执行第一个）。
- 未做 token 计费/费用统计；快照回滚（ADR-002 提到的文件快照）可设为 v0.0.5 候选。
- 前端时间线在刷新页面后不恢复历史（后续可调 `GET /agent/runs/{id}`）。
