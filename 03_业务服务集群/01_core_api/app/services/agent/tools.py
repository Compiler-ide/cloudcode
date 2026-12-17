"""Agent 工具白名单与执行器。

硬规则（AGENTS.md）：任何工具都必须经 services/files.py 的 safe_resolve 与
services/sandbox.py 执行，不允许绕过。
"""
from __future__ import annotations

import asyncio
import difflib
import re
import logging
from pathlib import Path
from typing import Any

from ..files import (
    IGNORE_NAMES,
    MAX_EDITABLE_BYTES,
    FileServiceError,
    normalize_rel,
    read_text,
    safe_resolve,
    write_text,
)
from ..sandbox import SandboxError

logger = logging.getLogger("cloudcode.agent.tools")

MAX_READ_CHARS = 20000
MAX_LIST_FILES = 200
MAX_COMMAND_CHARS = 2000
MAX_OUTPUT_CHARS = 8000
MAX_DIFF_CHARS = 12000

# risk: "read" 只读自动执行；"write" 需人工确认后由服务端执行
RISK_LEVELS: dict[str, str] = {
    "list_files": "read",
    "read_file": "read",
    "polish_text": "read",
    "code_stats": "read",
    "count_words": "read",
    "write_file": "write",
    "create_file": "write",
    "delete_file": "write",
    "run_command": "write",
}

# OpenAI-compatible function schema（工具名在顶层；中文说明帮助模型理解）
TOOL_SPECS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "list_files",
            "description": "列出工作区（或某个子目录）中的文件与文件夹，返回扁平列表，每个元素包含 path 与 is_dir。",
            "parameters": {
                "type": "object",
                "properties": {
                    "dir": {
                        "type": "string",
                        "description": "相对工作区的目录路径；留空表示工作区根目录。",
                    }
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "读取工作区内的文本文件内容。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "相对工作区的文件路径。"}
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "写入或覆盖工作区内的文本文件（不存在则创建，父目录自动创建）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "相对工作区的文件路径。"},
                    "content": {"type": "string", "description": "完整的新文件内容。"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_file",
            "description": "创建一个空文件；若同名文件已存在会返回错误，不会覆盖。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "相对工作区的新文件路径。"}
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "delete_file",
            "description": "删除工作区内的单个文件（只允许删除文件，不允许删除目录）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "相对工作区的文件路径。"}
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "polish_text",
            "description": "对一段文本做纯本地润色（去多余空白、统一换行、裁剪首尾），不做语义改写，不需要联网。返回处理后的文本。",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "需要润色的原始文本。"}
                },
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "code_stats",
            "description": "统计一段代码的行数、代码行、注释行与字符数（纯本地，无需联网）。",
            "parameters": {
                "type": "object",
                "properties": {"text": {"type": "string", "description": "代码文本。"}},
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "count_words",
            "description": "统计一段文本的词数与字符数（纯本地，无需联网）。",
            "parameters": {
                "type": "object",
                "properties": {"text": {"type": "string", "description": "文本。"}},
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "在沙箱中执行一条 shell 命令，返回退出码与输出（上限 60 秒、8 万字符）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "要执行的命令。"},
                    "cwd": {
                        "type": "string",
                        "description": "执行目录（相对工作区），可选。",
                    },
                },
                "required": ["command"],
            },
        },
    },
]


class AgentToolError(Exception):
    pass


def is_read_only(name: str) -> bool:
    return RISK_LEVELS.get(name) == "read"


def tool_label(name: str) -> str:
    return {
        "list_files": "列出文件",
        "read_file": "读取文件",
        "write_file": "写入文件",
        "create_file": "创建文件",
        "delete_file": "删除文件",
        "run_command": "执行命令",
    }.get(name, name)


def summarize_call(name: str, args: dict[str, Any]) -> str:
    """稳定、可读的一行摘要（SSE 与审批卡都用它）。"""
    if name == "list_files":
        d = str(args.get("dir") or "").strip()
        return f"列出 {d}/ 下的文件" if d else "列出工作区根目录下的文件"
    if name == "read_file":
        return f"读取 {args.get('path', '')}"
    if name == "write_file":
        content = str(args.get("content") or "")
        return f"写入 {args.get('path', '')}（{len(content)} 字符）"
    if name == "create_file":
        return f"创建 {args.get('path', '')}"
    if name == "polish_text":
        return f"润色文本（{len(str(args.get('text') or ''))} 字符）"
    if name == "code_stats":
        return "统计代码行数"
    if name == "count_words":
        return f"统计词数（{len(str(args.get('text') or ''))} 字符）"
    if name == "delete_file":
        return f"删除 {args.get('path', '')}"
    if name == "run_command":
        cmd = str(args.get("command") or "").replace("\n", " ")[:200]
        cwd = str(args.get("cwd") or "").strip()
        return f"执行 `{cmd}`" + (f"（在 {cwd} 下）" if cwd else "")
    return f"{name} {args}"


# ---------------- 内部助手 ----------------


def _read(root: Path, rel: str) -> str:
    return read_text(root, rel)


def _list_files(root: Path, args: dict[str, Any]) -> dict[str, Any]:
    directory = normalize_rel(str(args.get("dir") or ""))
    target = safe_resolve(root, directory, allow_root=True)
    if not target.exists():
        raise AgentToolError(f"目录不存在: {directory or '/'}")
    if not target.is_dir():
        raise AgentToolError(f"不是目录: {directory}")
    root_res = root.resolve()
    entries: list[dict[str, Any]] = []
    for p in sorted(target.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
        if p.name in IGNORE_NAMES:
            continue
        entries.append(
            {
                "path": p.relative_to(root_res).as_posix(),
                "is_dir": p.is_dir(),
                "size": p.stat().st_size if p.is_file() else 0,
            }
        )
        if len(entries) >= MAX_LIST_FILES:
            break
    return {"entries": entries, "count": len(entries), "truncated": len(entries) >= MAX_LIST_FILES}


def _read_file(root: Path, args: dict[str, Any]) -> dict[str, Any]:
    rel = normalize_rel(str(args.get("path") or ""))
    if not rel:
        raise AgentToolError("path 不能为空")
    content = _read(root, rel)
    return {
        "path": rel,
        "content": content[:MAX_READ_CHARS],
        "chars": len(content),
        "truncated": len(content) > MAX_READ_CHARS,
    }


def _write_file(root: Path, args: dict[str, Any]) -> dict[str, Any]:
    rel = normalize_rel(str(args.get("path") or ""))
    if not rel:
        raise AgentToolError("path 不能为空")
    content = str(args.get("content") or "")
    existed = _exists_file(root, rel)
    result = write_text(root, rel, content)
    return {"path": rel, "bytes": result["size"], "created": not existed}


def _create_file(root: Path, args: dict[str, Any]) -> dict[str, Any]:
    rel = normalize_rel(str(args.get("path") or ""))
    if not rel:
        raise AgentToolError("path 不能为空")
    target = safe_resolve(root, rel)
    if target.exists():
        raise AgentToolError(f"文件已存在: {rel}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.touch(exist_ok=False)
    return {"path": rel, "created": True}


def _delete_file(root: Path, args: dict[str, Any]) -> dict[str, Any]:
    rel = normalize_rel(str(args.get("path") or ""))
    if not rel:
        raise AgentToolError("path 不能为空")
    target = safe_resolve(root, rel)
    if target.is_dir():
        raise AgentToolError("只能删除文件，不能删除目录")
    if not target.exists():
        raise AgentToolError(f"文件不存在: {rel}")
    target.unlink()
    return {"path": rel, "deleted": True}


def _exists_file(root: Path, rel: str) -> bool:
    try:
        target = safe_resolve(root, rel)
    except FileServiceError:
        return False
    return target.exists() and target.is_file()


async def _run_command(sandbox: Any, workspace_id: str, root: Path, args: dict[str, Any]) -> dict[str, Any]:
    command = str(args.get("command") or "").strip()
    if not command:
        raise AgentToolError("command 不能为空")
    if len(command) > MAX_COMMAND_CHARS:
        raise AgentToolError(f"命令过长（上限 {MAX_COMMAND_CHARS} 字符）")
    cwd = normalize_rel(str(args.get("cwd") or ""))
    if cwd:
        target = safe_resolve(root, cwd)
        if not target.is_dir():
            raise AgentToolError(f"cwd 不是目录: {cwd}")
    chunks: list[str] = []

    async def emit(text: str) -> None:
        chunks.append(text)

    try:
        code, _ = await sandbox.exec_line(workspace_id, root, cwd, command, emit)
    except SandboxError as exc:
        raise AgentToolError(f"沙箱不可用：{exc}") from exc
    output = "".join(chunks).replace("\r\n", "\n")
    return {
        "exit_code": code,
        "output": output[:MAX_OUTPUT_CHARS],
        "truncated": len(output) > MAX_OUTPUT_CHARS,
        "command": command,
    }


async def execute_tool(
    name: str,
    args: dict[str, Any] | None,
    *,
    workspace_id: str,
    root: Path,
    sandbox: Any,
) -> dict[str, Any]:
    """执行白名单工具；所有异常转为 AgentToolError 以便 Agent 拿到可读错误。"""
    if name not in RISK_LEVELS:
        raise AgentToolError(f"工具不在白名单内: {name}")
    args = args if isinstance(args, dict) else {}
    try:
        if name == "list_files":
            return _list_files(root, args)
        if name == "read_file":
            return _read_file(root, args)
        if name == "write_file":
            return _write_file(root, args)
        if name == "create_file":
            return _create_file(root, args)
        if name == "delete_file":
            return _delete_file(root, args)
        if name == "polish_text":
            return _polish_text(args)
        if name == "code_stats":
            return _code_stats(args)
        if name == "count_words":
            return _count_words(args)
        if name == "run_command":
            return await _run_command(sandbox, workspace_id, root, args)
    except FileServiceError as exc:
        raise AgentToolError(exc.message) from exc
    except AgentToolError:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("agent tool %s failed: %s", name, exc)
        raise AgentToolError(f"执行失败：{exc}") from exc
    raise AgentToolError(f"未知工具: {name}")


# ---------------- 预览（审批前展示，不落盘） ----------------


def build_preview(name: str, args: dict[str, Any], *, root: Path) -> dict[str, Any]:
    """构造审批卡需要的预览信息；绝不修改磁盘。"""
    args = args if isinstance(args, dict) else {}
    if name == "write_file":
        rel = normalize_rel(str(args.get("path") or ""))
        content = str(args.get("content") or "")
        before = ""
        existed = False
        try:
            if rel:
                target = safe_resolve(root, rel)
                if target.exists() and target.is_file():
                    existed = True
                    before = _read(root, rel)
        except (FileServiceError, OSError):
            before = ""
        diff = "\n".join(
            difflib.unified_diff(
                before.splitlines(),
                content.splitlines(),
                fromfile=f"a/{rel}",
                tofile=f"b/{rel}",
                lineterm="",
                n=3,
            )
        )
        truncated = len(diff) > MAX_DIFF_CHARS
        return {
            "diff": diff[:MAX_DIFF_CHARS],
            "diff_truncated": truncated,
            "existed": existed,
            "bytes": len(content.encode("utf-8")),
            "lines": len(content.splitlines()),
        }
    if name == "create_file":
        return {"path": normalize_rel(str(args.get("path") or "")), "exists": False}
    if name == "delete_file":
        rel = normalize_rel(str(args.get("path") or ""))
        size = 0
        try:
            target = safe_resolve(root, rel)
            if target.exists() and target.is_file():
                size = target.stat().st_size
        except (FileServiceError, OSError):
            size = 0
        return {"path": rel, "size": size}
    if name == "run_command":
        return {
            "command": str(args.get("command") or ""),
            "cwd": normalize_rel(str(args.get("cwd") or "")),
        }
    return {}


def describe_args(name: str, args: dict[str, Any]) -> dict[str, Any]:
    """去掉大字段后的可入库参数摘要（用于审计与 SSE）。"""
    args = args if isinstance(args, dict) else {}
    out: dict[str, Any] = {}
    for k, v in args.items():
        if k == "content" and isinstance(v, str):
            out[k] = v[:200] + (f"…({len(v)} 字符)" if len(v) > 200 else "")
        else:
            out[k] = v
    return out


def result_summary(name: str, result: dict[str, Any]) -> str:
    if name == "list_files":
        return f"{result.get('count', 0)} 个条目"
    if name == "read_file":
        return f"{result.get('chars', 0)} 字符"
    if name == "write_file":
        return f"已写入 {result.get('bytes', 0)} 字节"
    if name == "create_file":
        return "已创建"
    if name == "polish_text":
        return f"已润色（{result.get('chars', 0)} 字符）"
    if name == "code_stats":
        return f"{result.get('lines', 0)} 行（代码 {result.get('code_lines', 0)}）"
    if name == "count_words":
        return f"{result.get('words', 0)} 词"
    if name == "delete_file":
        return "已删除"
    if name == "run_command":
        code = result.get("exit_code", 0)
        tail = str(result.get("output") or "").strip().splitlines()
        last = tail[-1][:80] if tail else ""
        return f"退出码 {code}" + (f" · {last}" if last else "")
    return "完成"


__all__ = [
    "AgentToolError",
    "MAX_EDITABLE_BYTES",
    "RISK_LEVELS",
    "TOOL_SPECS",
    "build_preview",
    "describe_args",
    "execute_tool",
    "is_read_only",
    "result_summary",
    "summarize_call",
    "tool_label",
]


# ---------------- 副驾驶工具（v0.0.6）：纯本地、只读，不调用模型 ----------------
def _polish_text(args: dict[str, Any]) -> dict[str, Any]:
    text = str(args.get("text") or "")
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [ln.rstrip() for ln in normalized.split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    out = "\n".join(lines).strip()
    out = re.sub(r"[ \\t]+\n", "\n", out)
    out = re.sub(r"\n{3,}", "\n\n", out)
    return {"text": out, "chars": len(out), "original_chars": len(text)}


def _code_stats(args: dict[str, Any]) -> dict[str, Any]:
    text = str(args.get("text") or "")
    lines = text.split("\n")
    non_empty = sum(1 for ln in lines if ln.strip())
    code_lines = sum(1 for ln in lines if ln.strip() and not ln.strip().startswith(("#", "//", "/*", "*", "--")))
    comment_lines = non_empty - code_lines
    return {
        "lines": len(lines),
        "non_empty_lines": non_empty,
        "code_lines": code_lines,
        "comment_lines": comment_lines,
        "chars": len(text),
    }


def _count_words(args: dict[str, Any]) -> dict[str, Any]:
    text = str(args.get("text") or "")
    parts = text.split()
    return {"words": len(parts), "chars": len(text)}


_COPILOT_LOCAL = {
    "polish_text": _polish_text,
    "code_stats": _code_stats,
    "count_words": _count_words,
}


def copilot_local(tool_name: str, args: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """本地只读工具执行；未知工具返回 None（调用方转模型）。"""
    fn = _COPILOT_LOCAL.get(tool_name or "")
    if fn is None:
        return None
    try:
        return fn(args or {})
    except Exception as exc:  # noqa: BLE001
        return {"error": str(exc)}


COPILOT_LOCAL_TOOLS: list[str] = sorted(_COPILOT_LOCAL.keys())
