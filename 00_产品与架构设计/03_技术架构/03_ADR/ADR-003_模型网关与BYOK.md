# ADR-003：模型网关与 BYOK 策略

> 文档版本：v0.0.1 ｜ 状态：已采纳 ｜ 日期：2026-12-17

## 背景

v0.0.1 需要尽快提供可用的 AI 对话；用户当前未提供任何模型 API Key；未来需要支持多厂商（DeepSeek / 通义千问 / OpenAI / 自建网关）、配额与计费。

## 决策

1. **协议**：统一走 OpenAI-compatible `POST {base_url}/chat/completions`（`stream: true`），覆盖 DeepSeek、通义 DashScope 兼容模式、OpenAI 及大多数自建网关。
2. **v0.0.1 实现**：`httpx.AsyncClient.stream` 直连上游，自研 SSE 适配；**不引入** LiteLLM / openai SDK（减少首版依赖，协议简单）。
3. **Key 来源优先级**：
   `请求头 X-AI-Api-Key`（用户在界面"AI 设置"填写的 BYOK，仅存浏览器 `localStorage`）
   → `服务端 .env AI_API_KEY`
   → 都没有：**演示模式**，返回本地生成的示例回复并提示配置方式（不报错、不阻塞体验）。
4. **Key 安全**：服务端 Key 只放环境变量；用户 Key 仅经请求头透传，不写日志、不落库、不回显；审计日志只记录会话 ID 与工作区 ID。
5. **参数**：`X-AI-Base-Url`、`X-AI-Model` 可覆盖服务端默认值；仅允许 `http/https`；读取超时 120s、连接超时 10s；上游错误转为 SSE `error` 事件并用中文提示。
6. **v0.1.0 演进**：引入 LiteLLM 做多 Key 轮询、fallback、Token 计费与预算；配额/账单落 PostgreSQL；DeepSeek 等具体模型的路由策略按成本/延迟配置。

## 影响

- 无 Key 环境下产品仍完整可演示，且不伪造"真实模型"（界面明确显示"演示模式"）。
- 真实上游分支已实现但本机无 Key **未实测**；首次配置 Key 后应补一条真实流式冒烟测试。
- 未来接入企业 SSO 后，可将 BYOK 加密存服务端（KMS/Vault），当前不做。
