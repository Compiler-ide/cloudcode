"""BYOK 解析（v0.0.6）：请求头 > 服务端配置 > 账号级共享缓存（SyncHub 内存）。"""
from __future__ import annotations

from .sync import get_hub


def resolve_ai(request, user_id: str | None = None) -> tuple[str, str, str]:
    """返回 (base_url, api_key, model)；请求头优先，其次服务端 .env，最后账号共享缓存。"""
    from ..config import settings

    base_url = (request.headers.get("x-ai-base-url") or "").strip()
    api_key = (request.headers.get("x-ai-api-key") or "").strip()
    model = (request.headers.get("x-ai-model") or "").strip()
    if user_id and (not api_key or not base_url or not model):
        shared = get_hub().ai_settings_of(user_id)
        if shared:
            base_url = base_url or shared.get("base_url", "")
            api_key = api_key or shared.get("api_key", "")
            model = model or shared.get("model", "")
    base_url = base_url or settings.ai_base_url
    api_key = api_key or settings.ai_api_key.strip()
    model = model or settings.ai_model
    return base_url.rstrip("/"), api_key.strip(), model.strip()


__all__ = ["resolve_ai"]
