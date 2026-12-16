# Agent 流程决策树

> **文档版本**：v0.0.1　|　**状态**：v0.0.2 设计基线　|　**更新**：2025-06-01　|　**对应发布**：v0.0.2（规划）

v0.0.1 仅实现「SSE 对话」，不含工具调用。本图给出 v0.0.2 引入 LangGraph 工具调用后的完整决策逻辑，作为实现与评测依据。配套：`02_Agent编排设计.md`、`00_产品与架构设计/03_技术架构/03_ADR/ADR-002_Agent编排选型.md`。

## 1. 主决策树

```mermaid
flowchart TD
    A[用户消息进入 /api/v1/ai/chat] --> B{鉴权与工作区归属?}
    B -- 否 --> B1[401/404 结束]
    B -- 是 --> C{有可用模型 Key?<br/>BYOK 头 > 服务端 env}
    C -- 否 --> C1[演示模式: 本地模板回复<br/>不进入 Agent 图]
    C -- 是 --> D{模式开关<br/>AGENT_ENABLED?}
    D -- 否 --> D1[纯 SSE 对话（v0.0.1 行为）]
    D -- 是 --> E[加载会话 Checkpoint]
    E --> F[intent 节点: 判断任务类型]
    F --> G{需要读写文件/执行命令?}
    G -- 否 --> G1[直接 summarize 流式回答]
    G -- 是 --> H[context 节点: 组装目标文件/选区/目录树摘要]
    H --> I[plan 节点: 生成步骤与 tool_calls]
    I --> J{工具在允许清单?}
    J -- 否 --> J1[拒绝该工具 → 返回说明]
    J -- 是 --> K{工具风险等级}
    K -- 只读 read/list/search --> L[execute 直接执行]
    K -- 写入/执行 write/patch/run --> M[interrupt 人工确认<br/>SSE approval_required]
    M --> N{用户决定}
    N -- 拒绝 --> N1[记录拒绝 → retry 或 summarize]
    N -- 允许 --> L
    L --> O{执行成功?}
    O -- 失败 --> P{重试次数 < 2?}
    P -- 是 --> I
    P -- 否 --> Q[verify 降级: 汇总失败原因]
    O -- 成功 --> R[verify 节点: 校验文件/输出]
    R --> S[summarize 节点: 流式输出结论 + 变更清单]
    G1 --> S
    N1 --> S
    J1 --> S
    Q --> S
    S --> T[audit_log agent.* + 存消息与 checkpoint]
```

## 2. 工具风险分级

| 等级 | 工具 | 是否需确认 | 底层能力 |
|---|---|---|---|
| 只读 | `list_tree`、`read_file`、`search_text` | 否 | `FileService.build_tree/read_text` |
| 写入 | `write_file`、`rename_entry`、`delete_entry` | 是（展示 diff） | `FileService.write_text/rename_entry/delete_entry` |
| 执行 | `run_command` | 是（展示命令全文） | `TerminalService/Sandbox.exec_line`（still 超时/截断/白名单） |
| 外部 | 联网检索、GitHub 写操作 | 是 + 显式开关 | v0.1.0 后评估 |

## 3. 安全红线

1. 所有工具必须走 `safe_resolve` 路径校验与 `workspace_id + user_id` 归属校验，禁止直接拼接 shell。
2. `delete_entry` 在 Agent 场景只允许删除工作区内相对路径，且必须人工确认；工作区根不可删。
3. 同一轮对话最多 2 次整体重试；同一工具连续失败 2 次停止并回报。
4. 每步工具调用写 `audit_log`，记录参数摘要（不记录文件全文与密钥）。
5. 用户拒绝后不得自动改写参数重试同一动作。
6. 上下文注入文件内容必须标注来源路径，防提示词注入污染系统指令。
