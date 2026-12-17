from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .cache import build_cache
from .config import APP_VERSION, REPO_ROOT, settings
from .db import engine, init_db
from .gateway import register_gateway
from .routers import agent as agent_router
from .routers import agent_admin
from .routers import ai, auth, copilot, files, history as history_router, sync as sync_router, system, terminal, workspaces
from .seed import seed_demo
from .services.sandbox import build_sandbox

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("cloudcode.main")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.workspaces_root.mkdir(parents=True, exist_ok=True)
    await init_db()
    app.state.cache = build_cache()
    app.state.sandbox = await build_sandbox()
    if settings.seed_demo and settings.app_env != "production":
        try:
            await seed_demo(app.state.sandbox)
        except Exception as exc:  # pragma: no cover
            logger.warning("演示数据初始化失败: %s", exc)
    logger.info(
        "CloudCode %s 启动 | env=%s db=%s cache=%s sandbox=%s ai=%s",
        APP_VERSION,
        settings.app_env,
        "postgresql" if "postgres" in settings.sqlalchemy_url else "sqlite(demo)",
        app.state.cache.name,
        app.state.sandbox.name,
        "live" if settings.ai_configured else "demo(no key)",
    )
    try:
        yield
    finally:
        await app.state.cache.close()
        await engine.dispose()


app = FastAPI(
    title="CloudCode API",
    version=APP_VERSION,
    description="CloudCode v0.0.3 核心 API：认证、工作区、文件、终端 WS、AI SSE",
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

register_gateway(app)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(system.router)
app.include_router(auth.router)
app.include_router(workspaces.router)
app.include_router(files.router)
app.include_router(ai.router)
app.include_router(copilot.router)
app.include_router(history_router.router)
app.include_router(agent_router.router)
app.include_router(agent_admin.router)
app.include_router(terminal.router)
app.include_router(sync_router.router)


# ---- 手机端 H5（零构建：由仓库 01_客户端多端/03_mobile/mobile-web 直接托管，可单独 /mobile 访问） ----
MOBILE_WEB_DIST: Path = settings.mobile_web_path
if MOBILE_WEB_DIST.exists():
    @app.get("/mobile", include_in_schema=False)
    async def mobile_index() -> FileResponse:
        return FileResponse(MOBILE_WEB_DIST / "index.html")

    @app.get("/mobile/{filename:path}", include_in_schema=False)
    async def mobile_files(filename: str) -> FileResponse:
        target = (MOBILE_WEB_DIST / filename).resolve()
        if target.is_file() and MOBILE_WEB_DIST.resolve() in target.parents:
            return FileResponse(target)
        raise HTTPException(status_code=404, detail="Not Found")


# ---- 管理后台（零构建：仓库 01_客户端多端/05_admin，/admin 访问） ----
ADMIN_DIST: Path = REPO_ROOT / "01_客户端多端" / "05_admin"
if ADMIN_DIST.exists():
    @app.get("/admin", include_in_schema=False)
    async def admin_index() -> FileResponse:
        return FileResponse(ADMIN_DIST / "index.html")

    @app.get("/admin/{filename:path}", include_in_schema=False)
    async def admin_files(filename: str) -> FileResponse:
        target = (ADMIN_DIST / filename).resolve()
        if target.is_file() and (ADMIN_DIST.resolve() in target.parents):
            return FileResponse(target)
        raise HTTPException(status_code=404, detail="Not Found")


# ---- Serve the built SPA (single-origin preview & production) ----
DIST: Path = settings.frontend_dist_path
if (DIST / "index.html").exists():
    if (DIST / "assets").exists():
        app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404, detail="Not Found")
        candidate = (DIST / full_path).resolve()
        if full_path and candidate.is_file() and DIST.resolve() in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(DIST / "index.html")
else:

    @app.get("/", include_in_schema=False)
    async def root_info() -> JSONResponse:
        return JSONResponse(
            {
                "name": "CloudCode API",
                "version": APP_VERSION,
                "message": "前端尚未构建：请在 01_客户端多端/01_web 下执行 npm run build，或使用 Vite 开发服务器 http://localhost:5173",
                "docs": "/api/docs",
            }
        )
