<div align="center">

# CYF · Chat Yourself

**Chat Yourself — stop playing human middleman with your AI.**

*别再当 AI 的人肉传话筒了 · 给同事一个受控零信任临时链接，让他自己去跟你的 Coding Agent 对齐需求*

[![npm package](https://img.shields.io/badge/npm-cyfsh-10b981.svg)](#1-安装指南直接安装使用)
[![Website](https://img.shields.io/badge/web-cyf.sh-059669.svg)](https://cyf.sh)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#1-安装指南直接安装使用)
[![i18n](https://img.shields.io/badge/i18n-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%7C%20English-059669.svg)](#2-简单使用指南3-分钟跑通完整闭环)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Engines](https://img.shields.io/badge/Native%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#4-本地原生会话自动发现支持矩阵)

[English README](./README.en.md) · [架构蓝图](./docs/05-opensource-blueprint.md) · [参与贡献](./CONTRIBUTING.md)

<br />

![CYF 全流程真机演示动图](./docs/assets/zh/cyf-workflow-demo.gif)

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
npx cyfsh                                      # 免安装后台启动 CYF 服务并立即释放终端
cyf start                                      # 后台启动 Web 工作台与协作网关（默认 http://127.0.0.1:4780）
cyf status                                     # 查看后台运行状态、PID、运行时长与活跃分享数
cyf logs -f                                    # 查看或实时追踪后台网关日志（~/.cyf/cyf.log）
cyf restart                                    # 平滑重启后台服务（保留端口与配置）
cyf stop                                       # 平滑停止后台服务并安全刷盘退出
cyf start --host 0.0.0.0 --port 4780           # 监听局域网/Tailscale 网卡，供同内网同事或自己手机访问
cyf start --public-url https://agent.mydomain  # 预设内网穿透/公网域名，生成远程链接时自动替换域名
cyf start --foreground                         # 前台阻塞模式运行（适用于容器或本地调试）
cyf doctor                                     # 检测本机五大 Coding Agent 安装与存储目录状态
cyf ls --engine claude-code --query 退款       # 按指定引擎与关键词过滤本地历史会话
```

---

## 2. 简单使用指南（3 分钟跑通完整闭环）

### 第一步：打开 CYF 本地工作台

执行 `npx cyfsh`（或全局安装后执行 `cyf start`），用浏览器打开 **`http://127.0.0.1:4780`** 进入主人端 **CYF Studio**。

> 界面默认采用清爽护眼的浅色对话布局（类似 DeepSeek / 豆包网页版），支持在顶栏一键切换浅色/深色外观与 **`中文 / EN`** 语言。

### 第二步：挑一个会话，一键生成分享链接

1. **选会话**：在左侧会话列表点击任意本地会话（首次无历史时内置 5 条示例会话）。
2. **点分享（给同事 / 发给自己远程用）**：
   - **分享给同事**：点击右上角 **`分享给同事`**，选择同事可见范围（默认 **不让同事看历史**，也可选择 **仅看我勾选的几条** 或 **可看完整对话**）。
   - **发给自己（远程 Web 操控本地 Agent）**：点击右上角 **`发给自己`**（或在弹窗切到「发给自己（远程操控）」），自动开启完整对话记忆与工作区读写/命令全权限；填入你的 `cloudflared` / `frp` / `Tailscale` 或公网地址后，手机点开链接免填姓名直接续聊操控本地 Agent（外网自动隔离保护主控台，仅放行该加密会话）。
3. **发链接**：点击 **`生成分享链接`**，复制链接发给同事或自己的手机（也可点 **分屏预览** 同屏体验）。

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

| 1. 极简浅色双栏工作台与一键分享弹窗 | 2. 对话流按条自由勾选消息 |
| :---: | :---: |
| ![Owner Studio](./docs/assets/zh/01-owner-studio.png) | ![Cherry-Pick Mode](./docs/assets/zh/02-cherry-pick.png) |
| **3. 同事端免装极简对话界面** | **4. 实时对话记录与敏感操作一键确认** |
| ![Guest Portal](./docs/assets/zh/03-guest-portal.png) | ![Live Watchtower](./docs/assets/zh/04-live-watchtower.png) |

<div align="center">

**5. 一键结束分享与讨论总结回流卡（`<cyf-handoff>`）**

![Kill Switch & Merge-Back Handoff](./docs/assets/zh/05-merge-handoff.png)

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
