<div align="center">
  <img src="resources/icon.svg" width="96" alt="Pi 图标" />

  # Pi

  **专注于人文社科科研与日常工作的本地优先 AI 桌面工作台**

  [![GitHub stars](https://img.shields.io/github/stars/FAT-GUA/Pi-Desktop?style=flat-square&logo=github&label=Stars)](https://github.com/FAT-GUA/Pi-Desktop/stargazers)
  [![License: MIT](https://img.shields.io/github/license/FAT-GUA/Pi-Desktop?style=flat-square&label=License)](./LICENSE)
  [![Last commit](https://img.shields.io/github/last-commit/FAT-GUA/Pi-Desktop?style=flat-square&label=Last%20Commit)](https://github.com/FAT-GUA/Pi-Desktop/commits)
  [![Version](https://img.shields.io/github/package-json/v/FAT-GUA/Pi-Desktop?style=flat-square&label=Version)](./package.json)

  [GitHub 主页](https://github.com/FAT-GUA/Pi-Desktop) · [下载 / Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) · [问题反馈 / Issues](https://github.com/FAT-GUA/Pi-Desktop/issues) · [MIT License](./LICENSE)
</div>

## 简介

应用内显示名为 **Pi**，仓库名为 **Pi Desktop**：一个面向人文社科研究者与日常办公的本地优先 AI 桌面工作台——从课题思考、阅读写作到每天的具体事务，都能在一个安静、可靠、可掌握的工作空间里完成。

界面、会话与模型配置都保存在本机，并兼容 pi 的会话格式与目录习惯（`~/.pi/agent`）；模型请求由你自行配置的提供方发出。

## 为什么叫 Pi

**π 是一个无限不循环的数字**，象征着探索、想象与无限可能。

这也是 Pi 的起点：它希望成为人文社科研究与日常工作之间的思考伙伴，而不仅是一个生成代码的工具。一个问题可以慢慢展开，一条思路可以反复分叉，日常事务也能被安放得井井有条——在有限的时间里，留出更多可能。

## 适合谁

- **人文社科研究者与学生**：推敲概念与论证、整理阅读与写作思路、记录课题进展，在多条研究线索之间切换与回溯。
- **日常办公与知识工作者**：处理文档与资料、梳理计划与待办，借助文件、终端等工具完成每天的具体事务。
- **重视本地数据与模型自由的人**：会话与配置留在自己电脑上，模型由自己选择的提供方提供。

> 当前版本聚焦通用的 AI 对话、项目协作与文件/终端工作流，不内置文献数据库、引文核验等专门学术工具；相关研究材料可以通过会话、项目与文件面板自行组织。

## 核心功能

| 分组 | 能力 |
| --- | --- |
| **会话与项目** | 置顶会话 / 对话 / 项目 / 活跃会话四区侧栏，可分别折叠、标题固定；每区独立行内搜索；项目对应独立“对话”分区，其它会话统一称为“会话” |
| **对话体验** | 流式时间线、思考与工具调用展示、会话树、会话 Fork、多模型并行；Markdown / 代码高亮 / KaTeX / Mermaid |
| **模型与供应商** | 自定义供应商、订阅 OAuth、API Key、模型启用开关；兼容 `models.json` |
| **独立运行时** | 应用内显式安装、升级、切换与卸载 Pi 运行时，不依赖系统全局 npm |
| **归档管理** | 按闲置天数自动归档、置顶会话可选参与、批量恢复与删除、归档项目隐藏 |
| **工作流工具** | Skills、提示词、兼容 pi 扩展、文件面板、内置终端、SSH、手机连接 |
| **个性化与设置** | 浅 / 深色主题、五套图标主题、语言切换、统一“保存 / 放弃”草稿、最小化或关闭到托盘 |
| **本地数据与隐私** | 会话 / 模型 / 配置保存在本机；模型请求由你配置的提供方发出；不上传项目内容与凭据 |

## 界面速览

- **左栏**：自上而下为置顶会话、对话、项目、活跃会话四个分区，每区可单独折叠、标题行固定，并各自带有独立的行内搜索框。
- **中间**：对话时间线与输入区，思考过程与工具调用以可折叠块呈现，消息可复制、Fork 或回溯。
- **右栏**：工具面板，容纳文件、终端、SSH 等能力，可按需展开与收起。
- **设置页**：分组呈现模型、运行时、外观、归档、扩展等选项，改动以草稿形式累积，底部统一“保存 / 放弃”。
- **应用图标**：透明圆角水墨 π 标记，桌面与界面内保持一致。

## 本地数据与隐私

- 会话、模型清单与运行时保存在本机 `~/.pi/agent` 及应用用户数据目录，与终端 pi 互不干扰。
- 模型请求由你自行配置的提供方发出，请确认其隐私与数据处理条款。
- 请勿把 API Key、OAuth 凭据等敏感信息提交到本仓库。

## 平台与下载

当前版本 **0.1.11**。所有发布产物均以本仓库 [GitHub Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) 为准，不提供其他下载渠道。

| 平台 | 状态 |
| --- | --- |
| Linux x64 | 已完成完整隔离环境与实机验证，可日常使用 |
| Windows / macOS | 沿用 Electron 跨平台架构，尚未完成完整实机验证 |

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

Pi 运行时可在应用内“设置 → 运行时”显式安装、升级或卸载，无需预先安装系统全局 npm。

> 应用内显示名与桌面启动名均为 Pi；仓库名为 Pi Desktop。

## 与开源生态的关系

本项目从开源 pi 桌面客户端与 pi coding agent 生态起步，现为独立维护的衍生项目，保留原始版权与 MIT 许可声明；详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。

本项目不是上游项目的官方项目，也不代表其背书。

## 反馈与许可

问题、建议或使用体验，欢迎提交到本仓库 [Issues](https://github.com/FAT-GUA/Pi-Desktop/issues)。

本项目以 [MIT License](./LICENSE) 许可；界面与功能完善由 FAT-GUA 维护。
