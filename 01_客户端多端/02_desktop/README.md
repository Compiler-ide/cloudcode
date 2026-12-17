# CloudCode 桌面端（Tauri 2 壳）

> 版本：v0.0.6 ｜ 状态：已可编译运行（Rust 1.99.1 / Tauri 2.13.1，`cargo build` 通过）

## 方案

**不重写界面**：Tauri 2 壳直接加载 `01_客户端多端/01_web/dist`（与浏览器端完全同一套 Web 代码），
因此登录账号、工作区、文件树、Monaco、终端、AI/Agent 面板、多端同步通道与网页端天然一致。

## 目录

```
02_desktop/
└── src-tauri/
    ├── Cargo.toml          # tauri 2 + opener / store / deep-link 插件
    ├── build.rs
    ├── tauri.conf.json     # 窗口 1440x900、托盘图标、deep-link 方案 cloudcode://
    ├── icons/              # icon.png（RGBA）/ icon.ico（多尺寸）/ tray.png（托盘蒙版）
    └── src/main.rs         # 托盘菜单（显示/退出）、关闭到托盘、窗口管理
```

## 与网页端/手机端的差异

| 能力 | 网页 | 手机 H5 | 桌面端 |
|---|---|---|---|
| 编辑器 | Monaco 全量 | textarea 轻量 | Monaco 全量 |
| 终端 | xterm + WS | 简化（单命令） | xterm + WS |
| 系统托盘 | — | — | ✅ |
| deep-link `cloudcode://` | — | — | ✅ |
| 自动更新 | — | PWA | 配置占位（`plugins.updater` 未激活） |
| 账号/项目/同步 | 同一后端 / 同一 token | 同左 | 同左 |
| 服务器地址 | 当前站点同源 | 当前站点同源 | 首次启动引导填写（`cloudcode_server_url`，可登录页「切换服务器」） |

## 构建（已实测：Rust 1.99.1 msvc + Tauri 2.13.1）

```bash
# 1) 构建 Web 前端（dist 需存在；NAS 上请参考开发框架 §5 用本地盘构建后拷回）
cd 01_客户端多端/01_web && npm run build
# 2) 构建桌面端（NAS 上建议把 02_desktop + 01_web/dist 复制到本地临时目录再编译）
cd 01_客户端多端/02_desktop/src-tauri && cargo build --release
# 产物：src-tauri/target/release/cloudcode-desktop.exe（无控制台窗口；debug 版带控制台）
```

> 2026-12-17 实测：`cargo check` / `cargo build` / `cargo build --release` 均通过（Rust 1.99.1 msvc + Tauri 2.13.1）。
> 需注意两处：① Tauri codegen 要求 `icon.png` 为 **RGBA**（品牌图标提交已提供 1024 RGBA + 多尺寸 ico + 64 托盘 `tray.png`）；
> ② 托盘 API 需在 `Cargo.toml` 开启 `tauri = { version = "2", features = ["tray-icon"] }`。

## 连接服务器（桌面端与网页端/手机端同账号同步）

桌面壳内的页面 origin 是 `tauri.localhost`，相对 `/api/*` 不会到达后端；因此：
- 首次启动显示「连接 CloudCode 服务器」引导页，填写服务地址（如 `http://127.0.0.1:8000` / 局域网 / 云端域名），
  检测 `/api/v1/health` 通过后保存到本机 `localStorage.cloudcode_server_url` 并重载。
- 登录页右上角「切换服务器」可重新填写（会清掉旧 token 与该壳的登录态）。
- 前端 `src/server.ts`：`apiUrl()` 统一给所有 `fetch` 加基址，`wsUrl()` 给终端/探测 WebSocket 加 `ws(s)://` 基址；
  浏览器端保持同源相对路径不变。
- 后端 `CORS_ORIGINS` 默认已包含 `http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`（生产若覆盖该变量需一并保留，或走同域反代）。

## 已知限制

- 未生成安装包（NSIS/MSI 需先装 Tauri CLI：`cargo install tauri-cli --version "^2"` 或 `npm i -D @tauri-apps/cli@^2` 后 `npx tauri build`）；目前交付为可执行文件。
- `frontendDist` 指向 `../../01_web/dist`（同一份构建产物）；打包前必须先构建 Web。
- 自动更新需要签名公钥与发布端点，当前 `updater` 未启用。
- 本地文件夹模式（直接读写本机目录 + local bridge）仍属 v0.0.3 规划，桌面端目前仍是云端项目的客户端。
