<div align="center">
  <img src="./resources/icon.svg" width="100" alt="Pi Desktop 图标" />

  # Pi Desktop

  **面向人文社科与日常研究的本地优先 Pi 桌面工作台**

  <sub>应用内显示名为 Pi · 基于 justhil/pi-app 与 pi coding agent</sub>

  [![GitHub stars](https://img.shields.io/github/stars/FAT-GUA/Pi-Desktop?style=flat-square&logo=github&label=Stars)](https://github.com/FAT-GUA/Pi-Desktop/stargazers)
  [![License: MIT](https://img.shields.io/github/license/FAT-GUA/Pi-Desktop?style=flat-square&label=License)](https://github.com/FAT-GUA/Pi-Desktop#license)
  [![Last commit](https://img.shields.io/github/last-commit/FAT-GUA/Pi-Desktop?style=flat-square&label=Last%20Commit)](https://github.com/FAT-GUA/Pi-Desktop/commits)
  [![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?style=flat-square&logo=electron&logoColor=white)](https://github.com/FAT-GUA/Pi-Desktop#readme)

  [简体中文](./README.md) · [English docs](./doc/README.md)
</div>

## 项目简介

Pi Desktop 是一个面向人文社科与日常研究的本地优先 Pi 桌面工作台。它 fork 自 [justhil/pi-app](https://github.com/justhil/pi-app)，基于 [pi coding agent](https://github.com/earendil-works/pi) 构建，精简了偏开发向的功能，聚焦本地对话、项目工作流与中文使用体验。

界面、配置与会话数据都保存在本机；模型请求由你自行配置的提供商发出。

> 本项目不是 pi 或 justhil 的官方项目，也不代表其背书。

## 当前状态

- **可日常使用**：对话、项目、模型配置、归档、终端、文件面板、SSH 与运行时管理等已可用于本地工作流。
- **平台验证**：Linux x64 已完成实机与隔离环境验证；Windows / macOS 沿用 Electron 跨平台架构，但本项目尚未做完整实机验收。
- **安装包**：以 [Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) 实际发布的产物为准；若尚无可用安装包，可按下方「从源码运行」自行构建。

## 核心功能

- **对话与项目**：项目分组、置顶对话、可折叠的活跃对话分区；项目与对话列表各自支持独立行内搜索，搜索时保持标题行稳定。
- **对话归档**：手动归档对话；可按闲置天数自动归档（置顶对话默认跳过，可选择包含）；归档会话按项目分组展示并支持批量恢复。
- **模型与供应商**：管理自定义供应商、订阅 OAuth 登录与 API Key；凭据修改以草稿形式保存或放弃，并可控制模型在列表中的可见性。
- **独立 Pi 运行时**：运行时安装在应用数据目录，与终端中的全局 Pi 互不影响；支持在设置中安装、升级与回退，不依赖系统全局 npm 预装。
- **会话能力**：流式时间线、会话树、Fork（从这里分叉 / 完整复制）、多会话并行、Skills、提示词模板与 pi 扩展管理。
- **工作区工具**：文件面板与文件浏览、内置终端、SSH 连接与远程主机、手机连接（二维码配对）。
- **外观与图标**：浅色 / 深色 / 跟随系统主题，五套图标主题（Phosphor、Lucide、Fluent、Hugeicons、Iconoir），以及墨白配色的 π 应用图标。
- **关闭行为与托盘**：可配置关闭窗口时的行为，并支持系统托盘常驻与快捷操作。
- **本地数据兼容**：会话与配置保存在本机，兼容 `~/.pi/agent` 目录与 pi 的会话数据格式。

## 与上游的关系

本项目 fork 自 [justhil/pi-app](https://github.com/justhil/pi-app) v0.8.4，并基于 [pi coding agent](https://github.com/earendil-works/pi) 运行。上游许可证与版权归 justhil 及 pi 贡献者所有，本项目的修改由 FAT-GUA 维护。

在保留上游核心桌面能力的基础上，本项目精简了偏开发向的组件与布局，例如：

- 画布、3D/CAD 与窗口投射功能；
- 提示词润色、内置浏览器、pi-ui 与布局预设；
- 模型编排（Model Routing）与人设注入（Agent Purge）；
- 相关扩展适配、打包脚本与 IPC / 远程接口。

精简方向是让桌面端更聚焦于日常对话、项目工作流与中文体验；尚未实现的能力不会在此 README 中作为现有功能宣传。

## 平台与安装

| 平台 | 状态 |
| --- | --- |
| Linux x64 | 已完成实机与隔离环境验证，可日常使用 |
| Windows / macOS | 沿用 Electron 跨平台架构，尚未做完整实机验收 |

安装包以 [Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) 实际产物为准；若当前尚无可用安装包，可从源码构建。

### 从源码运行

需要 Node.js ≥ 22.19。

```bash
npm install
npm run dev
```

构建与打包：

```bash
npm run build
npm run package
```

> 应用使用独立的 Pi 运行时，可在「设置 → 运行时」中安装或升级，不依赖系统全局 npm 预装的 pi。

## 本地数据与隐私

- 会话、模型配置与运行时保存在本机 `~/.pi/agent` 及应用用户数据目录中。
- 模型请求由你自行配置的提供商发出，请自行确认其隐私与数据处理条款。
- 请勿将 API Key、OAuth 凭据或其他敏感信息提交到本仓库。

## 参与与反馈

欢迎通过 [GitHub Issues](https://github.com/FAT-GUA/Pi-Desktop/issues) 反馈问题、提出建议或分享使用体验。

## 许可与致谢

本项目采用 [MIT License](./LICENSE)。上游 [justhil/pi-app](https://github.com/justhil/pi-app) 与 [pi](https://github.com/earendil-works/pi) 同样以 MIT License 发布，版权归原作者所有；详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。感谢 justhil 与 pi 社区的工作。
