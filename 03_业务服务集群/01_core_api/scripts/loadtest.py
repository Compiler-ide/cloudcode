"""CloudCode 轻量压测脚本（v0.0.7）。

用法（先启动一个测试后端，建议使用独立临时 DATA_DIR）：
    uv run python scripts/loadtest.py --base http://127.0.0.1:8000 --users 8 --duration 10
    uv run python scripts/loadtest.py --base http://127.0.0.1:8000 --users 20 --duration 20 --out report.json

行为：每个虚拟用户（VU）注册/登录独立账号 → 建项目 → 打开账号级 SSE 同步流 →
循环「读文件树 / 读文件 / 写文件 / 少量新建文件 / 查项目概览」，统计延迟分位数与错误。
依赖：httpx（已随后端安装）；不引入 locust/k6，便于在任意环境直接跑。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import sys
import time
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

import httpx

DEMO_EMAIL = "demo@cloudcode.dev"
DEMO_PASSWORD = "cloudcode123"


@dataclass
class Stats:
    latencies: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    status_codes: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    errors: list[str] = field(default_factory=list)
    sse_events: int = 0
    started_at: float = field(default_factory=time.time)
    finished_at: float = 0.0

    def record(self, name: str, ms: float, status: int) -> None:
        self.latencies[name].append(ms)
        self.status_codes[f"{name}:{status}"] += 1


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    idx = min(len(ordered) - 1, max(0, int(round((p / 100.0) * (len(ordered) - 1)))))
    return ordered[idx]


async def _timed(
    stats: Stats,
    name: str,
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    allow_status: tuple[int, ...] = (),
    **kw: Any,
) -> httpx.Response | None:
    t0 = time.perf_counter()
    try:
        resp = await client.request(method, url, **kw)
        ms = (time.perf_counter() - t0) * 1000
        stats.record(name, ms, resp.status_code)
        if resp.status_code >= 400 and resp.status_code not in allow_status:
            stats.errors.append(f"{name} -> {resp.status_code}: {resp.text[:120]}")
        return resp
    except Exception as exc:  # noqa: BLE001
        ms = (time.perf_counter() - t0) * 1000
        stats.record(name, ms, 0)
        stats.errors.append(f"{name} -> {type(exc).__name__}: {exc}")
        return None


async def _sse_listener(
    client: httpx.AsyncClient, base: str, token: str, device_id: str, workspace_id: str, stats: Stats, stop: asyncio.Event
) -> None:
    params = {"token": token, "device_id": device_id, "device_name": device_id, "platform": "web", "workspace_id": workspace_id}
    try:
        async with client.stream("GET", f"{base}/api/v1/sync/stream", params=params, timeout=None) as resp:
            if resp.status_code != 200:
                stats.errors.append(f"sse -> {resp.status_code}")
                return
            async for line in resp.aiter_lines():
                if stop.is_set():
                    break
                if line.startswith("data:"):
                    try:
                        evt = json.loads(line[5:].strip())
                    except Exception:  # noqa: BLE001
                        continue
                    if evt.get("type") in ("file.updated", "file.created", "file.deleted", "file.renamed"):
                        stats.sse_events += 1
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        stats.errors.append(f"sse -> {type(exc).__name__}: {exc}")


async def _virtual_user(base: str, idx: int, duration: float, stats: Stats, stop: asyncio.Event, demo_login: bool) -> dict[str, Any]:
    created: dict[str, Any] = {"workspace_id": None, "files": []}
    async with httpx.AsyncClient(base_url=base, timeout=httpx.Timeout(20.0, connect=10.0)) as client:
        if demo_login:
            r = await _timed(stats, "auth.login", client, "POST", "/api/v1/auth/login",
                             json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
        else:
            email = f"load-{idx}-{uuid.uuid4().hex[:8]}@load.local"
            t0 = time.perf_counter()
            reg = await client.post("/api/v1/auth/register", json={"email": email, "password": "loadtest123", "name": f"load{idx}"})
            stats.record("auth.register", (time.perf_counter() - t0) * 1000, reg.status_code)
            if reg.status_code not in (200, 201):
                stats.errors.append(f"register -> {reg.status_code}: {reg.text[:120]}")
            r = await _timed(stats, "auth.login", client, "POST", "/api/v1/auth/login",
                             json={"email": email, "password": "loadtest123"})
        if r is None or r.status_code != 200:
            return created
        token = r.json()["token"]
        headers = {
            "Authorization": f"Bearer {token}",
            "X-Device-Id": f"load-{idx}-{uuid.uuid4().hex[:6]}",
            "X-Device-Name": f"load-{idx}",
        }
        r = await _timed(stats, "workspace.create", client, "POST", "/api/v1/workspaces", headers=headers,
                         json={"name": f"压测项目-{idx}", "template": "blank", "mode": "cloud"})
        if r is None or r.status_code != 201:
            return created
        ws_id = r.json()["id"]
        created["workspace_id"] = ws_id

        sse_task = asyncio.create_task(_sse_listener(client, base, token, headers["X-Device-Id"], ws_id, stats, stop))
        deadline = time.perf_counter() + duration
        i = 0
        file_names = [f"bench_{k}.py" for k in range(6)]
        try:
            while time.perf_counter() < deadline and not stop.is_set():
                i += 1
                choice = random.random()
                path = random.choice(file_names)
                if choice < 0.34:
                    content = f"# iter {i} user {idx}\nvalue = {i * 7}\nprint('{uuid.uuid4().hex[:6]}')\n"
                    await _timed(stats, "file.write", client, "PUT", f"/api/v1/workspaces/{ws_id}/files/content",
                                 headers=headers, json={"path": path, "content": content})
                    if path not in created["files"]:
                        created["files"].append(path)
                elif choice < 0.58:
                    # 随机读到尚未写入的文件属于预期 404（不计入错误）
                    await _timed(stats, "file.read", client, "GET", f"/api/v1/workspaces/{ws_id}/files/content",
                                 headers=headers, allow_status=(404,), params={"path": path})
                elif choice < 0.82:
                    await _timed(stats, "files.tree", client, "GET", f"/api/v1/workspaces/{ws_id}/files/tree", headers=headers)
                elif choice < 0.92:
                    await _timed(stats, "sync.projects", client, "GET", "/api/v1/sync/projects", headers=headers)
                else:
                    new_path = f"gen_{idx}_{i}.txt"
                    r = await _timed(stats, "file.create", client, "POST", f"/api/v1/workspaces/{ws_id}/files/create",
                                     headers=headers, json={"path": new_path, "is_dir": False})
                    if r is not None and r.status_code == 201:
                        created["files"].append(new_path)
                        if len(created["files"]) > 8:  # 控制文件数避免触发配额（200）
                            created["files"].pop(0)
                await asyncio.sleep(0.02)
        finally:
            stop.set()
            sse_task.cancel()
            try:
                await sse_task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
    return created


async def run(base: str, users: int, duration: float, demo: bool) -> dict[str, Any]:
    stats = Stats()
    stop = asyncio.Event()
    async with httpx.AsyncClient(base_url=base, timeout=10.0) as probe:
        health = await probe.get("/api/v1/health")
        health_json = health.json() if health.status_code == 200 else {}

    tasks = [asyncio.create_task(_virtual_user(base, i, duration, stats, stop, demo)) for i in range(users)]
    results = await asyncio.gather(*tasks, return_exceptions=True)
    stats.finished_at = time.time()
    elapsed = max(0.001, stats.finished_at - stats.started_at)

    summary: dict[str, Any] = {}
    total_requests = 0
    for name, values in sorted(stats.latencies.items()):
        total_requests += len(values)
        summary[name] = {
            "count": len(values),
            "p50_ms": round(percentile(values, 50), 2),
            "p95_ms": round(percentile(values, 95), 2),
            "p99_ms": round(percentile(values, 99), 2),
            "max_ms": round(max(values), 2),
            "avg_ms": round(statistics.mean(values), 2),
        }
    workspaces = [r["workspace_id"] for r in results if isinstance(r, dict) and r.get("workspace_id")]
    return {
        "base": base,
        "health": health_json,
        "users": users,
        "duration_s": round(elapsed, 2),
        "total_requests": total_requests,
        "rps": round(total_requests / elapsed, 2),
        "sse_file_events": stats.sse_events,
        "status_codes": dict(sorted(stats.status_codes.items())),
        "latency": summary,
        "errors": stats.errors[:30],
        "error_count": len(stats.errors),
        "workspaces_created": len(workspaces),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="CloudCode load test (v0.0.7)")
    parser.add_argument("--base", default="http://127.0.0.1:8000")
    parser.add_argument("--users", type=int, default=8)
    parser.add_argument("--duration", type=float, default=10.0)
    parser.add_argument("--demo", action="store_true", help="所有 VU 共用演示账号（默认每 VU 独立注册）")
    parser.add_argument("--out", default="", help="写出 JSON 报告路径")
    args = parser.parse_args()

    report = asyncio.run(run(args.base.rstrip("/"), args.users, args.duration, args.demo))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
    print(json.dumps({k: v for k, v in report.items() if k != "errors"}, ensure_ascii=False, indent=2))
    if report["errors"]:
        print("sample errors:", file=sys.stderr)
        for e in report["errors"][:5]:
            print(" -", e, file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
