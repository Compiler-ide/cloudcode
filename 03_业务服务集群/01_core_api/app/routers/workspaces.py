from __future__ import annotations

import shutil
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import get_current_user, get_owned_workspace
from ..models import Conversation, FileMeta, Message, ProjectEvent, User, Workspace
from ..schemas import WorkspaceCreate, WorkspaceRename
from ..services.audit import add_audit
from ..services.sync import get_hub
from ..services.files import workspace_root
from ..services.sandbox import SandboxError
from ..services.workspace_service import create_workspace

router = APIRouter(prefix="/api/v1/workspaces", tags=["workspaces"])


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _ws_dict(ws: Workspace, sandbox) -> dict:
    return {
        "id": ws.id,
        "name": ws.name,
        "template": ws.template,
        "mode": ws.mode,
        "status": "ready",
        "sandbox": sandbox.name if ws.mode == "cloud" else "local-bridge",
        "created_at": _iso(ws.created_at),
        "updated_at": _iso(ws.updated_at),
    }


@router.get("")
async def list_workspaces(
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    rows = (
        await session.execute(
            select(Workspace).where(Workspace.user_id == user.id).order_by(Workspace.updated_at.desc())
        )
    ).scalars().all()
    sandbox = request.app.state.sandbox
    return [_ws_dict(w, sandbox) for w in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create(
    payload: WorkspaceCreate,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    if payload.mode == "local":
        raise HTTPException(
            status_code=400,
            detail="本地文件夹模式将在 v0.0.3 随桌面本地桥提供；当前请使用云端沙箱模式。",
        )
    sandbox = request.app.state.sandbox
    try:
        ws = await create_workspace(
            session, sandbox, user.id, payload.name, payload.template, mode="cloud"
        )
    except SandboxError as exc:
        await session.rollback()
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    try:
        await get_hub().publish(
            user.id,
            "workspace.created",
            {"workspace_id": ws.id, "name": ws.name, "template": ws.template},
        )
    except Exception:  # noqa: BLE001
        pass
    return _ws_dict(ws, sandbox)


@router.get("/{workspace_id}")
async def detail(
    request: Request,
    ws: Workspace = Depends(get_owned_workspace),
) -> dict:
    return _ws_dict(ws, request.app.state.sandbox)


@router.patch("/{workspace_id}")
async def rename(
    payload: WorkspaceRename,
    request: Request,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    ws.name = payload.name.strip()
    ws.updated_at = datetime.now(timezone.utc)
    add_audit(session, "workspace.rename", user_id=ws.user_id, workspace_id=ws.id, detail=ws.name)
    await session.commit()
    await session.refresh(ws)
    try:
        await get_hub().publish(
            ws.user_id, "workspace.renamed", {"workspace_id": ws.id, "name": ws.name}
        )
    except Exception:  # noqa: BLE001
        pass
    return _ws_dict(ws, request.app.state.sandbox)


@router.delete("/{workspace_id}")
async def remove(
    request: Request,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    conv_ids = (
        await session.execute(select(Conversation.id).where(Conversation.workspace_id == ws.id))
    ).scalars().all()
    if conv_ids:
        await session.execute(delete(Message).where(Message.conversation_id.in_(conv_ids)))
    await session.execute(delete(Conversation).where(Conversation.workspace_id == ws.id))
    await session.execute(delete(FileMeta).where(FileMeta.workspace_id == ws.id))
    await session.execute(delete(ProjectEvent).where(ProjectEvent.workspace_id == ws.id))
    add_audit(session, "workspace.delete", user_id=ws.user_id, workspace_id=ws.id, detail=ws.name)
    await session.delete(ws)
    await session.commit()
    try:
        await request.app.state.sandbox.destroy(ws.id)
    except Exception:
        pass
    shutil.rmtree(workspace_root(ws.id), ignore_errors=True)
    try:
        await get_hub().publish(ws.user_id, "workspace.deleted", {"workspace_id": ws.id, "name": ws.name})
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "id": ws.id}
