"""账号级多端同步总线（v0.0.5）。

设计取舍（遵循开发框架 §7 复用优先）：
- 多端"同账号看到同一项目进度并修改"是**事件通知 + 版本号乐观锁**问题，不是字符级协同；
  因此采用平台内置 SSE + asyncio 订阅队列 + 文件 version（expected_version 409），
  不引入 CRDT/Yjs（保留为 v0.1 多人协同备选）。
- 单实例内存实现；多实例部署时把 `SyncHub.publish` 换成 Redis Pub/Sub（接口已隔离）。

事件由写操作路由在**成功提交后**调用 `publish()` 广播；`device_id` 用于回显抑制（发起端不必重复处理）。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger("cloudcode.sync")

MAX_EVENTS_PER_DEVICE = 64
MAX_REPLAY_EVENTS = 256  # 每账号最近事件环形缓冲（SSE Last-Event-ID 断线续传上限）
MAX_DEVICES_PER_USER = 32
HEARTBEAT_SECONDS = 20.0
DEVICE_TIMEOUT_SECONDS = 90.0


def file_version(root: Path | str, rel: str) -> str:
    """文件内容版本（sha1 前 12 位）；文件不存在返回空串。"""
    try:
        target = Path(root) / rel
        if not target.exists() or not target.is_file():
            return ""
        return hashlib.sha1(target.read_bytes()).hexdigest()[:12]
    except Exception:  # noqa: BLE001
        return ""


@dataclass
class Subscriber:
    device_id: str
    user_id: str
    device_name: str
    platform: str
    workspace_id: str | None = None
    file: str | None = None
    # AI 设置（BYOK 头，仅进程内存、不落库）——供手机端等无 Key 的端复用账号 AI 配置
    ai_settings: dict[str, str] = field(default_factory=dict)
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    last_seen: float = field(default_factory=time.time)
    connected_at: float = field(default_factory=time.time)


class SyncHub:
    """账号级事件总线：按 user_id 广播，支持按 device_id 回显抑制。"""

    def __init__(self) -> None:
        self._subs: dict[str, Subscriber] = {}  # device_id -> Subscriber
        self._lock = asyncio.Lock()
        self._seq = 0
        # 进程实例标识：客户端重连发现实例变化（服务重启，seq 归零）时重置本地游标
        self.instance_id = uuid.uuid4().hex[:8]
        # 每账号最近事件环形缓冲：SSE 断线重连带 Last-Event-ID 时可补发遗漏事件（v0.0.7）
        self._history: dict[str, deque[dict[str, Any]]] = {}

    # ---- 订阅管理 ----
    async def register(self, *, user_id: str, device_id: str, device_name: str = "", platform: str = "web") -> Subscriber:
        """注册/更新一台在线设备（不发 SSE 流，心跳/presence 用）。"""
        return await self.connect(user_id=user_id, device_id=device_id, device_name=device_name, platform=platform)

    async def connect(self, *, user_id: str, device_id: str, device_name: str = "", platform: str = "") -> Subscriber:
        async with self._lock:
            user_devices = [s for s in self._subs.values() if s.user_id == user_id]
            if len(user_devices) >= MAX_DEVICES_PER_USER and device_id not in self._subs:
                oldest = min(user_devices, key=lambda s: s.last_seen)
                self._subs.pop(oldest.device_id, None)
            sub = self._subs.get(device_id)
            if sub is None or sub.user_id != user_id:
                sub = Subscriber(
                    device_id=device_id,
                    user_id=user_id,
                    device_name=device_name or device_id[:8],
                    platform=platform or "web",
                    queue=asyncio.Queue(),  # 新连接使用新队列（旧循环/旧流自动丢弃）
                )
                self._subs[device_id] = sub
            else:
                sub.device_name = device_name or sub.device_name
                sub.platform = platform or sub.platform
                sub.last_seen = time.time()
            return sub

    async def disconnect(self, device_id: str, sub: Subscriber | None = None) -> None:
        async with self._lock:
            current = self._subs.get(device_id)
            if current is not None and (sub is None or current is sub):
                self._subs.pop(device_id, None)

    async def touch(self, device_id: str, *, workspace_id: str | None = None, file: str | None = None) -> None:
        sub = self._subs.get(device_id)
        if sub is None:
            return
        sub.last_seen = time.time()
        if workspace_id is not None:
            sub.workspace_id = workspace_id
        if file is not None:
            sub.file = file

    def set_ai_settings(self, device_id: str, *, base_url: str, model: str, api_key: str) -> None:
        sub = self._subs.get(device_id)
        if sub is None:
            return
        sub.ai_settings = {"base_url": base_url.strip(), "model": model.strip(), "api_key": api_key.strip()}
        sub.last_seen = time.time()

    def ai_settings_of(self, user_id: str) -> dict[str, str] | None:
        """返回该账号最近上报的 AI 设置（BYOK 头，仅内存，不写库/不写日志）。"""
        best: Subscriber | None = None
        for s in self._subs.values():
            if s.user_id != user_id or not s.ai_settings.get("api_key"):
                continue
            if (time.time() - s.last_seen) > DEVICE_TIMEOUT_SECONDS * 10:  # 15 分钟无心跳作废
                continue
            if best is None or s.last_seen > best.last_seen:
                best = s
        return dict(best.ai_settings) if best else None

    def devices(self, user_id: str) -> list[dict[str, Any]]:
        now = time.time()
        out: list[dict[str, Any]] = []
        for s in self._subs.values():
            if s.user_id != user_id:
                continue
            out.append(
                {
                    "device_id": s.device_id,
                    "device_name": s.device_name,
                    "platform": s.platform,
                    "online": (now - s.last_seen) <= DEVICE_TIMEOUT_SECONDS,
                    "workspace_id": s.workspace_id,
                    "file": s.file,
                    "last_seen": s.last_seen,
                }
            )
        return out

    def count_online(self, user_id: str) -> int:
        now = time.time()
        return sum(
            1 for s in self._subs.values() if s.user_id == user_id and (now - s.last_seen) <= DEVICE_TIMEOUT_SECONDS
        )

    # ---- 事件广播 ----
    async def publish(
        self,
        user_id: str,
        event_type: str,
        payload: dict[str, Any] | None = None,
        *,
        origin_device_id: str | None = None,
        exclude_device: str | None = None,
    ) -> int:
        """向账号下所有在线设备广播事件；返回投递数。"""
        self._seq += 1
        event: dict[str, Any] = {
            "type": event_type,
            "seq": self._seq,
            "ts": time.time(),
            "origin": origin_device_id or "",
            "payload": payload or {},
        }
        buf = self._history.get(user_id)
        if buf is None:
            buf = deque(maxlen=MAX_REPLAY_EVENTS)
            self._history[user_id] = buf
        buf.append(event)
        delivered = 0
        for sub in list(self._subs.values()):
            if sub.user_id != user_id:
                continue
            if exclude_device and sub.device_id == exclude_device:
                continue
            try:
                if sub.queue.qsize() >= MAX_EVENTS_PER_DEVICE:
                    try:
                        sub.queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                sub.queue.put_nowait(event)
                delivered += 1
            except Exception as exc:  # noqa: BLE001
                logger.debug("sync publish skip %s: %s", sub.device_id, exc)
        return delivered

    def latest_seq(self, user_id: str) -> int:
        """该账号在缓冲中的最新事件序号（无事件返回 0）。"""
        buf = self._history.get(user_id)
        if not buf:
            return 0
        return int(buf[-1].get("seq") or 0)

    def replay(self, user_id: str, last_event_id: int) -> list[dict[str, Any]]:
        """返回该账号 seq 大于 last_event_id 的缓冲事件（按时间序，最多 MAX_REPLAY_EVENTS 条）。"""
        buf = self._history.get(user_id)
        if not buf:
            return []
        return [e for e in list(buf) if int(e.get("seq") or 0) > last_event_id]

    @staticmethod
    def sse(event: dict[str, Any]) -> str:
        # 标准 SSE 的 id 行：浏览器 EventSource / 客户端可据此回传 Last-Event-ID 续传
        prefix = f"id: {event['seq']}\n" if event.get("seq") is not None else ""
        return f"{prefix}data: {json.dumps(event, ensure_ascii=False)}\n\n"


_HUB: SyncHub | None = None


def get_hub() -> SyncHub:
    global _HUB
    if _HUB is None:
        _HUB = SyncHub()
    return _HUB


def set_hub(hub: SyncHub | None) -> None:
    """测试用：替换/重置单例。"""
    global _HUB
    _HUB = hub


__all__ = [
    "HEARTBEAT_SECONDS",
    "DEVICE_TIMEOUT_SECONDS",
    "MAX_DEVICES_PER_USER",
    "MAX_EVENTS_PER_DEVICE",
    "MAX_REPLAY_EVENTS",
    "Subscriber",
    "SyncHub",
    "file_version",
    "get_hub",
    "set_hub",
]
