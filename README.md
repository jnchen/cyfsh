# Coding Agent 临时会话共享与受控协作方案调研 (`do-yourself`)

面向“**会话主人使用 AI 编写/修改需求或代码时，临时生成受控入口分享给对接同事直接与 Agent 交流（支持勾选部分历史或完全隐藏历史）、主人保留全量实时审计与随时关闭及结论回流能力**”的完整技术可行性研究、主流产品调研与工程架构设计仓库。

## 核心结论速览

- **完全可行且极具差异化价值**：当前国内外主流 Coding Agent 普遍处于“静态只读快照分享（如 OpenCode `/share`、Trae）”与“全量工作区重度团队协作（如 Zed Channel、Sourcegraph Amp、Devin、Cursor Team）”两极断层，尚无现成产品支持**“UI/Runtime 双层上下文解耦脱敏 + 免装轻量 Web 临时受限对话 + 主人审计与结论一键回流主会话”**。
- **核心架构选型（Golden Stack）**：摒弃脆弱易逃逸的 PTY 共享，采用 **`Session Share Gateway (BFF)` + `受控影子分支会话 (Fork-on-Share, Merge-on-Close)` + `ACP / Headless SDK 统一适配层` + `三道纵深围栏 (Gateway Permission Broker + Fail-Closed Hooks + --strict-mcp-config)`**。

## 文档导航

| 文档路径 | 核心内容说明 |
| :--- | :--- |
| **[docs/REPORT.md](./docs/REPORT.md)** | **【总报告】可行性结论、机制选型矩阵、国内外产品速览与三阶段落地计划（建议首先阅读）** |
| **[docs/01-mechanism-analysis.md](./docs/01-mechanism-analysis.md)** | **【机制剖析】** 深度对比 PTY、ACP (Agent Client Protocol)、Headless SDK / Session Fork、Agent Hooks 与 MCP 正反向机制 |
| **[docs/02-coding-agents-survey.md](./docs/02-coding-agents-survey.md)** | **【竞品调研】** 海外（Claude Code、Codex、Cursor、Zed、OpenCode、Amp、Devin 等）与国内（通义灵码/Qwen Code、CodeBuddy、Trae、Kimi CLI、文心快码、智谱 GLM）七维全景对比 |
| **[docs/03-architecture-and-roadmap.md](./docs/03-architecture-and-roadmap.md)** | **【架构与计划】** 双层上下文四模式、三道纵深安全防线、生命周期状态机、审计与 Merge-Back 设计及 MVP/V1/V2 路线图 |
| **[docs/04-reference-gateway-spec.md](./docs/04-reference-gateway-spec.md)** | **【参考规范】** 核心 TypeScript Schema、ACP `session/request_permission` 权限拦截伪代码、`PreToolUse` 兜底脚本与审计表 DDL |
