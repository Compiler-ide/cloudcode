from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]
# 仓库布局：<repo>/03_业务服务集群/01_core_api/app；容器布局：/app/app（无二级父目录）
REPO_ROOT = BACKEND_DIR.parents[1] if len(BACKEND_DIR.parents) > 1 else BACKEND_DIR
APP_VERSION = "0.0.6"


class Settings(BaseSettings):
    """Runtime configuration. Every value can be overridden by env vars / .env."""

    model_config = SettingsConfigDict(
        env_file=(str(BACKEND_DIR / ".env"), str(REPO_ROOT / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "CloudCode"
    app_env: str = "local"  # local | production
    data_dir: Path = REPO_ROOT / "data"

    database_url: str = ""  # empty -> local sqlite demo
    redis_url: str = ""  # empty -> in-process memory cache

    jwt_secret: str = "cloudcode-dev-secret-change-me-0123456789abcdef"
    jwt_expire_minutes: int = 60 * 24 * 7

    # Demo account for local preview. MUST be false in production.
    seed_demo: bool = True

    # OpenAI-compatible model gateway. Empty key -> local demo assistant.
    ai_base_url: str = "https://api.deepseek.com/v1"
    ai_api_key: str = ""
    ai_model: str = "deepseek-chat"
    ai_max_tokens: int = 0  # 0 表示不传（由上游默认）

    # 每工作区配额（v0.0.6）：文件数 / 总字节，0 表示不限制
    workspace_max_files: int = 200
    workspace_max_bytes: int = 20 * 1024 * 1024

    # Sandbox: auto | docker | local
    sandbox_provider: str = "auto"
    sandbox_image: str = "cloudcode-sandbox:latest"

    # 管理后台（/admin）允许访问的邮箱，逗号分隔；为空时 local 环境允许演示账号
    admin_emails: str = "demo@cloudcode.dev"

    cors_origins: str = (
        "http://localhost:5173,http://127.0.0.1:5173,"
        "http://localhost:8000,http://127.0.0.1:8000,"
        # Tauri 桌面壳 origin（v0.0.6：桌面端连接远端服务器时需要 CORS 放行）
        "http://tauri.localhost,https://tauri.localhost,tauri://localhost"
    )
    frontend_dist: str = ""
    mobile_web_dir: str = ""

    @property
    def sqlalchemy_url(self) -> str:
        if self.database_url:
            return self.database_url
        db_path = (self.data_dir / "cloudcode.db").resolve().as_posix()
        return f"sqlite+aiosqlite:///{db_path}"

    @property
    def uses_sqlite(self) -> bool:
        return self.sqlalchemy_url.startswith("sqlite")

    @property
    def workspaces_root(self) -> Path:
        return self.data_dir / "workspaces"

    @property
    def mobile_web_path(self) -> Path:
        if self.mobile_web_dir:
            return Path(self.mobile_web_dir)
        return REPO_ROOT / "01_客户端多端" / "03_mobile" / "mobile-web"

    @property
    def frontend_dist_path(self) -> Path:
        if self.frontend_dist:
            return Path(self.frontend_dist)
        return REPO_ROOT / "01_客户端多端" / "01_web" / "dist"

    @property
    def cors_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def ai_configured(self) -> bool:
        return bool(self.ai_api_key.strip())


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
