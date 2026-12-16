# 01_core_api · CloudCode 核心 API（v0.0.1）

FastAPI 模块化单体：网关中间件 + 认证 + 工作区 + 文件 + 终端 WS + AI SSE。
生产形态见 `09_工程化与CI_CD/01_docker/docker-compose.yml`（PostgreSQL + Redis + Docker 沙箱）。

## 启动

```bash
cd "03_业务服务集群/01_core_api"
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

- 健康检查：`GET /api/v1/health`
- 运行状态：`GET /api/v1/system/status`
- OpenAPI：`http://127.0.0.1:8000/api/docs`

## 降级模式（仅本机演示）

未配置 `DATABASE_URL` / `REDIS_URL` 且本机没有 Docker 时，自动切换为：

| 组件 | 生产 | 本地演示降级 |
|---|---|---|
| 数据库 | PostgreSQL (`asyncpg`) | SQLite (`data/cloudcode.db`) |
| 缓存/限流 | Redis | 进程内内存缓存 |
| 代码执行 | 每工作区一个 Docker 容器 | 本机子进程（**无隔离，禁止用于公网**） |
| AI | OpenAI-compatible（服务端 Key / 用户 BYOK 请求头） | 无 Key 时本地演示回复 |

演示账号：`demo@cloudcode.dev / cloudcode123`（`APP_ENV=production` 不启用）。

## 目录

```
app/
  main.py          FastAPI 入口、静态前端托管、SPA fallback
  gateway.py       TraceID / 限流(Redis) / 安全响应头 / 访问日志
  config.py        环境变量
  db.py models.py  SQLAlchemy 2 async 模型（users/workspaces/file_meta/conversations/messages/audit_logs）
  cache.py         CacheBackend: RedisCache / MemoryCache
  security.py      scrypt 密码哈希 + HS256 JWT (PyJWT)
  routers/         auth / workspaces / files / ai / terminal / system
  services/        files(路径安全/模板/zip) · sandbox(Local/Docker) · workspace_service
```
