from __future__ import annotations

import asyncio
import time
from typing import Protocol

from .config import settings


class CacheBackend(Protocol):
    name: str

    async def get(self, key: str) -> str | None: ...
    async def set(self, key: str, value: str, ttl: int | None = None) -> None: ...
    async def incr(self, key: str, ttl: int) -> int: ...
    async def delete(self, key: str) -> None: ...
    async def close(self) -> None: ...


class MemoryCache:
    """In-process fallback used only when REDIS_URL is not configured (local demo)."""

    name = "memory(demo)"

    def __init__(self) -> None:
        self._data: dict[str, tuple[str, float | None]] = {}
        self._lock = asyncio.Lock()

    def _purge(self, key: str) -> None:
        item = self._data.get(key)
        if item and item[1] is not None and item[1] <= time.monotonic():
            self._data.pop(key, None)

    async def get(self, key: str) -> str | None:
        async with self._lock:
            self._purge(key)
            item = self._data.get(key)
            return item[0] if item else None

    async def set(self, key: str, value: str, ttl: int | None = None) -> None:
        async with self._lock:
            expires = time.monotonic() + ttl if ttl else None
            self._data[key] = (value, expires)

    async def incr(self, key: str, ttl: int) -> int:
        async with self._lock:
            self._purge(key)
            item = self._data.get(key)
            if item is not None:
                current = int(item[0]) + 1
                self._data[key] = (str(current), item[1])
            else:
                current = 1
                self._data[key] = ("1", time.monotonic() + ttl)
            return current

    async def delete(self, key: str) -> None:
        async with self._lock:
            self._data.pop(key, None)

    async def close(self) -> None:
        self._data.clear()


class RedisCache:
    name = "redis"

    def __init__(self, url: str) -> None:
        from redis.asyncio import from_url

        self._client = from_url(url, decode_responses=True)

    async def get(self, key: str) -> str | None:
        return await self._client.get(key)

    async def set(self, key: str, value: str, ttl: int | None = None) -> None:
        if ttl:
            await self._client.set(key, value, ex=ttl)
        else:
            await self._client.set(key, value)

    async def incr(self, key: str, ttl: int) -> int:
        pipe = self._client.pipeline()
        pipe.incr(key)
        pipe.expire(key, ttl, nx=True)
        count, _ = await pipe.execute()
        return int(count)

    async def delete(self, key: str) -> None:
        await self._client.delete(key)

    async def close(self) -> None:
        await self._client.aclose()


def build_cache() -> CacheBackend:
    if settings.redis_url.strip():
        return RedisCache(settings.redis_url.strip())
    return MemoryCache()
