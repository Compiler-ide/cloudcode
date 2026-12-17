"""账号级多端同步测试（v0.0.5）。

覆盖：设备在线/下线、文件广播（写到另一台设备）、远端更新事件、版本冲突 409、
项目记录（ProjectEvent）落库与增量拉取、跨端项目概览、SSE 鉴权。
"""
from __future__ import annotations

import asyncio
import json

import pytest
import os
import tempfile

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="cloudcode-sync-test-"))
os.environ["APP_ENV"] = "local"
os.environ["SANDBOX_PROVIDER"] = "local"
os.environ["SEED_DEMO"] = "true"
os.environ["AI_API_KEY"] = ""
os.environ["DATABASE_URL"] = ""
os.environ["REDIS_URL"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.seed import DEMO_EMAIL, DEMO_PASSWORD  # noqa: E402
from app.services import sync as sync_mod  # noqa: E402

client = TestClient(app)


def _auth() -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def _device_headers(base: dict[str, str], device_id: str, name: str) -> dict[str, str]:
    return {**base, "X-Device-Id": device_id, "X-Device-Name": name}


def _ws(headers: dict[str, str], name: str = "同步测试") -> str:
    resp = client.post(
        "/api/v1/workspaces", headers=headers, json={"name": name, "template": "blank", "mode": "cloud"}
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


# ---------------- 纯单元：hub ----------------


async def test_hub_broadcast_and_exclude_origin() -> None:
    hub = sync_mod.SyncHub()
    a = await hub.connect(user_id="u1", device_id="dev-a", device_name="A", platform="web")
    b = await hub.connect(user_id="u1", device_id="dev-b", device_name="B", platform="mobile")
    c = await hub.connect(user_id="u2", device_id="dev-c", device_name="C", platform="desktop")

    delivered = await hub.publish("u1", "file.updated", {"path": "a.py"}, origin_device_id="dev-a")
    assert delivered == 2  # 广播给账号下全部在线设备（含发起端，由 origin 字段识别）
    assert a.queue.get_nowait()["type"] == "file.updated"
    assert await b.queue.get() is not None
    # 其他账号收不到（取空检查）
    import sys
    with pytest.raises(Exception):
        await asyncio.wait_for(c.queue.get(), timeout=0.05)

    delivered2 = await hub.publish("u1", "file.deleted", {"path": "a.py"}, exclude_device="dev-a")
    assert delivered2 == 1
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(a.queue.get(), timeout=0.05)
    assert (await b.queue.get())["type"] == "file.deleted"
    assert hub.count_online("u1") == 2
    await hub.disconnect("dev-a")
    await hub.disconnect("dev-b")
    assert hub.count_online("u1") == 0


async def test_hub_device_list_and_disconnect() -> None:
    hub = sync_mod.SyncHub()
    await hub.connect(user_id="u1", device_id="d1", device_name="电脑浏览器", platform="web")
    await hub.connect(user_id="u1", device_id="d2", device_name="手机", platform="mobile")
    devices = hub.devices("u1")
    assert {d["device_id"] for d in devices} == {"d1", "d2"}
    assert all(d["online"] for d in devices)
    await hub.disconnect("d1")
    assert [d["device_id"] for d in hub.devices("u1")] == ["d2"]


# ---------------- HTTP：设备在线/广播/项目记录/版本冲突 ----------------


def test_presence_and_devices() -> None:
    with client:
        headers = _auth()
        r = client.post(
            "/api/v1/sync/presence",
            headers=headers,
            json={"device_id": "pc-1", "workspace_id": "w1", "file": "a.py"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["ok"] is True
        devices = client.get("/api/v1/sync/devices", headers=headers).json()
        assert any(d["device_id"] == "pc-1" for d in devices)
        status = client.get("/api/v1/sync/status", headers=headers).json()
        assert status["online_devices"] >= 1 and status["heartbeat_seconds"] > 0


def test_file_write_broadcast_and_project_events() -> None:
    with client:
        headers = _auth()
        ws_id = _ws(headers)
        pc = _device_headers(headers, "pc-1", "PC")
        phone = _device_headers(headers, "phone-1", "Phone")

        # 模拟多设备在线：通过 presence 注册两台
        client.post("/api/v1/sync/presence", headers=pc, json={"device_id": "pc-1", "workspace_id": ws_id})
        client.post(
            "/api/v1/sync/presence",
            headers=phone,
            json={"device_id": "phone-1", "workspace_id": ws_id, "device_name": "Phone", "platform": "mobile"},
        )

        # 电脑创建文件 + 保存
        client.post(
            f"/api/v1/workspaces/{ws_id}/files/create", headers=pc, json={"path": "main.py", "is_dir": False}
        )
        save = client.put(
            f"/api/v1/workspaces/{ws_id}/files/content",
            headers=pc,
            json={"path": "main.py", "content": "print('v1')\n"},
        )
        assert save.status_code == 200 and save.json().get("version")
        version = save.json()["version"]

        # 手机读取：能拿到同一内容 + 版本号
        got = client.get(
            f"/api/v1/workspaces/{ws_id}/files/content?path=main.py", headers=phone
        ).json()
        assert got["content"] == "print('v1')\n" and got["version"] == version

        # 手机用旧版本保存 → 409 冲突
        stale = client.put(
            f"/api/v1/workspaces/{ws_id}/files/content",
            headers=phone,
            json={"path": "main.py", "content": "print('v2')\n", "expected_version": "deadbeef0000"},
        )
        assert stale.status_code == 409
        detail = stale.json()["detail"]
        assert detail["current_version"] == version

        # 手机用正确版本保存 → 成功，版本变化
        ok = client.put(
            f"/api/v1/workspaces/{ws_id}/files/content",
            headers=phone,
            json={"path": "main.py", "content": "print('v2')\n", "expected_version": version},
        )
        assert ok.status_code == 200 and ok.json()["version"] != version
        # 电脑再读 → 看到手机改后的内容（同账号跨端一致）
        got2 = client.get(
            f"/api/v1/workspaces/{ws_id}/files/content?path=main.py", headers=pc
        ).json()
        assert got2["content"] == "print('v2')\n"

        # 项目记录：电脑和手机都看到同一份变更流水
        changes = client.get(f"/api/v1/sync/projects/{ws_id}/changes", headers=phone).json()
        types = [e["type"] for e in changes["events"]]
        assert "file.create" in types and types.count("file.write") >= 2
        assert changes["name"] == "同步测试"

        # 跨端项目概览：files 数、在线设备数
        projects = client.get("/api/v1/sync/projects", headers=phone).json()
        row = next(p for p in projects if p["id"] == ws_id)
        assert row["files"] >= 1 and row["online_devices"] >= 2
        assert row["latest_event"] is not None

        # 增量拉取：since 之后无事件（取最早一条的时间戳之后仍应有）
        since = changes["events"][0]["created_at"]
        later = client.get(
            f"/api/v1/sync/projects/{ws_id}/changes", headers=phone, params={"since": since}
        ).json()
        assert all(e["created_at"] >= since for e in later["events"])
        bad = client.get(
            f"/api/v1/sync/projects/{ws_id}/changes", headers=phone, params={"since": "not-a-date"}
        )
        assert bad.status_code == 400


def test_renamed_and_deleted_recorded() -> None:
    with client:
        headers = _auth()
        ws_id = _ws(headers, "改名删除")
        client.post(f"/api/v1/workspaces/{ws_id}/files/create", headers=headers, json={"path": "a.txt"})
        r = client.post(
            f"/api/v1/workspaces/{ws_id}/files/rename",
            headers=headers,
            json={"path": "a.txt", "new_name": "b.txt"},
        )
        assert r.status_code == 200, r.text
        d = client.delete(f"/api/v1/workspaces/{ws_id}/files?path=b.txt", headers=headers)
        assert d.status_code == 200
        changes = client.get(f"/api/v1/sync/projects/{ws_id}/changes", headers=headers).json()
        types = [e["type"] for e in changes["events"]]
        assert "file.rename" in types and "file.delete" in types


def test_workspace_events_recorded() -> None:
    with client:
        headers = _auth()
        ws_id = _ws(headers, "事件测试")
        changes = client.get(f"/api/v1/sync/projects/{ws_id}/changes", headers=headers).json()
        assert changes["workspace_id"] == ws_id
        assert changes["online_devices"] >= 0


def test_sync_stream_requires_auth() -> None:
    with client:
        r = client.get("/api/v1/sync/stream")
        assert r.status_code == 401
        r2 = client.get("/api/v1/sync/stream", params={"token": "bad"})
        assert r2.status_code == 401


def test_sync_stream_connected_event() -> None:
    """SSE 首帧 connected + 设备快照；用流式读取避免阻塞。"""
    with client:
        headers = _auth()
        token = headers["Authorization"].split(" ", 1)[1]
        with client.stream(
            "GET",
            "/api/v1/sync/stream",
            params={"token": token, "device_id": "stream-dev", "device_name": "流测试", "platform": "web"},
        ) as resp:
            assert resp.status_code == 200
            assert "text/event-stream" in resp.headers.get("content-type", "")
            first = None
            for line in resp.iter_lines():
                if line.startswith("data:"):
                    first = json.loads(line[5:].strip())
                    break
            assert first is not None and first["type"] == "connected"
            assert first["device_id"] == "stream-dev"
            assert "devices" in first


def test_ai_settings_shared_in_memory() -> None:
    with client:
        headers = _auth()
        # 电脑端上报 BYOK 设置（存进程内共享缓存）
        r = client.post(
            "/api/v1/sync/ai-settings",
            headers=headers,
            json={"device_id": "pc-1", "base_url": "https://api.example.com/v1", "model": "m1", "api_key": "sk-secret"},
        )
        assert r.status_code == 200 and r.json()["available"] is True
        # 手机端查询：只返回脱敏信息（不含 Key）
        got = client.get("/api/v1/sync/ai-settings", headers=headers).json()
        assert got["available"] is True and got["model"] == "m1"
        assert "sk-secret" not in json.dumps(got)
        # 缺字段 → 400
        bad = client.post("/api/v1/sync/ai-settings", headers=headers, json={"device_id": "pc-1", "base_url": "", "model": "m", "api_key": "k"})
        assert bad.status_code == 400


# ---------------- v0.0.7：SSE 断线续传（Last-Event-ID） ----------------


async def test_hub_replay_and_ring_limit() -> None:
    hub = sync_mod.SyncHub()
    await hub.publish("u1", "file.updated", {"path": "a.py"})
    seq1 = hub.latest_seq("u1")
    await hub.publish("u2", "file.updated", {"path": "other.py"})
    await hub.publish("u1", "file.updated", {"path": "b.py"})
    seq2 = hub.latest_seq("u1")
    assert seq2 > seq1

    missed = hub.replay("u1", seq1)
    assert [e["payload"]["path"] for e in missed] == ["b.py"]
    assert all(e["seq"] > seq1 and e["payload"].get("path") != "other.py" for e in missed)
    assert hub.replay("u1", seq2) == []
    assert hub.replay("u-unknown", 0) == []

    # 环形缓冲上限：只保留最近 MAX_REPLAY_EVENTS 条
    for i in range(sync_mod.MAX_REPLAY_EVENTS + 5):
        await hub.publish("u3", "tick", {"i": i})
    buf = hub.replay("u3", 0)
    assert len(buf) == sync_mod.MAX_REPLAY_EVENTS
    assert buf[-1]["payload"]["i"] == sync_mod.MAX_REPLAY_EVENTS + 4
    # SSE 标准 id 行
    assert hub.sse(buf[-1]).startswith(f"id: {buf[-1]['seq']}\n")


def test_sync_stream_replays_missed_events_with_last_event_id() -> None:
    """断线期间发布的事件：带 Last-Event-ID 重连时补发（含 connected.resumed_count）。"""
    with client:
        headers = _auth()
        token = headers["Authorization"].split(" ", 1)[1]
        uid = client.get("/api/v1/auth/me", headers=headers).json()["id"]
        hub = sync_mod.get_hub()
        before = hub.latest_seq(uid)

        asyncio.run(hub.publish(uid, "file.updated", {"path": "missed-1.py", "version": "v1"}))
        asyncio.run(hub.publish(uid, "file.deleted", {"path": "missed-2.py"}))
        seq_last = hub.latest_seq(uid)

        replayed: list[dict] = []
        saw_id = False
        resumed_count = -1
        with client.stream(
            "GET",
            "/api/v1/sync/stream",
            params={"token": token, "device_id": "resume-dev", "device_name": "续传测试", "platform": "web"},
            headers={"Last-Event-ID": str(before)},
        ) as resp:
            assert resp.status_code == 200
            for line in resp.iter_lines():
                if line.startswith("id: "):
                    saw_id = True
                if not line.startswith("data:"):
                    continue
                data = json.loads(line[5:].strip())
                if data.get("type") == "connected":
                    resume_count = data.get("resumed_count", 0)
                    resumed_count = resume_count
                    assert "instance" in data and data["latest_seq"] >= seq_last
                    continue
                replayed.append(data)
                if data.get("seq") == seq_last:
                    break

        assert saw_id, "SSE 事件应带 id: <seq> 行"
        assert resumed_count >= 2
        paths = [e["payload"].get("path") for e in replayed if e["type"] in ("file.updated", "file.deleted")]
        assert paths[-2:] == ["missed-1.py", "missed-2.py"], paths
        assert all(e["seq"] > before for e in replayed)
