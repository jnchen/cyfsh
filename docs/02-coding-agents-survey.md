# 国内外主流 Coding Agent 会话共享与受控协作能力全景调研

> **调研定位**：面向“**主人（Host）将 Coding Agent 某活跃会话生成临时入口分享给同事（Guest）直接交互（可选透出部分历史或隐藏历史）、主人保留完整审计权与随时关闭及成果回流权**”的目标场景，对国内外主流 Coding Agent 进行客观、实证的技术与产品能力拆解。
>
> **核心评估红线（架构契约对齐）**：
> 1. **双层历史解耦视角**：严格区分 **【维度 A：访客 UI 可见历史（Guest UI Visibility）】**（访客打开页面能看到多少过往对话与代码变更）与 **【维度 B：Agent 底层运行时注入上下文（Agent Runtime Context）】**（Agent 响应访客提问时，底层模型 Prompt 是否携带主人的前序上下文或摘要）。
> 2. **五大核心技术指标贯穿**：全量考核 **上下文裁剪能力**、**多租户并发隔离**、**高危工具拦截**、**实时/事后审计**、**一键吊销与成果回流（Merge/Summary）**。
> 3. **能力定性分级**：严格区分 `✅ 原生支持`、`🔧 可通过 CLI/SDK/ACP 二开实现`、`👁️ 仅支持静态只读链接`、`❌ 不支持`，杜绝臆造未发布特性。

---

## 目录

1. [全景横向对比总表（七大维度 × 双层上下文契约）](#一全景横向对比总表七大维度--双层上下文契约)
2. [海外主流 Coding Agent 深度剖析](#二海外主流-coding-agent-深度剖析)
   - [2.1 Claude Code (Anthropic)](#21-claude-code-anthropic)
   - [2.2 OpenAI Codex (Codex CLI & Codex Cloud)](#22-openai-codex-codex-cli--codex-cloud)
   - [2.3 Cursor](#23-cursor)
   - [2.4 Zed AI & ACP 生态](#24-zed-ai--acp-生态)
   - [2.5 OpenCode](#25-opencode)
   - [2.6 Sourcegraph Amp](#26-sourcegraph-amp)
   - [2.7 Cognition Devin](#27-cognition-devin)
   - [2.8 其他海外代表（GitHub Copilot / Cline & Roo Code / Windsurf）](#28-其他海外代表github-copilot--cline--roo-code--windsurf)
3. [国内主流 Coding Agent 深度剖析](#三国内主流-coding-agent-深度剖析)
   - [3.1 通义灵码 / Qwen Code (阿里云)](#31-通义灵码--qwen-code-阿里云)
   - [3.2 CodeBuddy / CodeBuddy Code CLI (腾讯云)](#32-codebuddy--codebuddy-code-cli-腾讯云)
   - [3.3 Trae (字节跳动)](#33-trae-字节跳动)
   - [3.4 Kimi Code CLI (月之暗面)](#34-kimi-code-cli-月之暗面)
   - [3.5 文心快码 Baidu Comate / 智谱 AutoGLM & CodeGeeX](#35-文心快码-baidu-comate--智谱-autoglm--codegeex)
4. [五大核心指标跨产品机制对标矩阵](#四五大核心指标跨产品机制对标矩阵)
5. [核心差距洞察（Market Gap Conclusion）与自研底座选型建议](#五核心差距洞察market-gap-conclusion与自研底座选型建议)

---

## 一、全景横向对比总表（七大维度 × 双层上下文契约）

图例说明：
- `✅ 原生支持`：产品开箱即提供对应的 UI、命令或企业级管控能力。
- `🔧 二开可扩展`：产品本身无现成受控访客 UI，但开放了 Headless Server、SDK、JSON-RPC、ACP 或 Hooks 原语，可在外层封装网关实现。
- `👁️ 静态只读`：仅支持生成网页快照供他人浏览，访客无法在原环境上继续驱动 Agent 交互（或仅能克隆配置到访客自己的本地环境）。
- `❌ 不支持`：架构封闭（如强绑定单机 IDE 本地状态），无官方开放接口支撑该能力。

### 1.1 海外主流产品对比矩阵

| 产品名称 | 1. 会话分享形态 | 2. 历史裁剪与可见性控制<br>*(区分 UI 可见 vs 运行时上下文)* | 3. 访客直接交互与并发隔离 | 4. Session Fork / Resume 与回流 | 5. 开放协议<br>*(ACP / SDK / HTTP)* | 6. Hooks 权限管控与高危拦截 | 7. 审计与一键吊销能力 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Claude Code**<br>*(Anthropic)* | `❌ 不支持访客分享`<br>（`/remote-control` 仅限单主人跨端自控） | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（需外层重写 JSONL 或 SDK 摘要注入；原生 Fork 全量继承） | `🔧 二开可扩展`<br>（需基于 Agent SDK + Worktree/容器自行隔离访客会话） | `✅ 原生支持` Fork/Resume<br>（`--fork-session`、`/branch`、`--teleport`；无原生回流 Merge，需二开 Summary） | `✅ 原生支持`<br>Claude Agent SDK (TS/Py)、CLI `--output-format stream-json`、社区 `claude-code-acp` | `✅ 原生支持`（标杆级）<br>`UserPromptSubmit`、`PreToolUse`（`Exit 2` 确定性硬阻断 + `stderr` 反馈） | **审计**：`🔧` `PostToolUse` + OTEL + 本地 JSONL<br>**吊销**：`🔧` 杀掉子进程/吊销网关 Token |
| **OpenAI Codex**<br>*(CLI & Cloud)* | **Cloud**：`👁️ 静态只读`/克隆<br>**CLI**：`🔧 二开可扩展` | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（`thread/fork` 支持按 `lastTurnId` 截断前序，但不支持跳过中间敏感轮次） | `🔧 二开可扩展`<br>（注意 `thread/resume` 存在单写锁 `-32600`，多访客必须走 `thread/fork`） | `✅ 原生支持` Fork/Resume<br>（JSON-RPC `thread/resume`、`thread/fork`；回流需二开） | `✅ 原生支持`<br>`codex app-server` (JSON-RPC 2.0 over stdio/WS)、`@openai/codex-sdk` | `✅ 原生支持` OS 内核沙箱<br>macOS Seatbelt / Linux Landlock + Approval Policy（`read-only` / `on-request`） | **审计**：`🔧` JSON-RPC 事件流落盘<br>**吊销**：`🔧` 关闭 RPC 连接/归档 Thread |
| **Cursor** | `✅ 原生支持` 团队项目级协同<br>`❌ 不支持` 免许可外部轻量访客单会话入口 | **UI 可见**：`❌ 不支持` 局部裁剪<br>**运行时上下文**：`❌ 不支持` 对协作者隐藏底层历史 | `⚠️ 受限支持`<br>（Multiplayer Projects & Background Agents 要求团队席位与重客户端/云端仓库权限） | `⚠️ 部分支持`<br>（支持 Checkpoint 回退与 Background Agent 分支，无开放编程级 Fork API） | `❌ 封闭为主`<br>（提供 Cloud Background Agent API，但核心桌面端无本地开放 ACP/HTTP Server） | `✅ 原生支持`<br>`.cursor/hooks.json`（`beforeShellExecution`、`beforeReadFile` 等 JSON 裁决） | **审计**：`✅` 企业版后台统计与 Hook 日志<br>**吊销**：`⚠️` 仅限移除团队项目成员权限 |
| **Zed AI**<br>*(含 ACP 生态)* | `✅ 原生支持` Channel 内多人共享 Agent Thread | **UI 可见**：`❌ 不支持`（进入 Channel 即见全量共享 Thread）<br>**运行时上下文**：`❌ 不支持` 双层分离 | `✅ 原生支持` 团队实时协同<br>（需安装 Zed 登录并加入 Channel，结合 Git Worktree 隔离） | `✅ 原生支持`<br>（支持 Thread Fork 分支探索与 Worktree 级并发） | `✅ 原生支持`（协议发起者）<br>发起 **ACP** 标准（JSON-RPC 2.0 over stdio），原生桥接多外部 Agent | `⚠️ 依赖后端 Agent`<br>Zed 提供工具审批弹窗，确定性拦截依赖后端 Agent（如 Claude/Qwen Hooks） | **审计**：`⚠️` 客户端本地轨迹为主<br>**吊销**：`✅` 移出 Channel / 停止共享状态 |
| **OpenCode** | `👁️ 静态只读`（`/share` 生成 `opncd.ai/s/<id>`）<br>`🔧 二开可扩展` 交互式分享 | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（原生 `/share` 全量公开；通过 SDK 可自由组装新 Session 上下文） | `🔧 二开可扩展`<br>（原生 `opencode serve` 支持多 Session 并发与 HTTP API 驱动） | `✅ 原生支持`<br>（REST API 支持 Session 恢复、消息级 Revert 与 Fork 派生子会话） | `✅ 原生支持`（最开放底座）<br>`opencode serve` (OpenAPI 3.1 + SSE `/event`)、`@opencode-ai/sdk`、`opencode acp` | `✅ 原生支持`<br>细粒度 Permission 配置（`bash`/`edit`/`webfetch` 支持 `ask`/`allow`/`deny`）与插件钩子 | **审计**：`✅` 全量 SSE 事件流与服务端存储<br>**吊销**：`✅` `/unshare` (`DELETE /session/:id/share`) |
| **Sourcegraph Amp** | `✅ 原生支持` 四级可见性<br>*(Private / Unlisted / Workspace / Group)* | **UI 可见**：`❌ 不支持` 局部隐藏（可见即全量 Thread）<br>**运行时上下文**：`❌ 不支持` 隐藏前序仅透摘要 | `✅ 原生支持`<br>（Workspace 成员可在共享 Thread 与远程 **Orbs** 沙箱上接力协作） | `✅ 原生支持`<br>（支持 Thread Forking 派生新分支，删除 Thread 联动销毁专属 Orb） | `⚠️ 半开放`<br>支持 CLI 与多 IDE 插件同步云端 `ampcode.com`，非自托管通用网关定位 | `✅ 原生支持`<br>Workspace 级策略、Shared Runner 密钥隔离（绝不暴露个人密钥）与工具权限规则 | **审计**：`✅` 企业级合规审计（Admin 访问私有 Thread 亦强留痕）<br>**吊销**：`✅` 秒级切回 Private 或删 Thread |
| **Cognition Devin** | `✅ 原生支持` 会话级 ACL<br>*(个人 / 用户组 / 全组织 + Slack/Teams)* | **UI 可见**：`❌ 不支持` 局部脱敏（授权后见完整时间线与沙箱）<br>**运行时上下文**：`❌ 不支持` 双层分离 | `✅ 原生支持`<br>（Slack 线程内自动拦截未授权同事指令并弹出一键申请授权；支持 Child Sessions） | `✅ 原生支持`<br>（支持 Snapshot 恢复与 Child Sessions 父子层级编排） | `✅ 原生支持` 云端 API<br>Devin Enterprise v3 REST API（会话编排、消息收发、状态订阅） | `✅ 原生支持`<br>全隔离云端 VM 沙箱 + 组织级 Secrets 访问控制 + Slack 发言人身份鉴权 | **审计**：`✅` 企业级 Audit Logs API（支持按 `origins` 过滤追溯）<br>**吊销**：`✅` 会话 ACL 实时收回与终止 VM |
| **GitHub Copilot Agent / Cline / Windsurf** | **Copilot**：`✅` PR/Issue 异步协同<br>**Cline / Windsurf**：`❌` 本地单机为主 | **UI 可见**：`❌ 不支持`<br>**运行时上下文**：`❌ 不支持` | **Copilot**：围绕 PR 评论交互（需仓库权限）<br>**Cline / Windsurf**：`❌ 不支持` 外部访客接入本地插件 | **Copilot**：支持跨端 Session 续跑<br>**Cline / Windsurf**：支持本地 Checkpoint 回滚 | **Copilot**：GitHub API / Extensions<br>**Cline / Windsurf**：`❌` 缺乏官方 Headless 服务端协议 | **Copilot**：GitHub Actions 沙箱与仓库权限<br>**Cline**：本地 Auto-approve 白名单<br>**Windsurf**：Cascade 命令黑白名单 | **Copilot**：`✅` GitHub Enterprise 审计日志<br>**Cline / Windsurf**：仅本地记录或企业统计 |

### 1.2 国内主流产品对比矩阵

| 产品名称 | 1. 会话分享形态 | 2. 历史裁剪与可见性控制<br>*(区分 UI 可见 vs 运行时上下文)* | 3. 访客直接交互与并发隔离 | 4. Session Fork / Resume 与回流 | 5. 开放协议<br>*(ACP / SDK / HTTP)* | 6. Hooks 权限管控与高危拦截 | 7. 审计与一键吊销能力 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **通义灵码 / Qwen Code**<br>*(阿里云)* | **IDE**：会话导出文件为主<br>**Qwen Code CLI**：`🔧 二开可扩展` | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（需在 ACP/Headless 网关层构造裁剪上下文） | `🔧 二开可扩展`<br>（可通过多实例 `qwen --acp` + Worktree/容器实现多访客隔离） | `✅ 原生支持` Resume<br>（CLI 支持会话持久化恢复与导出；Fork 需拷贝/裁剪会话记录二开） | `✅ 原生支持`<br>`qwen --acp` 原生 ACP 协议、Headless 非交互模式、MCP 支持 | `✅ 原生支持`<br>`~/.qwen/settings.json`（`PreToolUse` / `PostToolUse`，支持 `Exit 2` 或 `permissionDecision: "deny"`，TUI 与 ACP 统一生效） | **审计**：`✅` 阿里云企业后台审计 + `PostToolUse` 脚本<br>**吊销**：`🔧` 网关层断开 ACP 进程 |
| **CodeBuddy / CLI**<br>*(腾讯云)* | **IDE**：企业项目内协同为主<br>**CLI**：`🔧 二开可扩展`（具备极强无状态服务化参数） | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（可结合 `--no-session-persistence` 按需注入脱敏上下文） | `🔧 二开可扩展`<br>（`codebuddy --serve` 配合 `--no-session-persistence` 天然适合隔离临时访客态） | `✅ 原生支持`<br>（支持加载既有 Session 只读底座并开启无落盘内存态分支交互） | `✅ 原生支持`<br>`codebuddy --serve` 服务模式、ACP/SDK 集成、`--strict-mcp-config` 严格模式 | `✅ 原生支持`（极为丰富）<br>**27+ 生命周期 Hooks** + `--strict-mcp-config`（强制忽略本地非受信 `.mcp.json`） | **审计**：`✅` 政企等保合规审计与私有化日志<br>**吊销**：`🔧` 销毁临时无持久化服务实例 |
| **Trae**<br>*(字节跳动)* | `👁️ 静态只读` / 配置复用<br>（Share Link 分享对话回放或自定义 Agent/SOLO 配置） | **UI 可见**：`❌ 不支持`（分享链接为静态快照）<br>**运行时上下文**：`❌ 不支持` | `❌ 不支持`<br>（外部访客无法通过网页链接直接驱动主人本地 IDE 或 SOLO 沙箱继续对话） | `⚠️ 本地支持`<br>（IDE 内支持多轮回退，无外部可编程 Session Fork 接口） | `❌ 封闭为主`<br>（深度支持消费 MCP 工具，但重绑定桌面 IDE / SOLO 客户端，无无头网关协议） | `⚠️ 客户端级`<br>IDE 内置命令执行确认与安全黑名单，缺乏类似 CLI 的可编程外部阻断 Hook 体系 | **审计**：`⚠️` 企业版管理端基础统计<br>**吊销**：`✅` 撤销已发布的云端分享链接 |
| **Kimi Code CLI**<br>*(月之暗面)* | `❌ 原生不支持`<br>`🔧 二开可扩展`（依托 `kimi acp` 接入自建网关） | **UI 可见**：`🔧 二开可扩展`<br>**运行时上下文**：`🔧 二开可扩展`（需外层 ACP Client 控制注入内容） | `🔧 二开可扩展`<br>（通过 ACP 网关启动独立受限进程服务访客） | `✅ 原生支持` 本地恢复<br>（支持 CLI 会话续跑；细粒度分支与回流需外层编排） | `✅ 原生支持`<br>`kimi acp`（标准 JSON-RPC over stdio）、MCP 集成 | `⚠️ 原生支持但存在安全陷阱`<br>提供 **13 类生命周期 Hooks**，支持 `Exit 2` 阻断；但默认采用 **Fail-open** 设计（脚本异常/超时默认放行！） | **审计**：`🔧` 依赖 Hook 与 ACP 网关侧全量采集<br>**吊销**：`🔧` 网关终止 `kimi acp` 子进程 |
| **文心快码 Comate / 智谱 AutoGLM & CodeGeeX** | **Comate / CodeGeeX**：`❌` 偏重 IDE 内研发与企业空间<br>**GLM 生态**：`🔧` 协议栈完全兼容主流 CLI 底座 | **UI 可见 / 运行时上下文**：<br>原生 IDE `❌ 不支持`；通过 GLM 接入 OpenCode / Claude Code 二开 `🔧 可扩展` | **Comate**：多智能体（Zulu/Architect/UT）属单人调度多 Agent，非跨人访客共享 | **Comate / CodeGeeX**：本地历史管理<br>**GLM Coding**：复用宿主 CLI（Claude Code/OpenCode）完整 Fork 能力 | **Comate**：F2C 与企业插件体系<br>**智谱 GLM**：原生提供 **Anthropic 兼容端点** (`open.bigmodel.cn/api/anthropic`) 与 OpenAI 双栈 | **Comate**：企业版敏感文件保护与仓库规则<br>**GLM 生态**：直接复用宿主 CLI（如 Claude Code `PreToolUse`）的确定性拦截 | **审计**：`✅` Comate / CodeGeeX 私有化企业管理后台提供完备研发审计<br>**吊销**：企业后台账号权限级管控 |

---

## 二、海外主流 Coding Agent 深度剖析

### 2.1 Claude Code (Anthropic)

Claude Code 是目前终端原生 Coding Agent 的架构风向标。虽然它**原生并未提供面向外部同事的受限访客分享入口**，但其底层提供的 Session 分支原语、SDK 与确定性 Hooks 构成了业界最成熟的二开基石之一。

1. **会话分享与 `/remote-control` 的本质辨析（`❌ 不支持访客分享`）**
   - **`claude remote-control` / `/remote-control`**：允许开发者在本地终端启动会话后，通过加密中继通道从 `claude.ai/code` 网页或 Claude 手机 App 远程查看进度、输入指令和审批权限，且代码读写、`.env` 访问和工具执行均留在本地机器。
   - **关键局限**：它是严格绑定**同一主人账号（Single-Owner）**的跨设备远程遥控器，而非面向同事的多角色受限分享。若把登录态交给他人，对方将获得主人本地环境的完整控制权，毫无上下文隔离与权限降级可言。
   - **`--teleport`**：用于将云端（Claude.ai Web）会话连同上下文与分支状态“传送”拉取回本地终端继续开发，同样服务于单人跨端接力。
2. **Session Fork / Resume 与双层历史控制（`✅ 原生支持 Fork`，`🔧 裁剪需二开`）**
   - **原生分支能力**：CLI 支持 `claude --resume <session-id> --fork-session` 以及交互态 `/fork`（或 `/branch`），Claude Agent SDK 原生暴露 `forkSession: true` 参数。调用后会基于原会话生成全新的独立 `sessionId`，后续对话绝不污染主会话。
   - **双层上下文剖析**：原生 `--fork-session` 会**全量拷贝**父会话的 JSONL 上下文。若要实现“**访客 UI 零历史可见，但 Agent 运行时知晓前序背景摘要**”，必须通过外层网关读取原会话 JSONL 提炼结构化摘要，再调用 Agent SDK 启动全新子会话（通过 `systemPrompt` 或首轮隐藏上下文注入摘要），而在前端 UI 层仅渲染新子会话产生的新增 Turn。
3. **Hooks 权限管控与审计能力（`✅ 行业标杆`）**
   - Claude Code 在 `.claude/settings.json` 中提供完全确定性的生命周期钩子（即使在 Remote Control 或 SDK Fork 会话中也强制在宿主机本地触发）：
     - `UserPromptSubmit`：访客提交 Prompt 后、模型推理前触发，可用于敏感词过滤、意图审计或安全提示注入。
     - `PreToolUse`：在 `Bash`、`Edit`、`Write` 或 MCP 工具执行前触发。钩子脚本返回 **`Exit Code 2`**（或 JSON `permissionDecision: "deny"`）即可**硬性阻断**高危操作，并将 `stderr` 错误原因反馈给模型使其自动收敛行为。
     - `PostToolUse` / `SessionEnd`：天然适合采集全量工具输入输出，推送至主人实时审计看板，并在访客会话关闭时自动触发成果摘要（Summary）回流。

---

### 2.2 OpenAI Codex (Codex CLI & Codex Cloud)

OpenAI Codex 采用了清晰的“云端异步任务沙箱（Codex Cloud）”与“本地状态化协议引擎（`codex app-server`）”双轨架构。

1. **云端链接分享 vs 本地 `codex app-server` 架构**
   - **Codex Cloud**：每个任务运行在独立云端容器中，支持生成任务分享链接，但本质偏向**结果审阅与静态快照/环境克隆**，不支持外部同事以受限权限实时连入主人的本地未提交工作区对话。
   - **`codex app-server`（`✅ 原生 JSON-RPC 2.0 引擎`）**：Codex CLI 与官方 IDE 插件底层统一由常驻进程 `codex app-server` 驱动，围绕 `Thread`（持久化会话）、`Turn`（单轮交互）、`Item`（消息/命令/Diff 原子块）三级模型建模，支持通过 `stdio` 或 WebSocket (`--listen ws://`) 暴露标准 JSON-RPC 2.0 接口，并提供 `@openai/codex-sdk`。
2. **并发锁机制与 `thread/fork` 截断能力（`✅ 原生支持`）**
   - **单写锁限制**：在 `codex app-server` 中调用 `thread/resume` 恢复活跃会话时，若主人的 TUI 或 IDE 仍持有该 Thread，会触发 `-32600 ("already has an active writer")` 互斥错误。这从底层证明**绝不能让主人与访客共用同一个活跃 Thread**。
   - **`thread/fork` 分支隔离**：原生提供 `thread/fork` RPC 方法，支持传入 `lastTurnId` 将历史截断至指定轮次并派生出全新 `threadId`。这为“多访客并发隔离”提供了原生原语，但若需剔除第 1~N 轮中的某几条敏感对话（而非简单前缀截断），仍需网关层新建 Thread 并注入精选摘要。
3. **OS 内核级强制沙箱与审批策略（`✅ 原生支持`）**
   - 区别于单纯依赖应用层拦截的产品，Codex CLI 直接调用操作系统内核原语强制隔离工具子进程：macOS 上使用 **Apple Seatbelt (`sandbox-exec`)**，Linux 上使用 **Landlock + seccomp/bubblewrap**。
   - 原生提供三级沙箱边界（`read-only`、`workspace-write`、`danger-full-access`）与审批策略（`on-request`、`never` 等）。在临时访客场景下，网关可直接以 **`sandbox: "read-only"` + `approval: "never"`** 拉起访客 Fork 分支，从操作系统内核层彻底锁死任何文件篡改、越权目录读取与外网泄露风险。

---

### 2.3 Cursor

Cursor 是桌面端 AI Native IDE 的领跑者，近期大力补齐了 Hooks 安全治理与团队协作能力，但其重客户端基因决定了它在“轻量外部临时访客”场景存在天然壁垒。

1. **Multiplayer Projects 与 Background Agents 的协作边界**
   - Cursor 推出的 Multiplayer/Shared Workspaces 与云端 Background Agents 支持同一企业/团队组织内的成员共享项目上下文、团队规则（Rules）并协同驱动后台 Agent 提交 PR。
   - **核心短板（`❌ 不支持轻量外部访客局部入口`）**：所有协作者必须拥有团队订阅席位（Seat License）及完整项目级访问权限。如果主人只是想让不写代码的业务方/产品经理，或者跨部门无仓库权限的同事进来对某个局部需求跟 Agent 聊几句，Cursor 无法生成一个免装 IDE、仅绑定局部裁剪会话的轻量 Web 链接。
2. **`.cursor/hooks.json` 权限管控体系（`✅ 原生支持`）**
   - Cursor 原生支持项目级 `.cursor/hooks.json`、用户级 `~/.cursor/hooks.json` 与企业级强制策略三级合并（高层级 `deny` 一票否决）。
   - 提供 `beforeShellExecution`、`beforeReadFile`、`afterFileEdit`、`beforeMCPExecution` 等精细钩子，通过 `stdio` JSON 通信返回 `{"permission": "allow" | "deny", "agentMessage": "..."}`。其中 **`beforeReadFile`** 极具参考价值——它甚至能拦截 Agent 读取 `.env` 或密钥文件的尝试，防止访客通过 Prompt 诱导 Agent 吐出本地机密。

---

### 2.4 Zed AI & ACP 生态

Zed 是将多人实时协作（CRDT）深植于编辑器内核的代表，也是开放协议 **ACP（Agent Client Protocol）** 的缔造者。

1. **Multiplayer Channels 与 Shared Agent Threads（`✅ 团队重度协作原生支持`）**
   - Zed 原生提供持久化的频道房间（Channels）。当开发者在 Channel 内工作时，不仅代码缓冲区与光标实时同步，还可以共享 **Agent Threads**——频道内成员可以实时围观 Agent 的推理轨迹、工具调用与 Diff 变更，并支持结合 **Git Worktrees** 并行运行和 Fork 多个独立的 Agent Thread。
   - **双层可见性短板（`❌ 不支持双层分离`）**：Zed 的共享以整个项目房间和完整 Thread 为粒度。一旦邀请同事进入 Channel 查看 Shared Thread，前序对话与关联工作区文件对其完全透明，无法做到“只暴露局部几轮且免安装 Zed 客户端”。
2. **ACP（Agent Client Protocol）开放生态贡献（`✅ 核心协议标准`）**
   - Zed 发起的 **ACP** 扮演了“AI Agent 领域的 LSP”角色：基于 **JSON-RPC 2.0 over `stdio`**（或流式传输），将会话生命周期（`session/new`、`session/load`、`session/prompt`、`session/cancel`）、流式消息增量与工具权限请求（`session/request_permission`）彻底标准化。
   - 目前 **Claude Code (`claude-code-acp`)、Google `gemini-cli`、OpenCode (`opencode acp`)、Qwen Code (`qwen --acp`)、Kimi Code (`kimi acp`)** 均已接入 ACP 生态。这意味着自研受控临时分享网关若采用 ACP 作为后端驱动适配器协议，即可实现“一套网关无缝切换国内外多种底层 Coding Agent”。

---

### 2.5 OpenCode

OpenCode 是开源终端/桌面端 Coding Agent 中**前后端解耦最彻底、API 化程度最高**的产品，是评估自研二开底座的极佳参照物。

1. **`/share` 与 `/unshare` 的真实能力边界（`👁️ 原生仅静态只读快照`）**
   - OpenCode 内置 `/share` 命令，可将当前会话一键同步至云端并生成公开链接（如 `opncd.ai/s/<share-id>`），同时支持 `/unshare`（底层对应 `DELETE /session/:id/share`）随时一键吊销并删除公网数据。
   - **关键客观结论**：原生 `/share` 生成的是**纯静态只读网页快照**，且默认全量上传当前 Session 消息记录。访客打开链接只能阅读历史对话和代码片段，**无法在网页中直接输入指令与主人后台的 Agent 继续交互**，也无法在 `/share` 时勾选只透出某几条消息。
2. **`opencode serve` 与 `@opencode-ai/sdk`：极佳的自建二开底座（`✅ 强开放架构`）**
   - 不同于把状态锁死在 TUI 里的工具，运行 `opencode serve` 即可启动无头 HTTP 服务端，完整暴露 **OpenAPI 3.1 规范 REST 接口**与全局 **SSE 实时事件流（`/event`）**，并配有官方类型安全 SDK `@opencode-ai/sdk` 及 `opencode acp`。
   - 依托其原生多 Session 管理、Session Fork/Revert 接口以及细粒度 Permission 规则（可将 `bash`、`edit`、`webfetch` 设为 `deny` 或通过 API 回调审批），研发团队只需在 `opencode serve` 前置一层轻量 Web 反向代理与鉴权网关，即可低成本实现“双层上下文裁剪 + 访客受限 Web 对话 + 主人 SSE 实时监控与一键熔断”。

---

### 2.6 Sourcegraph Amp

从 Sourcegraph 独立孵化的 **Amp** 将 **Thread（会话线程）** 提升为一等公民，是目前海外产品中在“云端持久化会话共享 + 远程沙箱协同”方向走得最深的产品之一。

1. **四级可见性模型与 Orbs 远程沙箱协同（`✅ 原生支持`）**
   - Amp 会话实时同步至 `ampcode.com`，提供四级精细可见性控制：**Private**（仅自己可见，但企业 Admin 可带审计留痕查阅）、**Public / Unlisted Link**（持链接可访问）、**Workspace-Shared**（工作区全员可见可检索）、**Group**（特定团队组可见）。
   - **Orbs（专属远程机器）**：Amp 可为每个 Thread 分配独立的远程云端沙箱机器（Orb）或复用团队共享构建机（Shared Runners，自动隔离个人隐私密钥，仅挂载项目共享密钥）。团队成员不仅能阅读共享 Thread，还能在权限允许下围绕同一 Thread / Orb 接力调试，或通过 **Thread Forking** 从任意节点分叉出独立子线程探索新方案。删除 Thread 时会自动销毁绑定的 Orb 数据。
2. **距离“受控临时访客分享”的最后一公里差距**
   - 尽管 Amp 堪称行业多人 Thread 协作标杆，但它的可见性开关依然是**整条 Thread 级别（All-or-Nothing per Thread）**的：一旦将 Thread 设为 Unlisted 或 Workspace 共享，访客看到的就是从第 1 轮开始的**完整前序历史**；它并未针对“跨角色外部临时访客（如非技术需求方）”提供**隐藏前序敏感探索过程、仅向访客暴露精简上下文卡片并在只读受限沙箱中收集需求后回流主线程**的轻量级双视图模式。

---

### 2.7 Cognition Devin

作为全自主云端 AI 软件工程师代表，Devin 在**多角色会话级权限（Per-Session ACL）、IM 频道内越权指令拦截与企业级合规审计**上提供了极高参考价值的产品范式。

1. **会话级共享与 Slack/Teams 非授权成员指令拦截（`✅ 行业最佳治理范式`）**
   - Devin 支持按会话粒度将会话共享给指定个人（Individual Users）、自定义用户组（User Groups）或全组织（Account-wide）。
   - **Slack/Teams 交互安全设计**：当主人在多人公共 Slack 频道中拉起 Devin 会话时，频道内所有人虽然能看到 Slack 消息，但**只有拥有该 Session 显式权限的成员发出的指令才会被 Devin 执行**；当未授权同事在线程内 `@Devin` 下达指令时，Devin 会**自动拦截该指令**，并向会话主人弹出一键授权申请卡片（One-click sharing prompt），主人点击批准后方可执行。
2. **Child Sessions 隔离与企业级 Audit Logs API（`✅ 原生支持`）**
   - 支持 **Child Sessions** 父子会话层级管理，在侧边栏直观缩进展示派生子任务，避免单一主会话上下文膨胀污染。
   - 提供完善的 **Enterprise v3 API** 与 **Audit Logs API**，支持按会话发起源（`origins`: `webapp`, `slack`, `teams`, `api`, `linear`, `jira`）过滤与全量合规审计导出。
   - **局限性**：Devin 是全托管重度云端 SaaS/VPC 平台，客单价与接入成本高昂，且同样缺乏“对获批访客隐藏前序敏感轮次、仅暴露脱敏视图”的 UI/Runtime 双层上下文裁剪能力。

---

### 2.8 其他海外代表（GitHub Copilot Coding Agent / Cline & Roo Code / Windsurf）

1. **GitHub Copilot Coding Agent**：采用典型的 **Issue / Draft PR 驱动异步协作范式**。开发者将 Issue 分配给 `@copilot`，Agent 在 GitHub Actions 临时隔离容器内完成编码并提交 Draft PR；团队同事通过 PR Review 评论直接驱动 Agent 迭代修改。优势是天然复用 GitHub 仓库 RBAC 权限与 Enterprise Audit Log；局限在于交互延迟高（分钟级 CI 启动），属于异步工单协作而非实时对话式临时入口，且访客必须具备 GitHub 仓库协作者权限。
2. **Cline / Roo Code（VS Code 开源插件）**：作为热门 BYOK 本地自治插件，其会话历史与文件/终端操作完全驻留在主人本地 VS Code 扩展宿主进程内。除导出 Markdown 聊天记录外，**完全不支持**外部访客网络连入交互、并发隔离或服务端钩子吊销。
3. **Windsurf（Cascade）**：同属重本地 AI IDE 形态，Cascade 虽具备强大的多文件上下文感知与命令黑白名单控制，但缺乏无头服务端协议（Headless Server / ACP Host）与面向外部访客的受控局部会话共享机制。

---

## 三、国内主流 Coding Agent 深度剖析

### 3.1 通义灵码 / Qwen Code (阿里云)

阿里云采取了“商业版通义灵码 IDE/企业版 + 开源终端智能体 **Qwen Code**”的双轮驱动路线，其中 Qwen Code 在开放协议与安全钩子上的演进尤为迅速。

1. **原生 `qwen --acp` 与 Headless 能力（`✅ 原生支持开放协议`）**
   - Qwen Code 原生内置 ACP 协议支持（执行 `qwen --acp` 即可作为标准 ACP Agent 进程由外部控制面或网关拉起驱动），同时支持非交互式 Headless 运行模式与完整的 MCP 客户端接入。
2. **`settings.json` 生命周期 Hooks 与统一拦截（`✅ 原生支持`）**
   - 在 `~/.qwen/settings.json`（或项目级配置）中高度对齐了业界主流的 `PreToolUse` 与 `PostToolUse` 钩子规范（并提供 `disableAllHooks` 全局管控开关）。
   - 当 Agent 尝试调用 `Bash` 或文件修改工具时，`PreToolUse` 通过 `stdin` 接收包含 `.tool_input` 的 JSON 载荷；钩子脚本可通过返回 `permissionDecision: "deny"` 或 **`exit 2`** 直接硬阻断危险操作，且在最新版本中已打通核心 CLI 调度器与 ACP 会话路径的一致性生效。
3. **分享与企业级审计现状**
   - 原生端侧分享仍以导出对话记录文件为主，未内置开箱即用的 Web 临时访客交互链接；但凭借 **`qwen --acp` + `PreToolUse` 确定性阻断 + 阿里云企业级知识库/合规审计后台**，它是国内最易于接入自建受控共享网关的开源/国产 CLI 引擎之一。

---

### 3.2 CodeBuddy / CodeBuddy Code CLI (腾讯云)

腾讯云推出的 CodeBuddy（含独立 IDE 与 **CodeBuddy Code CLI**）针对企业级流水线、远程沙箱与政企安全合规做了极具工程针对性的底层参数设计。

1. **天然契合“临时受控访客底座”的三大 CLI 核心参数（`✅ 极高二开匹配度`）**
   - **`codebuddy --serve`**：原生支持以无头服务化模式启动，便于作为后端引擎由上层 Web 共享网关调度。
   - **`--strict-mcp-config`（防配置投毒利器）**：强制 CodeBuddy **仅加载**通过 SDK 或 `--mcp-config` 显式传入的 MCP 服务，**彻底忽略**工作区目录、用户目录下的 `.mcp.json` 等隐式配置文件。在向访客开放局部会话时，这一参数能有效切断本地高权限私有 MCP（如生产数据库连接器、内部运维工具）被访客间接调用的通道！
   - **`--no-session-persistence`（纯内存无痕临时态）**：将会话上下文严格限制在内存中运行，禁止向本地磁盘创建或覆写会话 Transcript 文件（但允许以**只读方式**加载既有 Session 作为初始上下文底座）。这简直是为“基于主会话派生一次性访客沙箱、用完即焚不污染主会话磁盘记录”量身定制的原语！
2. **27+ 生命周期 Hooks 与政企合规审计（`✅ 原生支持`）**
   - 覆盖工具调用前后、用户输入、会话启停与环境变更等 **27+ 类细分生命周期事件**，结合腾讯云企业版的等保合规、私有化部署与研发全链路审计日志，在国产闭源商业 CLI 中具备极强的安全治理厚度。

---

### 3.3 Trae (字节跳动)

Trae 凭借流畅的 Builder 模式与高自主度的 **SOLO 模式**在开发者与泛生产力人群中普及率极高，但其架构重心高度聚焦于客户端交互体验。

1. **Builder / SOLO 模式与 Share Link 能力边界（`👁️ 静态只读 / 配置分享为主`）**
   - Trae 支持一键生成 **Share Link（分享链接）**，用于将某次对话过程、自定义 Agent（Custom Agent）配置或 SOLO 模式的任务产物分享给团队成员或社区。
   - **本质局限**：该分享链接属于**静态会话回放快照或 Agent 模板导入**。收到链接的同事要么在网页上只读浏览历史轨迹，要么点击导入在**同事自己的 Trae 客户端与本地环境**中拉起新实例，而**无法直接连入主人正在运行的会话上下文中进行受控协同问答**。
2. **封闭客户端绑定（`❌ 缺乏无头网关协议`）**
   - Trae 深度支持作为客户端连接各类 MCP Server，但自身重度绑定桌面端 IDE / SOLO 界面，未像 OpenCode、Qwen Code 或 CodeBuddy 那样对外开放本地无头 HTTP Server、可编程 Session Fork SDK 或标准 ACP 被控端模式，因此**不适合**作为自研临时会话共享系统的底层引擎。

---

### 3.4 Kimi Code CLI (月之暗面)

月之暗面推出的 **Kimi Code CLI** 紧跟开放终端生态，快速落地了 ACP 协议与多阶段 Hooks，但在安全阻断策略上有一个在架构选型时**必须高度警惕的设计细节**。

1. **`kimi acp` 开放驱动能力（`✅ 原生支持`）**
   - 原生提供 `kimi acp` 子命令，通过标准 `stdio` JSON-RPC 暴露会话创建、Prompt 流式交互与工具调用，可无缝接入 Zed 或自研 ACP 共享网关。
2. **13 类生命周期 Hooks 与 `Fail-open` 安全陷阱剖析（`⚠️ 关键风险提示`）**
   - Kimi Code CLI 支持涵盖工具执行前后、任务完成等 13 类生命周期钩子，约定退出码 `0` 为放行、`2` 为显式阻断。
   - **核心架构差异（默认 `Fail-open`）**：为了防止用户编写的自定义脚本报错卡死日常编码流程，Kimi Code CLI 的 Hook 机制默认采取 **Fail-open（故障开放/出错即放行）** 策略——一旦钩子脚本发生超时、依赖缺失崩溃或返回非 `0`/`2` 的意外退出码（如 `exit 1`），CLI **默认选择忽略错误并继续执行工具调用**！
   - **对访客共享场景的启示**：在单人自用场景下 Fail-open 提升了容错体验，但在**向不可信/半可信访客暴露会话**的安全边界上，任何钩子脚本异常导致的放行都是致命的权限逃逸漏洞。若采用 Kimi Code CLI 作为底座，**绝不能仅依赖其内置 Hook 做安全兜底**，必须在 ACP 网关层结合 OS 容器/只读挂载或强制外包一层 `trap ... exit 2` 的 Fail-closed 守护壳。

---

### 3.5 文心快码 Baidu Comate / 智谱 AutoGLM & CodeGeeX

1. **文心快码（Baidu Comate & Comate AI IDE）**
   - **核心优势**：主打 **F2C（Figma to Code 设计稿一键转高可用前端代码）** 以及 IDE 内置**多智能体协同矩阵**（内置 Architect 架构师、Plan 需求规划、Zulu 综合编码、UT 单测生成等专职智能体协同作业），企业版（含私有化专属版）提供完善的敏感文件访问保护、团队知识库与研发管理后台审计。
   - **共享局限**：其“多智能体协同”是指**单个开发者调度多个角色 Agent 干活**，而非“跨人类角色（主人与外部访客）在同一会话内受控交互”；整体形态重度绑定 IDE 与企业内部账号体系，无开放轻量外部访客会话网关。
2. **智谱 AutoGLM / CodeGeeX 与 GLM Coding 开放协议生态**
   - **CodeGeeX & AutoGLM**：CodeGeeX 深耕企业级 IDE 插件与私有化审计；AutoGLM（及开源 Open-AutoGLM）则在视觉 GUI / 终端自动化操作智能体方向独树一帜。
   - **GLM Coding Plan 对 Claude Code / OpenCode 协议栈的深度兼容（`✅ 极佳国产模型底座方案`）**：智谱没有局限于封闭客户端，而是直接在开放平台提供了**原生 Anthropic Messages 协议兼容网关**（`https://open.bigmodel.cn/api/anthropic`）及 Coding 专属 OpenAI 兼容端点（`https://open.bigmodel.cn/api/coding/paas/v4`）。这意味着国内企业在使用 **Claude Code CLI/SDK** 或 **OpenCode (`opencode serve`)** 构建自研受控临时会话分享系统时，只需配置 `ANTHROPIC_BASE_URL` 即可无缝切换至国产旗舰编码模型（如 GLM 系列），同时完整保留 Claude Code 的 `--fork-session`、`PreToolUse` Exit 2 硬阻断与 OpenCode 的全套 REST/SSE 能力，兼顾了**先进 Agent 运行时架构**与**国内数据合规/模型自主可控**。

---

## 四、五大核心指标跨产品机制对标矩阵

为严格对齐团队架构契约，下表提炼出主流代表性产品在**五大核心技术指标**上的真实水位：

| 核心评估指标 | 行业现状最高水位代表 | 现有产品的真实能力上限 | 距离我们目标场景的关键缺口 |
| :--- | :--- | :--- | :--- |
| **1. 上下文裁剪能力**<br>*(严格解耦 UI 可见 vs 运行时上下文)* | **Codex** (`thread/fork` 截断)<br>**Amp** (四级 Thread 可见性) | 仅能做到**整条会话级可见性开关**（Amp/Devin）或**按某一轮次前缀一刀切截断**（Codex `lastTurnId`），**UI 可见历史与底层模型 Prompt 1:1 强绑定**。 | **全部缺失双层解耦**：没有任何现成产品支持“访客 UI 打开是空白或仅展示主人勾选的 3 条结论，但底层 Agent 运行时持有主人前 50 轮完整架构约束摘要（且脱敏了密钥与吐槽）”。 |
| **2. 多租户并发隔离** | **Devin** (独立云 VM + Child Sessions)<br>**Codex** (`thread/fork`)<br>**CodeBuddy** (`--no-session-persistence`) | 云端重产品（Devin/Amp Orbs）每线程一机隔离但重且慢；本地引擎若直接 Resume 会撞单写锁（如 Codex `-32600`）或污染主人正在编辑的工作区。 | 本地/混合部署下，缺乏开箱即用的**“主会话无感继续工作 + 访客请求自动派生内存态/Git Worktree 只读分支会话”**轻量并发编排器。 |
| **3. 高危工具拦截** | **Claude Code** (`PreToolUse` Exit 2)<br>**Codex** (Seatbelt/Landlock)<br>**CodeBuddy** (`--strict-mcp-config`) | 单机防误操作机制已高度成熟（OS 内核沙箱、确定性 Hook 阻断、敏感文件 `beforeReadFile` 拦截、严格 MCP 白名单）。注意避坑 Kimi CLI 默认 `fail-open`。 | 现有策略均按**项目/机器静态配置**，缺乏**按会话身份动态降级（Identity-Aware Policy）**——即“主人会话允许 `Edit/Bash`，派生的访客临时会话自动强制锁定只读检索工具并屏蔽私有 MCP”。 |
| **4. 实时/事后审计** | **Devin** (v3 Audit Logs API)<br>**OpenCode** (全局 SSE `/event`)<br>**Amp** (企业强制留痕) | 企业版 SaaS 提供事后审计日志查询；OpenCode / Codex App-Server 提供实时事件流原语。 | 缺乏面向**会话主人个人视角**的轻量实时监工台——主人无法直观看到“访客正在问什么、触发了哪条越权拦截”，也无法在访客诱导越狱时实时介入代答或接管。 |
| **5. 一键吊销与成果回流**<br>*(Merge / Summary)* | **OpenCode** (`/unshare` 秒删)<br>**Devin** (ACL 实时收回) | 静态链接支持 `/unshare` 删除；重协作平台支持踢出成员或销毁容器。至于**成果回流**，目前所有产品的 Fork/Child Session 分叉后基本都是**单向失联（One-way Divergence）**。 | **行业普遍缺失闭环回流（Merge/Summary Backport）**：访客与分叉 Agent 聊完确认了需求细节或复现了 Bug 后，没有原生机制将访客分支结论一键提炼为结构化 Summary 卡片或 Patch 合并回主人的原主干会话！ |

---

## 五、核心差距洞察（Market Gap Conclusion）与自研底座选型建议

### 5.1 为什么现有市场会出现明显的“两极断层”？

纵观国内外 13+ 款主流 Coding Agent，行业在“会话共享与跨人协作”演进上呈现出极端的**两极分化格局**，中间地带几乎完全空白：

```mermaid
flowchart LR
    subgraph PoleA["极点 A：静态只读快照分享（轻量但死板）"]
        A1["OpenCode /share"]
        A2["Trae Share Link"]
        A3["CLI 导出 Markdown/HTML"]
        A_Feat["特点：免装 IDE、一键链接、随时 /unshare<br/>致命短板：纯静态死网页，访客无法追问交互，<br/>且默认全量暴露前序历史"]
    end

    subgraph Gap["🎯 黄金市场空白区（高价值自研切入点）"]
        G1["受控临时会话网关<br/>(Controlled Ephemeral Session Gateway)"]
        G_Feat["1. 双层上下文解耦（UI 按需透出/隐藏 vs 运行时注入脱敏摘要）<br/>2. 免装 IDE 轻量 Web 临时链接（带 TTL / 轮次配额）<br/>3. 身份感知只读沙箱与高危工具硬阻断（Fail-closed）<br/>4. 主人实时审计流、一键熔断吊销 + 结构化结论一键回流主会话"]
    end

    subgraph PoleB["极点 B：全量工作区重度协作（能交互但极重）"]
        B1["Zed Multiplayer Channels"]
        B2["Sourcegraph Amp Workspace/Orbs"]
        B3["Cognition Devin / Cursor Team"]
        B_Feat["特点：支持多人驱动 Agent 与共享沙箱<br/>致命短板：需团队付费席位/重客户端/仓库权限，<br/>整条 Thread 历史全透明，无局部脱敏与回流"]
    end

    PoleA -. "缺乏运行时隔离与受控交互" .-> Gap
    Gap -. "无需重度客户端与全量仓库授权" .-> PoleB
```

造成这一**市场空白（Market Gap）**的根本原因有三点：
1. **产品假设惯性（同质角色假设）**：Zed、Cursor、Amp 默认协作者是“同团队平级工程师（Peer Developers）”，认为共享就等于共享整个代码库和完整推理历史；而现实研发中大量高频协作发生在**跨职能边界**（工程师向产品经理确认边缘逻辑、向 QA 同事提供临时排障入口、向跨部门接口人对齐协议），访客既没有也不应该拥有 IDE 环境、代码写权限以及工程师此前探索试错的私密上下文。
2. **UI 渲染层与模型上下文层的耦合包袱**：几乎所有现有 Agent 都直接拿底层持久化的 `messages[]` 数组渲染前端聊天列表，导致“想让模型知道背景就不得不让访客看到历史，想对访客隐藏历史模型就会失忆”的死结。
3. **本地执行安全责任倒挂**：在单主人模式下（如 Claude `/remote-control`），工具在本地执行损坏文件由主人自己负责；一旦生成 Web 链接让外部同事直接对话，若缺乏**会话级动态权限降级（只读沙箱 + 严格 MCP 隔离 + Fail-closed Hook）**，极易演变为“通过自然语言远程代码执行（Prompt-to-RCE）”安全事故，因此通用客户端厂商普遍选择保守地只做静态快照（如 OpenCode `/share`、Trae）。

> [!IMPORTANT]
> **核心战略判断**：市面上**没有任何一款现成产品**开箱即支持“**主人勾选局部历史/隐藏历史 + 免装 IDE 轻量 Web 临时访客入口 + 受限只读沙箱直接对话 + 主人全量实时审计与一键关停回流（Summary Merge）**”。这绝非伪需求，而是现有工具受限于单层数据结构与同质开发者假设留下的**高价值差异化自研切入点**。

### 5.2 自研二开底层引擎选型梯队建议

虽然没有开箱即用的成品，但我们**完全无需从零手写底层 Agent 循环与工具调度器**。基于本次深度调研，推荐按以下优先级复用现有开放底座构建上层**“受控临时会话网关（Controlled Ephemeral Session Gateway）”**：

1. **第一梯队（架构最契合、控制力最强）**：
   - **OpenCode (`opencode serve` + `@opencode-ai/sdk` / `opencode acp`)**：开源、天然前后端分离（OpenAPI 3.1 + 全局 SSE `/event`）、原生多 Session 管理与细粒度 Permission 控制，支持一键接入国内外任意大模型（含智谱 GLM Coding 等），最适合快速搭建支持双层历史解耦与实时审计的自托管 Web 网关。
   - **OpenAI Codex (`codex app-server` + Seatbelt/Landlock)**：JSON-RPC 2.0 协议清晰，原生具备 `thread/fork` 分支原语与 OS 内核级 `read-only` 强制沙箱，安全性上限极高。
   - **Claude Code (Claude Agent SDK + `PreToolUse` Hooks) + 国产 GLM 兼容网关可选**：具备最强的复杂代码理解力、`forkSession: true` 分支能力与 `Exit 2` 确定性拦截钩子。
2. **第二梯队（国产化与政企合规首选底座）**：
   - **CodeBuddy CLI (`codebuddy --serve --strict-mcp-config --no-session-persistence`)**：无状态内存会话与严格 MCP 隔离参数与临时访客沙箱诉求高度同构，适合政企私有化环境。
   - **Qwen Code (`qwen --acp` + `settings.json` Hooks)**：开源且原生支持标准 ACP 协议与 `PreToolUse` 确定性阻断，适合基于统一 ACP 协议层构建多引擎兼容网关（若同步接入 `kimi acp`，务必在网关侧补齐 Fail-closed 强拦截层）。
3. **不建议作为底座的产品**：
   - **Cursor / Trae / Windsurf / Cline**：重度耦合桌面 GUI 客户端状态，缺乏官方开放的无头多会话服务端协议，强行逆向或 UI 自动化包装会导致极高的维护脆弱性与并发锁冲突。
