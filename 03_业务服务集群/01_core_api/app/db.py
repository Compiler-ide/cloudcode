from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator

from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from .config import BACKEND_DIR, settings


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


def _alembic_config():  # noqa: ANN202
    """构造 Alembic 配置（脚本位置与数据库地址均指向本后端目录 / 当前 settings）。"""
    from alembic.config import Config

    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    cfg.set_main_option("sqlalchemy.url", settings.sqlalchemy_url.replace("%", "%%"))
    return cfg


def _upgrade_head() -> None:
    from alembic import command

    command.upgrade(_alembic_config(), "head")


def _stamp_head() -> None:
    from alembic import command

    command.stamp(_alembic_config(), "head")


def _head_revision() -> str | None:
    """读取迁移脚本目录的 head 版本号（不连数据库，用于跳过无变化的启动迁移）。"""
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(_alembic_config()).get_current_head()


async def init_db() -> None:
    """数据库初始化：Alembic 正式迁移（v0.0.7 起替代 create_all + PRAGMA 手改列）。

    - 空库：`upgrade head` 按 `migrations/versions/*` 建表；
    - v0.0.6 及以前由 `create_all` 建出的旧库（有业务表、无 `alembic_version`）：
      先补齐历史列（sqlite 的 conversations.updated_at），再 `stamp head` 作为基线；
    - Alembic 命令在 worker 线程执行，避免与运行中的事件循环嵌套。
    """
    from . import models  # noqa: F401  ensure models are imported

    legacy = False
    async with engine.begin() as conn:
        tables = await conn.run_sync(lambda c: set(inspect(c).get_table_names()))
        if tables and "alembic_version" not in tables:
            legacy = True
            if settings.uses_sqlite and "conversations" in tables:
                try:
                    result = await conn.exec_driver_sql("PRAGMA table_info(conversations)")
                    cols = {row[1] for row in result.fetchall()}
                    if "updated_at" not in cols:
                        await conn.exec_driver_sql(
                            "ALTER TABLE conversations ADD COLUMN updated_at DATETIME"
                        )
                except Exception:  # noqa: BLE001
                    pass
        elif "alembic_version" in tables:
            # 已在 head：跳过 Alembic（避免每次启动/测试重建迁移上下文）
            try:
                cur = (await conn.exec_driver_sql("SELECT version_num FROM alembic_version")).first()
                if cur and cur[0] == await asyncio.to_thread(_head_revision):
                    return
            except Exception:  # noqa: BLE001
                pass
    if legacy:
        await asyncio.to_thread(_stamp_head)
    await asyncio.to_thread(_upgrade_head)


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    async with SessionLocal() as session:
        yield session
