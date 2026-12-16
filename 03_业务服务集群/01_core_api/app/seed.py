from __future__ import annotations

import logging

from sqlalchemy import select

from .config import settings
from .db import SessionLocal
from .models import User
from .security import hash_password
from .services.workspace_service import create_workspace

logger = logging.getLogger("cloudcode.seed")

DEMO_EMAIL = "demo@cloudcode.dev"
DEMO_PASSWORD = "cloudcode123"


async def seed_demo(sandbox) -> None:
    if not settings.seed_demo or settings.app_env == "production":
        return
    async with SessionLocal() as session:
        existing = (
            await session.execute(select(User).where(User.email == DEMO_EMAIL))
        ).scalar_one_or_none()
        if existing is not None:
            return
        user = User(
            email=DEMO_EMAIL,
            name="演示用户",
            password_hash=hash_password(DEMO_PASSWORD),
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        await create_workspace(session, sandbox, user.id, "Python 起步项目", "python")
        await create_workspace(session, sandbox, user.id, "个人主页 · 网页模板", "web")
        logger.info("已创建演示账号 %s / %s 及 2 个示例工作区", DEMO_EMAIL, DEMO_PASSWORD)
