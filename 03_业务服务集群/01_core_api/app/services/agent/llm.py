"""OpenAI-compatible 上游客户端（Agent 用）。

- 与 routers/ai.py 的握手逻辑保持一致：BYOK 头 > 服务端配置
- 非流式 /chat/completions，解析 tool_calls 与 content
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any

import httpx

from ..ai_providers import upstream_headers

logger = logging.getLogger("cloudcode.agent.llm")

MAX_TOOL_CALLS = 8
MAX_ARG_CHARS = 20000
_FALLBACK_FENCE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.S)


class AgentLLMError(RuntimeError):
    pass


@dataclass
class LLMTurn:
    content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    finish_reason: str = ""
    model: str = ""

    @property
    def has_tool_calls(self) -> bool:
        return bool(self.tool_calls)


def _normalize_tool_calls(raw: Any) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return calls
    for item in raw:
        if not isinstance(item, dict):
            continue
        fn = item.get("function") or {}
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        raw_args = fn.get("arguments")
        args: dict[str, Any] = {}
        if isinstance(raw_args, dict):
            args = raw_args
        elif isinstance(raw_args, str) and raw_args.strip():
            try:
                parsed = json.loads(raw_args)
                if isinstance(parsed, dict):
                    args = parsed
            except json.JSONDecodeError:
                args = {}
        calls.append(
            {
                "id": str(item.get("id") or f"call_{len(calls)}"),
                "name": name,
                "arguments": args,
            }
        )
        if len(calls) >= MAX_TOOL_CALLS:
            break
    return calls


def parse_tool_calls(text: str) -> list[dict[str, Any]]:
    """容错解析：模型把 tool_calls 当文本输出时，从 JSON 里提取（仅当有 name）。"""
    found = _FALLBACK_FENCE.findall(text or "")
    if not found:
        stripped = (text or "").strip()
        if stripped.startswith("{") and stripped.endswith("}"):
            found = [stripped]
    calls: list[dict[str, Any]] = []
    for chunk in found:
        try:
            obj = json.loads(chunk)
        except json.JSONDecodeError:
            continue
        items = obj.get("tool_calls") if isinstance(obj, dict) else None
        if not isinstance(items, list):
            items = [obj] if isinstance(obj, dict) and obj.get("name") else []
        for item in items:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            args = item.get("arguments")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {}
            calls.append(
                {
                    "id": str(item.get("id") or f"call_{len(calls)}"),
                    "name": name,
                    "arguments": args if isinstance(args, dict) else {},
                }
            )
            if len(calls) >= MAX_TOOL_CALLS:
                break
    return calls


async def complete(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None = None,
    temperature: float = 0.2,
    max_tokens: int | None = None,
    timeout: float = 90.0,
    session_id: str | None = None,
) -> LLMTurn:
    url = base_url.rstrip("/") + "/chat/completions"
    headers = upstream_headers(
        base_url,
        api_key,
        session_id=session_id,
        accept="application/json",
        json_body=True,
    )
    body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": False,
        "temperature": temperature,
    }
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"
    if max_tokens:
        body["max_tokens"] = max_tokens
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=timeout, write=30.0, pool=10.0)
        ) as client:
            resp = await client.post(url, headers=headers, json=body)
    except Exception as exc:  # noqa: BLE001
        raise AgentLLMError(
            f"模型服务连接失败：{type(exc).__name__}（请检查 Base URL、网络或代理）"
        ) from exc
    if resp.status_code >= 400:
        detail = resp.text.replace(api_key, "***")[:400] if api_key else resp.text[:400]
        raise AgentLLMError(f"模型服务返回 {resp.status_code}：{detail}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise AgentLLMError("模型服务返回的不是合法 JSON（Base URL 是否正确？）") from exc
    choices = data.get("choices") or []
    if not choices:
        raise AgentLLMError("模型服务未返回任何 choices")
    choice = choices[0] or {}
    message = choice.get("message") or {}
    content = str(message.get("content") or "")
    calls = _normalize_tool_calls(message.get("tool_calls"))
    if not calls and isinstance(content, str) and ("tool_calls" in content or '"name"' in content):
        calls = parse_tool_calls(content)
        if calls:
            content = ""
    return LLMTurn(
        content=content,
        tool_calls=calls,
        finish_reason=str(choice.get("finish_reason") or ""),
        model=str(data.get("model") or model),
    )


__all__ = [
    "AgentLLMError",
    "LLMTurn",
    "MAX_TOOL_CALLS",
    "complete",
    "parse_tool_calls",
]
