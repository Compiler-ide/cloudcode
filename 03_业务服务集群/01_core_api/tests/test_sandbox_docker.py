from __future__ import annotations

import time

from app.services import sandbox as sb


class _FakeContainer:
    def exec_run(self, cmd, **kwargs):  # noqa: ANN001, ANN003
        assert kwargs.get("stream") is True and kwargs.get("demux") is True
        return 0, iter([(b"hello docker\n", None), (None, b"warn\n")])


class _FakeContainers:
    def get(self, name: str):  # noqa: ANN201
        assert name.startswith("cloudcode-ws-")
        return _FakeContainer()


class _FakeClient:
    containers = _FakeContainers()


async def test_docker_exec_streams_without_blocking(monkeypatch, tmp_path) -> None:  # noqa: ANN001
    box = sb.DockerSandbox()
    monkeypatch.setattr(box, "_client", lambda: _FakeClient())
    chunks: list[str] = []

    async def emit(text: str) -> None:
        chunks.append(text)

    started = time.perf_counter()
    code, cwd = await box.exec_line("ws1", tmp_path, "", "echo hello docker", emit)
    elapsed = time.perf_counter() - started
    out = "".join(chunks)
    assert code == 0 and cwd == ""
    assert elapsed < 3, f"exec_line should stream immediately, took {elapsed:.1f}s"
    assert "hello docker" in out and "warn" in out


async def test_docker_exec_cd_is_handled_locally(monkeypatch, tmp_path) -> None:  # noqa: ANN001
    box = sb.DockerSandbox()
    monkeypatch.setattr(box, "_client", lambda: (_ for _ in ()).throw(AssertionError("should not call docker")))
    (tmp_path / "sub").mkdir()

    async def emit(text: str) -> None:
        raise AssertionError(text)

    code, cwd = await box.exec_line("ws1", tmp_path, "", "cd sub", emit)
    assert code == 0 and cwd == "sub"
