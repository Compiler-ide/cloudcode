# CloudCode 手机端（mobile-web）

> 版本：v0.0.6 ｜ 状态：已实现（零构建 H5，后端 `/mobile` 托管，可加主屏为 PWA）

## 方案

- **不新建 App**：复用同一套后端 API 与同一账号 token（`localStorage.cloudcode_token`）；
- 入口：`http://<host>:8000/mobile`（由 `01_core_api` 直接托管 `03_mobile/mobile-web/` 静态文件）；
- 深色移动优先 UI：登录/注册 → 项目列表（在线端数、文件数、变更数、最近活动）→ 项目详情（文件/变更记录/在线设备）→ 文件编辑（保存带版本号 `expected_version`）→ 一键运行（复用终端 WebSocket 协议）→ 上传/新建；
- 同步：登录后连 `GET /api/v1/sync/stream`，与桌面/浏览器端同一账号下实时互推；文件被其他人修改时自动载入或提示冲突；
- PWA：`manifest.webmanifest` + `sw.js`（离线壳），可"添加到主屏幕"。

## 文件

| 文件 | 说明 |
|---|---|
| `index.html` | 入口，加载 `styles.css` / `app.js` |
| `app.js` | 全部逻辑（约 700 行，无依赖）：路由、API、SSE 同步、编辑器、终端、弹层 |
| `styles.css` | 移动端深色样式（触控友好、safe-area） |
| `manifest.webmanifest` / `sw.js` | PWA 壳 |
| `icon.png` | 应用图标 |

## 本地预览

```bash
cd 03_业务服务集群/01_core_api && uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
# 浏览器开 http://127.0.0.1:8000/mobile （或手机连同一局域网 http://<电脑IP>:8000/mobile）
# 演示账号：demo@cloudcode.dev / cloudcode123
```

## 与网页端的功能差异

| 能力 | 网页/桌面 | 手机 H5 |
|---|---|---|
| 编辑器 | Monaco（语法高亮/多标签） | textarea（纯文本，无高亮） |
| 终端 | xterm 流式交互 | 单命令执行（运行按钮） |
| AI 面板 / Agent | ✅（含审批卡） | ❌（后续：接入 `/api/v1/ai/chat` SSE） |
| 文件管理 | 树 + 拖拽上传 | 扁平列表 + 上传/新建 |
| 多端同步 | ✅ | ✅ |

## 后续

- 接入 AI 对话（复用 `/api/v1/ai/chat` SSE，需先处理 BYOK 头）；
- 微信小程序 / App 壳：可直接用同一套后端，或 WebView 包 `/mobile`；
- 移动端性能与离线队列（写操作失败重试）。
