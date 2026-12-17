# CloudCode 后端镜像（构建上下文：仓库根目录）
# docker build -f 09_工程化与CI_CD/01_docker/backend.Dockerfile -t cloudcode-api:0.0.1 .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv

WORKDIR /app

# uv 通过 PyPI 安装（避免构建期依赖 ghcr.io 可达性）
RUN pip install --no-cache-dir uv==0.13.5

# 依赖先装，利用层缓存
COPY 03_业务服务集群/01_core_api/pyproject.toml 03_业务服务集群/01_core_api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# 源码
COPY 03_业务服务集群/01_core_api/app ./app
# 数据库迁移（v0.0.7 起启动自动 upgrade head）
COPY 03_业务服务集群/01_core_api/alembic.ini ./alembic.ini
COPY 03_业务服务集群/01_core_api/migrations ./migrations

# 前端构建产物（由后端 FastAPI 静态托管；需先在本地或 CI 构建 01_客户端多端/01_web/dist）
COPY 01_客户端多端/01_web/dist ./frontend_dist
# 手机端 H5（零构建，直接托管 /mobile）
COPY 01_客户端多端/03_mobile/mobile-web ./mobile-web

# 非 root 运行（工作区目录需可写）
RUN useradd -m -u 10001 cloudcode && mkdir -p /opt/cloudcode/data && chown -R cloudcode:cloudcode /app /opt/cloudcode
USER cloudcode

ENV PATH="/app/.venv/bin:$PATH" \
    DATA_DIR=/opt/cloudcode/data \
    FRONTEND_DIST=/app/frontend_dist \
    MOBILE_WEB_DIR=/app/mobile-web

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=3).status==200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
