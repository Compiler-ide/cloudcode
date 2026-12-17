"""账号级多端同步（v0.0.5）。

- GET  /api/v1/sync/stream       SSE 长连接（鉴权：Authorization 头或 ?token=）
- POST /api/v1/sync/presence     心跳 + 当前工作区/文件
- GET  /api/v1/sync/devices      账号下在线设备列表
- GET  /api/v1/sync/status       在线设备数 + 心跳参数
- GET  /api/v1/sync/projects     跨端项目概览（每个工作区的最近活动/变更/在线端数）
- GET  /api/v1/sync/projects/{workspace_id}/changes  指定项目最近变更（增量拉取）
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import SessionLocal, get_session
from ..deps import get_current_user
from ..models import Conversation, ProjectEvent, User, Workspace
from ..schemas import SyncAiSettingsRequest, SyncPresenceRequest
from ..security import decode_access_token
from ..services.files import build_tree, workspace_root
from ..services.sync import DEVICE_TIMEOUT_SECONDS, HEARTBEAT_SECONDS, get_hub

logger = logging.getLogger("cloudcode.sync.router")
router = APIRouter(prefix="/api/v1/sync", tags=["sync"])

_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


async def _user_from_request(request: Request, token_q: str | None) -> User | None:
    """SSE 不能带 Authorization 头时（EventSource）允许 ?token= 查询参数鉴权。"""
    token = (token_q or "").strip()
    if not token:
        auth = request.headers.get("authorization") or ""
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
    if not token:
        return None
    try:
        payload = decode_access_token(token)
    except Exception:  # noqa: BLE001
        return None
    user_id = payload.get("sub", "")
    if not user_id:
        return None
    async with SessionLocal() as session:
        return await session.get(User, user_id)


def _parse_last_event_id(request: Request, raw: str | None) -> int | None:
    """解析续传游标：优先标准 `Last-Event-ID` 头，其次 `?last_event_id=` 查询参数。"""
    value = (request.headers.get("last-event-id") or raw or "").strip()
    if not value:
        return None
    try:
        return max(0, int(value))
    except ValueError:
        return None


@router.get("/stream")
async def sync_stream(
    request: Request,
    token: str | None = Query(default=None),
    device_id: str | None = Query(default=None),
    device_name: str = Query(default=""),
    platform: str = Query(default="web"),
    workspace_id: str | None = Query(default=None),
    last_event_id: str | None = Query(default=None),
):
    user = await _user_from_request(request, token)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录或登录已过期")
    device_id = (device_id or "").strip() or uuid.uuid4().hex[:12]
    device_name = device_name.strip()[:40] or device_id[:8]
    platform = platform.strip()[:20] or "web"
    hub = get_hub()

    sub = await hub.connect(
        user_id=user.id, device_id=device_id, device_name=device_name, platform=platform
    )
    if workspace_id:
        await hub.touch(device_id, workspace_id=workspace_id)

    # 断线续传（v0.0.7）：客户端带 Last-Event-ID / last_event_id 时，先补发遗漏事件
    resume_from = _parse_last_event_id(request, last_event_id)
    replay_events = hub.replay(user.id, resume_from) if resume_from is not None else []
    # 补发过的最大 seq：队列里可能重复投递同一事件，跳过避免重复
    replay_through = int(replay_events[-1].get("seq") or 0) if replay_events else 0

    async def generate():
        yield hub.sse(
            {
                "type": "connected",
                "ts": time.time(),
                "device_id": device_id,
                "user_id": user.id,
                "devices": hub.devices(user.id),
                "latest_seq": hub.latest_seq(user.id),
                "instance": hub.instance_id,
                "resumed_count": len(replay_events),
            }
        )
        for old_evt in replay_events:
            yield hub.sse(old_evt)
        await hub.publish(
            user.id,
            "device.online",
            {"device_id": device_id, "device_name": device_name, "platform": platform},
            origin_device_id=device_id,
            exclude_device=device_id,
        )
        try:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(sub.queue.get(), timeout=HEARTBEAT_SECONDS)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    sub.last_seen = time.time()
                    continue
                if int(evt.get("seq") or 0) <= replay_through:
                    continue  # 已在补发中投递过
                yield hub.sse(evt)
        finally:
            await hub.disconnect(device_id, sub)
            try:
                await hub.publish(
                    user.id,
                    "device.offline",
                    {"device_id": device_id},
                    origin_device_id=device_id,
                    exclude_device=device_id,
                )
            except Exception:  # noqa: BLE001
                pass

    return StreamingResponse(generate(), media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/presence")
async def presence(
    payload: SyncPresenceRequest,
    user: User = Depends(get_current_user),
) -> dict:
    hub = get_hub()
    if not any(d["device_id"] == payload.device_id for d in hub.devices(user.id)):
        await hub.register(
            user_id=user.id,
            device_id=payload.device_id,
            device_name=payload.device_name or payload.device_id[:8],
            platform=payload.platform or "web",
        )
    await hub.touch(payload.device_id, workspace_id=payload.workspace_id, file=payload.file)
    return {"ok": True, "online": hub.count_online(user.id), "devices": hub.devices(user.id)}


@router.post("/ai-settings")
async def share_ai_settings(
    payload: SyncAiSettingsRequest,
    user: User = Depends(get_current_user),
) -> dict:
    """把 BYOK 设置（Base URL / 模型 / Key）上报给账号级内存缓存，供同账号其他端（手机）复用。

    安全：仅存进程内存、不写库、不写日志、不出现在任何响应；仅本人可读。
    """
    if not payload.base_url.strip() or not payload.model.strip() or not payload.api_key.strip():
        raise HTTPException(status_code=400, detail="base_url / model / api_key 均不能为空")
    hub = get_hub()
    hub.set_ai_settings(
        payload.device_id,
        base_url=payload.base_url,
        model=payload.model,
        api_key=payload.api_key,
    )
    return {"ok": True, "available": True}


@router.get("/ai-settings")
async def get_ai_settings(user: User = Depends(get_current_user)) -> dict:
    """返回账号级 AI 设置是否可用（不返回 Key 本身，只返回脱敏信息）。"""
    cfg = get_hub().ai_settings_of(user.id)
    if not cfg:
        return {"available": False, "base_url": "", "model": ""}
    return {
        "available": True,
        "base_url": cfg.get("base_url", ""),
        "model": cfg.get("model", ""),
    }


@router.get("/devices")
async def devices(user: User = Depends(get_current_user)) -> list[dict]:
    return get_hub().devices(user.id)


@router.get("/status")
async def sync_status(user: User = Depends(get_current_user)) -> dict:
    hub = get_hub()
    return {
        "online_devices": hub.count_online(user.id),
        "devices": hub.devices(user.id),
        "heartbeat_seconds": HEARTBEAT_SECONDS,
        "device_timeout_seconds": DEVICE_TIMEOUT_SECONDS,
    }


def _count_tree(nodes: list[dict]) -> tuple[int, int]:
    files = 0
    dirs = 0
    for n in nodes:
        if n.get("is_dir"):
            dirs += 1
            f, d = _count_tree(n.get("children") or [])
            files += f
            dirs += d
        else:
            files += 1
    return files, dirs


@router.get("/projects")
async def projects(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """当前账号下全部项目（跨端一致）：文件规模、最近变更、在线端数。"""
    rows = (
        await session.execute(
            select(Workspace).where(Workspace.user_id == user.id).order_by(Workspace.updated_at.desc())
        )
    ).scalars().all()
    hub = get_hub()
    online_by_ws: dict[str, int] = {}
    for d in hub.devices(user.id):
        if d.get("workspace_id"):
            online_by_ws[d["workspace_id"]] = online_by_ws.get(d["workspace_id"], 0) + 1

    ev_rows = (
        await session.execute(
            select(ProjectEvent)
            .where(ProjectEvent.user_id == user.id)
            .order_by(ProjectEvent.created_at.desc())
            .limit(400)
        )
    ).scalars().all()
    latest_event: dict[str, dict[str, Any]] = {}
    event_count: dict[str, int] = {}
    for e in ev_rows:
        event_count[e.workspace_id] = event_count.get(e.workspace_id, 0) + 1
        if e.workspace_id not in latest_event:
            latest_event[e.workspace_id] = {
                "type": e.event_type,
                "summary": e.summary,
                "path": e.path,
                "device_name": e.device_name,
                "origin": e.device_id,
                "created_at": e.created_at.isoformat() if e.created_at else None,
            }

    out: list[dict] = []
    for ws in rows:
        root = workspace_root(ws.id)
        files, dirs = _count_tree(build_tree(root) if root.exists() else [])
        out.append(
            {
                "id": ws.id,
                "name": ws.name,
                "template": ws.template,
                "mode": ws.mode,
                "files": files,
                "dirs": dirs,
                "event_count": event_count.get(ws.id, 0),
                "latest_event": latest_event.get(ws.id),
                "online_devices": online_by_ws.get(ws.id, 0),
                "created_at": ws.created_at.isoformat() if ws.created_at else None,
                "updated_at": ws.updated_at.isoformat() if ws.updated_at else None,
            }
        )
    return out


@router.get("/projects/{workspace_id}/changes")
async def project_changes(
    workspace_id: str,
    since: str | None = Query(default=None, description="ISO 时间；返回该时间之后的变更"),
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    ws = (
        await session.execute(
            select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user.id)
        )
    ).scalar_one_or_none()
    if ws is None:
        raise HTTPException(status_code=404, detail="工作区不存在")
    q = select(ProjectEvent).where(
        ProjectEvent.workspace_id == workspace_id, ProjectEvent.user_id == user.id
    )
    if since:
        from datetime import datetime, timezone

        try:
            since_dt = datetime.fromisoformat(since.replace("Z", "+00:00"))
            if since_dt.tzinfo is None:
                since_dt = since_dt.replace(tzinfo=timezone.utc)
            q = q.where(ProjectEvent.created_at > since_dt)
        except ValueError:
            raise HTTPException(status_code=400, detail="since 不是合法 ISO 时间") from None
    rows = (
        await session.execute(q.order_by(ProjectEvent.created_at.desc()).limit(limit))
    ).scalars().all()
    convs = (
        await session.execute(
            select(Conversation).where(
                Conversation.workspace_id == workspace_id, Conversation.user_id == user.id
            )
        )
    ).scalars().all()
    return {
        "workspace_id": workspace_id,
        "name": ws.name,
        "events": [
            {
                "id": e.id,
                "type": e.event_type,
                "summary": e.summary,
                "path": e.path,
                "device_name": e.device_name,
                "origin": e.device_id,
                "created_at": e.created_at.isoformat() if e.created_at else None,
            }
            for e in rows
        ],
        "conversations": len(convs),
        "online_devices": get_hub().count_online(user.id),
        "version": len(rows),
        "since": since,
    }
