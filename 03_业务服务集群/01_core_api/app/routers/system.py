from __future__ import annotations

from fastapi import APIRouter, Request

from ..config import APP_VERSION, settings
from ..services.ai_providers import detect_provider

router = APIRouter(prefix="/api/v1", tags=["system"])


@router.get("/health")
async def health() -> dict:
    return {"status": "ok", "version": APP_VERSION}


@router.get("/system/status")
async def system_status(request: Request) -> dict:
    sandbox = request.app.state.sandbox
    cache = request.app.state.cache
    return {
        "name": settings.app_name,
        "version": APP_VERSION,
        "env": settings.app_env,
        "database": {
            "engine": "postgresql" if "postgres" in settings.sqlalchemy_url else "sqlite",
            "demo_fallback": settings.uses_sqlite,
        },
        "cache": {"engine": cache.name, "demo_fallback": cache.name.startswith("memory")},
        "sandbox": sandbox.describe(),
        "ai": {
            "mode": "live" if settings.ai_configured else "demo",
            "provider": detect_provider(settings.ai_base_url),
            "model": settings.ai_model,
            "base_url": settings.ai_base_url,
            "byok": True,
            "tool_calling": False,
        },
        "limits": {"max_upload_mb": 10, "max_editable_mb": 2},
        "demo_account": (
            {"email": "demo@cloudcode.dev", "password": "cloudcode123"}
            if settings.seed_demo and settings.app_env != "production"
            else None
        ),
    }
