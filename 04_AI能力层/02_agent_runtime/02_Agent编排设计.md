# Agent 编排设计（v0.0.2 方案，v0.0.1 已留接口位）

> **文档版本**：v0.0.1　|　**状态**：设计定稿 / 未实现　|　**更新**：2025-06-01　|　**对应发布**：v0.0.2

## 1. 选型结论

| 维度 | 选择 | 来源 | 说明 |
|---|---|---|---|
| 编排框架 | **LangGraph**（MIT，`langgraph` + `langgraph-checkpoint-postgres`） | 现成框架 | 显式 `StateGraph`，支持 `interrupt()` 人工确认与持久化 Checkpoint |
| 模型接入 | 自研模型网关（`httpx` → OpenAI-compatible `/chat/completions`） | 自研薄层 | 复用 v0.0.1 `routers/ai.py` 上游流式解析逻辑，抽为 `app/services/llm.py` |
| 工具协议 | MCP Python SDK（MIT）+ 本地工具函数 | 现成 SDK | 本地工具优先直接函数注册；MCP 用于外部工具扩展 |
| 工具执行 | 全部经 `FileService` / `Sandbox.exec_line` | 自研复用 | 不新增绕过路径校验的执行通道 |
| 状态存储 | PostgreSQL Checkpoint（开发降级 MemorySaver） | 现成组件 | 生产与业务库同实例 |

未采用：Cline（TS 扩展，需假设 VS Code 扩展宿主）、OpenHands（重、自带运行时与 UI）、OpenAI Agents SDK（绑定 OpenAI 形态，BYOK 多网关弱）、Aider（CLI 工具，非服务化编排）。理由详见 ADR-002。

## 2. 图结构

```mermaid
flowchart LR
    IN([START]) --> INT[intent]
    INT --> CTX[context]
    CTX --> PLAN[plan]
    PLAN -->|有 tool_calls| SEL[tool_select]
    PLAN -->|无| SUM[summarize]
    SEL -->|风险=只读| EXE[execute]
    SEL -->|风险=写/执行| APV[interrupt 人工确认]
    APV -->|允许| EXE
    APV -->|拒绝| VER[verify]
    EXE --> VER
    VER -->|失败且 retry<2| PLAN
    VER -->|成功/耗尽| SUM
    SUM --> AUD[audit]
    AUD --> OUT([END])
```

## 3. 状态对象（TypedDict 草案）

```python
class AgentState(TypedDict):
    workspace_id: str
    user_id: str
    conversation_id: str
    messages: Annotated[list[dict], add_messages]
    context: dict            # {open_file, content_excerpt, selection, tree_digest}
    plan: list[dict]         # 待执行步骤
    pending_calls: list[dict]
    approved: dict[str, bool]
    tool_results: list[dict]
    retry_count: int
    error: str | None
    changed_files: list[str]
```

## 4. 节点职责

| 节点 | 输入 | 输出 | 技术 |
|---|---|---|---|
| `intent` | 用户消息 | `intent: chat \| edit \| run \| explain` | 规则关键词 + 模型轻判定（失败回退模型） |
| `context` | 工作区、打开文件 | 截断上下文（文件 ≤14000 字符、选区 ≤4000） | 复用 v0.0.1 `SYSTEM_PROMPT` 上下文拼装 |
| `plan` | 上下文、历史 | `tool_calls`（JSON Schema 约束） | 模型网关 `tools` 参数 + 解析校验（Pydantic） |
| `tool_select` | `tool_calls` | 按风险分流 | 白名单表（见决策树文档） |
| `interrupt` | 待确认调用 | `approved` | LangGraph `interrupt()` + 恢复 |
| `execute` | 已批准调用 | `tool_results` | 工具函数 → `FileService`/`exec_line` |
| `verify` | 结果 | 成败、是否重试 | `read_text` 回读校验、退出码校验 |
| `summarize` | 全部结果 | 流式 token + 变更清单 | 模型网关流式调用，复用 SSE 输出格式 |
| `audit` | 步骤摘要 | `audit_logs` 行 | `add_audit` |

## 5. 接口增量（规划）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/ai/agent/run` | 请求体同 `/chat` 加 `agent: true`；返回 SSE（新增事件 `step`、`approval_required`） |
| POST | `/api/v1/ai/agent/approve` | `{run_id, call_id, approved, note?}`；恢复被 `interrupt` 的图 |
| GET | `/api/v1/ai/agent/runs/{run_id}` | 查询步骤与审批状态（可按 `Last-Event-ID` 回放规划用 Redis Stream） |

## 6. 分层落地顺序（v0.0.2）

1. 抽出 `services/llm.py`（复用 v0.0.1 `_stream_upstream`）。
2. 建立 `services/agent/tools.py`（`read_file/list_tree/search_text/write_file/run_command`）。
3. 实现 `services/agent/graph.py`（StateGraph + MemorySaver → Postgres saver）。
4. 接入 `routers/ai.py` 新增 SSE 事件；前端 `AiPanel` 增加审批卡片。
5. 补 `tests/test_agent.py`（只读工具自动执行、写入必须确认、重试上限 2、拒绝后不重放）。
