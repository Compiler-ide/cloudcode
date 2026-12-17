from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import get_owned_workspace
from ..models import ProjectEvent, Workspace
from ..schemas import FileCreateRequest, FileRenameRequest, FileWriteRequest
from ..services.audit import add_audit
from ..services.sync import file_version as _file_version
from ..services.file_history import snapshot_before_write as _snapshot_before_write
from ..services.sync import get_hub as _get_hub
from ..services.files import (
    FileServiceError,
    build_tree,
    create_entry,
    delete_entry,
    normalize_rel,
    read_text,
    record_file_meta,
    rename_entry,
    safe_resolve,
    save_upload,
    workspace_root,
    write_text,
    zip_bytes,
)

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/files", tags=["files"])
MAX_UPLOAD_BYTES = 10 * 1024 * 1024


async def _record_event(
    session: AsyncSession,
    ws: Workspace,
    event_type: str,
    summary: str,
    path: str = "",
    device_id: str = "",
    device_name: str = "",
) -> None:
    """落库项目变更流水（跨端"项目记录"）。失败不阻断主流程。"""
    try:
        session.add(
            ProjectEvent(
                workspace_id=ws.id,
                user_id=ws.user_id,
                event_type=event_type,
                summary=summary[:300],
                path=path[:1024],
                device_id=device_id[:40],
                device_name=device_name[:80],
            )
        )
    except Exception:  # noqa: BLE001
        pass


async def _broadcast(
    ws: Workspace,
    event_type: str,
    payload: dict,
    device_id: str = "",
    device_name: str = "",
) -> None:
    """向账号下其他设备广播（含发起端，发起端按 origin 去重）。"""
    try:
        await _get_hub().publish(
            ws.user_id,
            event_type,
            {**payload, "workspace_id": ws.id, "workspace_name": ws.name, "device_name": device_name},
            origin_device_id=device_id,
        )
    except Exception:  # noqa: BLE001
        pass


def workspace_quota_check(root, extra_files: int = 0, extra_bytes: int = 0) -> None:
    """工作区配额检查（文件数/总字节）；超限抛 413。"""
    from ..config import settings as _settings

    max_files = int(getattr(_settings, "workspace_max_files", 0) or 0)
    max_bytes = int(getattr(_settings, "workspace_max_bytes", 0) or 0)
    if max_files <= 0 and max_bytes <= 0:
        return
    files = 0
    total = 0
    try:
        for p in root.rglob("*"):
            if any(part in {".git", "node_modules", ".venv", "__pycache__"} for part in p.parts):
                continue
            if p.is_file():
                files += 1
                total += p.stat().st_size
    except OSError:
        return
    if max_files and files + extra_files > max_files:
        raise HTTPException(
            status_code=413,
            detail=f"工作区文件数已达上限（{max_files}），请删除不需要的文件后再试",
        )
    if max_bytes and total + extra_bytes > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"工作区总大小已达上限（{max_bytes // (1024 * 1024)}MB），请清理后再试",
        )


def _fail(exc: FileServiceError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


@router.get("/tree")
async def tree(ws: Workspace = Depends(get_owned_workspace)) -> dict:
    root = workspace_root(ws.id)
    root.mkdir(parents=True, exist_ok=True)
    return {"root": root.name, "entries": build_tree(root)}


@router.get("/content")
async def content(path: str, ws: Workspace = Depends(get_owned_workspace)) -> dict:
    root = workspace_root(ws.id)
    try:
        text = read_text(root, path)
        rel = normalize_rel(path)
        return {"path": rel, "content": text, "version": _file_version(root, rel)}
    except FileServiceError as exc:
        raise _fail(exc) from exc


@router.put("/content")
async def save_content(
    payload: FileWriteRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
    x_device_id: str | None = Header(default=None),
    x_device_name: str | None = Header(default=None),
) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(payload.path)
    current = _file_version(root, rel)
    if payload.expected_version is not None and payload.expected_version != current:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "文件已被其他设备修改，请重新加载后再保存",
                "path": rel,
                "current_version": current,
            },
        )
    try:
        existing = 0
        old_text: str | None = None
        try:
            _t = safe_resolve(root, rel)
            if _t.exists() and _t.is_file():
                existing = _t.stat().st_size
                old_text = _t.read_text(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            existing = 0
            old_text = None
        workspace_quota_check(root, 0, max(0, len(payload.content.encode("utf-8")) - existing))
        if old_text is not None and old_text != payload.content:
            try:
                _snapshot_before_write(root, rel, old_text)
            except Exception:  # noqa: BLE001
                pass
        info = write_text(root, payload.path, payload.content)
        await record_file_meta(session, ws.id, root, info["path"])
        add_audit(session, "file.write", user_id=ws.user_id, workspace_id=ws.id, detail=info["path"])
        await _record_event(
            session, ws, "file.write", f"保存 {info['path']}", info["path"],
            x_device_id or "", x_device_name or "",
        )
        await session.commit()
        info["version"] = _file_version(root, rel)
        await _broadcast(
            ws, "file.updated",
            {"path": rel, "version": info["version"], "device_name": x_device_name or ""},
            x_device_id or "", x_device_name or "",
        )
        return info
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.post("/create", status_code=201)
async def create(
    payload: FileCreateRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
    x_device_id: str | None = Header(default=None),
    x_device_name: str | None = Header(default=None),
) -> dict:
    root = workspace_root(ws.id)
    try:
        if not payload.is_dir:
            workspace_quota_check(root, 1, 0)
        info = create_entry(root, payload.path, payload.is_dir)
        await record_file_meta(session, ws.id, root, info["path"])
        add_audit(session, "file.create", user_id=ws.user_id, workspace_id=ws.id, detail=info["path"])
        await _record_event(session, ws, "file.create", f"新建 {'目录' if payload.is_dir else '文件'} {info['path']}", info["path"], x_device_id or "", x_device_name or "")
        await session.commit()
        await _broadcast(ws, "file.created", {"path": info["path"], "is_dir": info["is_dir"]}, x_device_id or "", x_device_name or "")
        return info
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.post("/rename")
async def rename(
    payload: FileRenameRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
    x_device_id: str | None = Header(default=None),
    x_device_name: str | None = Header(default=None),
) -> dict:
    root = workspace_root(ws.id)
    try:
        new_rel = rename_entry(root, payload.path, payload.new_name)
        old_rel = normalize_rel(payload.path)
        try:
            _t = safe_resolve(root, new_rel)
            if _t.exists() and _t.is_file():
                _snapshot_before_write(root, new_rel, _t.read_text(encoding="utf-8", errors="replace"))
        except Exception:  # noqa: BLE001
            pass
        await record_file_meta(session, ws.id, root, old_rel, removed=True)
        await record_file_meta(session, ws.id, root, new_rel)
        add_audit(session, "file.rename", user_id=ws.user_id, workspace_id=ws.id, detail=f"{old_rel} -> {new_rel}")
        await _record_event(session, ws, "file.rename", f"重命名 {old_rel} → {new_rel}", new_rel, x_device_id or "", x_device_name or "")
        await session.commit()
        await _broadcast(ws, "file.renamed", {"old_path": old_rel, "path": new_rel}, x_device_id or "", x_device_name or "")
        return {"path": new_rel}
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.delete("")
async def delete(
    path: str,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
    x_device_id: str | None = Header(default=None),
    x_device_name: str | None = Header(default=None),
) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(path)
    try:
        try:
            _t = safe_resolve(root, rel)
            if _t.exists() and _t.is_file():
                _snapshot_before_write(root, rel, _t.read_text(encoding="utf-8", errors="replace"))
        except Exception:  # noqa: BLE001
            pass
        delete_entry(root, path)
        await record_file_meta(session, ws.id, root, rel, removed=True)
        add_audit(session, "file.delete", user_id=ws.user_id, workspace_id=ws.id, detail=rel)
        await _record_event(session, ws, "file.delete", f"删除 {rel}", rel, x_device_id or "", x_device_name or "")
        await session.commit()
        await _broadcast(ws, "file.deleted", {"path": rel}, x_device_id or "", x_device_name or "")
        return {"ok": True, "path": rel}
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.post("/upload")
async def upload(
    files: list[UploadFile] = File(...),
    dir: str = Form(""),
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
    x_device_id: str | None = Header(default=None),
    x_device_name: str | None = Header(default=None),
) -> dict:
    root = workspace_root(ws.id)
    saved: list[str] = []
    try:
        buffered: list[tuple[str, bytes]] = []
        pending_bytes = 0
        for item in files:
            data = await item.read()
            if len(data) > MAX_UPLOAD_BYTES:
                raise FileServiceError(f"文件 {item.filename} 超过 10MB 上传上限", 413)
            pending_bytes += len(data)
            buffered.append((item.filename or "untitled.txt", data))
        workspace_quota_check(root, len(buffered), pending_bytes)
        for filename, data in buffered:
            rel = save_upload(root, dir, filename, data)
            saved.append(rel)
        for rel in saved:
            await record_file_meta(session, ws.id, root, rel)
        add_audit(session, "file.upload", user_id=ws.user_id, workspace_id=ws.id, detail=",".join(saved)[:500])
        await _record_event(session, ws, "file.upload", f"上传 {', '.join(saved)[:120]}", ",".join(saved[:5]), x_device_id or "", x_device_name or "")
        await session.commit()
        await _broadcast(ws, "file.uploaded", {"paths": saved}, x_device_id or "", x_device_name or "")
        return {"saved": saved}
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.get("/download")
async def download(path: str, ws: Workspace = Depends(get_owned_workspace)):
    root = workspace_root(ws.id)
    try:
        target = safe_resolve(root, path, allow_root=True)
    except FileServiceError as exc:
        raise _fail(exc) from exc
    if not target.exists():
        raise HTTPException(status_code=404, detail="路径不存在")
    if target.is_file():
        return FileResponse(target, filename=target.name, media_type="application/octet-stream")
    try:
        data, name = zip_bytes(root, path)
    except FileServiceError as exc:
        raise _fail(exc) from exc
    fallback = f"workspace-{ws.id[:8]}.zip"
    headers = {
        "Content-Disposition": f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(name)}"
    }
    return Response(content=data, media_type="application/zip", headers=headers)
