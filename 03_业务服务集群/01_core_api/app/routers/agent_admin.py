"""Agent 管理端（v0.0.6）：查看/继续账号下的 Agent 运行（跨端接续）。

- GET  /api/v1/agent/admin/runs            当前账号最近运行（含状态/待确认/摘要）
- GET  /api/v1/agent/admin/runs/{id}/events 运行事件历史
- POST /api/v1/agent/admin/runs/{id}/resume 继续运行（批准/拒绝），SSE 返回后续事件
- POST /api/v1/agent/admin/runs            在任意端发起一次 Agent 运行（如手机端）
"""
from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncGenerator

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import get_current_user
from ..models import ProjectEvent, User, Workspace
from ..schemas import AgentResumeRequest, AgentRunAdminRequest
from ..services.agent.runtime import AgentRun
from ..services.ai_settings import resolve_ai
from ..services.ai_providers import detect_provider
from ..services.files import workspace_root
from .agent import _pump, _sse, _SSE_HEADERS, get_runtime

logger = logging.getLogger("cloudcode.agent.admin")
router = APIRouter(prefix="/api/v1/agent/admin", tags=["agent-admin"])


def _summary(run: AgentRun) -> dict:
    state = run.state or {}
    return {
        "id": run.run_id,
        "workspace_id": run.workspace_id,
        "status": run.status,
        "model": run.model,
        "final": run.final[:200],
        "error": run.error,
        "pending": run.pending,
        "tool_runs": state.get("tool_runs") or [],
        "message": (state.get("messages") or [{}])[0].get("content", "")[:200] if state.get("messages") else "",
        "created_at": run.created_at,
        "event_count": len(run.history),
    }


@router.get("/runs")
async def list_runs(user: User = Depends(get_current_user)) -> list[dict]:
    runs = sorted(get_runtime().list_for(user.id), key=lambda r: r.created_at, reverse=True)
    return [_summary(r) for r in runs[:20]]


@router.get("/runs/{run_id}/events")
async def run_events(run_id: str, user: User = Depends(get_current_user)) -> dict:
    run = get_runtime().get_for(run_id, user.id)
    if run is None:
        raise HTTPException(status_code=404, detail="运行不存在或已过期")
    return {"run_id": run.run_id, "status": run.status, "pending": run.pending, "events": run.history}


@router.post("/runs/{run_id}/resume")
async def resume_run(run_id: str, payload: AgentResumeRequest, user: User = Depends(get_current_user)):
    run = get_runtime().get_for(run_id, user.id)
    if run is None:
        raise HTTPException(status_code=404, detail="运行不存在或已过期")
    if run.status != "approval_required" or not run.pending:
        raise HTTPException(status_code=409, detail="当前运行不在等待确认状态")
    pending_call = run.pending.get("call_id")
    if payload.call_id and pending_call and payload.call_id != pending_call:
        raise HTTPException(status_code=409, detail="确认的操作已变更，请刷新后重试")

    async def generate() -> AsyncGenerator[str, None]:
        yield _sse({"type": "resuming", "run_id": run.run_id, "approve": payload.approve})
        task = asyncio.create_task(get_runtime().execute(run, resume={"approve": payload.approve}))
        async for chunk in _pump(run, task):
            yield chunk

    return StreamingResponse(generate(), media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/runs")
async def create_run_admin(
    payload: AgentRunAdminRequest,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    ws = (
        await session.execute(
            select(Workspace).where(Workspace.id == payload.workspace_id, Workspace.user_id == user.id)
        )
    ).scalar_one_or_none()
    if ws is None:
        raise HTTPException(status_code=404, detail="工作区不存在")
    base_url, api_key, model = resolve_ai(request, user.id)
    if not api_key:
        raise HTTPException(status_code=400, detail="未配置模型 API Key（可在网页端 AI 设置中填写，同账号其他端会自动复用）")
    run = get_runtime().create(
        user_id=user.id,
        workspace_id=ws.id,
        workspace_name=ws.name,
        workspace_template=ws.template,
        workspace_root=str(workspace_root(ws.id)),
        context_path=None,
        context_content=None,
        message=payload.message,
        base_url=base_url,
        api_key=api_key,
        model=model,
        sandbox=request.app.state.sandbox,
    )
    try:
        session.add(ProjectEvent(workspace_id=ws.id, user_id=user.id, event_type="agent.run", summary="Agent：" + payload.message[:80]))
        await session.commit()
    except Exception:  # noqa: BLE001
        pass

    async def generate() -> AsyncGenerator[str, None]:
        yield _sse({"type": "meta", "run_id": run.run_id, "mode": "live", "model": model, "provider": detect_provider(base_url), "workspace_id": ws.id})
        task = asyncio.create_task(get_runtime().execute(run))
        async for chunk in _pump(run, task):
            yield chunk

    return StreamingResponse(generate(), media_type="text/event-stream", headers=_SSE_HEADERS)
