"""文件历史与回滚（v0.0.6，替代"Git 面板"的最小实现）。

- GET  /api/v1/workspaces/{id}/files/history?path=        文件历史快照列表
- GET  /api/v1/workspaces/{id}/files/history/{snap_id}?path=  取某快照内容
- GET  /api/v1/workspaces/{id}/files/history/{snap_id}/diff?path=  当前文件 vs 该快照的 diff
- POST /api/v1/workspaces/{id}/files/restore               恢复某快照为当前内容（会再存一次快照 + 广播）
- GET  /api/v1/workspaces/{id}/history/summary            工作区活动概览（按文件聚合）
"""
from __future__ import annotations

import difflib
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import get_owned_workspace
from ..models import ProjectEvent, Workspace
from ..schemas import FileRestoreRequest
from ..services.files import FileServiceError, normalize_rel, read_text, record_file_meta, safe_resolve, workspace_root, write_text
from ..services.file_history import list_snapshots, read_snapshot, snapshot_before_write
from ..services.sync import file_version, get_hub

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/files", tags=["history"])


@router.get("/history")
async def history_list(path: str, ws: Workspace = Depends(get_owned_workspace)) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(path)
    try:
        target = safe_resolve(root, rel)
    except FileServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    return {
        "path": rel,
        "exists": target.exists(),
        "version": file_version(root, rel),
        "snapshots": list_snapshots(root, rel),
    }


@router.get("/history/{snap_id}")
async def history_read(snap_id: str, path: str, ws: Workspace = Depends(get_owned_workspace)) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(path)
    content = read_snapshot(root, rel, snap_id)
    if content is None:
        raise HTTPException(status_code=404, detail="快照不存在")
    return {"path": rel, "id": snap_id, "content": content}


@router.get("/history/{snap_id}/diff")
async def history_diff(snap_id: str, path: str, ws: Workspace = Depends(get_owned_workspace)) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(path)
    old = read_snapshot(root, rel, snap_id)
    if old is None:
        raise HTTPException(status_code=404, detail="快照不存在")
    try:
        new = read_text(root, rel)
    except FileServiceError:
        new = ""
    diff = "\n".join(
        difflib.unified_diff(
            new.splitlines(), old.splitlines(),
            fromfile=f"current/{rel}", tofile=f"snapshot-{snap_id}/{rel}", lineterm="", n=3,
        )
    )
    return {"path": rel, "id": snap_id, "diff": diff[:12000], "truncated": len(diff) > 12000}


@router.post("/restore")
async def history_restore(
    payload: FileRestoreRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(payload.path)
    content = read_snapshot(root, rel, payload.snapshot_id)
    if content is None:
        raise HTTPException(status_code=404, detail="快照不存在")
    current = ""
    try:
        current = read_text(root, rel)
    except FileServiceError:
        current = ""
    if current and current != content:
        snapshot_before_write(root, rel, current)
    info = write_text(root, rel, content)
    await record_file_meta(session, ws.id, root, rel)
    # 项目事件 + 广播（跨端同步）
    try:
        from ..models import ProjectEvent as _PE

        session.add(
            _PE(
                workspace_id=ws.id, user_id=ws.user_id, event_type="file.restore",
                summary=f"恢复 {rel} 到快照 {payload.snapshot_id}", path=rel,
                device_id=payload.device_id or "", device_name=payload.device_name or "",
            )
        )
    except Exception:  # noqa: BLE001
        pass
    await session.commit()
    version = file_version(root, rel)
    try:
        await get_hub().publish(
            ws.user_id, "file.updated",
            {"workspace_id": ws.id, "workspace_name": ws.name, "path": rel, "version": version, "device_name": payload.device_name or ""},
            origin_device_id=payload.device_id or "",
        )
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "path": rel, "size": info["size"], "version": version}
