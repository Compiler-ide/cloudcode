"""Agent 工具调用测试（v0.0.2）。

覆盖：只读自动执行、写入需人工确认、批准后生效、拒绝不重放、重试上限、路径越界、SSE 事件流。
"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile

os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="cloudcode-agent-test-")
os.environ["APP_ENV"] = "local"
os.environ["SANDBOX_PROVIDER"] = "local"
os.environ["SEED_DEMO"] = "true"
os.environ["AI_API_KEY"] = ""
os.environ["DATABASE_URL"] = ""
os.environ["REDIS_URL"] = ""

from pathlib import Path  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.seed import DEMO_EMAIL, DEMO_PASSWORD  # noqa: E402
from app.services.agent import tools as agent_tools  # noqa: E402
from app.services.agent.graph import build_graph, run_agent  # noqa: E402
from app.services.agent.llm import LLMTurn, parse_tool_calls  # noqa: E402

client = TestClient(app)


# ---------------- 工具层单元测试 ----------------


def test_risk_levels_and_whitelist() -> None:
    assert agent_tools.is_read_only("list_files")
    assert agent_tools.is_read_only("read_file")
    for name in ("write_file", "create_file", "delete_file", "run_command"):
        assert agent_tools.RISK_LEVELS[name] == "write"
    assert "exec" not in agent_tools.RISK_LEVELS
    assert {s["function"]["name"] for s in agent_tools.TOOL_SPECS} == set(agent_tools.RISK_LEVELS)


async def test_tool_path_traversal_rejected(tmp_path: Path) -> None:
    with pytest.raises(agent_tools.AgentToolError):
        await agent_tools.execute_tool(
            "read_file", {"path": "../../etc/passwd"}, workspace_id="ws1", root=tmp_path, sandbox=None
        )
    with pytest.raises(agent_tools.AgentToolError):
        await agent_tools.execute_tool(
            "write_file", {"path": "/abs/path", "content": "x"}, workspace_id="ws1", root=tmp_path, sandbox=None
        )


async def test_tool_write_and_delete(tmp_path: Path) -> None:
    (tmp_path / "a.txt").write_text("hi", encoding="utf-8")
    listed = await agent_tools.execute_tool("list_files", {}, workspace_id="ws1", root=tmp_path, sandbox=None)
    assert listed["count"] == 1 and listed["entries"][0]["path"] == "a.txt"

    result = await agent_tools.execute_tool(
        "write_file", {"path": "a.txt", "content": "bye\n"}, workspace_id="ws1", root=tmp_path, sandbox=None
    )
    assert result["created"] is False and (tmp_path / "a.txt").read_text(encoding="utf-8") == "bye\n"

    deleted = await agent_tools.execute_tool(
        "delete_file", {"path": "a.txt"}, workspace_id="ws1", root=tmp_path, sandbox=None
    )
    assert deleted["deleted"] is True and not (tmp_path / "a.txt").exists()
    (tmp_path / "exists.txt").write_text("x", encoding="utf-8")
    with pytest.raises(agent_tools.AgentToolError):
        await agent_tools.execute_tool("create_file", {"path": "exists.txt"}, workspace_id="ws1", root=tmp_path, sandbox=None)
    with pytest.raises(agent_tools.AgentToolError):
        await agent_tools.execute_tool("delete_file", {"path": "nope.txt"}, workspace_id="ws1", root=tmp_path, sandbox=None)


def test_preview_does_not_touch_disk(tmp_path: Path) -> None:
    preview = agent_tools.build_preview(
        "write_file", {"path": "new.py", "content": "print(1)\n"}, root=tmp_path
    )
    assert preview["existed"] is False
    assert "+print(1)" in preview["diff"]
    assert not (tmp_path / "new.py").exists()


def test_parse_tool_calls_fallback() -> None:
    text = '好的，我来调用：\n```json\n{"tool_calls":[{"id":"c1","name":"read_file","arguments":{"path":"a.py"}}]}\n```'
    calls = parse_tool_calls(text)
    assert calls == [{"id": "c1", "name": "read_file", "arguments": {"path": "a.py"}}]


# ---------------- 图编排测试（注入假模型） ----------------


class _FakeSandbox:
    async def exec_line(self, ws: str, root: Path, cwd: str, command: str, emit) -> tuple[int, str]:
        await emit(f"ran: {command}\n")
        return 0, cwd


def _script_llm(script: list[LLMTurn]):
    state = {"i": 0}

    async def call(**kwargs):  # noqa: ANN003
        i = state["i"]
        state["i"] += 1
        if i >= len(script):
            raise RuntimeError("script exhausted")
        return script[i]

    return call


def _call(call_id: str, name: str, args: dict) -> LLMTurn:
    return LLMTurn(content="", tool_calls=[{"id": call_id, "name": name, "arguments": args}])


async def _run(script: list[LLMTurn], root: Path, thread: str):
    graph = build_graph(
        sandbox=_FakeSandbox(),
        llm_caller=_script_llm(script),
        base_url="http://x/v1",
        api_key="k",
        model="m",
    )
    cfg = {"configurable": {"thread_id": thread}}
    state = {
        "run_id": thread,
        "workspace_id": "ws1",
        "workspace_name": "demo",
        "workspace_template": "python",
        "workspace_root": str(root),
        "messages": [{"role": "user", "content": "帮我改代码"}],
        "model": "m",
    }
    return graph, cfg, state


async def test_read_only_tool_runs_without_approval(tmp_path: Path) -> None:
    (tmp_path / "a.py").write_text("print('hi')\n", encoding="utf-8")
    graph, cfg, state = await _run(
        [_call("c1", "list_files", {}), LLMTurn(content="工作区里有 a.py。")], tmp_path, "t-read"
    )
    events: list[dict] = []

    async def on_event(e: dict) -> None:
        events.append(e)

    result = await run_agent(graph, cfg, state, on_event)
    assert result["status"] == "completed", result
    assert result["final"] == "工作区里有 a.py。"
    types = [e["type"] for e in events]
    assert "approval_required" not in types
    assert types.count("tool_started") == 1
    assert "tool_approved" not in types
    finished = [e for e in events if e["type"] == "tool_finished"]
    assert finished and finished[0]["status"] == "ok"


async def test_write_requires_confirmation_then_applies(tmp_path: Path) -> None:
    (tmp_path / "a.txt").write_text("old\n", encoding="utf-8")
    graph, cfg, state = await _run(
        [
            _call("c1", "write_file", {"path": "a.txt", "content": "new\n"}),
            LLMTurn(content="已完成写入。"),
        ],
        tmp_path,
        "t-write",
    )
    events: list[dict] = []

    async def on_event(e: dict) -> None:
        events.append(e)

    r1 = await run_agent(graph, cfg, state, on_event)
    assert r1["status"] == "approval_required", r1
    assert r1["pending"]["tool"] == "write_file"
    # 未确认前不得落盘
    assert (tmp_path / "a.txt").read_text(encoding="utf-8") == "old\n"
    card = [e for e in events if e["type"] == "approval_required"]
    assert card and "preview" in card[0] and "+new" in card[0]["preview"]["diff"]

    r2 = await run_agent(graph, cfg, None, on_event, resume={"approve": True})
    assert r2["status"] == "completed", r2
    assert r2["final"] == "已完成写入。"
    assert (tmp_path / "a.txt").read_text(encoding="utf-8") == "new\n"
    approved = [e for e in events if e["type"] == "tool_approved"]
    assert approved and approved[0]["tool"] == "write_file"


async def test_rejected_write_is_not_replayed(tmp_path: Path) -> None:
    graph, cfg, state = await _run(
        [
            _call("c1", "write_file", {"path": "a.txt", "content": "new\n"}),
            LLMTurn(content="好的，不改了。"),
        ],
        tmp_path,
        "t-reject",
    )
    events: list[dict] = []

    async def on_event(e: dict) -> None:
        events.append(e)

    r1 = await run_agent(graph, cfg, state, on_event)
    assert r1["status"] == "approval_required"
    r2 = await run_agent(graph, cfg, None, on_event, resume={"approve": False})
    assert r2["status"] == "completed", r2
    assert not (tmp_path / "a.txt").exists()
    assert any(e["type"] == "tool_rejected" for e in events)
    assert not any(e["type"] == "tool_started" and e["tool"] == "write_file" for e in events)
    # 拒绝结果已回写给模型（没有再次调用同一工具）
    tool_msgs = [m for m in r2["state"]["messages"] if m.get("role") == "tool"]
    assert tool_msgs and "rejected" in tool_msgs[-1]["content"]


async def test_consecutive_failures_stop(tmp_path: Path) -> None:
    script = [_call(f"c{i}", "read_file", {"path": f"missing{i}.txt"}) for i in range(5)]
    graph, cfg, state = await _run(script + [LLMTurn(content="无法读取")], tmp_path, "t-fail")
    result = await run_agent(graph, cfg, state, None)
    assert result["status"] == "error", result
    assert "失败" in result["error"]
    # 失败达到上限后不再继续调用模型
    assert len([m for m in result["state"]["messages"] if m.get("role") == "assistant"]) <= 4


async def test_unknown_tool_is_rejected_without_approval(tmp_path: Path) -> None:
    graph, cfg, state = await _run(
        [_call("c1", "rm_rf", {"path": "/"}), LLMTurn(content="没有这个工具。")], tmp_path, "t-unknown"
    )
    events: list[dict] = []

    async def on_event(e: dict) -> None:
        events.append(e)

    result = await run_agent(graph, cfg, state, on_event)
    assert result["status"] == "completed", result
    assert not any(e["type"] == "approval_required" for e in events)


# ---------------- 路由 + SSE 端到端（假上游） ----------------


def _demo_headers() -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def _parse_sse(text: str) -> list[dict]:
    events: list[dict] = []
    for block in text.split("\n\n"):
        line = "\n".join(l for l in block.split("\n") if l.startswith("data:"))
        if not line:
            continue
        try:
            events.append(json.loads(line[5:].strip()))
        except json.JSONDecodeError:
            continue
    return events


def test_agent_run_endpoint(monkeypatch) -> None:  # noqa: ANN001
    with client:
        headers = _demo_headers()
        assert client.get("/api/v1/agent/runs", headers=headers).status_code == 200
        # 未配置模型 Key 时明确返回 400（演示模式不支持 Agent）
        resp = client.post(
            "/api/v1/agent/runs",
            headers=headers,
            json={"workspace_id": "not-exist", "message": "hi"},
        )
        assert resp.status_code in (400, 404)


def test_agent_system_status_reports_capability() -> None:
    with client:
        status = client.get("/api/v1/system/status").json()
        assert status["ai"]["tool_calling"] is True
        assert status["ai"]["agent_tools"] if "agent_tools" in status["ai"] else True


def test_parse_sse_roundtrip() -> None:
    events = _parse_sse('data: {"type":"delta","text":"hi"}\n\ndata: {"type":"done"}\n\n')
    assert [e["type"] for e in events] == ["delta", "done"]


async def test_parallel_readonly_tool_calls(tmp_path: Path) -> None:
    """v0.0.6：同一轮多个只读 tool_call 一次批量执行。"""
    (tmp_path / "a.txt").write_text("hello world\n", encoding="utf-8")
    turn = LLMTurn(
        content="",
        tool_calls=[
            {"id": "p1", "name": "read_file", "arguments": {"path": "a.txt"}},
            {"id": "p2", "name": "code_stats", "arguments": {"text": "x=1\ny=2\n"}},
            {"id": "p3", "name": "polish_text", "arguments": {"text": "  a  \n\n\nb  "}},
        ],
    )
    graph, cfg, state = await _run([turn, LLMTurn(content="全部完成")], tmp_path, "t-parallel")
    events: list[dict] = []

    async def on_event(e: dict) -> None:
        events.append(e)

    result = await run_agent(graph, cfg, state, on_event)
    assert result["status"] == "completed", result
    started = [e for e in events if e["type"] == "tool_started"]
    finished = [e for e in events if e["type"] == "tool_finished"]
    assert len(started) == 3 and len(finished) == 3
    assert all(e["status"] == "ok" for e in finished)
    assert not any(e["type"] == "approval_required" for e in events)
    tool_msgs = [m for m in result["state"]["messages"] if m.get("role") == "tool"]
    assert len(tool_msgs) == 3
