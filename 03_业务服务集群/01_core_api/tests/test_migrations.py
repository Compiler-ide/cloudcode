"""Alembic 正式迁移测试（v0.0.7）。

覆盖：空库 `upgrade head` 建全表/索引/列、`alembic_version` 记录、重复 upgrade 幂等、
`downgrade base` 清表、`init_db()` 走 Alembic 且可重复调用。
"""
from __future__ import annotations

import os
import sqlite3
import tempfile
from pathlib import Path

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="cloudcode-mig-test-"))
os.environ["APP_ENV"] = "local"
os.environ["SANDBOX_PROVIDER"] = "local"
os.environ["SEED_DEMO"] = "false"
os.environ["AI_API_KEY"] = ""
os.environ["DATABASE_URL"] = ""
os.environ["REDIS_URL"] = ""

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402

from app.config import BACKEND_DIR  # noqa: E402
from app.db import Base, engine, init_db  # noqa: E402
from app import models  # noqa: E402,F401


def _cfg(url: str) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    return cfg


def test_alembic_upgrade_head_and_downgrade_base(tmp_path: Path) -> None:
    db = tmp_path / "mig.db"
    cfg = _cfg(f"sqlite+aiosqlite:///{db.as_posix()}")
    command.upgrade(cfg, "head")

    con = sqlite3.connect(db)
    try:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        expected = set(Base.metadata.tables.keys()) | {"alembic_version"}
        assert tables == expected, (tables, expected)
        assert "users" in tables and "workspaces" in tables and "project_events" in tables

        version = [r[0] for r in con.execute("SELECT version_num FROM alembic_version")]
        assert len(version) == 1 and version[0]

        conv_cols = {r[1] for r in con.execute("PRAGMA table_info(conversations)")}
        assert {"created_at", "updated_at", "workspace_id", "user_id"} <= conv_cols

        # users.email 唯一索引
        uniq = [
            (r[1], r[2])
            for r in con.execute("PRAGMA index_list(users)")
        ]
        assert any(name == "ix_users_email" and unique == 1 for name, unique in uniq), uniq

        # file_meta (workspace_id, path) 唯一约束
        fm_idx = list(con.execute("PRAGMA index_list(file_meta)"))
        assert any(r[2] == 1 for r in fm_idx), fm_idx
    finally:
        con.close()

    # 重复 upgrade 幂等（不会报错/重复建表）
    command.upgrade(cfg, "head")

    # downgrade base 应清掉全部业务表（只留 alembic_version）
    command.downgrade(cfg, "base")
    con = sqlite3.connect(db)
    try:
        left = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert left <= {"alembic_version"}, left
    finally:
        con.close()


async def test_init_db_runs_alembic_and_is_idempotent() -> None:
    await init_db()
    await init_db()
    async with engine.connect() as conn:
        row = (await conn.exec_driver_sql("SELECT version_num FROM alembic_version")).first()
        assert row and row[0]
        tables = (
            await conn.exec_driver_sql("SELECT name FROM sqlite_master WHERE type='table'")
        ).fetchall()
        names = {r[0] for r in tables}
        assert {"users", "workspaces", "conversations", "messages", "project_events", "file_meta", "audit_logs"} <= names
    await engine.dispose()
