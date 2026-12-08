<div align="center">

# CYF · Chat Yourself

**Chat Yourself — 别再当 AI 的人肉传话筒了。**

*一行 `npx cyfsh`，把本地 Claude Code / Codex / OpenCode / Dsh / CodeBuddy 会话变成**临时网页链接**：<br/>发给同事自己跟 AI 对齐细节，或发给自己用手机远程操控本地 Agent —— 全程实时审计，聊完一键关停回流。*

[![npm version](https://img.shields.io/npm/v/cyfsh?color=2563eb&label=npm%20cyfsh)](https://www.npmjs.com/package/cyfsh)
[![Website](https://img.shields.io/badge/web-cyf.sh-2563eb.svg)](https://cyf.sh)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(zero%20native%20deps)-0f172a.svg)](#1-一秒上手安装与启动)
[![i18n](https://img.shields.io/badge/UI-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%7C%20English-2563eb.svg)](./README.en.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)

[English README](./README.en.md) · [架构蓝图](./docs/05-opensource-blueprint.md) · [机制与竞品深度调研](./docs/REPORT.md) · [参与贡献](./CONTRIBUTING.md)

<br />

### ⚡ 15 秒看懂全流程（无需安装客户端 · 自动抓取内网 IP · 点开链接直接开聊）

![CYF 同事协作与实时审计全流程演示](./docs/assets/zh/cyf-workflow-demo.gif)

</div>

---

## 一眼看懂：它到底解决什么痛点？

| 以前你怎么做（痛苦） | 现在用 `CYF` 怎么做（爽） |
| :--- | :--- |
| 😫 产品/前后端同事来对需求，你在飞书和终端之间**来回复制粘贴当传话筒** | 🔗 点 **`分享给同事`** 自动生成内网/穿透链接，甩给同事：**“你自己跟我的 AI 聊”** |
| 😰 直接共享终端怕泄露 `.env` 密钥和前几轮吐槽；发静态快照对方又不能追问 | 🛡️ **可选完全不看历史**（只注入脱敏背景胶囊）或**勾选某几条历史**；密钥与越权命令物理拦截 |
| 📱 离开工位想用手机继续指挥电脑上的 Claude / Codex 跑测试、改代码 | 🚀 点 **`发给自己`** 切到主人远程主控模式（支持 4 位密码锁 + 穿透域名），手机网页直接续聊操控 |
| 🤯 同事跟 AI 聊完一堆细节，你还得自己翻记录总结 | ✅ 点 **`结束分享`** 毫秒级断连，自动提炼结构化 `<cyf-handoff>` 共识清单，一键粘回主会话继续写码 |

---

## 📱 新能力：发给自己 · 手机/异地远程操控本地 Agent

除了给同事临时协作，点击顶栏 **`发给自己`** 还能直接给本地 Coding Agent 套上一层自适应网页壳：
- **完整主人权限（`TIER_3_SELF_OWNER`）**：保留完整会话记忆，放行工作区内读写代码与运行测试命令，不触发自审批卡死；
- **可选访问密码保护**：支持一键生成 4 位访问密码，手机浏览器点开输密码即进（不设密码则点开直连）；
- **主控台自动隔离保护**：通过局域网、Tailscale 或 `cloudflared` / `frp` 穿透暴露时，外网访问根路径 `/` 自动拦截，仅凭专属加密链接才能进入单个会话，绝不暴露本机全部历史。

<div align="center">

![CYF 发给自己手机远程操控演示](./docs/assets/zh/cyf-self-remote-demo.gif)

</div>

---

## 1. 一秒上手（安装与启动）

> 仅需 **Node.js `>= 22.5.0`**（基于 Node 原生内置 `node:sqlite`，Windows / macOS / Linux **零 C++ 编译依赖**）。

### 免安装直接启动（最快）

```bash
npx cyfsh
```

### 全局安装日常使用（同时注册 `cyf` 与 `cyfsh` 命令）

```bash
npm install -g cyfsh

# 启动后台服务并立即释放终端！自动输出本机主控台与局域网分享地址：
cyf start
# ✓ CYF started in background
#   Web Studio : http://127.0.0.1:4780
#   LAN Share  : http://192.168.50.144:4780
```

### 后台服务管理命令速查

| 命令 | 说明 |
| :--- | :--- |
| `cyf start` | **后台守护进程启动**（默认监听 `0.0.0.0:4780`，自动过滤 WSL/Clash 虚拟网卡抓取真实局域网 IP） |
| `cyf status` | 查看后台运行状态、PID、运行时长、局域网地址与活跃分享数 |
| `cyf logs -f` | 实时查看后台服务日志（`~/.cyf/cyf.log`） |
| `cyf restart` / `cyf stop` | 平滑重启 / 安全刷盘停止后台服务 |
| `cyf start --public-url https://...` | 绑定内网穿透或公网域名（配合 `cloudflared tunnel --url http://127.0.0.1:4780` 跨网段分享） |
| `cyf doctor` / `cyf ls` | 检查本机五大 Coding Agent 安装状态 / 在终端检索历史会话 |

### 使用 Cloudflare 临时隧道分享给外网

需要让不在同一局域网的同事访问时，可以通过 Cloudflare Quick Tunnel 临时公开 CYF。Quick Tunnel 会分配一个随机的 `trycloudflare.com` 地址，无需 Cloudflare 账号或自有域名；地址仅在隧道进程运行期间有效。

1. 安装 Cloudflare 的 `cloudflared`：
   - Windows：`winget install --id Cloudflare.cloudflared`
   - macOS：`brew install cloudflared`
   - Linux / 其他方式：参阅 [Cloudflare 下载说明](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)
2. 启动 CYF：`cyf start`，默认服务端口为 `4780`。
3. 打开 CYF 分享弹窗，勾选“同时启动 Cloudflare 临时隧道”；也可以在创建分享后，从右上角中途启动隧道。检测到 `cloudflared` 可运行时才会显示这些入口。
4. 复制生成的分享链接发给对方。结束分享时隧道会一并关闭；也可以从右上角手动停止。

#### 自定义 cloudflared 安装路径

如果 Windows 上手动下载了 `cloudflared.exe`，可以通过环境变量 `CYF_CLOUDFLARED_PATH` 指定完整文件路径或所在目录。无需修改系统 `PATH`。

PowerShell（将路径替换为实际安装位置）：

```powershell
$env:CYF_CLOUDFLARED_PATH = 'D:\Tools\cloudflared.exe'
cyf restart
```

也可以设置为 `D:\Tools`，CYF 会在该目录查找 `cloudflared.exe`。若希望永久保留配置，可在 Windows 的用户环境变量中添加 `CYF_CLOUDFLARED_PATH`，重新打开终端后重启 CYF。

macOS / Linux 同样支持该变量：

```bash
CYF_CLOUDFLARED_PATH=/opt/cloudflared/cloudflared cyf restart
```

未设置时默认从 `PATH` 查找。指定路径不可用时，CYF 会隐藏临时隧道入口。

也可以在终端手动启动 Quick Tunnel：

```bash
cloudflared tunnel --url http://127.0.0.1:4780
```

随后将终端输出的 `https://<随机名称>.trycloudflare.com` 作为分享弹窗中的公网地址。不要把 CYF 主控台根地址随意公开；只分享专属的 `/s/<shareId>#<secret>` 链接。Quick Tunnel 是临时隧道，不适合生产环境或稳定域名需求。

---

## 2. 六大核心界面高清速览（Visual Tour）

| 1. 宽屏自适应工作台 · 自动抓内网 IP 与密码锁 | 2. 对话流按条自由勾选可透出历史 |
| :---: | :---: |
| ![宽屏工作台与分享弹窗](./docs/assets/zh/01-owner-studio.png) | ![按条勾选历史](./docs/assets/zh/02-cherry-pick.png) |
| **3. 同事端网页点开即聊 · 无需安装软件** | **4. 实时审计台 · 分享历史切换与敏感命令一键审批** |
| ![同事端零门槛直聊](./docs/assets/zh/03-guest-portal.png) | ![实时审计与灰区审批](./docs/assets/zh/04-live-watchtower.png) |
| **5. 一键结束分享熔断 · `<cyf-handoff>` 结论回流** | **6. 「发给自己」手机纯密码解锁与远程主控** |
| ![一键关停与总结回流](./docs/assets/zh/05-merge-handoff.png) | ![手机远程操控本地 Agent](./docs/assets/zh/06-self-remote-mobile.png) |

---

## 3. 五大 Coding Agent 本地零侵入自动发现矩阵

无需任何 Wrapper 包装器——照常在终端用你顺手的 CLI 干活，打开 `http://127.0.0.1:4780` 自动毫秒级并行扫描：

| 引擎 | 厂商/生态 | 本地默认自动扫描路径 | 影子会话隔离与零信任围栏 |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` | `stream-json` 实时工具流 · `--strict-mcp-config` 剥离私密 MCP · `PreToolUse` (`Exit 2`) |
| **Codex CLI** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl` | `codex app-server` JSON-RPC · `thread/start(ephemeral)` / `thread/fork` · `read-only` 沙箱 |
| **OpenCode** | SST / OpenCode | `opencode.db` SQLite（原生 `json_extract` 极速索引） | `opencode serve` REST+SSE (`POST /session/:id/fork`) & `opencode acp` 权限代理 |
| **Dsh** | DeepSeek Harness | `$DSH_HOME/sessions/`（JSONL / Zstd & Cordis SQLite） | `dsh --profile acp\|sdk` + 动态 `dsh --patch <guard.yaml>` Cordis 只读沙箱覆盖层 |
| **CodeBuddy** | 腾讯云 | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<id>.jsonl` | `stream-json` 实时流 + `--strict-mcp-config --no-session-persistence` 纯内存无痕分支 |

---

## 4. 源码开发与深度文档

```bash
git clone https://github.com/jnchen/cyfsh.git
cd cyfsh && pnpm install
pnpm start      # 自动编译并后台启动本地网关与 Web 工作台
pnpm test       # 运行全量零信任安全围栏、发现引擎与守护进程集成单测
```

- **深度调研与架构文档**：
  - [docs/05-opensource-blueprint.md](./docs/05-opensource-blueprint.md) — 五引擎发现规范、双层上下文裁剪与 UI 设计蓝图
  - [docs/01-mechanism-analysis.md](./docs/01-mechanism-analysis.md) — Agent Hooks / ACP / PTY / MCP 六大底层机制可行性拆解
  - [docs/02-coding-agents-survey.md](./docs/02-coding-agents-survey.md) — 国内外主流 Coding Agent 协作能力全景对比
  - [docs/03-architecture-and-roadmap.md](./docs/03-architecture-and-roadmap.md) — 安全威胁模型、SHA-256 哈希链审计与演进路线图

## License

[MIT](./LICENSE)
