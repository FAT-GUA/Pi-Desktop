<div align="center">
  <img src="resources/icon.svg" width="96" alt="Pi 图标" />

  # Pi

  **本地优先、面向人文社科与日常研究的 AI 桌面工作台**

  [![GitHub stars](https://img.shields.io/github/stars/FAT-GUA/Pi-Desktop?style=flat-square&logo=github&label=Stars)](https://github.com/FAT-GUA/Pi-Desktop/stargazers)
  [![License: MIT](https://img.shields.io/github/license/FAT-GUA/Pi-Desktop?style=flat-square&label=License)](./LICENSE)
  [![Last commit](https://img.shields.io/github/last-commit/FAT-GUA/Pi-Desktop?style=flat-square&label=Last%20Commit)](https://github.com/FAT-GUA/Pi-Desktop/commits)

  [GitHub 主页](https://github.com/FAT-GUA/Pi-Desktop) · [下载 / Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) · [问题反馈 / Issues](https://github.com/FAT-GUA/Pi-Desktop/issues) · [MIT License](./LICENSE)
</div>

## 简介

应用内显示名为 **Pi**，仓库名为 **Pi Desktop**：一个本地优先的桌面 AI 工作台，围绕对话、项目、模型、归档与独立运行时构建。界面、会话与模型配置都保存在本机，并兼容 pi 的会话格式与目录习惯（`~/.pi/agent`），模型请求由你自己配置的提供方发出。

最初基于开源 pi 桌面客户端与 pi coding agent 生态起步，后持续重构为独立项目。

## 开发过程

1. **从 Pi 桌面生态起步**：保留 pi SDK、时间线、会话存储与扩展生态，先让桌面端能跑通真实对话工作流。
2. **做减法**：移除画布与手写批注、内置浏览器、提示词润色、pi-ui、文件预览器、3D/CAD、Model Routing、Persona 等与当前定位无关的开发和重型功能，让应用聚焦日常对话与研究记录。
3. **重做界面与工作流**：侧栏重构为四大分区（置顶 / 对话 / 项目 / 活跃），标题可折叠且固定，各区独立行内搜索；重画纯黑白 π 图标并提供五套图标主题；重做归档与置顶流程、模型管理与统一的设置保存 / 放弃机制。
4. **稳定性与性能加固**：独立运行时支持升级与回退；配置与凭据修改走草稿保护；归档支持批量恢复与自动归档；优化流式渲染与长列表滚动；移除重复打包的图标库，打包体积减少约 221.6 MiB（约 32.7%）。

## 核心功能

| 分组 | 能力 |
| --- | --- |
| **对话与项目** | 置顶 / 对话 / 项目 / 活跃四区侧栏，可分别折叠、标题固定；每区独立行内搜索；项目下的对话可追溯 |
| **对话体验** | 流式时间线、思考与工具调用展示、会话树、会话 Fork、多会话并行；Markdown / 代码高亮 / KaTeX / Mermaid |
| **模型与供应商** | 自定义供应商、订阅 OAuth、API Key、模型启用开关；兼容 `models.json` |
| **独立运行时** | 应用内安装、切换与回退 Pi 运行时，不依赖系统全局 npm，可离线管理 |
| **归档管理** | 按闲置天数自动归档、置顶会话可选是否参与、批量恢复与删除、归档项目隐藏 |
| **扩展工作流** | Skills、提示词、兼容 pi 扩展、文件面板、内置终端、SSH、手机连接 |
| **个性化与设置** | 浅 / 深色主题、五套图标主题、语言切换、缓存保活、统一保存 / 放弃草稿、关闭应用或最小化到托盘 |
| **本地数据与隐私** | 会话 / 模型 / 配置保存在本机；模型请求由你配置的提供方发出；不上传项目内容与凭据 |

## 界面速览

- **左栏**：四个分区自上而下为置顶、对话、项目、活跃，每区可单独折叠、标题行固定，并各自带有独立的行内搜索框。
- **中间**：对话时间线与输入区，思考过程与工具调用以可折叠块呈现，消息可复制、Fork 或回溯。
- **右栏**：工具面板，容纳文件、终端、SSH 等能力，可按需展开与收起。
- **设置页**：分组呈现模型、运行时、外观、归档、扩展等选项，改动以草稿形式累积，底部统一「保存 / 放弃」。
- **应用图标**：纯黑白 π 标记，桌面与界面内保持一致。

## 本地数据与隐私

- 会话、模型清单与运行时保存在本机 `~/.pi/agent` 及应用用户数据目录，与终端 pi 互不干扰。
- 模型请求由你自行配置的提供方发出，请确认其隐私与数据处理条款。
- 请勿把 API Key、OAuth 凭据等敏感信息提交到本仓库。

## 下载与安装

所有发布产物均以本仓库 [GitHub Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) 为准。

| 平台 | 状态 |
| --- | --- |
| Linux x64 | 已完成完整隔离环境与实机验证，可日常使用 |
| Windows / macOS | 沿用 Electron 跨平台架构，尚未完成完整实机验证 |

如当前暂无已发布安装包，可从源码运行，或等待 Releases 更新（不提供其他下载渠道）。

### 从源码运行

需要 Node.js ≥ 22.19：

```bash
git clone https://github.com/FAT-GUA/Pi-Desktop.git
cd Pi-Desktop
npm install
npm run dev
```

构建与打包：

```bash
npm run build
npm run package
```

Pi 运行时可在应用内「设置 → 运行时」安装与管理，无需预先安装系统全局 npm。

> 应用内显示名与桌面启动名均为 Pi；仓库名为 Pi Desktop。

## 开发

```bash
npm run dev      # 开发模式
npm run build    # 构建渲染层与主进程产物
npm run package  # 打包安装产物
```

## 反馈

问题、建议或使用体验，欢迎提交到本仓库 [Issues](https://github.com/FAT-GUA/Pi-Desktop/issues)。

## 来源与许可

本项目保留开源许可与原始版权声明，修改、界面与功能完善由 FAT-GUA 维护；详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。

本项目不是 pi 或其上游项目的官方项目，也不代表其背书。
