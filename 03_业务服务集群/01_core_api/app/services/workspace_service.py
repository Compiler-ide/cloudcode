from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import Workspace
from .audit import add_audit
from .files import seed_template, workspace_root


async def create_workspace(
    session: AsyncSession,
    sandbox,
    user_id: str,
    name: str,
    template: str = "blank",
    mode: str = "cloud",
) -> Workspace:
    ws = Workspace(user_id=user_id, name=name.strip()[:80] or "未命名工作区", template=template, mode=mode)
    session.add(ws)
    await session.flush()
    root = workspace_root(ws.id)
    root.mkdir(parents=True, exist_ok=True)
    seed_template(root, template)
    if mode == "cloud":
        await sandbox.ensure(ws.id)
    add_audit(session, "workspace.create", user_id=user_id, workspace_id=ws.id, detail=f"template={template}")
    await session.commit()
    await session.refresh(ws)
    return ws
