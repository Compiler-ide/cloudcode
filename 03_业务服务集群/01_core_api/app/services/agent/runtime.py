"""Agent 运行时：图会话管理与事件队列。

- 每次 `/agent/runs` 生成独立 run_id 作为 LangGraph thread_id（MemorySaver 按 thread 保存 interrupt 状态）。
- 人工确认后 `/agent/runs/{run_id}/resume` 用同一 thread 恢复。
- 进程内缓冲（单实例/开发）；多实例部署时需替换为 Redis/Postgres 实现（见 ADR-002）。
"""
from __future__ import annotations

import asyncio
import logging
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from .graph import build_graph, run_agent
from .llm import complete as llm_complete

logger = logging.getLogger("cloudcode.agent.runtime")


@dataclass
class AgentRun:
    run_id: str
    user_id: str
    workspace_id: str
    base_url: str
    api_key: str
    model: str
    graph: Any
    config: dict[str, Any]
    state: dict[str, Any]
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    created_at: float = field(default_factory=time.time)
    status: str = "running"  # running | approval_required | completed | error
    pending: dict[str, Any] | None = None
    final: str = ""
    error: str | None = None
    history: list[dict[str, Any]] = field(default_factory=list)


class AgentRuntime:
    """进程内 run 缓冲；超过 MAX_RUNS 时淘汰最旧的。"""

    MAX_RUNS = 64
    TTL_SECONDS = 30 * 60
    MAX_RUNS_PER_USER = 20

    def __init__(self) -> None:
        self._runs: dict[str, AgentRun] = {}

    def _evict(self) -> None:
        now = time.time()
        for rid in [r for r, v in self._runs.items() if now - v.created_at > self.TTL_SECONDS]:
            self._runs.pop(rid, None)
        while len(self._runs) >= self.MAX_RUNS:
            oldest = next(iter(self._runs))
            self._runs.pop(oldest, None)

    def _trim_user(self, user_id: str) -> None:
        mine = [r for r in self._runs.values() if r.user_id == user_id]
        mine.sort(key=lambda r: r.created_at)
        while len(mine) > self.MAX_RUNS_PER_USER:
            oldest = mine.pop(0)
            self._runs.pop(oldest.run_id, None)

    def create(
        self,
        *,
        user_id: str,
        workspace_id: str,
        workspace_name: str,
        workspace_template: str,
        workspace_root: str,
        context_path: str | None,
        context_content: str | None,
        message: str,
        base_url: str,
        api_key: str,
        model: str,
        sandbox: Any,
    ) -> AgentRun:
        self._evict()
        run_id = secrets.token_hex(12)
        graph = build_graph(
            sandbox=sandbox,
            llm_caller=llm_complete,
            base_url=base_url,
            api_key=api_key,
            model=model,
        )
        state = {
            "run_id": run_id,
            "workspace_id": workspace_id,
            "workspace_name": workspace_name,
            "workspace_template": workspace_template,
            "workspace_root": workspace_root,
            "context_path": context_path,
            "context_content": context_content,
            "model": model,
            "messages": [{"role": "user", "content": message}],
        }
        run = AgentRun(
            run_id=run_id,
            user_id=user_id,
            workspace_id=workspace_id,
            base_url=base_url,
            api_key=api_key,
            model=model,
            graph=graph,
            config={"configurable": {"thread_id": run_id}},
            state=state,
        )
        self._runs[run_id] = run
        self._trim_user(user_id)
        return run

    def get_for(self, run_id: str, user_id: str) -> AgentRun | None:
        run = self._runs.get(run_id)
        if run is None or run.user_id != user_id:
            return None
        return run

    def list_for(self, user_id: str) -> list[AgentRun]:
        return [r for r in self._runs.values() if r.user_id == user_id]

    async def execute(self, run: AgentRun, *, resume: dict[str, Any] | None = None) -> None:
        """执行/恢复图（流结束后状态即写入 run.status/pending/final）。"""
        async def on_event(evt: dict[str, Any]) -> None:
            run.history.append(evt)
            await run.queue.put(evt)

        result = await run_agent(
            run.graph,
            run.config,
            None if resume is not None else run.state,
            on_event,
            resume=resume,
        )
        run.state = {**run.state, **(result.get("state") or {})}
        status = str(result.get("status") or "error")
        run.status = status
        run.pending = result.get("pending") if status == "approval_required" else None
        run.final = str(result.get("final") or "")
        run.error = result.get("error") if status == "error" else None
        await run.queue.put({"__final__": True})


__all__ = ["AgentRun", "AgentRuntime"]
