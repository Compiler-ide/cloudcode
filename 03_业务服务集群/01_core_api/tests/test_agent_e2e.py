"""Agent 路由端到端（mock 上游 LLM，验证 SSE 协议与确认/恢复）。"""
from __future__ import annotations

import json
import os
import tempfile

os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="cloudcode-agent-e2e-"))
os.environ["APP_ENV"] = "local"
os.environ["SANDBOX_PROVIDER"] = "local"
os.environ["SEED_DEMO"] = "true"
os.environ["AI_API_KEY"] = ""
os.environ["DATABASE_URL"] = ""
os.environ["REDIS_URL"] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.routers import agent as agent_router  # noqa: E402
from app.seed import DEMO_EMAIL, DEMO_PASSWORD  # noqa: E402
from app.services.agent import llm as agent_llm  # noqa: E402
from app.services.agent import runtime as agent_runtime  # noqa: E402
from app.services.agent.llm import LLMTurn  # noqa: E402

client = TestClient(app)
HEADERS = {"X-AI-Api-Key": "test-key", "X-AI-Base-Url": "http://mock.local/v1", "X-AI-Model": "mock-model"}


def _auth() -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def _sse_json(resp) -> list[dict]:  # noqa: ANN001
    events: list[dict] = []
    for line in resp.text.split("\n"):
        if line.startswith("data:"):
            body = line[5:].strip()
            if body:
                events.append(json.loads(body))
    return events


@pytest.fixture()
def mock_llm(monkeypatch):  # noqa: ANN001
    script: list[LLMTurn] = []
    state = {"i": 0}

    async def fake_complete(**kwargs):  # noqa: ANN003
        i = state["i"]
        state["i"] += 1
        if i >= len(script):
            raise RuntimeError("script exhausted")
        return script[i]

    monkeypatch.setattr(agent_llm, "complete", fake_complete)
    monkeypatch.setattr(agent_runtime, "llm_complete", fake_complete)
    return script


def _ws_id(headers: dict[str, str]) -> str:
    created = client.post(
        "/api/v1/workspaces", headers=headers, json={"name": "agent-e2e", "template": "blank", "mode": "cloud"}
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


def test_agent_sse_run_approve_and_write(mock_llm) -> None:  # noqa: ANN001
    mock_llm.extend(
        [
            LLMTurn(content="", tool_calls=[{"id": "c1", "name": "write_file", "arguments": {"path": "hello.py", "content": "print('hi')\n"}}]),
            LLMTurn(content="已完成写入 hello.py。"),
        ]
    )
    with client:
        headers = _auth()
        ws_id = _ws_id(headers)
        resp = client.post(
            "/api/v1/agent/runs",
            headers={**headers, **HEADERS},
            json={"workspace_id": ws_id, "message": "创建 hello.py"},
        )
        assert resp.status_code == 200, resp.text
        events = _sse_json(resp)
        types = [e["type"] for e in events]
        assert "meta" in types and "approval_required" in types, types
        card = next(e for e in events if e["type"] == "approval_required")
        run_id = card["run_id"]
        assert card["tool"] == "write_file" and "+print('hi')" in card["preview"]["diff"]
        # 确认前未写入
        files = client.get(f"/api/v1/workspaces/{ws_id}/files/tree", headers=headers).json()["entries"]
        assert "hello.py" not in [n["name"] for n in files]

        r2 = client.post(
            f"/api/v1/agent/runs/{run_id}/resume",
            headers=headers,
            json={"approve": True, "call_id": card["call_id"]},
        )
        assert r2.status_code == 200, r2.text
        types2 = [e["type"] for e in _sse_json(r2)]
        assert "tool_approved" in types2 and "done" in types2, types2
        files = client.get(f"/api/v1/workspaces/{ws_id}/files/tree", headers=headers).json()["entries"]
        assert "hello.py" in [n["name"] for n in files]


def test_agent_sse_resume_rejected(mock_llm) -> None:  # noqa: ANN001
    mock_llm.extend(
        [
            LLMTurn(content="", tool_calls=[{"id": "c1", "name": "delete_file", "arguments": {"path": "README.md"}}]),
            LLMTurn(content="好的，取消删除。"),
        ]
    )
    with client:
        headers = _auth()
        ws_id = _ws_id(headers)
        resp = client.post(
            "/api/v1/agent/runs",
            headers={**headers, **HEADERS},
            json={"workspace_id": ws_id, "message": "删除 README"},
        )
        events = _sse_json(resp)
        card = next(e for e in events if e["type"] == "approval_required")
        r2 = client.post(
            f"/api/v1/agent/runs/{card['run_id']}/resume",
            headers=headers,
            json={"approve": False, "call_id": card["call_id"]},
        )
        events2 = _sse_json(r2)
        assert any(e["type"] == "tool_rejected" for e in events2), events2
        final = [e for e in events2 if e["type"] == "done"]
        assert final, [e["type"] for e in events2]
        assert any("取消删除" in e.get("text", "") for e in events2 if e["type"] == "delta")
        files = client.get(f"/api/v1/workspaces/{ws_id}/files/tree", headers=headers).json()["entries"]
        assert "README.md" in [n["name"] for n in files]


def test_agent_requires_api_key(monkeypatch) -> None:  # noqa: ANN001
    with client:
        headers = _auth()
        ws_id = _ws_id(headers)
        resp = client.post(
            "/api/v1/agent/runs",
            headers=headers,
            json={"workspace_id": ws_id, "message": "hi"},
        )
        assert resp.status_code == 400 and "API Key" in resp.json()["detail"]
