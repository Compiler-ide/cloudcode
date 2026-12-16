# ADR-001：IDE 内核路线选择（自研壳 + Monaco vs code-server）

> 文档版本：v0.0.1 ｜ 状态：已采纳 ｜ 日期：2026-12-17

## 背景

需求是"浏览器里的云端 VS Code"：多语言编辑、终端、拖拽上传、AI 副驾驶（类似 Cline 的体验）、两种工作模式（云端沙箱 / 本地电脑文件夹），且 UI 要能按截屏反馈快速迭代。按"复用优先"原则，最大复用方案是直接跑开源的完整 VS Code Server。

## 候选方案

| 方案 | 说明 | 优点 | 代价 |
|---|---|---|---|
| A. 自研壳 + 同源内核组件（**采纳**） | React + Monaco（VS Code 编辑器内核）+ xterm.js（VS Code 终端组件）+ 自研 AI 面板 | 体量小、完全掌控 UI / BYOK / 限流 / 审计 / 本地桥；易做深色定制与移动端适配；AI 面板与当前文件上下文天然打通 | 不兼容 VS Code 扩展市场（无法直接装 Cline / GitHub Copilot 原插件）；文件树、标签页、设置等壳层需自己写 |
| B. code-server（MIT） | 容器内跑完整 VS Code Server，前端 iframe/反代嵌入 | 最快获得完整 VS Code、终端、调试器、扩展生态（Cline/Continue 可装） | 资源占用大；UI 定制受上游限制；多租户隔离、计费/配额、BYOK 网关、审计难以插入；扩展在容器内执行任意代码，安全面扩大；本地模式需在用户电脑跑 code-server，桥接复杂 |
| C. OpenVSCode Server（MIT）/ Eclipse Theia（EPL-2.0） | 类似 B 的变体 | 同上；Theia 可深度定制 | 二开成本高；EPL 许可与团队合规需评估 |

## 决策

**v0.0.1 采纳 A**：Monaco + xterm.js 已是 VS Code 的核心组件，复用率最高且保留完全控制权。AI 副驾驶由自有面板承担（v0.0.1 对话，v0.0.2 LangGraph Agent），不依赖扩展宿主。

**保留 B 作为后续可选能力**：若后续明确需要"原生安装 VS Code 插件（Copilot/Cline/调试器）"，可在 v0.1+ 增加一种工作区类型 `vscode-full`，容器内运行 code-server，以 iframe 标签页接入；不影响现有自研工作台。

## 影响

- 需要自行实现：文件树、标签页、保存状态、终端输入行编辑、快捷键。
- 已通过复用 Monaco、xterm.js、React、Vite、FastAPI 等降低风险；详见 `02_技术来源矩阵.md`。
- "AI 副驾驶"能力由产品自身提供，不承诺与 VS Code 扩展市场兼容（在 PRD 中明示）。
