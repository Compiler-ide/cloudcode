from __future__ import annotations

import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from ..db import SessionLocal
from ..models import Workspace
from ..security import decode_access_token
from ..services.files import workspace_root

logger = logging.getLogger("cloudcode.terminal")
router = APIRouter()


@router.websocket("/ws/terminal/{workspace_id}")
async def terminal_ws(websocket: WebSocket, workspace_id: str) -> None:
    token = websocket.query_params.get("token", "")
    if not token:
        await websocket.close(code=4401)
        return
    try:
        payload = decode_access_token(token)
        user_id = payload.get("sub", "")
    except Exception:
        await websocket.close(code=4401)
        return

    async with SessionLocal() as session:
        ws = (
            await session.execute(
                select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user_id)
            )
        ).scalar_one_or_none()
        if ws is None:
            await websocket.close(code=4404)
            return

    sandbox = websocket.app.state.sandbox
    root = workspace_root(workspace_id)
    root.mkdir(parents=True, exist_ok=True)
    cwd = ""

    await websocket.accept()
    await websocket.send_json(
        {
            "type": "ready",
            "provider": sandbox.name,
            "fallback": getattr(sandbox, "fallback", False),
            "cwd": cwd,
        }
    )

    try:
        while True:
            data = await websocket.receive_json()
            mtype = data.get("type")
            if mtype == "ping":
                await websocket.send_json({"type": "pong"})
                continue
            if mtype != "command":
                continue
            command = str(data.get("command", "")).strip()
            if not command:
                continue
            if len(command) > 2000:
                await websocket.send_json({"type": "output", "data": "命令过长（上限 2000 字符）\r\n"})
                await websocket.send_json({"type": "exit", "code": 1, "cwd": cwd})
                continue
            if command in ("clear", "cls"):
                await websocket.send_json({"type": "clear"})
                await websocket.send_json({"type": "exit", "code": 0, "cwd": cwd})
                continue

            async def emit(text: str) -> None:
                await websocket.send_json({"type": "output", "data": text})

            try:
                code, cwd = await sandbox.exec_line(workspace_id, root, cwd, command, emit)
            except Exception as exc:
                logger.warning("terminal exec failed: %s", exc)
                code = 1
                await emit(f"\r\n[执行异常] {exc}\r\n")
            await websocket.send_json({"type": "exit", "code": code, "cwd": cwd})
    except WebSocketDisconnect:
        return
    except Exception as exc:  # pragma: no cover
        logger.info("terminal socket closed: %s", exc)
        try:
            await websocket.close(code=1011)
        except Exception:
            pass
