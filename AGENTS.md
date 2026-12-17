# AGENTS.md — 多 Agent 交接入口

> 文档版本：v0.0.1 ｜ 状态：生效 ｜ 更新：2025-06-01 ｜ 对应发布：v0.0.1

任何接手本仓库的人或 Agent，先读本文件，再读 `CHANGELOG.md` 最新节与 `00_产品与架构设计/06_开发框架/01_分层开发与工程结构.md`。

## 1. 一分钟了解项目

- 产品：CloudCode，浏览器里的云端 VS Code（Monaco + xterm.js + FastAPI + AI SSE 副驾驶）。
- 代码入口：
  - 后端 `03_业务服务集群/01_core_api/app/main.py`（路由 `routers/`，服务 `services/`，模型 `models.py`，网关 `gateway.py`）
  - 前端 `01_客户端多端/01_web/src/App.tsx`（`AuthScreen → Dashboard → IdeScreen`）
  - 文档 `00_产品与架构设计/`（PRD → 功能 → 技术 → 契约 → 开发框架）
- 版本 `VERSION=0.0.1`（预览版 v0.0.x 递增；测试版 v0.1.x；正式版 v1.0.0+）。
- 分支：`main`，**未经用户指示不得新建分支**。

## 2. 常用命令

```bash
# 后端依赖与测试
cd 03_业务服务集群/01_core_api && uv sync && uv run python -m pytest
# 启动（单端口托管前端）
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
# 导出 OpenAPI
uv run python -m app.export_openapi

# 前端
cd 01_客户端多端/01_web && npm install && npx tsc --noEmit && npm run build
```

环境事实：本机（Windows，工作区在 NAS 映射盘 `Z:`）无 Docker/PG/Redis；有 Python 3.13 + uv、Node 22 + npm。Vite 从 UNC 路径构建可能失败，必要时复制 `01_web` 到本地盘构建后把 `dist/` 复制回来。

## 3. 硬规则

1. 改接口先改 `00_产品与架构设计/04_接口契约/01_API契约说明.md`，再改代码。
2. 新增依赖必须登记到 `02_技术来源矩阵.md`（含现成方案评估与 License）。
3. 所有文件访问经 `services/files.py` 的 `safe_resolve`；所有执行经 `services/sandbox.py`；任何新工具也必须走这两处。
4. 密钥不进库、不进日志、不进文档；AI Key 仅请求头内存使用。
5. 完成工作后：更新 `CHANGELOG.md`、跑测试、`git add -A && git commit`（`main` 上）。
6. 需用户决策的破坏性操作（删除工作区数据、批量删除、推送/覆盖远端）必须先确认；一般实现分叉按"高效、快速、完善（复用优先）"自行取最优。
7. 文档必须带版本引用块（文档版本/状态/更新/对应发布）。

## 4. 当前任务状态

- v0.0.3 已上线 `https://ide.nanyuai.top`（阿里云 us-east-1 ECS `8.221.110.22`，Docker Compose：PG16+Redis7.2+backend+sandbox，Nginx+Let's Encrypt，AI=OpenCode Go）。部署细节见 `10_部署上架/01_ecs/02_线上部署记录_ide.nanyuai.top.md`；AI 多服务商见 `04_接口契约/04_AI服务商与BYOK_v0.0.2.md`；v0.0.3 修复 Docker 沙箱终端调度缺陷。
- 下一步（v0.0.2）：Agent 工具调用——实现清单见 `06_开发框架/03_任务分解与路线图.md` 第 3 节；设计见 `04_AI能力层/02_agent_runtime/02_Agent编排设计.md`。
- 已知偏差：见 `11_可观测与运维/04_runbook/01_运维手册.md` 第 5 节。

## 5. 交接模板（复制到提交说明或任务评论）

```text
[Agent] <角色> | 版本 v0.0.x
改动: <文件列表/模块>
验证: <命令与结果，例如 pytest 3 passed / tsc 0 error / 浏览器实测项>
接口变化: <有/无，对应契约文档章节>
遗留/TODO(v0.0.y): <...>
```
