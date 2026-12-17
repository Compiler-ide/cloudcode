from __future__ import annotations

import asyncio
import logging
import os
import shutil
import sys
from pathlib import Path
from typing import Awaitable, Callable

from ..config import settings

logger = logging.getLogger("cloudcode.sandbox")

Emit = Callable[[str], Awaitable[None]]
MAX_OUTPUT_BYTES = 160_000
COMMAND_TIMEOUT_SECONDS = 60


class SandboxError(Exception):
    pass


def _clean_env() -> dict[str, str]:
    allowed = {
        "PATH", "PATHEXT", "SYSTEMROOT", "COMSPEC", "TEMP", "TMP", "HOME",
        "USERPROFILE", "LANG", "LC_ALL", "WINDIR", "APPDATA", "LOCALAPPDATA",
    }
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    # 让终端里的 `python` 指向后端 venv 的解释器
    env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + env.get("PATH", "")
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["LANG"] = "C.UTF-8"
    env["TERM"] = "dumb"
    return env


async def resolve_cd(root: Path, cwd: str, command: str) -> tuple[str | None, str | None]:
    """Handle `cd` inside the workspace. Returns (new_cwd, error).

    Both None means "not a cd command, execute normally".
    """
    stripped = command.strip()
    if not (stripped == "cd" or stripped.startswith("cd ") or stripped.startswith("cd\t")):
        return None, None
    arg = stripped[2:].strip().strip('"').strip("'") or "."
    root_res = root.resolve()
    base = (root_res / cwd).resolve() if cwd else root_res
    if Path(arg).is_absolute() or (len(arg) > 1 and arg[1] == ":"):
        dest = Path(arg).resolve()
    else:
        dest = (base / arg).resolve()
    if dest != root_res and root_res not in dest.parents:
        return None, "cd: 路径越界，已拒绝\r\n"
    if not dest.is_dir():
        return None, f"cd: 目录不存在: {arg}\r\n"
    new_cwd = dest.relative_to(root_res).as_posix()
    if new_cwd == ".":
        new_cwd = ""
    return new_cwd, None


class LocalSandbox:
    """DEV FALLBACK ONLY: runs commands as a local subprocess inside the workspace dir.

    Used when Docker is not available (this dev machine). Not a security boundary.
    """

    name = "local-process"
    fallback = True

    async def ensure(self, workspace_id: str) -> None:
        (settings.workspaces_root / workspace_id).mkdir(parents=True, exist_ok=True)

    async def destroy(self, workspace_id: str) -> None:
        return None

    def describe(self) -> dict:
        return {
            "provider": self.name,
            "fallback": True,
            "warning": "本地演示模式：命令以本机进程运行，无容器隔离，请勿用于公网生产。",
        }

    async def exec_line(
        self, workspace_id: str, root: Path, cwd: str, command: str, emit: Emit
    ) -> tuple[int, str]:
        new_cwd, cd_error = await resolve_cd(root, cwd, command)
        if new_cwd is not None:
            return 0, new_cwd
        if cd_error is not None:
            await emit(cd_error)
            return 1, cwd

        workdir = (root.resolve() / cwd) if cwd else root.resolve()
        if not workdir.exists():
            workdir = root.resolve()
        bash = shutil.which("bash") if sys.platform == "win32" else None
        if sys.platform == "win32" and bash:
            args = [bash, "-lc", command]
        elif sys.platform == "win32":
            prefix = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; "
            args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", prefix + command]
        else:
            args = ["/bin/bash", "-lc", command]

        try:
            proc = await asyncio.create_subprocess_exec(
                *args,
                cwd=str(workdir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env=_clean_env(),
            )
        except Exception as exc:
            await emit(f"启动命令失败: {exc}\r\n")
            return 127, cwd

        sent = 0
        truncated = False
        assert proc.stdout is not None
        try:
            while True:
                chunk = await asyncio.wait_for(
                    proc.stdout.read(2048), timeout=COMMAND_TIMEOUT_SECONDS
                )
                if not chunk:
                    break
                if sent + len(chunk) > MAX_OUTPUT_BYTES:
                    truncated = True
                    proc.kill()
                    break
                sent += len(chunk)
                await emit(chunk.decode("utf-8", errors="replace").replace("\n", "\r\n"))
            code = await proc.wait()
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            await emit(f"\r\n[命令超时，已终止，上限 {COMMAND_TIMEOUT_SECONDS}s]\r\n")
            code = 124
        except Exception as exc:  # pragma: no cover
            proc.kill()
            await emit(f"\r\n[执行异常] {exc}\r\n")
            code = 1
        if truncated:
            await emit(f"\r\n[输出超过 {MAX_OUTPUT_BYTES // 1000}KB，已截断]\r\n")
        return (code if code is not None else 0), cwd


class DockerSandbox:
    """One Docker container per workspace with resource limits (production path)."""

    name = "docker"
    fallback = False

    def __init__(self) -> None:
        self._lock = asyncio.Lock()

    def _client(self):
        import docker

        return docker.from_env()

    def _ensure_sync(self, workspace_id: str, root: Path) -> None:
        import docker
        from docker.errors import NotFound

        client = self._client()
        name = f"cloudcode-ws-{workspace_id}"
        try:
            container = client.containers.get(name)
            if container.status != "running":
                container.start()
            return
        except NotFound:
            pass
        client.containers.run(
            settings.sandbox_image,
            command="sleep infinity",
            name=name,
            detach=True,
            working_dir="/workspace",
            volumes={str(root.resolve()): {"bind": "/workspace", "mode": "rw"}},
            mem_limit="2g",
            nano_cpus=2_000_000_000,
            pids_limit=256,
            cap_drop=["ALL"],
            security_opt=["no-new-privileges"],
            labels={"cloudcode.workspace": workspace_id},
        )

    async def ensure(self, workspace_id: str) -> None:
        async with self._lock:
            root = settings.workspaces_root / workspace_id
            root.mkdir(parents=True, exist_ok=True)
            try:
                await asyncio.to_thread(self._ensure_sync, workspace_id, root)
            except Exception as exc:
                raise SandboxError(f"创建云端沙箱失败: {exc}") from exc

    async def destroy(self, workspace_id: str) -> None:
        def _destroy() -> None:
            from docker.errors import NotFound

            client = self._client()
            try:
                container = client.containers.get(f"cloudcode-ws-{workspace_id}")
                container.stop(timeout=2)
                container.remove(force=True)
            except NotFound:
                pass

        try:
            await asyncio.to_thread(_destroy)
        except Exception as exc:  # pragma: no cover
            logger.warning("销毁沙箱失败 %s: %s", workspace_id, exc)

    def describe(self) -> dict:
        return {
            "provider": self.name,
            "fallback": False,
            "image": settings.sandbox_image,
            "limits": "2 vCPU / 2GB / 256 PIDs / 60s 命令超时",
        }

    async def exec_line(
        self, workspace_id: str, root: Path, cwd: str, command: str, emit: Emit
    ) -> tuple[int, str]:
        new_cwd, cd_error = await resolve_cd(root, cwd, command)
        if new_cwd is not None:
            return 0, new_cwd
        if cd_error is not None:
            await emit(cd_error)
            return 1, cwd

        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue()
        workdir = f"/workspace/{cwd}" if cwd else "/workspace"

        def worker() -> None:
            try:
                client = self._client()
                container = client.containers.get(f"cloudcode-ws-{workspace_id}")
                exit_code, output = container.exec_run(
                    ["/bin/sh", "-lc", command],
                    workdir=workdir,
                    stdout=True,
                    stderr=True,
                    stream=True,
                    demux=True,
                )
                for out, err in output:
                    if out:
                        loop.call_soon_threadsafe(
                            queue.put_nowait, ("out", out.decode("utf-8", errors="replace"))
                        )
                    if err:
                        loop.call_soon_threadsafe(
                            queue.put_nowait, ("out", err.decode("utf-8", errors="replace"))
                        )
                loop.call_soon_threadsafe(queue.put_nowait, ("exit", exit_code))
            except Exception as exc:  # pragma: no cover
                loop.call_soon_threadsafe(queue.put_nowait, ("error", str(exc)))

        # 先在后台线程中启动 exec 流，再进入事件循环读取队列
        worker_task = asyncio.create_task(asyncio.to_thread(worker))
        sent = 0
        code = 1
        deadline = asyncio.get_running_loop().time() + COMMAND_TIMEOUT_SECONDS
        try:
            while True:
                remaining = max(0.0, deadline - asyncio.get_running_loop().time())
                kind, value = await asyncio.wait_for(queue.get(), timeout=remaining)
                if kind == "out":
                    text = str(value)
                    sent += len(text)
                    if sent > MAX_OUTPUT_BYTES:
                        await emit(f"\r\n[输出超过 {MAX_OUTPUT_BYTES // 1000}KB，已截断]\r\n")
                        break
                    await emit(text.replace("\n", "\r\n"))
                elif kind == "exit":
                    code = int(value or 0)
                    break
                elif kind == "error":
                    await emit(f"\r\n[执行失败] {value}\r\n")
                    code = 1
                    break
        except asyncio.TimeoutError:
            await emit(f"\r\n[命令超时，上限 {COMMAND_TIMEOUT_SECONDS}s]\r\n")
            code = 124
        if code == 124:
            # 线程无法强制取消：让其自行结束，异常由回调回收
            worker_task.add_done_callback(
                lambda t: None
                if t.cancelled() or t.exception() is None
                else logger.debug("exec worker 结束后异常: %s", t.exception())
            )
        else:
            try:
                await asyncio.wait_for(worker_task, timeout=5)
            except Exception:
                worker_task.cancel()
        return code, cwd


def _docker_available_sync() -> bool:
    try:
        import docker

        client = docker.from_env()
        client.ping()
        client.close()
        return True
    except Exception as exc:
        logger.info("Docker 不可用，沙箱降级: %s", exc)
        return False


async def build_sandbox() -> LocalSandbox | DockerSandbox:
    pref = settings.sandbox_provider.strip().lower() or "auto"
    if pref == "local":
        logger.warning("SANDBOX_PROVIDER=local：使用本地进程演示沙箱（无容器隔离）")
        return LocalSandbox()
    available = await asyncio.to_thread(_docker_available_sync)
    if pref == "docker":
        if not available:
            raise SandboxError("SANDBOX_PROVIDER=docker 但当前机器 Docker 不可用")
        return DockerSandbox()
    if available:
        logger.info("沙箱：Docker 可用，使用容器隔离")
        return DockerSandbox()
    logger.warning("沙箱：Docker 不可用，自动降级为本地进程演示模式")
    return LocalSandbox()
