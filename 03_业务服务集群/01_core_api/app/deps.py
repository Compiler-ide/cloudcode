from __future__ import annotations

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .models import User, Workspace
from .security import decode_access_token

bearer_scheme = HTTPBearer(auto_error=False)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    session: AsyncSession = Depends(get_session),
) -> User:
    if credentials is None or not credentials.credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录或登录已过期")
    try:
        payload = decode_access_token(credentials.credentials)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录凭证无效")
    user = await session.get(User, payload.get("sub", ""))
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在")
    return user


async def get_owned_workspace(
    workspace_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Workspace:
    ws = (
        await session.execute(
            select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user.id)
        )
    ).scalar_one_or_none()
    if ws is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="工作区不存在")
    return ws


async def get_admin_user(user: User = Depends(get_current_user)) -> User:
    """管理端鉴权：仅 admin_emails 白名单内的邮箱；生产环境必须显式配置 ADMIN_EMAILS。"""
    from .config import settings

    raw = (settings.admin_emails or "").strip()
    allowed = {e.strip().lower() for e in raw.split(",") if e.strip()}
    if settings.app_env == "production" and not allowed:
        raise HTTPException(status_code=403, detail="管理后台未启用（未配置 ADMIN_EMAILS）")
    if allowed and user.email.lower() not in allowed:
        raise HTTPException(status_code=403, detail="无管理权限")
    return user
