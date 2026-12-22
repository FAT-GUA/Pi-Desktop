# Pi-Desktop

**面向人文社科研究者的本地 AI 科研工作台。**

Pi-Desktop 基于 [justhil/pi-app](https://github.com/justhil/pi-app) 和 [pi](https://github.com/earendil-works/pi) 构建，保留了 pi 编程 Agent 的会话时间线、会话树、Fork、多会话、Skills 与 pi 扩展原生 UI，同时精简画布、手写批注、3D/CAD 审查等开发向功能，并逐步加入面向人文社科的文献阅读、论文评审、引文核验、证据整理和长文写作能力。

> Desktop app for humanities and social science research, built on the pi coding agent.

## 项目状态

**Alpha / 开发中。**

本仓库 fork 自 `justhil/pi-app` v0.8.4。

- 已完成：移除画布、3D/STL、电路/CAD、Blender/KiCad/立创 EDA 等与人文社科无关的功能
- 开发中：搭建人文社科科研工作流：文献库、论文评审、引文核验、证据矩阵、长文写作与格式排版

## 为什么做这个项目

通用编程 Agent 很强大，但人文社科研究有自己的工作方式：

- 先读文献、史料和档案，再形成问题意识
- 重视出处、版本、页码和引文规范
- 需要长文写作、匿名评审、修改回应和课题申报
- 需要把「观点」和「证据」对应起来，而不是只生成代码

Pi-Desktop 希望把这些流程放进一个本地优先的桌面工作台里，让 Agent 真正参与研究过程，而不是只给一段泛泛的答案。

## 与上游 pi Desktop 的区别

### 保留自 pi Desktop

- 流式会话时间线，实时查看思考、工具调用、上下文用量和成本
- 会话树、会话 Fork、多会话并行
- Skills、prompt 模板和 pi 扩展管理
- pi 扩展原生 UI 适配（确认/选择/输入/通知等）
- 文件面板、Markdown/PDF/DOCX 预览
- 本地会话数据，兼容 `~/.pi/agent`
- Windows / macOS / Linux 跨平台基础

### 计划新增（开发中）

- **文献库**：导入 PDF / DOCX / EPUB，提取元数据、目录与摘要
- **论文评审**：按 CSSCI 等学术标准进行分维度评审，逐条核对脚注和引文
- **引文核验**：检查文献是否存在、作者年份页码是否匹配，减少编造引用
- **参考文献格式**：支持 GB/T 7714、APA、Chicago、MLA、CSSCI 等常用体例
- **证据矩阵**：把观点、证据、出处、页码和可信度整理成可追溯的表格
- **长文写作**：大纲 → 分节草稿 → 全文组装 → DOCX/PDF 排版
- **质性研究**：访谈提纲、田野笔记编码、主题分析、个案比较
- **科研流程**：选题论证、文献综述、课题申报、答辩模拟、审稿意见回复

### 已移除

- 画布、手写批注、多版本画布
- 3D/STL、电路、KiCad、立创 EDA 等审查视口
- Blender / 实时任务窗口投射
- 模型编排（Model Routing / router 虚拟模型）
- 人设注入（Agent Purge / Persona）
- 相关扩展适配器、打包脚本与 IPC/远程接口

## 设计原则

- **本地优先**：项目、会话、文献和笔记保存在本机
- **引文可追溯**：不确定的文献和出处明确标注，不自动编造
- **人在回路**：重要判断、引用和结论保留人工确认
- **兼容 pi 生态**：继续使用 pi 的模型配置、Skills 和扩展机制
- **专注人文社科**：不追求大而全，只把研究流程做顺

## 平台

计划支持 Windows / macOS / Linux（继承上游跨平台能力，优先完善 Linux 版）。

## 技术栈

- Electron + React + TypeScript
- pi Coding Agent SDK / Runtime
- 本地文件与会话存储，兼容 pi 的 JSONL 会话格式
- 少量 Python 辅助工具用于文档解析、OCR 与格式转换

## 开发

```bash
npm install
npm run dev
```

构建与打包：

```bash
npm run build
npm run package
```

> 具体命令以仓库内 `package.json` 和上游文档为准。

## 基于上游

本项目基于 [justhil/pi-app](https://github.com/justhil/pi-app)（MIT License）和 [pi](https://github.com/earendil-works/pi)（MIT License）修改而来。

感谢 justhil 与 pi 社区的工作。本项目不是 pi 或 justhil 的官方项目，也不代表其背书。

## License

MIT License。保留上游版权与许可声明，详见 [LICENSE](./LICENSE) 和 [NOTICE](./NOTICE.md)。
