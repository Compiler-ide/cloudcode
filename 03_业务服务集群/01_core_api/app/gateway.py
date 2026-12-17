from __future__ import annotations

import hashlib
import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

logger = logging.getLogger("cloudcode.gateway")

# (path, method, limit, window_seconds)
RULES: list[tuple[str, str, int, int]] = [
    ("/api/v1/auth/login", "POST", 30, 60),
    ("/api/v1/auth/register", "POST", 20, 60),
    ("/api/v1/ai/chat", "POST", 30, 60),
    ("/api/v1/ai/test", "POST", 20, 60),
    ("/api/v1/ai/models", "GET", 30, 60),
    ("/api/v1/agent/runs", "POST", 20, 60),
    ("/api/v1/agent/runs/{run_id}/resume", "POST", 60, 60),
    ("/api/v1/sync/presence", "POST", 240, 60),
    ("/api/v1/ai/copilot", "POST", 60, 60),
    ("/api/v1/agent/admin/runs", "POST", 20, 60),
]


def register_gateway(app: FastAPI) -> None:
    """Lightweight API gateway middleware (edge stays Nginx in production).

    Responsibilities: TraceID, rate limit via Redis/memory, security headers, access log.
    """

    @app.middleware("http")
    async def gateway_middleware(request: Request, call_next):
        trace_id = request.headers.get("x-trace-id") or uuid.uuid4().hex[:16]
        start = time.perf_counter()
        path = request.url.path

        for rule_path, rule_method, limit, window in RULES:
            matched = path == rule_path
            if not matched and "{" in rule_path:
                prefix = rule_path.split("{")[0]
                matched = path.startswith(prefix) and path.endswith("/resume")
            if matched and request.method == rule_method:
                client_ip = request.client.host if request.client else "unknown"
                if path.startswith("/api/v1/ai/"):
                    auth = request.headers.get("authorization", "")
                    subject = hashlib.sha1(auth.encode()).hexdigest()[:16] if auth else client_ip
                else:
                    subject = client_ip
                cache = getattr(request.app.state, "cache", None)
                if cache is not None:
                    try:
                        count = await cache.incr(f"rl:{path}:{subject}", window)
                        if count > limit:
                            return JSONResponse(
                                status_code=429,
                                content={"detail": "请求过于频繁，请稍后再试"},
                                headers={"Retry-After": str(window), "X-Trace-Id": trace_id},
                            )
                    except Exception as exc:  # cache outage should not take the API down
                        logger.warning("限流组件异常，已放行本次请求: %s", exc)
                break

        try:
            response = await call_next(request)
        except Exception:
            logger.exception("unhandled error trace=%s path=%s", trace_id, path)
            raise

        response.headers["X-Trace-Id"] = trace_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.info("%s %s -> %s %.1fms trace=%s", request.method, path, response.status_code, elapsed_ms, trace_id)
        return response
