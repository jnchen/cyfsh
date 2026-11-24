# Sideport 开源旗舰蓝图：五引擎本地原生会话发现、高标准技术栈与模块化架构规范

> **定位声明**：面向 GitHub 数万 Star 级开发者工具定位，确立 **Sideport**（*"Open an ephemeral, zero-trust collaboration sideport into your local Coding Agent sessions"*）的**首发五大引擎本地原生会话发现协议**、**全栈严格类型化技术栈选型**、**六大正交子包拆分**与**工程美学 UI 设计系统**。

---

## 一、 为什么“本地原生会话自动发现”是破局获客的第一前提？

如果一款协作工具要求开发者“必须先在我们的包装器里重开一个会话才能分享”，它的留存率注定趋近于零。真实场景是：开发者已经在终端或 IDE 里使用 **Claude Code**、**Codex**、**OpenCode**、**Dsh (DeepSeek Harness)** 或 **CodeBuddy** 写了 30 轮 PRD 或接口方案，临时需要拉产品/前后端同事进来对齐。

因此，**零侵入本地原生会话发现（Zero-Wrapper Native Session Discovery）** 是 Sideport 的第一核心前提：用户只需运行一行 `npx sideport`（或启动常驻守护进程），系统在 **100ms 内自动扫描并索引本机五大 Coding Agent 的磁盘历史与活跃会话**，按工作区（Workspace）聚合时间线，点选任意已有会话即可秒开受控临时侧门（Sideport）。

### 首发五大引擎本地存储与运行时接入精确映射表

| 引擎标识 | 厂商/生态 | 本地原生会话发现路径与存储格式（Discovery Scanner） | 受控影子会话派生与隔离协议（Runtime Adapter） |
| :--- | :--- | :--- | :--- |
| **`claude-code`** | Anthropic | `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl`<br>（路径将 `/:\` 归一化编码为 `-`，逐行存储 `user`/`assistant`/`tool_use`/`thinking` 事件帧） | `claude -p --input-format stream-json --output-format stream-json`；模式 C 调 `--resume <id> --fork-session`；强制附加 `--strict-mcp-config` 与受管 `PreToolUse` (`Exit Code 2` Fail-Closed) |
| **`codex`** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`（默认 `~/.codex/sessions/...`）<br>（含 `session_meta` 头帧记录 `cwd`、`git.branch` 与 `response_item` 对话流） | `codex app-server` JSON-RPC 2.0 over `stdio`；模式 A/B 调 `thread/start(ephemeral: true)`，模式 C 调 `thread/fork`（规避 `-32600` 单写锁冲突），锁定 `sandbox: "read-only"` |
| **`opencode`** | SST / OpenCode | SQLite 数据库 `~/.local/share/opencode/opencode.db`（Windows 兼容 `%LOCALAPPDATA%\opencode\opencode.db` 及旧版 JSON 存储回退）<br>（解析 `project`、`session`、`message`、`part` 四表关系图） | 原生对接 `opencode serve` OpenAPI 3.1 + SSE `/event`（支持 `POST /session/{id}/fork` 指定精确 `messageID` 分叉）或 `opencode acp` 标准 JSON-RPC `session/request_permission` |
| **`dsh`** | DeepSeek AI<br>*(DeepSeek Harness)* | `$DSH_HOME/sessions/`（默认 `~/.dsh/sessions/`）<br>（支持 `@deepseek-ai/dsh-session-persistence-jsonl` 原生 JSONL / Zstd 压缩帧解压读取，以及 `@deepseek-ai/dsh-storage-sqlite` `data.db` / JSON 后端） | 原生驱动 `dsh --profile acp`（标准 ACP stdio）或 `dsh --profile sdk`（JSON-RPC stdio），并通过 **`dsh --patch <sideport-guard.yaml>`** 动态叠加 Cordis 只读沙箱插件层，零污染主人默认 Profile |
| **`codebuddy`** | 腾讯云<br>*(CodeBuddy Code)* | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<session-id>.jsonl`（默认 `~/.codebuddy/projects/...`）<br>（Append-only JSONL 会话轨迹与工具调用帧） | 驱动 `codebuddy --serve --strict-mcp-config --no-session-persistence`（纯内存无痕分支 + 强制忽略本地 `.mcp.json` 私有配置 + `PreToolUse` 钩子阻断） |

---

## 二、 面向 GitHub 数万 Star 的技术栈选型与理由

为同时实现 **“全球开发者 3 秒零门槛体验（`npx sideport`）”**、**“五大 TypeScript 原生 Agent SDK/Cordis 生态无缝同构”**、**“Windows / macOS / Linux 零 C++ 编译报错”** 以及 **“极低社区贡献门槛”**，选定以下黄金工程栈：

1. **核心语言与工程体系**：**TypeScript 5.8（开启 `strict` + `noUncheckedIndexedAccess`）+ `pnpm` Workspaces Monorepo**。
2. **运行时与零原生依赖 SQLite**：**Node.js >= 22.5 原生内置 `node:sqlite` (`DatabaseSync`)** + 纯 JS `fzstd`（解压 Dsh Zstd 帧）。彻底告别 `better-sqlite3` / `node-gyp` 在不同操作系统上的编译失败痛点，开箱即读 `opencode.db`、`dsh` SQLite 并驱动本地 SHA-256 哈希链审计库 `sideport-audit.db`。
3. **高性能网关控制面**：**`Hono` + `@hono/node-server` + 原生 Web Streams SSE + `Zod`**。包体极轻、路由延迟微秒级，前后端共享 `@sideport/protocol` 单一事实源（Single Source of Truth）。
4. **高质感前端工作台与访客端**：**`React 19` + `Vite 6` + `Tailwind CSS v4` + `@phosphor-icons/react` + `Motion (motion/react)`**。构建后静态产物可由网关单端口一体化托管（默认 `127.0.0.1:4780`），一条命令同时拉起本地 Studio 与临时访客入口。

---

## 三、 六大高内聚低耦合模块拆分规范

```text
sideport/
├── packages/
│   ├── protocol/      # @sideport/protocol  — 零副作用契约层：五大引擎枚举、双层上下文 Schema、审计哈希链与 API DTO
│   ├── discovery/     # @sideport/discovery — 本地原生会话发现引擎：5 大 Scanner + 路径反解码 + 敏感凭证脱敏摘要器
│   ├── adapters/      # @sideport/adapters  — 五引擎运行时驱动器：ACP / Stream-JSON / App-Server / Cordis Patch / Fail-Closed Hook 生成器
│   ├── gateway/       # @sideport/gateway   — 核心安全网关：Fragment 票据交换、双层裁剪器、Permission Broker、node:sqlite 哈希链审计台账
│   └── cli/           # @sideport/cli       — 命令行入口：`sideport start` / `sideport ls` / `sideport doctor`
└── apps/
    └── web/           # @sideport/web       — 双角色界面：Owner Studio（发现 · 裁剪 · Live Watchtower · Merge-Back）+ Guest Portal（免装受限交互页）
```

### 代码风格硬性红线（Code Craftsmanship Standards）
- **零 `any` 容忍**：跨边界 JSONL / SQLite / HTTP 输入一律经 `Zod` 或类型守卫窄化校验；
- **纯函数优先与依赖注入**：所有 Scanner 与 Adapter 均支持注入自定义 `rootDir` / `env`，确保单测 100% 在隔离沙箱 Fixture 中可确定性重放，绝不在测试中触碰宿主机真实隐私文件；
- **安全默认闭锁（Fail-Closed by Default）**：任何未知上下文模式默认退化为 0 历史暴露；任何未显式匹配的灰区/高危工具请求默认拒绝或挂起等待主人审批。

---

## 四、 UI 页面高标准工程美学规范（Anti-Slop Design System）

严格对齐 Linear / Zed / Raycast 级开发者工具质感，拒绝廉价 AI 模板感：
1. **克制高对比色板（Theme & Accent Lock）**：采用深邃石墨暗色主工作台（`zinc-950` / `zinc-900` 层级发丝线分割，禁用泛滥紫色发光渐变与廉价毛玻璃堆砌），搭配单一高辨识度语义主色 **Emerald（安全受控态）** 与 **Amber/Rose（待审批/拦截告警态）**；访客端支持清爽高可读对焦布局，全站对比度严格达标 WCAG AA。
2. **字体与排版纪律**：界面采用干净无衬线 UI 字体搭配等宽工程字体（`JetBrains Mono` / `Geist Mono`）呈现 Session ID、路径、SHA-256 审计哈希与 Diff 代码块；全站零 Emoji，统一采用 `@phosphor-icons/react` 线性/双色图标体系。
3. **三大核心交互视图**：
   - **Native Session Explorer（左侧 + 中栏）**：五大引擎健康状态灯、按项目折叠的原生会话列表、时间线逐条消息预览与一键勾选（Cherry-pick）；
   - **Share Composer & Live Watchtower（右侧双模切换）**：可视化切换模式 A/B/C/D、实时编辑《脱敏需求规格胶囊》、一键复制 `#secret` 短效链接；分享激活后无缝切换为 **Live Watchtower**，同屏展示访客对话、**仅主人可见的 Agent 内部思考链**、实时审批按钮（Allow Once / Reject）、场外暗语（Owner Whisper）、`<500ms` Kill Switch 与哈希链校验徽章；
   - **Colleague Ephemeral Portal（`/#/s/:shareId#<secret>`）**：同事点开即用的极简零干扰对话舱，顶部清晰展示议题卡片、主人署名与剩余轮次配额，支持一键建议提问与优雅结单回执。
