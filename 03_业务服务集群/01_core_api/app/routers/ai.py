from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import AsyncGenerator

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import SessionLocal, get_session
from ..deps import get_current_user
from ..models import AuditLog, Conversation, Message, User, Workspace
from ..schemas import ChatRequest

logger = logging.getLogger("cloudcode.ai")
router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

SYSTEM_PROMPT = """你是 CloudCode 云端 IDE 的 AI 副驾驶（编程助手）。
规则：
1. 默认使用中文回答，代码请使用 Markdown 代码块并标注语言。
2. 回答要具体、可执行；解释代码时引用函数名与关键行。
3. 当前版本（v0.0.1）你只能对话，不能直接读写文件或执行命令；不要声称你已经修改了文件或运行了命令。
4. 如果用户要求修改文件，请给出修改建议或补丁片段，并提示用户手动应用；自动应用将在 v0.0.2 通过人工确认后提供。
5. 若提供了当前打开文件内容，请优先基于它回答；不确定时明确说明。"""


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


def _iso(dt) -> str | None:
    return dt.isoformat() if dt is not None else None


async def _get_owned_workspace(session: AsyncSession, user: User, workspace_id: str) -> Workspace:
    ws = (
        await session.execute(
            select(Workspace).where(Workspace.id == workspace_id, Workspace.user_id == user.id)
        )
    ).scalar_one_or_none()
    if ws is None:
        raise HTTPException(status_code=404, detail="工作区不存在")
    return ws


def _outline(content: str) -> list[str]:
    names = re.findall(r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)|^\s*class\s+([A-Za-z_]\w*)", content, re.M)
    found = [a or b for a, b in names][:8]
    if found:
        return found
    c_funcs = re.findall(r"^\s*[A-Za-z_][\w\s\*]*\b([A-Za-z_]\w*)\s*\([^;]*\)\s*\{", content, re.M)
    return c_funcs[:8]


def _demo_reply(payload: ChatRequest, workspace: Workspace) -> str:
    msg = payload.message.strip()
    first_line = msg.splitlines()[0][:80]
    lines: list[str] = [
        "> **演示模式**：当前没有可用的模型 API Key，这是一条本地生成的示例回复。",
        "",
        f"已收到你的请求：**{first_line}**",
    ]
    if payload.context_path:
        content = payload.context_content or ""
        line_count = len(content.splitlines())
        lines.append("")
        lines.append(
            f"当前上下文：`{payload.context_path}`（{line_count} 行，{len(content)} 字符）"
        )
        names = _outline(content)
        if names:
            lines.append("检测到的主要定义：" + "、".join(f"`{n}`" for n in names) + "。")
        if line_count:
            lines.append("你可以让我解释这些函数、补充注释、生成测试用例或给出重构建议。")
    lines.extend(
        [
            "",
            "### 切换到真实模型",
            "1. 点击右上角 **AI 设置**，填写 OpenAI-compatible 的 Base URL、API Key 和模型名（仅保存在当前浏览器 localStorage，不写入数据库）。",
            "2. 或在服务端 `.env` 配置 `AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`，刷新页面即可流式对话。",
            "3. Agent 自动读写文件 / 执行命令将在 v0.0.2 提供，并带人工确认与审计。",
        ]
    )
    return "\n".join(lines)


async def _stream_upstream(
    base_url: str, api_key: str, model: str, messages: list[dict]
) -> AsyncGenerator[str, None]:
    url = base_url.rstrip("/") + "/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    body = {"model": model, "messages": messages, "stream": True, "temperature": 0.2}
    timeout = httpx.Timeout(connect=10.0, read=120.0, write=20.0, pool=10.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream("POST", url, headers=headers, json=body) as resp:
            if resp.status_code >= 400:
                detail = (await resp.aread()).decode("utf-8", errors="replace")[:300]
                raise RuntimeError(f"模型服务返回 {resp.status_code}：{detail}")
            async for line in resp.aiter_lines():
                if not line:
                    continue
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    obj = json.loads(data)
                except json.JSONDecodeError:
                    continue
                choices = obj.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                content = delta.get("content")
                if content:
                    yield content


@router.post("/chat")
async def chat(
    payload: ChatRequest,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    workspace = await _get_owned_workspace(session, user, payload.workspace_id)

    conversation: Conversation | None = None
    if payload.conversation_id:
        conversation = await session.get(Conversation, payload.conversation_id)
        if (
            conversation is None
            or conversation.user_id != user.id
            or conversation.workspace_id != workspace.id
        ):
            raise HTTPException(status_code=404, detail="对话不存在")
    if conversation is None:
        title = payload.message.strip().splitlines()[0][:30] or "新对话"
        conversation = Conversation(
            workspace_id=workspace.id, user_id=user.id, title=title
        )
        session.add(conversation)
        await session.flush()

    session.add(
        Message(conversation_id=conversation.id, role="user", content=payload.message)
    )
    session.add(
        AuditLog(
            user_id=user.id,
            workspace_id=workspace.id,
            action="ai.chat",
            detail=f"conversation={conversation.id}",
        )
    )
    await session.commit()

    conv_id = conversation.id
    history = (
        await session.execute(
            select(Message)
            .where(Message.conversation_id == conv_id)
            .order_by(Message.created_at.asc())
        )
    ).scalars().all()
    history = list(history)[-12:]

    api_key = (request.headers.get("x-ai-api-key") or "").strip() or settings.ai_api_key.strip()
    base_url = (request.headers.get("x-ai-base-url") or "").strip() or settings.ai_base_url
    model = (request.headers.get("x-ai-model") or "").strip() or settings.ai_model
    mode = "live" if api_key else "demo"

    system_parts = [SYSTEM_PROMPT, f"当前工作区：{workspace.name}（模板：{workspace.template}）"]
    if payload.context_path:
        system_parts.append(f"当前打开文件：{payload.context_path}")
    if payload.context_content:
        system_parts.append(
            "当前文件内容（最多 14000 字符）：\n```\n" + payload.context_content[:14000] + "\n```"
        )
    if payload.context_selection:
        system_parts.append(
            "用户选中的代码片段：\n```\n" + payload.context_selection[:4000] + "\n```"
        )
    llm_messages: list[dict] = [{"role": "system", "content": "\n\n".join(system_parts)}]
    for m in history:
        if m.role in ("user", "assistant") and m.content.strip():
            llm_messages.append({"role": m.role, "content": m.content})

    async def generate() -> AsyncGenerator[str, None]:
        yield _sse(
            {
                "type": "meta",
                "conversation_id": conv_id,
                "mode": mode,
                "model": model if mode == "live" else "cloudcode-demo",
            }
        )
        chunks: list[str] = []
        try:
            if mode == "demo":
                text = _demo_reply(payload, workspace)
                for i in range(0, len(text), 6):
                    piece = text[i : i + 6]
                    chunks.append(piece)
                    yield _sse({"type": "delta", "text": piece})
                    await asyncio.sleep(0.012)
            else:
                async for piece in _stream_upstream(base_url, api_key, model, llm_messages):
                    chunks.append(piece)
                    yield _sse({"type": "delta", "text": piece})
            full = "".join(chunks).strip()
            if full:
                async with SessionLocal() as save_session:
                    save_session.add(
                        Message(conversation_id=conv_id, role="assistant", content=full)
                    )
                    await save_session.commit()
            yield _sse({"type": "done"})
        except Exception as exc:
            logger.warning("AI 上游调用失败: %s", exc)
            message = str(exc) if isinstance(exc, RuntimeError) else "模型服务暂时不可用，请检查网络、Base URL、API Key 或模型名称后重试。"
            yield _sse({"type": "error", "message": message})

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/conversations")
async def list_conversations(
    workspace_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    await _get_owned_workspace(session, user, workspace_id)
    rows = (
        await session.execute(
            select(Conversation)
            .where(Conversation.workspace_id == workspace_id, Conversation.user_id == user.id)
            .order_by(Conversation.created_at.desc())
            .limit(30)
        )
    ).scalars().all()
    return [
        {"id": c.id, "title": c.title, "created_at": _iso(c.created_at)} for c in rows
    ]


@router.get("/conversations/{conversation_id}/messages")
async def list_messages(
    conversation_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    conv = await session.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(status_code=404, detail="对话不存在")
    rows = (
        await session.execute(
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(Message.created_at.asc())
        )
    ).scalars().all()
    return [
        {
            "id": m.id,
            "role": m.role,
            "content": m.content,
            "created_at": _iso(m.created_at),
        }
        for m in rows
        if m.role in ("user", "assistant")
    ]
