"""Agent 工具调用 API（v0.0.2）。

端点：
- POST /api/v1/agent/runs                 发起一次 Agent 运行，SSE 流式返回事件
- POST /api/v1/agent/runs/{run_id}/resume 人工确认（approve/reject）后继续，SSE 返回后续事件
- GET  /api/v1/agent/runs/{run_id}        查询运行状态
- GET  /api/v1/agent/runs                 列出当前用户最近的运行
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

from ..config import settings
from ..db import get_session
from ..deps import get_current_user
from ..models import AuditLog, ProjectEvent, User, Workspace
from ..schemas import AgentResumeRequest, AgentRunRequest
from ..services.agent.runtime import AgentRun, AgentRuntime
from ..services.ai_providers import detect_provider
from ..services.ai_settings import resolve_ai
from ..services.files import workspace_root

logger = logging.getLogger("cloudcode.agent")
router = APIRouter(prefix="/api/v1/agent", tags=["agent"])

_RUNTIME: AgentRuntime | None = None


def get_runtime() -> AgentRuntime:
    global _RUNTIME
    if _RUNTIME is None:
        _RUNTIME = AgentRuntime()
    return _RUNTIME


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


async def _owned_workspace(session: AsyncSession, user: User, workspace_id: str) -> Workspace:
    ws = (
        await session.execute(
            select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user.id)
        )
    ).scalar_one_or_none()
    if ws is None:
        raise HTTPException(status_code=404, detail="工作区不存在")
    return ws


def _resolve_upstream(request: Request, user_id: str | None = None) -> tuple[str, str, str]:
    return resolve_ai(request, user_id)


def _run_dict(run: AgentRun) -> dict:
    state = run.state or {}
    return {
        "id": run.run_id,
        "workspace_id": run.workspace_id,
        "status": run.status,
        "model": run.model,
        "final": run.final,
        "error": run.error,
        "pending": run.pending,
        "tool_runs": state.get("tool_runs") or [],
        "messages": state.get("messages") or [],
        "events": len(run.history),
        "created_at": run.created_at,
    }


async def _pump(run: AgentRun, task: asyncio.Task) -> AsyncGenerator[str, None]:
    """把 run.queue 里的事件推成 SSE；等待后台任务结束后再发收尾标记。

    注意：不能一看到 approval_required 就返回——run_agent 在发出该事件后才设置
    run.status，提前返回会让后续 resume 看到过期状态。这里以 task.done() 为准。
    """
    try:
        while True:
            try:
                evt = await asyncio.wait_for(run.queue.get(), timeout=0.5)
            except asyncio.TimeoutError:
                if task.done():
                    while True:
                        try:
                            evt2 = run.queue.get_nowait()
                        except asyncio.QueueEmpty:
                            break
                        yield _sse(evt2)
                        if evt2.get("__final__"):
                            return
                    return
                continue
            if evt.get("__final__"):
                # 任务已结束；把之前排队的事件排空（正常此时队列已空）
                return
            yield _sse(evt)
    except asyncio.CancelledError:  # pragma: no cover - 客户端断开
        task.cancel()
        raise


@router.post("/runs")
async def create_run(
    payload: AgentRunRequest,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    ws = await _owned_workspace(session, user, payload.workspace_id)
    base_url, api_key, model = _resolve_upstream(request, user.id)
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="未配置模型 API Key：请在 AI 设置中填写（仅存本机浏览器），或在服务端配置 AI_API_KEY；演示模式不支持 Agent",
        )
    run = get_runtime().create(
        user_id=user.id,
        workspace_id=ws.id,
        workspace_name=ws.name,
        workspace_template=ws.template,
        workspace_root=str(workspace_root(ws.id)),
        context_path=payload.context_path,
        context_content=payload.context_content,
        message=payload.message,
        base_url=base_url,
        api_key=api_key,
        model=model,
        sandbox=request.app.state.sandbox,
    )
    session.add(
        AuditLog(
            user_id=user.id,
            workspace_id=ws.id,
            action="agent.run",
            detail=f"run={run.run_id} model={model} provider={detect_provider(base_url)}",
        )
    )
    try:
        session.add(
            ProjectEvent(
                workspace_id=ws.id,
                user_id=user.id,
                event_type="agent.run",
                summary="Agent：" + payload.message.strip().splitlines()[0][:80],
                path=payload.context_path or "",
            )
        )
    except Exception:  # noqa: BLE001
        pass
    await session.commit()

    async def generate() -> AsyncGenerator[str, None]:
        yield _sse(
            {
                "type": "meta",
                "run_id": run.run_id,
                "mode": "live",
                "model": model,
                "provider": detect_provider(base_url),
                "workspace_id": ws.id,
            }
        )
        task = asyncio.create_task(get_runtime().execute(run))
        async for chunk in _pump(run, task):
            yield chunk

    return StreamingResponse(generate(), media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/runs/{run_id}/resume")
async def resume_run(
    run_id: str,
    payload: AgentResumeRequest,
    user: User = Depends(get_current_user),
):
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


@router.get("/runs/{run_id}/events")
async def get_run_events(run_id: str, user: User = Depends(get_current_user)) -> dict:
    """返回该 run 已产生的事件序列（用于刷新/断线后恢复时间线与审批卡）。"""
    run = get_runtime().get_for(run_id, user.id)
    if run is None:
        raise HTTPException(status_code=404, detail="运行不存在或已过期")
    return {"run_id": run.run_id, "status": run.status, "events": run.history}


@router.get("/runs/{run_id}")
async def get_run(run_id: str, user: User = Depends(get_current_user)) -> dict:
    run = get_runtime().get_for(run_id, user.id)
    if run is None:
        raise HTTPException(status_code=404, detail="运行不存在或已过期")
    return _run_dict(run)


@router.get("/runs")
async def list_runs(user: User = Depends(get_current_user)) -> list[dict]:
    return [_run_dict(r) for r in reversed(get_runtime().list_for(user.id))][:20]
