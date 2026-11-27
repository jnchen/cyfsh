<div align="center">

# CYF · Chat Yourself

**别再当人肉传话筒了 · 给同事一个受控临时链接，让他自己去跟你的 Coding Agent 聊需求**

*Open an ephemeral, zero-trust collaboration link into your local Coding Agent sessions — selective history, zero terminal exposure, cryptographic owner audit, and one-click summary merge-back.*

[![npm package](https://img.shields.io/badge/npm-cyfsh-10b981.svg)](#1-安装指南直接安装使用)
[![Website](https://img.shields.io/badge/web-cyf.sh-059669.svg)](https://cyf.sh)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#1-安装指南直接安装使用)
[![i18n](https://img.shields.io/badge/i18n-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%7C%20English-059669.svg)](#2-简单使用指南3-分钟跑通完整闭环)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Engines](https://img.shields.io/badge/Native%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#4-本地原生会话自动发现支持矩阵)

[English README](./README.en.md) · [技术可行性与产品调研总报告](./docs/REPORT.md) · [架构蓝图](./docs/05-opensource-blueprint.md) · [参与贡献](./CONTRIBUTING.md)

<br />

![CYF 全流程真机演示动图](./docs/assets/cyf-workflow-demo.gif)

</div>

---

## 为什么做 CYF (Chat Yourself)？

日常用 AI 写需求、改方案、调代码时，一旦产品、设计或前后端同事过来对接细节，传统做法往往是**你在飞书/企微和终端之间来回复制粘贴充当“传话筒”**，既低效又容易丢失上下文。

直接把终端共享出去太危险，发静态网页快照（如 `/share`）同事又没法继续追问。**CYF (`cyf.sh` · Chat Yourself)** 专为此场景设计：

1. **零侵入本地原生会话自动发现**：无需改变日常习惯，照常在终端用 `claude`、`codex`、`opencode`、`dsh` 或 `codebuddy` 干活，启动 `cyf` 即自动扫描呈现本机已有会话。
2. **按需透出历史，绝不泄露隐私底牌**：可选择**完全不让同事看历史**（底层自动向干净影子会话注入你确认过的脱敏需求胶囊，物理免疫套话攻击），也可在时间线上**自由勾选某几条历史**作为讨论起点。
3. **免装双语即聊 + 三道零信任安全围栏**：同事在电脑或手机浏览器点开短效链接即可直接与受限影子 Agent 对话（内置 **`中文 / EN`** 双语自动识别与切换）；底层强制剥离私人 MCP 凭证（`--strict-mcp-config`），阻断 `.env` 读取与越权命令（Fail-Closed `Exit Code 2`）。
4. **全程实时审计 + 用完即关一键回流**：你在 **实时审计台 (Live Watchtower)** 查看对话、仅主人可见的 Agent 内部思考链与 SHA-256 防篡改哈希链记录，随时审批灰区请求或发送场外暗语；聊完一键关闭分享（`<500ms` 熔断），自动提炼 `<cyf-handoff>` 结论摘要回填主会话。

---

## 1. 安装指南（直接安装使用）

### 环境要求

- **Node.js `>= 22.5.0`**（直接使用 Node 原生内置 `node:sqlite`，Windows / macOS / Linux 全平台**零 C++ 编译依赖**，无需配置 Python 或构建工具链）

### 方式一：免全局安装一键启动（最快体验）

```bash
npx cyfsh
```

### 方式二：全局安装 CLI（推荐日常使用，同时注册 `cyf` 与 `cyfsh` 命令）

```bash
# 使用 npm 全局安装（也可使用 pnpm add -g cyfsh）
npm install -g cyfsh

# 启动本地 CYF 工作台与零信任协作网关
cyf start
```

### 常用命令行速查（CLI Reference）

```bash
npx cyfsh                                      # 免安装直接启动 Web 工作台与共享网关
cyf start                                      # 启动 Web 工作台与共享网关（默认 http://127.0.0.1:4780）
cyf start --host 0.0.0.0 --port 4780           # 监听局域网网卡，允许同内网同事直接访问
cyf doctor                                     # 检测本机五大 Coding Agent 安装与存储目录状态
cyf ls                                         # 在终端表格列出本机自动发现的所有历史会话
cyf ls --engine claude-code --query 退款       # 按指定引擎与关键词过滤本地会话
```

---

## 2. 简单使用指南（3 分钟跑通完整闭环）

### 第一步：打开 CYF 本地工作台

执行 `npx cyfsh`（或全局安装后执行 `cyf start`），用浏览器打开 **`http://127.0.0.1:4780`** 进入主人端 **CYF Studio**。

> 界面默认根据浏览器语言自动展示中文或英文，也可随时点击顶栏右侧的 **`中文 / EN`** 按钮实时切换语言（同样支持 URL 参数 `?lang=zh` 或 `?lang=en`）。

### 第二步：挑一个会话，配置上下文并生成临时链接

1. **选会话**：在左栏 **本地原生会话 (Local Native Sessions)** 选择自动扫描出的任意本地会话（若本机首次使用暂无历史记录，系统自带 5 条跨引擎实战演示会话供立即体验）。
2. **选模式**：在右栏 **创建 CYF 分享 (Mint CYF Link)** 选择上下文透出策略：
   - **Mode A · 盲盒规格胶囊（默认推荐）**：同事界面看不到任何旧聊天记录，Agent 后台仅装载下方可编辑的《脱敏需求规格胶囊》。
   - **Mode B · 按条勾选历史**：在中间时间线上自由勾选你想给同事看的那几条消息。
   - **Mode C · 原生完整分支**：面向同组可信研发联调，调用原生 `--fork-session` / `thread/fork` 派生分支。
   - **Mode D · 洁净室需求访谈**：零背景先验引导，结构化收集同事真实诉求。
3. **发链接**：点击绿色 **生成 CYF 临时分享链接**，复制生成的 `/s/<shareId>#<secret>` 加密链接发给同事（也可点击顶栏 **分屏同事视角** 在同屏右侧直接体验同事端）。

> **如何把链接发给其他电脑上的同事？**
>
> - **同一局域网 / 公司内网同事**：启动时绑定内网网卡 `cyf start --host 0.0.0.0 --port 4780`，把链接中的 `127.0.0.1` 换成你的本机局域网 IP（如 `http://192.168.1.88:4780/s/shr_xxx#secret`）发给同事即可。
> - **跨网段 / 远程办公同事（免公网服务器）**：保持 `cyf start` 运行，另开终端执行一行 `cloudflared tunnel --url http://127.0.0.1:4780`（或 `tailscale funnel 4780`），将链接域名替换为生成的临时 HTTPS 地址即可安全分享（`#secret` 锚点密钥不会经过反向代理日志）。

### 第三步：同事浏览器免装开聊（Chat Yourself）

同事在电脑或手机浏览器点开链接（零安装、支持中英切换），输入姓名与角色（如 `林欣（产品经理）`）点击 **进入协作会话**，即可直接围绕当前需求向 Agent 提问、核对边界场景或探讨修改方案。

### 第四步：主人端实时审计、审批与一键关停回流

1. 在右栏 **实时审计台 (Live Watchtower)** 实时查看同事每一轮提问、**仅主人可见的 Agent 内部思考链**与每条事件的 SHA-256 哈希链校验状态；遇到灰区操作请求时点击琥珀色卡片上的 **仅允许本次** 或 **拒绝执行** 在线裁决；也可通过底部 **场外暗语 (Owner Whisper)** 给 Agent 发送对同事不可见的私密指示。
2. 对接完成后，点击右上角红色 **立即关闭分享 (Kill Switch)**：同事端在 `<500ms` 内立即断连失效，同时自动生成 **结单审阅与主会话回流包**，一键复制结构化 `<cyf-handoff>` 共识摘要粘贴回你的主 Coding Agent 会话继续编码。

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

---

## 5. 架构文档与 CI/CD 自动发版

### 深度技术文档索引（`docs/`）

- [docs/REPORT.md](./docs/REPORT.md)：技术可行性总报告（Hooks / ACP / PTY / MCP 深度对比、国内外 13+ 款产品调研与演进路线）
- [docs/05-opensource-blueprint.md](./docs/05-opensource-blueprint.md)：CYF 架构蓝图（五引擎本地发现规范、技术栈选型与 UI 设计规范）
- [docs/01-mechanism-analysis.md](./docs/01-mechanism-analysis.md)：六大底层机制可行性深度拆解
- [docs/02-coding-agents-survey.md](./docs/02-coding-agents-survey.md)：国内外主流 Coding Agent 协作能力全景调研
- [docs/03-architecture-and-roadmap.md](./docs/03-architecture-and-roadmap.md)：安全威胁模型、生命周期状态机与三期路线图

### GitHub CI 与自动发布到 npm (`@cyfsh/*` + `cyfsh`)

- **跨平台持续集成（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）**：每次 Push / PR 在 Ubuntu、macOS、Windows 三端矩阵自动执行 `pnpm build`、`pnpm typecheck`、`pnpm test` 与 `pnpm release:dry-run`。
- **一键自动发版（[`.github/workflows/release-npm.yml`](./.github/workflows/release-npm.yml)）**：在仓库 **Settings → Secrets → Actions** 配置 `NPM_TOKEN`（或启用 npm Trusted Publisher OIDC）后，推送版本标签（`git tag v0.1.0 && git push origin v0.1.0`）或在 Actions 页面手动触发，即可自动将编译好的前端静态产物内嵌至 `cyfsh/web-dist`，并按拓扑顺序发布 `@cyfsh/protocol` → `@cyfsh/discovery` → `@cyfsh/adapters` → `@cyfsh/gateway` → `cyfsh`。

---

## 6. 从源码拉取运行与本地开发（Local Development）

如果你希望直接拉取仓库源码在本地运行、二次定制或参与贡献，仅需 **Node.js `>= 22.5.0`** 与 **pnpm `>= 9.0.0`**（可执行 `corepack enable pnpm` 启用）：

```bash
# 1. 克隆仓库并进入目录
git clone https://github.com/jnchen/cyfsh.git
cd cyfsh

# 2. 安装工作区依赖
pnpm install

# 3. 一键启动（首次运行若尚未构建会自动完成全栈编译，默认监听 http://127.0.0.1:4780）
pnpm start
```

### 源码开发与校验脚本

```bash
pnpm start              # 自动构建（如需要）并启动 CYF Web Studio 与本地网关
pnpm dev                # 启动本地开发模式
pnpm doctor             # 从源码直接运行本机五大引擎健康诊断
pnpm sessions           # 从源码直接扫描并打印本机历史会话列表
pnpm build              # 全量编译所有核心包与前端生产静态资源
pnpm typecheck          # 全仓 TypeScript 5.8 Strict 严格类型检查（零 any）
pnpm test               # 运行全量单元与端到端安全集成测试
pnpm release:dry-run    # 本地预演 @cyfsh/* + cyfsh 拓扑打包与内嵌前端静态资源校验
pnpm release:publish    # 按拓扑顺序正式发布 @cyfsh/* 与根包 cyfsh 至 npmjs.org
```

### Monorepo 模块结构

```text
cyf/
├── packages/
│   ├── protocol/      # @cyfsh/protocol  - 零副作用共享 Zod Schema、引擎目录与前后端契约
│   ├── discovery/     # @cyfsh/discovery - 五大引擎本地原生会话扫描器、路径反解码与敏感凭证脱敏器
│   ├── adapters/      # @cyfsh/adapters  - 五引擎无头驱动参数、Cordis 补丁与 Fail-Closed 钩子生成器
│   ├── gateway/       # @cyfsh/gateway   - Hono 安全网关、双层上下文裁剪器与 node:sqlite SHA-256 哈希链审计库
│   └── cli/           # cyfsh            - 命令行主入口根包 (npx cyfsh | cyf start | cyf ls | cyf doctor)
├── apps/
│   └── web/           # @cyfsh/web       - React 19 + Tailwind CSS v4 中英双语 Studio、Watchtower 与同事端 Portal
└── docs/              # 完整技术调研、机制剖析、竞品矩阵、架构文档与演示素材
```

## License

[MIT](./LICENSE)
