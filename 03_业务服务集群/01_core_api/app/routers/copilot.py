"""副驾驶（v0.0.6）：本地工具优先，模型兜底。

- POST /api/v1/ai/copilot   {action | tool, text?, workspace_id?, path?}
  - action 可为本地工具名（polish_text / code_stats / count_words）→ 纯本地执行（不调用模型、无需 Key）
  - 其他 action（explain / improve / test / refactor / comment）→ 走模型；模型不可用时返回本地启发式建议
- GET  /api/v1/ai/copilot/tools  列出本地工具
"""
from __future__ import annotations

import logging
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ..config import settings
from ..deps import get_current_user
from ..models import User
from ..services.agent.tools import COPILOT_LOCAL_TOOLS, copilot_local
from ..services.ai_providers import detect_provider, upstream_headers
from ..services.ai_settings import resolve_ai

logger = logging.getLogger("cloudcode.copilot")
router = APIRouter(prefix="/api/v1/ai/copilot", tags=["copilot"])

_ACTIONS: dict[str, dict[str, Any]] = {
    "explain": {"label": "解释代码", "prompt": "请用简明中文解释下面代码的整体作用、关键函数与数据流，必要时指出潜在问题。"},
    "improve": {"label": "改进代码", "prompt": "请指出下面代码可改进的地方（可读性/健壮性/性能），给出修改后的完整代码。"},
    "test": {"label": "生成测试", "prompt": "请为下面代码生成一组可运行的测试（pytest），覆盖主要分支与边界情况。"},
    "refactor": {"label": "重构", "prompt": "请重构下面代码：提取函数、消除重复、命名更清晰，并说明每处改动。"},
    "comment": {"label": "补注释", "prompt": "请为下面代码补充关键注释与函数文档字符串，不要改动逻辑。"},
    "fix": {"label": "修复问题", "prompt": "请找出下面代码中的 Bug 并给出修复后的完整代码。"},
}


class CopilotRequest(BaseModel):
    action: str = Field(default="explain", max_length=40)
    text: str = Field(default="", max_length=30000)
    path: str | None = Field(default=None, max_length=1024)
    workspace_id: str | None = Field(default=None, max_length=32)


@router.get("/tools")
async def list_tools() -> dict:
    return {"local_tools": COPILOT_LOCAL_TOOLS, "actions": [{"id": k, **v} for k, v in _ACTIONS.items()]}


def _heuristic(action: str, text: str) -> str:
    """无模型时的本地建议（不联网、稳定可复现）。"""
    stats = copilot_local("code_stats", {"text": text}) or {}
    lines = stats.get("lines", 0)
    code = stats.get("code_lines", 0)
    comments = stats.get("comment_lines", 0)
    long_lines = [i + 1 for i, ln in enumerate(text.split("\n")) if len(ln) > 100]
    todos = [i + 1 for i, ln in enumerate(text.split("\n")) if "TODO" in ln or "FIXME" in ln]
    tips: list[str] = [f"> **离线建议**（未配置模型，以下为本地规则生成）", ""]
    if action == "explain":
        tips.append(f"- 共 {lines} 行，其中代码 {code} 行、注释 {comments} 行。")
        funcs = [ln.strip() for ln in text.split("\n") if ln.strip().startswith(("def ", "function ", "class "))]
        if funcs:
            tips.append("- 主要定义：" + "、".join(f"`{f.split('(')[0].split()[0]}…`" for f in funcs[:8]))
    elif action == "improve":
        if long_lines:
            tips.append(f"- 以下行过长（>100 字符）：第 {', '.join(map(str, long_lines[:8]))} 行，建议拆分。")
        if comments == 0:
            tips.append("- 代码中没有注释，建议为关键函数与分支补注释。")
        tips.append(f"- 可考虑提取重复逻辑；当前函数/类定义见代码。共 {code} 行代码。")
    elif action == "test":
        tips.append("- 建议测试覆盖：正常输入、空输入、边界值、异常分支。")
        tips.append("- 可用 pytest + 参数化（@pytest.mark.parametrize）组织用例。")
        tips.append("- 需要真实模型生成可运行测试时，请在「AI 设置」配置 Key。")
    elif action == "refactor":
        tips.append("- 建议先提取过长的函数、统一命名、消除重复分支。")
        if long_lines:
            tips.append(f"- 长行：第 {', '.join(map(str, long_lines[:6]))} 行。")
    elif action == "comment":
        tips.append("- 建议为每个函数补 docstring，并在复杂条件分支前加一行说明。")
    else:
        if todos:
            tips.append(f"- 代码中有待办标记：第 {', '.join(map(str, todos[:8]))} 行（TODO/FIXME）。")
        tips.append(f"- 共 {lines} 行，代码 {code} 行，注释 {comments} 行。")
    tips.append("")
    tips.append("配置模型 Key 后（右上角「AI 设置」），同一操作会由模型给出更完整的答案。")
    return "\n".join(tips)


async def _call_model(base_url: str, api_key: str, model: str, messages: list[dict[str, Any]]) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    headers = upstream_headers(base_url, api_key, session_id="copilot", accept="application/json", json_body=True)
    body = {"model": model, "messages": messages, "stream": False, "temperature": 0.2}
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0)
    ) as client:
        resp = await client.post(url, headers=headers, json=body)
    if resp.status_code >= 400:
        detail = resp.text.replace(api_key, "***")[:300]
        raise RuntimeError(f"模型服务返回 {resp.status_code}：{detail}")
    data = resp.json()
    choice = (data.get("choices") or [{}])[0] or {}
    message = choice.get("message") or {}
    return str(message.get("content") or message.get("reasoning_content") or "")


@router.post("")
async def copilot(payload: CopilotRequest, request: Request, user: User = Depends(get_current_user)) -> dict:
    action = (payload.action or "explain").strip()
    text = payload.text or ""

    # 1) 本地只读工具：直接执行，不调用模型
    local = copilot_local(action, {"text": text})
    if local is not None:
        return {"ok": True, "mode": "local", "action": action, "result": local, "text": None}

    # 2) 模型动作
    meta = _ACTIONS.get(action)
    if meta is None:
        raise HTTPException(status_code=400, detail=f"未知动作：{action}")

    base_url, api_key, model = resolve_ai(request, user.id)
    if not api_key:
        return {"ok": True, "mode": "offline", "action": action, "text": _heuristic(action, text), "result": None}

    system = "你是 CloudCode 的编程副驾驶。用中文回答，代码用 Markdown 代码块。"
    user_msg = meta["prompt"] + "\n\n```\n" + text[:20000] + "\n```"
    if payload.path:
        user_msg = f"文件：{payload.path}\n" + user_msg
    try:
        reply = await _call_model(
            base_url, api_key, model, [{"role": "system", "content": system}, {"role": "user", "content": user_msg}]
        )
        if not reply.strip():
            reply = _heuristic(action, text)
            return {"ok": True, "mode": "offline", "action": action, "text": reply, "result": None}
        return {"ok": True, "mode": "live", "action": action, "text": reply, "result": None, "model": model, "provider": detect_provider(base_url)}
    except Exception as exc:  # noqa: BLE001
        logger.warning("copilot model call failed: %s", exc)
        return {"ok": True, "mode": "offline", "action": action, "text": _heuristic(action, text), "result": None, "warning": str(exc)[:200]}
