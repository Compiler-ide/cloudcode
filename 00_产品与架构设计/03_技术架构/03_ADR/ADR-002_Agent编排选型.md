# ADR-002：Agent 编排选型（LangGraph 自研节点 vs 现成编码 Agent SDK）

> 文档版本：v0.0.1 ｜ 状态：已采纳（v0.0.2 实施）｜ 日期：2026-12-17
> 对应功能：FEAT-0506；详细状态图见 `04_AI能力层/02_agent_runtime/02_Agent编排设计.md` 与 `01_Agent流程决策树.md`。

## 背景

云端 IDE 的 AI 需要从"只会聊天"升级为"能读文件、改文件、跑命令"的编码 Agent。核心约束：

1. 工具只能通过我们的 `FileService` / `TerminalService` 操作，以保证**审计、快照、多租户归属校验**；
2. 任何写文件 / 删除 / 执行命令 / 联网都必须**人工确认**（Human-in-the-loop），确认后可**断点续跑**；
3. 同一套 Agent 需要同时服务云端沙箱与未来本地桥（v0.0.3）；
4. 模型必须支持多家（OpenAI-compatible），不能锁死单一厂商；
5. 需要逐 Token 流式推给前端，并记录每一步工具调用与费用。

## 候选对比

| 方案 | 类型 | 能否嵌入 FastAPI 后端 | 工具走我们 FileService | 人工确认 / 断点续跑 | 多 Provider | 结论 |
|---|---|---|---|---|---|---|
| **LangGraph（MIT）** | 图编排框架 + 可插拔 LLM | 能（Python 库） | 能（自写 Tool） | **原生 `interrupt` + Checkpointer（Postgres/Redis）** | 通过 OpenAI-compatible 客户端或 LangChain 适配 | **采纳** |
| Cline（Apache-2.0） | VS Code 扩展（TS） | 不能直接；只能整体走 code-server 路线 | 难（扩展内直接 fs/终端） | 扩展 UI 内确认 | 扩展内配置 | 不采纳；绑定扩展宿主与 code-server 路线 |
| OpenHands（MIT） | 完整 Agent 平台（runtime + UI + sandbox） | 部分可拆，但整体耦合 | 会接管 sandbox 抽象 | 自带 | 自带 | 不采纳；过重，替换我们的沙箱/文件/配额 |
| OpenAI Agents SDK（MIT） | Agent SDK | 能 | 能 | 有 handoff/guardrail，但图状态与持久化弱于 LangGraph | 偏 OpenAI 生态 | 备选；若只用单厂商且流程简单可选 |
| PydanticAI（MIT） | 类型安全 Agent 框架 | 能 | 能 | 可用但生态较新 | 支持多模型 | 备选观察 |
| Aider（Apache-2.0） | CLI 编码助手 | 可作为沙箱内子进程 | 绕过 FileService，直接改盘 | 弱（终端交互） | 强 | 不作为编排核心；v0.0.3 可评估接入为"补丁引擎"工具 |

## 决策

- **v0.0.1**：不引入 Agent 框架。AI 面板仅做 SSE 对话（上下文=当前文件），没有工具执行能力。降低首版复杂度与风险。
- **v0.0.2**：引入 **LangGraph** 构建显式 `StateGraph`：
  `intent → context → plan → tool_select → (human_confirm) → execute → verify → (retry ≤2) → summarize → audit`
  - 复用：LangGraph 图引擎、`interrupt/resume`、`AsyncPostgresSaver` 检查点、MCP Python SDK 工具协议、OpenAI-compatible 模型调用。
  - 自研：节点函数、状态 Schema、工具定义（read_file/list_files/write_file/delete_file/run_command/git_*）、策略引擎（风险分级）、确认卡协议、快照/回滚、SSE 事件桥接、审计落库。
  - 工具**禁止**绕过 FileService：写文件前记录快照，执行后校验结果；终端命令在沙箱内执行并记录退出码与摘要。
- **多 Agent**：v0.0.2 单 Agent 图；v0.1 再评估 supervisor / 子图（审阅 Agent、测试 Agent）。

## 影响

- 后端新增依赖：`langgraph`、`langgraph-checkpoint-postgres`、`mcp`（v0.0.2 再安装，v0.0.1 不引入）。
- 前端新增协议：SSE 事件增加 `tool_proposal`、`confirm_required`、`tool_result`；提供确认/拒绝按钮；`POST /api/v1/ai/agent/{run_id}/resume`。
- 安全基线：提示注入防护（文件内容视作不可信数据）、工具白名单、命令限制与人工确认、全程审计。
