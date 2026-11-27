<div align="center">

# CYF · Chat Yourself

**Chat Yourself — stop playing human middleman with your AI.**

*One `npx cyfsh` turns any local Claude Code, Codex, OpenCode, Dsh, or CodeBuddy session into an **ephemeral Web link**:<br/>let teammates align on specs directly with your sandboxed Agent — or wrap your local Agent for mobile remote control — with full live audit and 1-click summary merge-back.*

[![npm version](https://img.shields.io/npm/v/cyfsh?color=2563eb&label=npm%20cyfsh)](https://www.npmjs.com/package/cyfsh)
[![Website](https://img.shields.io/badge/web-cyf.sh-2563eb.svg)](https://cyf.sh)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(zero%20native%20deps)-0f172a.svg)](#1-instant-setup--cli-commands)
[![i18n](https://img.shields.io/badge/UI-English%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb.svg)](./README.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)

[中文文档 (README.md)](./README.md) · [Architecture Blueprint](./docs/05-opensource-blueprint.md) · [Deep-Dive Research](./docs/REPORT.md) · [Contributing](./CONTRIBUTING.md)

<br />

### ⚡ See How It Works in 15 Seconds (Zero Client Install · Auto LAN IPv4 · Instant Entry)

![CYF Live Workflow Demo](./docs/assets/en/cyf-workflow-demo.gif)

</div>

---

## Why CYF? (At a Glance)

| Before CYF (Painful) | With `CYF` (Effortless) |
| :--- | :--- |
| 😫 Relaying PM / frontend / backend questions back and forth between Slack and your terminal | 🔗 Click **Share with Teammate**, copy the auto-detected LAN/tunnel link, and say: *"Ask my AI directly"* |
| 😰 Sharing your terminal exposes `.env` secrets & raw chat history; static snapshots can't answer follow-ups | 🛡️ **Hide raw history** (injects a sanitized spec brief) or **cherry-pick specific turns**; Fail-Closed hooks block `.env` & unsafe commands |
| 📱 Away from your desk and want to run tests or continue coding in your local Claude / Codex session | 🚀 Click **Remote Self** (`TIER_3_SELF_OWNER` + optional 4-digit passcode) to drive your local Agent from your phone browser |
| 🤯 Summarizing 15 turns of edge-case discussion back into your main coding session manually | ✅ Click **End Share** (`<500ms` kill switch) to auto-generate a `<cyf-handoff>` XML summary ready to paste back |

---

## 📱 New: Remote Self — Drive Your Local Agent from Phone or Tunnel

Click **Remote Self** in the top bar to wrap any local Coding Agent session in a responsive mobile/desktop Web UI for yourself:
- **Owner Full Control (`TIER_3_SELF_OWNER`)**: Full conversation memory plus workspace read/edit/test execution without self-approval deadlocks.
- **Passcode-Only or Zero-Form Entry**: Generate a random 4-digit passcode in one click (no "enter your name" friction).
- **Automatic Localhost Studio Guard**: When exposed via LAN, Tailscale, or `cloudflared` / `frp` (`--public-url`), external requests to `/` are automatically blocked so outsiders can never browse your local session list.

<div align="center">

![CYF Remote Self Mobile Demo](./docs/assets/en/cyf-self-remote-demo.gif)

</div>

---

## 1. Instant Setup & CLI Commands

> Requires **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` — zero Python, `node-gyp`, or C++ compiler dependencies on Windows, macOS, and Linux).

### Zero-Install Launch

```bash
npx cyfsh
```

### Global Install (Registers both `cyf` and `cyfsh`)

```bash
npm install -g cyfsh

# Starts detached background service & prints both Studio and real LAN Share URLs:
cyf start
# ✓ CYF started in background
#   Web Studio : http://127.0.0.1:4780
#   LAN Share  : http://192.168.50.144:4780
```

### Background Service Commands

| Command | Description |
| :--- | :--- |
| `cyf start` | Launch background daemon (`0.0.0.0:4780` default; filters virtual NICs like WSL/Docker/Clash to auto-detect real LAN IPv4) |
| `cyf status` | Show running status, PID, uptime, LAN Share URL, and active share count |
| `cyf logs -f` | Tail background daemon logs (`~/.cyf/cyf.log`) |
| `cyf restart` / `cyf stop` | Gracefully restart or flush SQLite WAL & stop the background daemon |
| `cyf start --public-url https://...` | Pre-fill public/tunnel URL (e.g. `cloudflared tunnel --url http://127.0.0.1:4780`) |
| `cyf doctor` / `cyf ls` | Inspect installed Agent CLIs & search local sessions from terminal |

---

## 2. 6-Screen Visual Tour

| 1. Adaptive Wide Studio · Auto LAN IP & Passcode | 2. Cherry-Pick Specific Messages in Timeline |
| :---: | :---: |
| ![Owner Studio](./docs/assets/en/01-owner-studio.png) | ![Cherry-Pick Mode](./docs/assets/en/02-cherry-pick.png) |
| **3. Zero-Install, Zero-Form Colleague Chat Portal** | **4. Live Watchtower · Custom History Switcher & Approval** |
| ![Guest Portal](./docs/assets/en/03-guest-portal.png) | ![Live Watchtower](./docs/assets/en/04-live-watchtower.png) |
| **5. Instant Kill Switch & `<cyf-handoff>` Summary** | **6. Remote Self · Mobile Passcode Unlock & Control** |
| ![Merge-Back Summary](./docs/assets/en/05-merge-handoff.png) | ![Mobile Remote Self](./docs/assets/en/06-self-remote-mobile.png) |

---

## 3. Zero-Wrapper Native Session Discovery Matrix

Keep using your favorite Coding Agent CLI normally — CYF scans native on-disk sessions in parallel in `<100ms`:

| Engine | Ecosystem | Default Local Session Storage | Shadow Isolation & Zero-Trust Guardrail |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` | `stream-json` live tool stream · `--strict-mcp-config` · `PreToolUse` (`Exit 2`) |
| **Codex CLI** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl` | `codex app-server` JSON-RPC · `thread/start(ephemeral)` / `thread/fork` · `read-only` sandbox |
| **OpenCode** | SST / OpenCode | `opencode.db` SQLite (native `json_extract` fast scan) | `opencode serve` REST+SSE (`POST /session/:id/fork`) & `opencode acp` permission broker |
| **Dsh** | DeepSeek Harness | `$DSH_HOME/sessions/` (JSONL / Zstd & Cordis SQLite) | `dsh --profile acp\|sdk` + dynamic `dsh --patch <guard.yaml>` Cordis read-only overlay |
| **CodeBuddy** | Tencent Cloud | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<id>.jsonl` | `stream-json` live stream + `--strict-mcp-config --no-session-persistence` ephemeral branch |

---

## 4. Local Development from Source

```bash
git clone https://github.com/jnchen/cyfsh.git
cd cyfsh && pnpm install
pnpm start      # Auto-build & launch background CYF Studio + Gateway
pnpm test       # Run Vitest zero-trust guardrails, 5-engine discovery & daemon test suites
```

## License

[MIT](./LICENSE)
