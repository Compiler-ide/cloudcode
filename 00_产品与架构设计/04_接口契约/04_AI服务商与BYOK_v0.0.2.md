# AI 服务商预设、BYOK 与 OpenCodeGo 接入（v0.0.2 增量）

> **文档版本**：v0.0.2　|　**状态**：已同步实现并实测　|　**更新**：2026-12-17　|　**对应发布**：v0.0.2

配套：`01_API契约说明.md`、`03_WS_SSE协议.md`、`../03_技术架构/03_ADR/ADR-003_模型网关与BYOK.md`。
实现：`03_业务服务集群/01_core_api/app/services/ai_providers.py`、`app/routers/ai.py`、`app/schemas.py`、`app/gateway.py`；前端：`src/components/Modals.tsx`（`AiSettingsModal`）、`src/api.ts`、`src/types.ts`。

## 1. 目标

用户可在 IDE 内「AI 设置」里自由选择预设或自定义任意 OpenAI Chat Completions 兼容服务，并可一键拉取模型列表、测试连通性；服务端仍可通过 `.env` 配置默认模型（BYOK 请求头优先）。

## 2. 内置服务商预设（`GET /api/v1/ai/providers`）

| id | 界面名称 | Base URL | 默认模型 | 备注 |
|---|---|---|---|---|
| `custom` | 自定义（OpenAI 兼容） | 用户填写 | 用户填写 | 任意兼容 `/chat/completions` 的服务或自建网关 |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | 可选 `deepseek-reasoner` |
| `qwen` | 通义千问（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | 可选 `qwen-turbo/qwen-max/qwen3-coder-plus/qwen-long` |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `deepseek/deepseek-chat` | 模型名带厂商前缀；可点「获取模型列表」 |
| `opencodego` | OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | `deepseek-v4.1-flash` | 需 Go 订阅的 `oc_sk_` 密钥；服务端自动附带 `x-opencode-session` |

服务端根据解析后的 Base URL 自动识别 `provider`（`detect_provider`），用于 `/system/status`、SSE `meta` 与日志。

## 3. 上游请求头策略（`upstream_headers`）

| 场景 | 附加头 |
|---|---|
| 全部 | `Authorization: Bearer <key>`、`User-Agent: CloudCode/0.0.2`、`Accept: text/event-stream, application/json` |
| `*.opencode.ai`（OpenCode Go） | `x-opencode-session: chat-{conversation_id}`（对话）/ `test-{user_id}-{nonce}`（测试）/ `models-{user_id}`（列表）。OpenCode Go 要求稳定的会话 ID 用于路由与缓存，缺少时上游返回 400 `MissingSessionID` |
| `openrouter.ai` | `X-Title: CloudCode` |

- Key 来源优先级：请求头 `X-AI-Api-Key` > 服务端 `AI_API_KEY`；Base URL 与模型同理。Key 不落库、不写日志、不出现在错误回显（错误信息内出现会被替换为 `***`）。
- 上游统一走 OpenAI Chat Completions：SSE `POST {base}/chat/completions`（`stream:true`）或非流式测试；仅解析 `choices[0].delta.content` / `message.content`（含 `reasoning_content` 兜底）。

## 4. 新增端点

### 4.1 `GET /api/v1/ai/providers`（无需登录）

返回预设数组：`[{id, label, short, base_url, default_model, models, doc_url, note}]`。前端弹窗首次打开拉取，失败时使用内置兜底列表。

### 4.2 `GET /api/v1/ai/models`（需登录；限流 30 次/分）

- 请求头：`X-AI-Base-Url` / `X-AI-Api-Key`（可选，缺省用服务端配置）。
- 上游：`GET {base}/models`；返回 `{provider, base_url, count, models: string[]}`（最多 400 个，按字典序）。
- 错误：未填 URL/Key → 400 中文提示；上游 4xx/5xx 或网络异常 → 502（截断 200 字符并脱敏）。

### 4.3 `POST /api/v1/ai/test`（需登录；限流 20 次/分）

- 请求体：`{model?: string, nonce?: string}`（`model` 缺省用请求头/服务端配置）。
- 行为：向上游发送最小非流式对话（"Reply with the single word: OK"，`max_tokens:128`，`temperature:0`），超时 connect 10s / read 45s。
- 成功：`{ok:true, provider, base_url, model, latency_ms, reply}`；回复可能为 `reasoning_content`（推理模型消耗 token 时）。
- 失败：未配置 Key → 400；网络失败 → 502 `连接失败：<异常类型>`；上游错误 → 502 `上游返回 <code>：<截断信息>`。

### 4.4 `POST /api/v1/ai/chat` 变更

- SSE `meta` 事件新增 `provider` 字段（demo 模式为 `"demo"`）。
- 上游请求经 `upstream_headers` 构造，OpenCodeGo 会自动带上 `chat-{conversation_id}` 会话头。
- 其他事件（`delta/done/error`）与请求体不变。

### 4.5 `GET /api/v1/system/status` 变更

`ai` 对象新增 `provider` 字段（`deepseek|qwen|openrouter|opencodego|custom`）。

## 5. OpenCodeGo 联调记录（2026-12-17）

| 检查 | 方法 | 结果 |
|---|---|---|
| 模型列表 | `GET https://opencode.ai/inference/go/openai/v1/models`（Bearer `oc_sk_...`） | **200**，37 个模型（含 `deepseek-v4.1-flash`、`gpt-5.6-luna`、`claude-haiku-5-5`、`kimi-k3`、`glm-5.3` 等） |
| 缺少会话头 | 直接 `POST /chat/completions` | 400 `MissingSessionID`（文档要求 `x-opencode-session`） |
| 非流式对话 | 带 `x-opencode-session` + `User-Agent: CloudCode/0.0.1` | 200，返回 `choices[0].message`（推理模型先输出 `reasoning_content`） |
| 流式对话 | `stream:true` | SSE `chat.completion.chunk`，`delta.content` 正常分片 |
| 后端 `/ai/test`（8011 验证实例，默认 OpenCodeGo） | `{"model":"deepseek-v4.1-flash"}` | **200** `ok=true, latency_ms≈2378, reply="OK"` |
| 后端 `/ai/models` | 无请求头（走服务端 Key） | **200** `count=37` |
| 后端 `/ai/chat` SSE | "用一句话介绍你自己，不超过30字" | `meta.mode=live, provider=opencodego`；`delta` 聚合回复正常；`done` |
| 前端弹窗 E2E（Chrome 无头） | 登录→打开工作区→AI 设置→OpenCodeGo→获取模型列表→测试连接→发消息 | 预设 5 个、自动填 BaseURL/模型、37 个模型建议、`连接成功 · 模型 deepseek-v4.1-flash · 2378 ms · 回复：OK`、对话走 live 模式无演示标签；console 0 错误 |

## 6. 配置示例（服务端默认走 OpenCodeGo）

```dotenv
AI_BASE_URL=https://opencode.ai/inference/go/openai/v1
AI_API_KEY=oc_sk_xxx        # 只写在服务器 .env，权限 600；不要提交仓库
AI_MODEL=deepseek-v4.1-flash
```

生产服务器由 Nginx 反代，后端出网需可访问 `opencode.ai`（美国节点直连即可；本地联调经由系统代理）。

## 7. 限制

- 推理型模型（如 `deepseek-v4.1-flash` 在流式下）可能先产生 `reasoning_content`（当前不透传到 UI，仅取 `content`），首字延迟取决于模型推理耗时。
- 模型列表来源于上游 `/models`，部分网关不返回或需要额外权限，此时仍可手动输入模型名。
- 预设里的模型为静态建议，以「获取模型列表」返回的实时列表为准。
