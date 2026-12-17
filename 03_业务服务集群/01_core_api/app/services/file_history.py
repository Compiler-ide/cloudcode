"""文件历史快照（v0.0.6）：Git 面板 / 历史回滚的服务端底座。

设计（复用优先）：
- 工作区是纯目录，不是 Git 仓库；不引入 libgit2/dulwich（重、且沙箱镜像不一定带 git）。
- 用现成文件的"内容寻址快照"实现最小可用的版本历史：
  `data/workspaces/{id}/.cloudcode_history/{path}/` 下按时间戳保存每次写入前的旧内容；
  另有 `index.json` 记录元数据。快照目录被文件树忽略（IGNORE_NAMES 中加入 .cloudcode_history）。
- 每条快照保留最近 MAX_SNAPSHOTS 个；回滚 = 把快照内容写回（走 services/files.write_text）。
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

SNAPSHOT_DIR = ".cloudcode_history"
IGNORE = {SNAPSHOT_DIR}
MAX_SNAPSHOTS = 40
MAX_SNAPSHOT_BYTES = 512 * 1024  # 单快照上限（超过不存历史）


def history_root(root: Path) -> Path:
    return root / SNAPSHOT_DIR


def _meta_file(root: Path) -> Path:
    return history_root(root) / "index.json"


def _load_meta(root: Path) -> dict[str, Any]:
    f = _meta_file(root)
    if not f.exists():
        return {}
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def _save_meta(root: Path, meta: dict[str, Any]) -> None:
    d = history_root(root)
    d.mkdir(parents=True, exist_ok=True)
    _meta_file(root).write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


def _safe_rel(rel: str) -> str:
    parts = [p for p in rel.replace("\\", "/").split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise ValueError("非法路径")
    return "/".join(parts)


def snapshot_before_write(root: Path, rel: str, old_content: str | None) -> str | None:
    """写入前调用：保存被覆盖内容的快照；返回快照 id（无旧内容返回 None）。"""
    if old_content is None:
        return None
    data = old_content.encode("utf-8", errors="replace")
    if len(data) > MAX_SNAPSHOT_BYTES:
        return None
    rel = _safe_rel(rel)
    snap_id = f"{time.time_ns()}"
    d = history_root(root) / rel
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{snap_id}.txt").write_bytes(data)
    meta = _load_meta(root)
    items = meta.get(rel, [])
    items.append({"id": snap_id, "ts": int(time.time()), "bytes": len(data)})
    items = items[-MAX_SNAPSHOTS:]
    meta[rel] = items
    _save_meta(root, meta)
    # 清理过期文件
    keep = {i["id"] for i in items}
    try:
        for f in d.glob("*.txt"):
            if f.stem not in keep:
                f.unlink(missing_ok=True)
    except OSError:
        pass
    return snap_id


def list_snapshots(root: Path, rel: str) -> list[dict[str, Any]]:
    rel = _safe_rel(rel)
    meta = _load_meta(root).get(rel, [])
    return list(reversed(meta))


def read_snapshot(root: Path, rel: str, snap_id: str) -> str | None:
    rel = _safe_rel(rel)
    f = history_root(root) / rel / f"{snap_id}.txt"
    if not f.exists():
        return None
    return f.read_text(encoding="utf-8", errors="replace")


def latest_snapshot(root: Path, rel: str) -> dict[str, Any] | None:
    items = list_snapshots(root, rel)
    return items[0] if items else None


__all__ = [
    "IGNORE",
    "MAX_SNAPSHOTS",
    "SNAPSHOT_DIR",
    "history_root",
    "latest_snapshot",
    "list_snapshots",
    "read_snapshot",
    "snapshot_before_write",
]
