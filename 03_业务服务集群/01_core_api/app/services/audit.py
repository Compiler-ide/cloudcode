from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AuditLog


def add_audit(
    session: AsyncSession,
    action: str,
    user_id: str | None = None,
    workspace_id: str | None = None,
    detail: str = "",
) -> None:
    session.add(
        AuditLog(user_id=user_id, workspace_id=workspace_id, action=action, detail=detail[:2000])
    )
