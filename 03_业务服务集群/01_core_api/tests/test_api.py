from __future__ import annotations

import json
import os
import tempfile

# 测试使用独立临时数据目录 + 本地演示模式，避免污染仓库 data/
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="cloudcode-test-")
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


def _demo_token() -> str:
    resp = client.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert resp.status_code == 200, resp.text
    return resp.json()["token"]


def test_health_and_status() -> None:
    assert client.get("/api/v1/health").json()["status"] == "ok"
    with client:
        status = client.get("/api/v1/system/status").json()
    assert status["version"] == "0.0.4"
    assert status["database"]["engine"] == "sqlite"
    assert status["sandbox"]["provider"] == "local-process"
    assert status["ai"]["mode"] == "demo"


def test_full_workspace_flow() -> None:
    with client:
        token = _demo_token()
        headers = {"Authorization": f"Bearer {token}"}

        me = client.get("/api/v1/auth/me", headers=headers)
        assert me.status_code == 200 and me.json()["email"] == DEMO_EMAIL

        workspaces = client.get("/api/v1/workspaces", headers=headers).json()
        assert len(workspaces) >= 2

        created = client.post(
            "/api/v1/workspaces",
            headers=headers,
            json={"name": "测试工作区", "template": "python", "mode": "cloud"},
        )
        assert created.status_code == 201, created.text
        ws_id = created.json()["id"]

        tree = client.get(f"/api/v1/workspaces/{ws_id}/files/tree", headers=headers).json()
        names = {n["name"] for n in tree["entries"]}
        assert {"main.py", "README.md"} <= names

        content = client.get(
            f"/api/v1/workspaces/{ws_id}/files/content", params={"path": "main.py"}, headers=headers
        ).json()["content"]
        assert "def fib" in content

        saved = client.put(
            f"/api/v1/workspaces/{ws_id}/files/content",
            headers=headers,
            json={"path": "main.py", "content": content + "\n# edited\n"},
        )
        assert saved.status_code == 200 and "# edited" in client.get(
            f"/api/v1/workspaces/{ws_id}/files/content", params={"path": "main.py"}, headers=headers
        ).json()["content"]

        # 路径越界必须被拒绝
        bad = client.get(
            f"/api/v1/workspaces/{ws_id}/files/content",
            params={"path": "../cloudcode.db"},
            headers=headers,
        )
        assert bad.status_code == 400

        # 创建 + 重命名 + 上传 + 下载
        created_file = client.post(
            f"/api/v1/workspaces/{ws_id}/files/create",
            headers=headers,
            json={"path": "notes/todo.txt", "is_dir": False},
        )
        assert created_file.status_code == 201
        renamed = client.post(
            f"/api/v1/workspaces/{ws_id}/files/rename",
            headers=headers,
            json={"path": "notes/todo.txt", "new_name": "done.txt"},
        )
        assert renamed.status_code == 200 and renamed.json()["path"] == "notes/done.txt"

        upload = client.post(
            f"/api/v1/workspaces/{ws_id}/files/upload",
            headers=headers,
            data={"dir": "uploads"},
            files=[("files", ("hello.txt", "来自本地的文件".encode("utf-8"), "text/plain"))],
        )
        assert upload.status_code == 200 and upload.json()["saved"] == ["uploads/hello.txt"]

        zip_resp = client.get(
            f"/api/v1/workspaces/{ws_id}/files/download", params={"path": ""}, headers=headers
        )
        assert zip_resp.status_code == 200 and zip_resp.headers["content-type"].startswith("application/zip")
        assert zip_resp.content[:2] == b"PK"

        # AI 演示模式 SSE
        with client.stream(
            "POST",
            "/api/v1/ai/chat",
            headers=headers,
            json={
                "workspace_id": ws_id,
                "message": "解释当前文件",
                "context_path": "main.py",
                "context_content": content,
            },
        ) as stream:
            assert stream.status_code == 200
            body = "".join(stream.iter_text())
        events = []
        for line in body.splitlines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
        joined = "".join(e.get("text", "") for e in events if e.get("type") == "delta")
        assert any(e.get("type") == "meta" and e.get("mode") == "demo" for e in events)
        assert "演示模式" in joined
        assert any(e.get("type") == "done" for e in events)

        # 终端 WebSocket
        with client.websocket_connect(f"/ws/terminal/{ws_id}?token={token}") as ws:
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            ws.send_json({"type": "command", "command": "echo cloudcode-ok"})
            output = ""
            exit_msg = None
            for _ in range(40):
                msg = ws.receive_json()
                if msg["type"] == "output":
                    output += msg["data"]
                elif msg["type"] == "exit":
                    exit_msg = msg
                    break
            assert exit_msg is not None and exit_msg["code"] == 0
            assert "cloudcode-ok" in output

        deleted = client.delete(f"/api/v1/workspaces/{ws_id}", headers=headers)
        assert deleted.status_code == 200


def test_register_and_guard() -> None:
    with client:
        resp = client.post(
            "/api/v1/auth/register",
            json={"email": "newuser@example.com", "password": "secret123", "name": "新用户"},
        )
        assert resp.status_code == 201, resp.text
        token = resp.json()["token"]
        headers = {"Authorization": f"Bearer {token}"}
        workspaces = client.get("/api/v1/workspaces", headers=headers).json()
        assert len(workspaces) == 1

        assert client.get("/api/v1/workspaces").status_code == 401
        other = client.get(
            f"/api/v1/workspaces/{workspaces[0]['id']}", headers={"Authorization": "Bearer bad"}
        )
        assert other.status_code == 401

        dup = client.post(
            "/api/v1/auth/register",
            json={"email": "newuser@example.com", "password": "secret123"},
        )
        assert dup.status_code == 409


def test_ai_providers_and_validation() -> None:
    with client:
        providers = client.get("/api/v1/ai/providers")
        assert providers.status_code == 200
        ids = {p["id"] for p in providers.json()}
        assert {"custom", "deepseek", "qwen", "openrouter", "opencodego"} <= ids
        by_id = {p["id"]: p for p in providers.json()}
        assert by_id["deepseek"]["base_url"] == "https://api.deepseek.com/v1"
        assert by_id["qwen"]["base_url"] == "https://dashscope.aliyuncs.com/compatible-mode/v1"
        assert by_id["openrouter"]["base_url"] == "https://openrouter.ai/api/v1"
        assert by_id["opencodego"]["base_url"] == "https://opencode.ai/inference/go/openai/v1"

        token = _demo_token()
        headers = {"Authorization": f"Bearer {token}"}

        # 无 Key 时 /ai/test 与 /ai/models 返回可读中文错误（不发起上游请求）
        test_resp = client.post("/api/v1/ai/test", headers=headers, json={})
        assert test_resp.status_code == 400
        assert "API Key" in test_resp.json()["detail"]
        models_resp = client.get("/api/v1/ai/models", headers=headers)
        assert models_resp.status_code == 400

        # 未登录不可用
        assert client.get("/api/v1/ai/models").status_code == 401
        assert client.post("/api/v1/ai/test", json={}).status_code == 401
