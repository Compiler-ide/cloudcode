from __future__ import annotations

from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import settings


class Base(DeclarativeBase):
    pass


_connect_args: dict = {}
if settings.uses_sqlite:
    _connect_args = {"timeout": 30}

engine = create_async_engine(
    settings.sqlalchemy_url,
    echo=False,
    future=True,
    pool_pre_ping=not settings.uses_sqlite,
    connect_args=_connect_args,
)

SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


async def init_db() -> None:
    """建表 + 轻量列迁移。

    v0.0.6 起新增列（如 conversations.updated_at）在 create_all 不会补到旧表上，
    这里用 PRAGMA/ALTER TABLE 做最小迁移；正式迁移工具（Alembic）仍规划在 v0.1.0。
    """
    from . import models  # noqa: F401  ensure models are imported

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        if settings.uses_sqlite:
            try:
                result = await conn.exec_driver_sql("PRAGMA table_info(conversations)")
                cols = {row[1] for row in result.fetchall()}
                if "updated_at" not in cols:
                    await conn.exec_driver_sql("ALTER TABLE conversations ADD COLUMN updated_at DATETIME")
            except Exception:  # noqa: BLE001
                pass


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    async with SessionLocal() as session:
        yield session
