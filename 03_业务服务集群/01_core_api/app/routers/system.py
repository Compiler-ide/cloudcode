from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from ..config import APP_VERSION, settings
from ..services.ai_providers import detect_provider
from ..services.sync import get_hub
from ..deps import get_admin_user

router = APIRouter(prefix="/api/v1", tags=["system"])


@router.get("/health")
async def health() -> dict:
    return {"status": "ok", "version": APP_VERSION}


@router.get("/system/status")
async def system_status(request: Request) -> dict:
    sandbox = request.app.state.sandbox
    cache = request.app.state.cache
    shared_ai = None
    try:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            from ..security import decode_access_token

            uid = decode_access_token(auth[7:].strip()).get("sub", "")
            cfg = get_hub().ai_settings_of(uid) if uid else None
            if cfg:
                shared_ai = {"available": True, "model": cfg.get("model", ""), "base_url": cfg.get("base_url", "")}
    except Exception:  # noqa: BLE001
        shared_ai = None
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
            "tool_calling": True,
        },
        "shared_ai": shared_ai,
        "limits": {"max_upload_mb": 10, "max_editable_mb": 2},
        "demo_account": (
            {"email": "demo@cloudcode.dev", "password": "cloudcode123"}
            if settings.seed_demo and settings.app_env != "production"
            else None
        ),
    }


@router.get("/admin/stats")
async def admin_stats(request: Request, _admin=Depends(get_admin_user)) -> dict:
    """运营统计（v0.0.6 最小实现）：用户/工作区/文件/对话/事件/在线设备数，以及最近 20 条项目事件。

    说明：数据来自当前数据库与工作区目录；正式多租户配额/审计看板在 v0.1.0。
    """
    from ..db import SessionLocal
    from ..models import Conversation, FileMeta, ProjectEvent, User, Workspace
    from sqlalchemy import func, select

    async with SessionLocal() as session:
        users = (await session.execute(select(func.count()).select_from(User))).scalar() or 0
        workspaces = (await session.execute(select(func.count()).select_from(Workspace))).scalar() or 0
        files = (await session.execute(select(func.count()).select_from(FileMeta))).scalar() or 0
        convs = (await session.execute(select(func.count()).select_from(Conversation))).scalar() or 0
        events = (await session.execute(select(func.count()).select_from(ProjectEvent))).scalar() or 0
        recent = (
            await session.execute(
                select(ProjectEvent).order_by(ProjectEvent.created_at.desc()).limit(20)
            )
        ).scalars().all()
    hub = get_hub()
    online = sum(1 for s in hub._subs.values() if s.user_id)  # noqa: SLF001
    return {
        "users": users,
        "workspaces": workspaces,
        "files": files,
        "conversations": convs,
        "project_events": events,
        "online_devices": online,
        "recent_events": [
            {
                "id": e.id,
                "workspace_id": e.workspace_id,
                "type": e.event_type,
                "summary": e.summary,
                "path": e.path,
                "device_name": e.device_name,
                "created_at": e.created_at.isoformat() if e.created_at else None,
            }
            for e in recent
        ],
    }
