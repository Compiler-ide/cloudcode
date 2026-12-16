from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..deps import get_owned_workspace
from ..models import Workspace
from ..schemas import FileCreateRequest, FileRenameRequest, FileWriteRequest
from ..services.audit import add_audit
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
        return {"path": normalize_rel(path), "content": text}
    except FileServiceError as exc:
        raise _fail(exc) from exc


@router.put("/content")
async def save_content(
    payload: FileWriteRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    root = workspace_root(ws.id)
    try:
        info = write_text(root, payload.path, payload.content)
        await record_file_meta(session, ws.id, root, info["path"])
        add_audit(session, "file.write", user_id=ws.user_id, workspace_id=ws.id, detail=info["path"])
        await session.commit()
        return info
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.post("/create", status_code=201)
async def create(
    payload: FileCreateRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    root = workspace_root(ws.id)
    try:
        info = create_entry(root, payload.path, payload.is_dir)
        await record_file_meta(session, ws.id, root, info["path"])
        add_audit(session, "file.create", user_id=ws.user_id, workspace_id=ws.id, detail=info["path"])
        await session.commit()
        return info
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.post("/rename")
async def rename(
    payload: FileRenameRequest,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    root = workspace_root(ws.id)
    old_rel = normalize_rel(payload.path)
    try:
        new_rel = rename_entry(root, payload.path, payload.new_name)
        await record_file_meta(session, ws.id, root, old_rel, removed=True)
        await record_file_meta(session, ws.id, root, new_rel)
        add_audit(session, "file.rename", user_id=ws.user_id, workspace_id=ws.id, detail=f"{old_rel} -> {new_rel}")
        await session.commit()
        return {"path": new_rel}
    except FileServiceError as exc:
        await session.rollback()
        raise _fail(exc) from exc


@router.delete("")
async def delete(
    path: str,
    ws: Workspace = Depends(get_owned_workspace),
    session: AsyncSession = Depends(get_session),
) -> dict:
    root = workspace_root(ws.id)
    rel = normalize_rel(path)
    try:
        delete_entry(root, path)
        await record_file_meta(session, ws.id, root, rel, removed=True)
        add_audit(session, "file.delete", user_id=ws.user_id, workspace_id=ws.id, detail=rel)
        await session.commit()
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
) -> dict:
    root = workspace_root(ws.id)
    saved: list[str] = []
    try:
        for item in files:
            data = await item.read()
            if len(data) > MAX_UPLOAD_BYTES:
                raise FileServiceError(f"文件 {item.filename} 超过 10MB 上传上限", 413)
            rel = save_upload(root, dir, item.filename or "untitled.txt", data)
            saved.append(rel)
        for rel in saved:
            await record_file_meta(session, ws.id, root, rel)
        add_audit(session, "file.upload", user_id=ws.user_id, workspace_id=ws.id, detail=",".join(saved)[:500])
        await session.commit()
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
