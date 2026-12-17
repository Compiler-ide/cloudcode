"""OpenAI-compatible provider presets & upstream header builders.

The provider is derived from the resolved Base URL, so users can bring any
OpenAI-compatible gateway (BYOK) while common providers get one-click presets.
"""
from __future__ import annotations

from urllib.parse import urlparse
from uuid import uuid4

USER_AGENT = "CloudCode/0.0.3"

# id, label, base_url, default_model, suggested models, notes
PRESETS: list[dict] = [
    {
        "id": "custom",
        "label": "自定义（OpenAI 兼容）",
        "short": "自定义",
        "base_url": "",
        "default_model": "",
        "models": [],
        "doc_url": "",
        "note": "任意兼容 OpenAI Chat Completions 的服务或自建网关；地址通常以 /v1 结尾。",
    },
    {
        "id": "deepseek",
        "label": "DeepSeek",
        "short": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "doc_url": "https://api-docs.deepseek.com/zh-cn/",
        "note": "官方 API，OpenAI 兼容；Key 在 platform.deepseek.com 申请。",
    },
    {
        "id": "qwen",
        "label": "通义千问（DashScope 兼容模式）",
        "short": "千问",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "default_model": "qwen-plus",
        "models": ["qwen-turbo", "qwen-plus", "qwen-max", "qwen3-coder-plus", "qwen-long"],
        "doc_url": "https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope",
        "note": "阿里云百炼 DashScope 的 OpenAI 兼容模式；Key 在百炼控制台申请。",
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "short": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "deepseek/deepseek-chat",
        "models": [
            "deepseek/deepseek-chat",
            "openai/gpt-4o-mini",
            "anthropic/claude-3.5-sonnet",
            "google/gemini-2.0-flash-001",
            "qwen/qwen-2.5-coder-32b-instruct",
        ],
        "doc_url": "https://openrouter.ai/docs/quickstart",
        "note": "聚合多家模型，模型名带厂商前缀（如 deepseek/deepseek-chat）；可点“获取模型列表”拉取全量。",
    },
    {
        "id": "opencodego",
        "label": "OpenCode Go",
        "short": "OpenCodeGo",
        "base_url": "https://opencode.ai/inference/go/openai/v1",
        "default_model": "deepseek-v4.1-flash",
        "models": [
            "deepseek-v4.1-flash",
            "gpt-5.6-luna",
            "gpt-6-luna",
            "claude-haiku-5-5",
            "kimi-k3",
            "glm-5.3",
            "qwen3.7-plus",
            "gemini-4-argon",
        ],
        "doc_url": "https://opencode.ai/docs/console/go/",
        "note": "需 Go 订阅的 oc_sk_ 密钥；服务端会自动附带 x-opencode-session 会话头与 CloudCode User-Agent。",
    },
]

_BY_ID = {p["id"]: p for p in PRESETS}


def provider_presets() -> list[dict]:
    return [dict(p) for p in PRESETS]


def _host(base_url: str) -> str:
    try:
        return (urlparse(base_url).hostname or "").lower()
    except Exception:
        return ""


def detect_provider(base_url: str) -> str:
    host = _host(base_url or "")
    if "opencode.ai" in host:
        return "opencodego"
    if "openrouter.ai" in host:
        return "openrouter"
    if "deepseek.com" in host:
        return "deepseek"
    if "dashscope" in host or host.endswith(".aliyuncs.com"):
        return "qwen"
    return "custom"


def provider_label(provider_id: str) -> str:
    return _BY_ID.get(provider_id, {}).get("label", provider_id)


def upstream_headers(
    base_url: str,
    api_key: str,
    session_id: str | None = None,
    *,
    accept: str = "text/event-stream, application/json",
    json_body: bool = True,
) -> dict[str, str]:
    """Headers for an upstream call. Key stays in memory only."""
    headers: dict[str, str] = {
        "Authorization": f"Bearer {api_key}",
        "Accept": accept,
        "User-Agent": USER_AGENT,
    }
    if json_body:
        headers["Content-Type"] = "application/json"
    host = _host(base_url)
    if "opencode.ai" in host:
        # OpenCode Go routes requests by stable conversation session id.
        headers["x-opencode-session"] = (session_id or f"cloudcode-{uuid4().hex}")[:128]
    elif "openrouter.ai" in host:
        headers["X-Title"] = "CloudCode"
    return headers
