<div align="center">

# CYF · Chat Yourself

**别再当人肉传话筒了 · 给同事一个受控临时链接，让他自己去跟你的 Coding Agent 聊需求**

*Open an ephemeral, zero-trust collaboration link into your local Coding Agent sessions — selective history, zero terminal exposure, cryptographic owner audit, and one-click summary merge-back.*

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#1-安装指南installation)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.8%20Strict-059669.svg)](#5-工程架构与模块划分)
[![Engines](https://img.shields.io/badge/Native%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#3-本地原生会话自动发现)

[English README](./README.en.md) · [技术可行性与产品调研总报告](./docs/REPORT.md) · [架构蓝图](./docs/05-opensource-blueprint.md) · [参与贡献](./CONTRIBUTING.md)

<br />

![CYF 全流程真机演示动图](./docs/assets/cyf-workflow-demo.gif)

</div>

---

## 为什么做 CYF (Chat Yourself)？

日常用 AI 写需求、改方案、调代码时，一旦产品、设计或前后端同事过来对接细节，传统做法往往是**你在飞书/企微和终端之间来回复制粘贴充当“传话筒”**，既低效又容易丢失上下文。

直接把终端共享出去太危险，发静态网页快照（如 `/share`）同事又没法继续追问。**CYF (Chat Yourself)** 专为此场景设计：

1. **零侵入本地原生会话自动发现**：无需改变原有习惯，照常在终端用 `claude`、`codex`、`opencode`、`dsh` 或 `codebuddy` 干活，打开 CYF 自动扫描呈现本机已有会话。
2. **按需透出历史，绝不泄露隐私底牌**：可选择**完全不让同事看历史**（底层自动注入你确认过的脱敏需求摘要，AI 对答如流且物理免疫套话攻击），也可在时间线上**自由勾选某几条历史**作为讨论起点。
3. **免装即聊 + 三道零信任安全围栏**：同事在电脑或手机浏览器点开短效链接即可直接向受限影子 Agent 表达想法；底层强制剥离你的私人 MCP 凭证（`--strict-mcp-config`），阻断 `.env` 读取与越权命令（Fail-Closed `Exit Code 2`）。
4. **全程实时审计 + 用完即关一键回流**：你在 **Live Watchtower** 实时查看对话、仅主人可见的 Agent 内部思考链与 SHA-256 防篡改审计记录，随时审批灰区请求或发送场外暗语；聊完一键关闭分享（`<500ms` 熔断），自动提炼 `<cyf-handoff>` 结论摘要回填主会话。

---

## 1. 安装指南（Installation）

### 环境要求
- **Node.js `>= 22.5.0`**（直接使用 Node 内置 `node:sqlite`，Windows / macOS / Linux 全平台**零 C++ 编译依赖**，无需配置 Python 或 Visual Studio Build Tools）
- **pnpm `>= 9.0.0`**（若未安装可执行 `corepack enable pnpm` 或 `npm install -g pnpm`）

### 下载与一键构建

```bash
# 1. 克隆仓库并进入目录
git clone <your-repo-url> cyf
cd cyf

# 2. 安装依赖并构建全栈包与前端界面
pnpm install
pnpm build

# 3. （可选）运行全量类型检查与 19 项单元/安全集成测试
pnpm typecheck
pnpm test
```

---

## 2. 简单使用指南（3 分钟跑通完整闭环）

### 第一步：启动 CYF 本地工作台
在项目根目录执行一行命令：

```bash
pnpm start
```

> 说明：`pnpm start` 会默认监听 `http://127.0.0.1:4780`（若首次运行尚未构建会自动完成构建）。你也可以随时在终端执行 `pnpm doctor` 查看本机五大引擎状态，或执行 `pnpm sessions` 在命令行列出已发现的会话。

用浏览器打开 **`http://127.0.0.1:4780`** 进入主人端 **CYF Studio**。

### 第二步：挑一个会话，配置上下文并生成临时链接
1. **选会话**：在左栏 **Local Native Sessions** 选择自动扫描出的任意本地会话（若本机暂无历史记录，系统默认附带 5 条跨引擎实战演示会话供立即体验）。
2. **选模式**：在右栏 **Mint CYF Link** 选择上下文透出方式：
   - **Mode A · Blind Spec Capsule（默认推荐）**：同事界面看不到任何旧聊天记录，Agent 后台装载下方可编辑的《脱敏需求规格胶囊》。
   - **Mode B · Cherry-Pick Slice**：在中栏时间线上勾选你想给同事看的那几条消息。
   - **Mode C · Native Full Fork**：面向同组受信任研发联调，派生完整会话分支。
   - **Mode D · Clean Room Interview**：空白需求收集官模式，结构化追问同事痛点。
3. **发链接**：点击绿色 **Mint CYF Link** 按钮，复制生成的 `/s/<shareId>#<secret>` 临时链接发给同事（也可点击界面右上角 **Split Guest Portal** 在同屏右侧直接模拟同事视角体验）。

> **如何把链接发给其他电脑上的同事？**
> - **同一局域网 / 公司内网同事**：启动时指定监听内网网卡 `pnpm start -- --host 0.0.0.0 --port 4780`，将链接中的 `127.0.0.1` 替换为你的本机内网 IP（如 `http://192.168.1.88:4780/s/shr_xxx#secret`）发给同事即可。
> - **跨网段 / 远程办公同事（免配置公网服务器）**：保持 `pnpm start` 运行，另开终端运行一行 `cloudflared tunnel --url http://127.0.0.1:4780`（或 `tailscale funnel 4780`），用生成的临时 HTTPS 域名替换前缀即可安全外发（密钥位于 `#` 锚点之后，不会泄露在网关访问日志中）。

### 第三步：同事浏览器免装开聊（Chat Yourself）
同事点开链接，输入自己的名字/角色（如 `林欣 · 产品`）点击 **Join Session**，即可直接围绕当前需求提问、补充边界规则或探讨修改方案。

### 第四步：主人端实时审计、审批与一键关停回流
1. 在右栏切换到 **Live Watchtower**：实时查看同事每一句话、**仅主人可见的 Agent 内部思考链**与每条事件的 SHA-256 哈希链校验状态；若同事触发跑单测等灰区请求，点击琥珀色卡片上的 **Allow Once** 或 **Reject** 实时裁决；也可通过底部 **Owner Whisper** 给 Agent 发场外暗语。
2. 对接完成后，点击右上角红色 **Kill Switch · Close Share**：访客端在 `<500ms` 内立即断连失效，同时自动弹出 **Merge-Back Review Card**，一键复制结构化 `<cyf-handoff>` 共识摘要粘贴回你原本的 Coding Agent 会话继续编码。

---

## 3. 核心界面预览（Product Gallery）

| 1. 五引擎本地原生会话发现与脱敏胶囊编排 | 2. Mode B 时间线按条勾选历史片段（Cherry-Pick） |
| :---: | :---: |
| ![Owner Studio](./docs/assets/01-owner-studio.png) | ![Cherry-Pick Mode](./docs/assets/02-cherry-pick.png) |
| **3. 同事免装零终端暴露受限对话舱** | **4. 主人端 Live Watchtower 实时审计与灰区审批** |
| ![Guest Portal](./docs/assets/03-guest-portal.png) | ![Live Watchtower](./docs/assets/04-live-watchtower.png) |

<div align="center">

**5. 一键关闭分享（Kill Switch）与 `<cyf-handoff>` 结论回流审阅卡**

![Kill Switch & Merge-Back Handoff](./docs/assets/05-merge-handoff.png)

</div>

---

## 4. 本地原生会话自动发现支持矩阵

| 引擎 | 厂商/生态 | 本地默认自动扫描存储路径 | 影子会话隔离与安全机制 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` | `stream-json` · `--fork-session` (Mode C) · `--strict-mcp-config` + `PreToolUse` (`Exit 2`) |
| **Codex CLI** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl` | `codex app-server` JSON-RPC · `thread/start(ephemeral)` / `thread/fork` · `read-only` 沙箱 |
| **OpenCode** | SST / OpenCode | `opencode.db` SQLite（`project`/`session`/`message`/`part`） | `opencode serve` REST+SSE (`POST /session/:id/fork`) & `opencode acp` 权限代理 |
| **Dsh** | DeepSeek Harness | `$DSH_HOME/sessions/`（JSONL / Zstd 压缩帧 & Cordis SQLite） | `dsh --profile acp\|sdk` + 动态 `dsh --patch <guard.yaml>` Cordis 只读沙箱覆盖层 |
| **CodeBuddy** | 腾讯云 | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<id>.jsonl` | `codebuddy --serve --strict-mcp-config --no-session-persistence` 纯内存无痕分支 |

### 命令行工具速查（CLI Reference）

```bash
pnpm start                              # 启动 CYF Web Studio 与共享网关（默认 127.0.0.1:4780）
pnpm start -- --host 0.0.0.0 --port 8080 # 自定义监听网卡与端口
pnpm doctor                             # 检测本机五大 Coding Agent 安装与会话存储目录状态
pnpm sessions                           # 在终端表格列出本机已发现的所有会话
node packages/cli/dist/bin.js ls --engine claude-code --query 退款
```

---

## 5. 工程架构与模块划分

```text
cyf/
├── packages/
│   ├── protocol/      # @cyf/protocol  — 零副作用共享 Zod Schema、引擎目录与前后端契约
│   ├── discovery/     # @cyf/discovery — 五大引擎本地原生会话扫描器、路径反解码与敏感凭证脱敏器
│   ├── adapters/      # @cyf/adapters  — 五引擎无头驱动参数、Cordis 补丁与 Fail-Closed 钩子生成器
│   ├── gateway/       # @cyf/gateway   — Hono 安全网关、双层上下文裁剪器与 node:sqlite SHA-256 哈希链审计库
│   └── cli/           # @cyf/cli       — 命令行启动与诊断工具 (cyf start | ls | doctor)
├── apps/
│   └── web/           # @cyf/web       — React 19 + Tailwind CSS v4 主人端 Studio、Watchtower 与访客端 Portal
└── docs/              # 完整技术调研、机制剖析、竞品矩阵与架构设计文档
    └── assets/        # 真机全流程录屏动图 (cyf-workflow-demo.gif) 与高清界面图集
```

### 深度技术文档索引（`docs/`）
- [docs/REPORT.md](./docs/REPORT.md)：技术可行性总报告（Hooks / ACP / PTY / MCP 深度对比、国内外 13+ 款产品调研与演进路线）
- [docs/05-opensource-blueprint.md](./docs/05-opensource-blueprint.md)：CYF 架构蓝图（五引擎本地发现规范、技术栈选型与 UI 设计规范）
- [docs/01-mechanism-analysis.md](./docs/01-mechanism-analysis.md)：六大底层机制可行性深度拆解
- [docs/02-coding-agents-survey.md](./docs/02-coding-agents-survey.md)：国内外主流 Coding Agent 协作能力全景调研
- [docs/03-architecture-and-roadmap.md](./docs/03-architecture-and-roadmap.md)：安全威胁模型、生命周期状态机与三期路线图

---

## 6. GitHub CI 与自动发布到 npm（CI/CD）

仓库已内置完整的持续集成与自动化发版流水线：
- **持续集成（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）**：每次 Push 或 PR 自动在 Ubuntu / macOS / Windows 三端矩阵运行 `pnpm build`、`pnpm typecheck`、`pnpm test` 及 `pnpm release:dry-run` 打包预检。
- **自动发版（[`.github/workflows/release-npm.yml`](./.github/workflows/release-npm.yml)）**：自动将编译好的前端静态界面内嵌进 `@cyf/cli/web-dist`，将内部 `workspace:*` 转换为精确版本号，并按拓扑顺序幂等发布 `@cyf/protocol` → `@cyf/discovery` → `@cyf/adapters` → `@cyf/gateway` → `@cyf/cli`（公有仓库默认开启 SLSA `--provenance` 签名证明并同步创建 GitHub Release）。

### 首次配置与发版步骤

1. **配置 npm 凭证**：
   - 在 npmjs.com 确保已创建 `@cyf` Organization（或修改包作用域为你拥有的 npm scope），生成一个 **Granular Access Token**（勾选 *Read and write* 且勾选 *Bypass 2FA for automation*）；
   - 在 GitHub 仓库进入 **Settings → Secrets and variables → Actions**，新建 Repository Secret，名称填 **`NPM_TOKEN`**，填入上述 Token（或直接在 npmjs.com 包设置中绑定 GitHub Actions **Trusted Publisher** OIDC 免密钥发布）。
2. **触发自动发版（任选其一）**：
   - **方式一（推荐 · Git Tag 自动触发）**：
     ```bash
     git tag v0.1.0
     git push origin v0.1.0
     ```
     推送 `v*.*.*` 标签后，GitHub Actions 会自动将全仓包版本对齐为 `0.1.0`、跑完安全单测门禁、按序发布至 npm 并自动生成 GitHub Release。
   - **方式二（手动面板触发）**：在 GitHub 仓库 **Actions → Release to npm → Run workflow** 输入目标版本号（可选勾选 `dry_run` 预演）一键发布。
   - **本地预检测试**：随时可在本地运行 `pnpm release:dry-run` 验证打包清单与内嵌前端产物。

## License

[MIT](./LICENSE)
