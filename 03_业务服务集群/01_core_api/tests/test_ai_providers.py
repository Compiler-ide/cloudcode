from __future__ import annotations

def test_upstream_headers_helpers() -> None:
    from app.services.ai_providers import detect_provider, upstream_headers

    assert detect_provider("https://api.deepseek.com/v1") == "deepseek"
    assert detect_provider("https://dashscope.aliyuncs.com/compatible-mode/v1") == "qwen"
    assert detect_provider("https://openrouter.ai/api/v1") == "openrouter"
    assert detect_provider("https://opencode.ai/inference/go/openai/v1") == "opencodego"
    assert detect_provider("http://127.0.0.1:9000/v1") == "custom"

    h = upstream_headers("https://opencode.ai/inference/go/openai/v1", "k", session_id="chat-abc")
    assert h["x-opencode-session"] == "chat-abc"
    assert h["User-Agent"].startswith("CloudCode/")
    assert h["Authorization"] == "Bearer k"
    h2 = upstream_headers("https://openrouter.ai/api/v1", "k")
    assert h2["X-Title"] == "CloudCode" and "x-opencode-session" not in h2
