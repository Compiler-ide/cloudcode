from __future__ import annotations

import io
import shutil
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import FileMeta

MAX_EDITABLE_BYTES = 2 * 1024 * 1024
IGNORE_NAMES = {".git", "node_modules", ".venv", "__pycache__", ".pytest_cache", ".cloudcode_history"}


class FileServiceError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def workspace_root(workspace_id: str) -> Path:
    return settings.workspaces_root / workspace_id


def normalize_rel(path: str) -> str:
    raw = (path or "").strip().replace("\\", "/")
    if raw in ("", ".", "/"):
        return ""
    if raw.startswith("/") or (len(raw) > 1 and raw[1] == ":"):
        raise FileServiceError("路径必须是工作区内的相对路径", 400)
    parts: list[str] = []
    for part in PurePosixPath(raw).parts:
        if part in ("", "."):
            continue
        if part == "..":
            raise FileServiceError("非法路径：不允许包含 ..", 400)
        parts.append(part)
    return "/".join(parts)


def safe_resolve(root: Path, rel: str, allow_root: bool = False) -> Path:
    rel = normalize_rel(rel)
    root_res = root.resolve()
    target = (root_res / rel).resolve() if rel else root_res
    if target != root_res and root_res not in target.parents:
        raise FileServiceError("非法路径：越出工作区目录", 400)
    if not allow_root and target == root_res:
        raise FileServiceError("路径不能为空", 400)
    return target


def _join_rel(*parts: str) -> str:
    """拼接相对路径片段，忽略空串与首尾斜杠（根目录下 rename 时避免出现 "/name"）。"""
    cleaned = [str(p).strip("/") for p in parts if p]
    return normalize_rel("/".join(cleaned))


def rel_of(root: Path, target: Path) -> str:
    rel = target.resolve().relative_to(root.resolve()).as_posix()
    return "" if rel == "." else rel


def build_tree(root: Path) -> list[dict]:
    """Return a nested tree sorted dirs-first. Filesystem is the source of truth."""

    if not root.exists():
        return []

    counter = 0

    def walk(directory: Path, rel_prefix: str) -> list[dict]:
        nonlocal counter
        entries: list[Path] = []
        try:
            entries = list(directory.iterdir())
        except OSError:
            return []
        dirs = sorted(
            [e for e in entries if e.is_dir() and e.name not in IGNORE_NAMES],
            key=lambda p: p.name.lower(),
        )
        files = sorted(
            [e for e in entries if e.is_file() and e.name not in IGNORE_NAMES],
            key=lambda p: p.name.lower(),
        )
        nodes: list[dict] = []
        for d in dirs:
            if counter > 2000:
                break
            counter += 1
            rel = f"{rel_prefix}/{d.name}" if rel_prefix else d.name
            nodes.append(
                {
                    "name": d.name,
                    "path": rel,
                    "is_dir": True,
                    "size": 0,
                    "children": walk(d, rel),
                }
            )
        for f in files:
            if counter > 2000:
                break
            counter += 1
            rel = f"{rel_prefix}/{f.name}" if rel_prefix else f.name
            try:
                size = f.stat().st_size
            except OSError:
                size = 0
            nodes.append(
                {"name": f.name, "path": rel, "is_dir": False, "size": size, "children": []}
            )
        return nodes

    return walk(root, "")


def read_text(root: Path, rel: str) -> str:
    target = safe_resolve(root, rel)
    if not target.exists() or not target.is_file():
        raise FileServiceError("文件不存在", 404)
    data = target.read_bytes()
    if len(data) > MAX_EDITABLE_BYTES:
        raise FileServiceError("文件超过 2MB，暂不支持在线编辑", 413)
    if b"\x00" in data[:4096]:
        raise FileServiceError("二进制文件暂不支持在线编辑，请下载后查看", 415)
    return data.decode("utf-8", errors="replace")


def write_text(root: Path, rel: str, content: str) -> dict:
    rel = normalize_rel(rel)
    target = safe_resolve(root, rel)
    data = content.encode("utf-8")
    if len(data) > MAX_EDITABLE_BYTES:
        raise FileServiceError("文件超过 2MB 上限", 413)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return {"path": rel, "size": len(data), "updated_at": datetime.now(timezone.utc).isoformat()}


def create_entry(root: Path, rel: str, is_dir: bool) -> dict:
    rel = normalize_rel(rel)
    target = safe_resolve(root, rel)
    if target.exists():
        raise FileServiceError("同名文件或目录已存在", 409)
    if is_dir:
        target.mkdir(parents=True, exist_ok=True)
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.touch(exist_ok=False)
    return {"path": rel, "is_dir": is_dir}


def rename_entry(root: Path, rel: str, new_name: str) -> str:
    name = new_name.strip()
    if not name or "/" in name or "\\" in name or name in (".", ".."):
        raise FileServiceError("名称不合法", 400)
    target = safe_resolve(root, rel)
    dest = target.parent / name
    if dest.exists():
        raise FileServiceError("目标名称已存在", 409)
    safe_resolve(root, _join_rel(rel_of(root, dest.parent), name))
    target.rename(dest)
    return rel_of(root, dest)


def delete_entry(root: Path, rel: str) -> None:
    target = safe_resolve(root, rel)
    if target.is_dir():
        shutil.rmtree(target)
    elif target.exists():
        target.unlink()
    else:
        raise FileServiceError("路径不存在", 404)


def save_upload(root: Path, rel_dir: str, filename: str, data: bytes) -> str:
    name = Path(filename.replace("\\", "/")).name
    if not name or name in (".", ".."):
        raise FileServiceError("文件名不合法", 400)
    rel_dir = normalize_rel(rel_dir)
    rel = f"{rel_dir}/{name}" if rel_dir else name
    target = safe_resolve(root, rel)
    if target.exists() and target.is_dir():
        raise FileServiceError(f"已存在同名目录：{name}", 409)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return rel


def zip_bytes(root: Path, rel: str) -> tuple[bytes, str]:
    target = safe_resolve(root, rel, allow_root=True)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        if target.is_dir():
            for item in target.rglob("*"):
                if any(part in IGNORE_NAMES for part in item.relative_to(root).parts):
                    continue
                if item.is_file():
                    zf.write(item, item.relative_to(target).as_posix())
            name = "cloudcode-workspace.zip" if target == root.resolve() else f"{target.name}.zip"
        else:
            zf.write(target, target.name)
            name = f"{target.name}.zip"
    return buf.getvalue(), name


async def record_file_meta(
    session: AsyncSession, workspace_id: str, root: Path, rel: str, removed: bool = False
) -> None:
    rel = normalize_rel(rel)
    if not rel:
        return
    # 用批量 DELETE 而不是逐行 session.delete：同一会话里刚 INSERT 的待写行不会被 delete() 感知，
    # 连续两次记录同一路径会触发 (workspace_id, path) 唯一约束。
    await session.execute(
        sa_delete(FileMeta).where(
            FileMeta.workspace_id == workspace_id,
            (FileMeta.path == rel) | (FileMeta.path.like(f"{rel}/%")),
        )
    )
    await session.flush()
    if removed:
        return
    target = root / rel
    if not target.exists():
        return
    paths: list[Path] = [target]
    if target.is_dir():
        paths = [p for p in target.rglob("*") if p.is_file() and not any(x in IGNORE_NAMES for x in p.parts)]
    for p in paths[:500]:
        r = rel_of(root, p)
        if not r:
            continue
        session.add(
            FileMeta(
                workspace_id=workspace_id,
                path=r,
                is_dir=False,
                size=p.stat().st_size,
            )
        )


TEMPLATES: dict[str, dict[str, str]] = {
    "blank": {
        "README.md": "# 空白工作区\n\n在左侧新建文件，或直接把本地文件拖进窗口上传。\n",
    },
    "python": {
        "README.md": "# Python 起步项目\n\n在底部终端执行：\n\n```bash\npython main.py\n```\n",
        "main.py": '''"""CloudCode Python 示例：打印问候并计算斐波那契数列。"""


def fib(n: int) -> list[int]:
    seq = [0, 1]
    while len(seq) < n:
        seq.append(seq[-1] + seq[-2])
    return seq[:n]


def main() -> None:
    print("Hello, CloudCode!")
    print("fib(10) =", fib(10))


if __name__ == "__main__":
    main()
''',
    },
    "c": {
        "README.md": "# C 语言实验\n\n若沙箱镜像包含 gcc，可在终端执行：\n\n```bash\ngcc main.c -o main\n./main\n```\n",
        "main.c": '''#include <stdio.h>

int main(void) {
    printf("Hello, CloudCode from C!\\n");
    for (int i = 0; i < 5; i++) {
        printf("i = %d\\n", i);
    }
    return 0;
}
''',
    },
    "web": {
        "README.md": "# 个人主页（HTML/CSS/JS）\n\n拖拽或编辑文件，底部终端可运行 `python -m http.server 8080` 预览。\n",
        "index.html": '''<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CloudCode 起步页</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="card">
    <p class="eyebrow">CLOUDCODE · WEB TEMPLATE</p>
    <h1>你好，<span id="name">云端开发者</span></h1>
    <p class="desc">这是你的第一个网页，试着在编辑器里修改它，然后点击按钮。</p>
    <button id="greet">打个招呼</button>
  </main>
  <script src="app.js"></script>
</body>
</html>
''',
        "styles.css": '''* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center;
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  background: radial-gradient(circle at top, #1e293b, #0b1120 70%);
  color: #e2e8f0;
}
.card {
  width: min(440px, 90vw); padding: 36px; border-radius: 20px;
  background: rgba(15, 23, 42, 0.82); border: 1px solid #334155;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
}
.eyebrow { color: #60a5fa; letter-spacing: 2px; font-size: 12px; margin: 0 0 12px; }
h1 { margin: 0 0 12px; font-size: 30px; }
.desc { color: #94a3b8; line-height: 1.7; }
button {
  margin-top: 12px; padding: 10px 20px; border-radius: 10px; border: 0;
  background: linear-gradient(135deg, #3b82f6, #8b5cf6); color: #fff;
  font-size: 14px; cursor: pointer;
}
button:hover { filter: brightness(1.1); }
''',
        "app.js": '''const button = document.getElementById("greet");
const nameEl = document.getElementById("name");
const names = ["云端开发者", "代码魔法师", "AI 搭档", "全栈新星"];
let index = 0;

button.addEventListener("click", () => {
  index = (index + 1) % names.length;
  nameEl.textContent = names[index];
  button.textContent = "再打个招呼";
});
''',
    },
}


def seed_template(root: Path, template: str) -> None:
    root.mkdir(parents=True, exist_ok=True)
    files = TEMPLATES.get(template, TEMPLATES["blank"])
    for rel, content in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
