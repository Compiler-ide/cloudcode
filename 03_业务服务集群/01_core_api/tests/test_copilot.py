"""副驾驶（本地工具优先 + 模型兜底）与文件历史/回滚测试（v0.0.6）。"""
from __future__ import annotations

import json
import os
import tempfile

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="cloudcode-copilot-test-"))
os.environ["APP_ENV"] = "local"
os.environ["SANDBOX_PROVIDER"] = "local"
os.environ["SEED_DEMO"] = "true"
os.environ["AI_API_KEY"] = ""
os.environ["DATABASE_URL"] = ""
os.environ["REDIS_URL"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.seed import DEMO_EMAIL, DEMO_PASSWORD  # noqa: E402

client = TestClient(app)


def _auth() -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def _ws(headers: dict[str, str], name: str = "copilot") -> str:
    r = client.post("/api/v1/workspaces", headers=headers, json={"name": name, "template": "blank", "mode": "cloud"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_copilot_local_tools_without_key() -> None:
    with client:
        h = _auth()
        r = client.post("/api/v1/ai/copilot", headers=h, json={"action": "code_stats", "text": "a=1\n# c\nb=2\n"})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["mode"] == "local" and body["result"]["code_lines"] == 2 and body["result"]["comment_lines"] == 1

        r2 = client.post("/api/v1/ai/copilot", headers=h, json={"action": "polish_text", "text": "  hello   \n\n\n\nworld  "})
        b2 = r2.json()
        assert b2["mode"] == "local"
        assert b2["result"]["text"] == "hello\n\nworld"

        r3 = client.post("/api/v1/ai/copilot", headers=h, json={"action": "count_words", "text": "hello world 你好"})
        assert r3.json()["result"]["words"] == 3

        tools = client.get("/api/v1/ai/copilot/tools").json()
        assert "polish_text" in tools["local_tools"] and any(a["id"] == "explain" for a in tools["actions"])


def test_copilot_offline_heuristic_when_no_model() -> None:
    with client:
        h = _auth()
        text = "def f(x):\n    return x + 1\n" * 3 + "TODO: fix me\n"
        r = client.post("/api/v1/ai/copilot", headers=h, json={"action": "explain", "text": text, "path": "a.py"})
        assert r.status_code == 200
        body = r.json()
        assert body["mode"] == "offline" and body["text"]
        assert "离线建议" in body["text"]
        r2 = client.post("/api/v1/ai/copilot", headers=h, json={"action": "fix", "text": text})
        assert "TODO" in r2.json()["text"] or "离线建议" in r2.json()["text"]
        bad = client.post("/api/v1/ai/copilot", headers=h, json={"action": "unknown_action", "text": "x"})
        assert bad.status_code == 400


def test_file_history_snapshot_and_restore() -> None:
    with client:
        h = _auth()
        ws = _ws(h, "history")
        client.post(f"/api/v1/workspaces/{ws}/files/create", headers=h, json={"path": "a.txt"})
        for content in ("v1", "v2", "v3"):
            r = client.put(
                f"/api/v1/workspaces/{ws}/files/content",
                headers=h,
                json={"path": "a.txt", "content": content},
            )
            assert r.status_code == 200, r.text
        hist = client.get(f"/api/v1/workspaces/{ws}/files/history", headers=h, params={"path": "a.txt"}).json()
        assert hist["path"] == "a.txt" and len(hist["snapshots"]) >= 2
        snap = next(s for s in hist["snapshots"] if s["bytes"] == 2)  # 任取一个非空快照
        detail = client.get(
            f"/api/v1/workspaces/{ws}/files/history/{snap['id']}", headers=h, params={"path": "a.txt"}
        ).json()
        # 快照保存的是"写入前"的内容（创建空文件算一次写入）：
        # 快照序列 [v2, v1, ""]；最旧为创建时的空内容，v1 是倒数第二个
        contents = [
            client.get(
                f"/api/v1/workspaces/{ws}/files/history/{s['id']}", headers=h, params={"path": "a.txt"}
            ).json()["content"]
            for s in hist["snapshots"]
        ]
        assert "v1" in contents and "v2" in contents
        diff = client.get(
            f"/api/v1/workspaces/{ws}/files/history/{snap['id']}/diff", headers=h, params={"path": "a.txt"}
        ).json()
        assert "+v1" in diff["diff"] or "-v3" in diff["diff"]
        restore = client.post(
            f"/api/v1/workspaces/{ws}/files/restore",
            headers=h,
            json={"path": "a.txt", "snapshot_id": snap["id"]},
        )
        assert restore.status_code == 200, restore.text
        now = client.get(f"/api/v1/workspaces/{ws}/files/content", headers=h, params={"path": "a.txt"}).json()
        assert now["content"] in ("v1", "v2")
        # 历史快照目录不应出现在文件树
        tree = json.dumps(client.get(f"/api/v1/workspaces/{ws}/files/tree", headers=h).json())
        assert ".cloudcode_history" not in tree


def test_quota_limit() -> None:
    with client:
        h = _auth()
        ws = _ws(h, "quota")
        # 默认 200 文件上限：批量创建到超限
        import app.config as cfg

        old = cfg.settings.workspace_max_files
        cfg.settings.workspace_max_files = 4  # blank 模板自带 README.md，已占 1 个
        try:
            for i in range(3):
                r = client.post(f"/api/v1/workspaces/{ws}/files/create", headers=h, json={"path": f"f{i}.txt"})
                assert r.status_code == 201, r.text
            over = client.post(f"/api/v1/workspaces/{ws}/files/create", headers=h, json={"path": "f4.txt"})
            assert over.status_code == 413, over.text
        finally:
            cfg.settings.workspace_max_files = old


def test_agent_admin_runs_list() -> None:
    with client:
        h = _auth()
        r = client.get("/api/v1/agent/admin/runs", headers=h)
        assert r.status_code == 200 and isinstance(r.json(), list)
        r2 = client.get("/api/v1/agent/admin/runs/nope/events", headers=h)
        assert r2.status_code == 404


def test_agent_admin_requires_ai_key_and_returns_events() -> None:
    with client:
        h = _auth()
        ws = _ws(h, "admin")
        # 无 Key（无请求头、无服务端 Key、无共享缓存）→ 400
        r = client.post("/api/v1/agent/admin/runs", headers=h, json={"workspace_id": ws, "message": "hi"})
        assert r.status_code == 400 and "API Key" in r.json()["detail"]


def test_conversation_delete_and_chat_cancel_flow() -> None:
    with client:
        h = _auth()
        ws = _ws(h, "chat")
        # 发起一次演示模式对话（无 Key → demo）
        r = client.post("/api/v1/ai/chat", headers=h, json={"workspace_id": ws, "message": "你好"})
        assert r.status_code == 200
        # 解析 meta 拿到 conversation_id
        import json as _json

        conv_id = None
        for line in r.text.split("\n"):
            if line.startswith("data:"):
                evt = _json.loads(line[5:].strip())
                if evt.get("type") == "meta":
                    conv_id = evt.get("conversation_id")
                    break
        assert conv_id
        lst = client.get(f"/api/v1/ai/conversations?workspace_id={ws}", headers=h).json()
        assert any(c["id"] == conv_id for c in lst)
        d = client.delete(f"/api/v1/ai/conversations/{conv_id}", headers=h)
        assert d.status_code == 200 and d.json()["ok"] is True
        lst2 = client.get(f"/api/v1/ai/conversations?workspace_id={ws}", headers=h).json()
        assert not any(c["id"] == conv_id for c in lst2)


def test_admin_stats_and_static() -> None:
    with client:
        h = _auth()
        r = client.get("/api/v1/admin/stats", headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["users"] >= 1 and "recent_events" in body
        # 非白名单账号 403
        reg = client.post("/api/v1/auth/register", json={"email": "notadmin@x.dev", "password": "123456", "name": "x"})
        assert reg.status_code in (200, 201), reg.text
        h2 = {"Authorization": f"Bearer {reg.json()['token']}"}
        assert client.get("/api/v1/admin/stats", headers=h2).status_code == 403
        # 管理后台静态页面可访问
        assert client.get("/admin").status_code == 200
        assert client.get("/admin/admin.js").status_code == 200


def test_cors_allows_tauri_desktop_origin() -> None:
    """桌面端（Tauri 壳）跨域访问后端：默认 CORS 必须放行 tauri origin。"""
    from app.config import settings

    origins = settings.cors_list
    assert "http://tauri.localhost" in origins
    assert "https://tauri.localhost" in origins
    assert "tauri://localhost" in origins
    with client:
        h = _auth()
        r = client.options(
            "/api/v1/health",
            headers={
                "Origin": "http://tauri.localhost",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert r.status_code in (200, 204), r.text
        assert r.headers.get("access-control-allow-origin") in ("http://tauri.localhost", "*")
