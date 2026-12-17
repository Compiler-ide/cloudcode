# CloudCode 桌面端（Tauri 2 壳）

> 版本：v0.0.6 ｜ 状态：源码就绪（本机无 Rust 工具链，未编译验证）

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
    ├── icons/              # icon.png / icon.ico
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

## 构建（需先装 Rust + Tauri CLI，本机未安装）

```bash
# 1) 构建 Web 前端（dist 需存在；NAS 上请参考开发框架 §5 用本地盘构建后拷回）
cd 01_客户端多端/01_web && npm run build
# 2) 构建桌面端
cd 01_客户端多端/02_desktop && npm install -D @tauri-apps/cli@^2
npx tauri build          # 产物在 src-tauri/target/release/bundle/
```

## 已知限制

- 本机无 Rust 工具链，`cargo build` 尚未实跑；`tauri.conf.json` 已按 Tauri 2 schema 编写。
- `frontendDist` 指向 `../../01_web/dist`（同一份构建产物）；打包前必须先构建 Web。
- 自动更新需要签名公钥与发布端点，当前 `updater` 未启用。
