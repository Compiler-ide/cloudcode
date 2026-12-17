# 06_shared — 多端共享约定（v0.0.5）

这里不存放构建产物，而是把**三端共用的契约**写清楚：同一账号、同一后端、同一 token、同一同步通道。

## 1. 端划分

| 端 | 目录 | 形态 | 定位 |
|---|---|---|---|
| 浏览器端 | `01_客户端多端/01_web` | React+Vite PWA，全功能 | 主端：全部 IDE 能力 + 多端同步 |
| 桌面端 | `01_客户端多端/02_desktop` | Tauri 2 壳，加载 `01_web/dist` | 同一套界面 + 原生窗口/托盘/深链 |
| 手机端 | `01_客户端多端/03_mobile/mobile-web` | 零构建 H5，后端 `/mobile` 托管 | 轻量：查看/编辑/运行/项目记录 |
| 共享层 | `01_客户端多端/06_shared` | 文档 + 约定 | 本文件 |

## 2. 共用契约

- **账号**：同一后端 `/api/v1/auth/*`，token 存 `localStorage.cloudcode_token`（三端同名）。
- **设备身份**：`localStorage.cloudcode_device_id`（首次生成，12 位随机），`cloudcode_device_name`。
  写请求带 `X-Device-Id` / `X-Device-Name`，用于回显抑制与"哪台设备改的"。
- **平台标识**：`platform` ∈ `web | desktop | mobile`（桌面端由 `window.__TAURI__` 识别，手机由 UA 识别）。
- **同步通道**：`GET /api/v1/sync/stream?device_id=..&device_name=..&platform=..`（SSE，`?token=` 或 Authorization 头）
  - 事件类型见 `00_产品与架构设计/04_接口契约/05_多端同步与设备协议_v0.0.5.md`。
  - 心跳：`POST /api/v1/sync/presence`（20s 一次，带当前 `workspace_id` / `file`）。
- **文件版本**：`GET /files/content` 返回 `version`（sha1 前 12 位）；`PUT /files/content` 可带 `expected_version`，冲突返回 409。
- **API base**：三端默认同源；手机端支持 `window.CLOUDCODE_API_BASE` 覆盖。

## 3. "同账号跨端同步项目进度" 的数据流

```
设备 A（电脑）保存 main.py
  → PUT /files/content (X-Device-Id=A) 成功
  → 后端写 ProjectEvent(project_events 表，项目记录)
  → SyncHub.publish(user_id, "file.updated", {...origin:"A"})
  → 设备 B/C 的 /sync/stream 收到事件
      ├─ 本地干净：自动 GET 最新内容并刷新标签（web）/自动重载（mobile）
      └─ 本地有未保存修改：显示冲突条（载入最新 / 覆盖保存）
```

`GET /api/v1/sync/projects` 与 `GET /api/v1/sync/projects/{id}/changes` 提供"项目记录"的跨端一致视图
（文件数、变更数、最近事件、在线端数），用于工作台与手机列表。
