<div align="center">

# Sideport

**Open an ephemeral, zero-trust collaboration sideport into your local Coding Agent sessions.**

Let PMs, designers, and fellow engineers talk directly to your active AI session — with **selective context**, **zero terminal exposure**, **sandboxed tool guards**, and a **cryptographic owner audit trail**.

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](#license)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#tech-stack)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.8%20Strict-059669.svg)](#monorepo-architecture)
[![Engines](https://img.shields.io/badge/First--Wave%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#native-local-session-discovery)

[English](#why-sideport) · [中文总览与调研报告](./docs/REPORT.md) · [开源架构蓝图](./docs/05-opensource-blueprint.md) · [Contributing](./CONTRIBUTING.md)

</div>

---

## Why Sideport?

Modern specs, PRDs, and refactors are co-authored with Coding Agents. Yet the moment a teammate wants to align on edge cases, **you become a human copy-paste router** between Slack/Feishu and your terminal.

Existing tools leave a massive gap:
- **Static Read-Only Links** (*OpenCode `/share`*, *Trae Share Link*): Teammates can read a frozen transcript, cannot ask follow-up questions, and see your entire unedited history.
- **Heavy Workspace Multiplayer** (*Zed Channels*, *Sourcegraph Amp*, *Devin*, *Cursor Teams*): Requires paid seats, IDE installs, or full-thread visibility — exposing earlier trial-and-error prompts, internal notes, or local credentials.

**Sideport** sits cleanly in the middle:
1. **Zero-Wrapper Native Session Discovery**: Keep using `claude`, `codex`, `opencode`, `dsh`, or `codebuddy` normally in your terminal. Sideport discovers your existing local sessions straight from disk in `<100ms`.
2. **Dual-Layer Context Slicing ($H_{\text{view}}$ vs $C_{\text{runtime}}$)**: Hide your raw chat history from the guest UI while injecting an owner-approved **Sanitized Context Capsule** into a clean shadow session — mathematically immune to prompt-extraction of unshared history.
3. **Defense-in-Depth Sandboxing**: Never exposes a raw PTY. Enforces Fragment Capability URLs (`/s/:id#<secret>`), `--strict-mcp-config` credential stripping, ACP `session/request_permission` brokering (with live **Owner-in-the-Loop** approval cards), and **Fail-Closed `PreToolUse` Hooks** (`Exit Code 2`).
4. **Live Watchtower & Controlled Merge-Back**: Watch guest prompts and **owner-only hidden Agent reasoning** in real time, send invisible **Owner Whispers**, hit the `<500ms` **Kill Switch** anytime, and merge a clean `<sideport-handoff>` summary back into your primary session.

---

## Native Local Session Discovery

Sideport requires **zero wrapper commands** when you work. It natively indexes on-disk session stores across five flagship Coding Agents out of the box:

| Engine | Vendor / Ecosystem | Local Native Discovery Source | Shadow Runtime & Isolation Strategy |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` | Headless `stream-json` / SDK · `--fork-session` (Mode C) · `--strict-mcp-config` + `PreToolUse` (`Exit 2`) |
| **Codex CLI** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl` | `codex app-server` JSON-RPC 2.0 · `thread/start(ephemeral)` / `thread/fork` · OS `read-only` sandbox |
| **OpenCode** | SST / OpenCode | `opencode.db` SQLite (`project`/`session`/`message`/`part`) | `opencode serve` OpenAPI + SSE (`POST /session/:id/fork`) & `opencode acp` permission broker |
| **Dsh** | DeepSeek Harness | `$DSH_HOME/sessions/` (JSONL / Zstd frames & Cordis SQLite) | `dsh --profile acp` / `sdk` + dynamic `dsh --patch <guard.yaml>` Cordis sandbox overlay |
| **CodeBuddy** | Tencent Cloud | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<id>.jsonl` | `codebuddy --serve --strict-mcp-config --no-session-persistence` (in-memory ephemeral state) |

---

## Architecture & Dual-Layer Context Model

```mermaid
flowchart LR
    Disk[("Local Disk Stores\nClaude · Codex · OpenCode · Dsh · CodeBuddy")] -->|"Zero-Wrapper Read"| Discovery["@sideport/discovery\nNative Session Indexer"]
    Discovery --> Studio["Owner Studio UI\nSelect Mode A-D & Mint Link"]
    Studio --> Gateway["@sideport/gateway\nDual-Layer Slicer · Permission Broker · SQLite Hash Ledger"]
    Guest["Colleague Browser\n/s/:shareId#secret (Zero Install)"] <-->|"HTTPS + Bearer"| Gateway
    Gateway <-->|"ACP / JSON-RPC / Stream-JSON"| Adapters["@sideport/adapters\nShadow Runtime + Strict MCP + Fail-Closed Hooks"]
    Gateway -.->|"SSE Live Watch · Approvals · Merge-Back"| Studio
```

### Four Context Slicing Modes

| Mode | Guest UI History ($H_{\text{view}}$) | Agent Runtime Context ($C_{\text{runtime}}$) | Anti-Extraction Guarantee |
| :--- | :--- | :--- | :--- |
| **Mode A · Blind Capsule** *(Default)* | **0 messages** (Welcome card + topic brief) | Clean new session + Owner-reviewed **Sanitized Context Capsule** | **Absolute** — raw history never enters LLM context window |
| **Mode B · Cherry-Pick** | **Only $N$ owner-checked messages** | Clean new session + sanitized $N$ messages (stripped of tool/thinking payloads) | **High** — unchecked turns physically absent from runtime |
| **Mode C · Full Fork** | Prior conversation text (tool outputs masked) | Native `--fork-session` / `thread/fork` inheriting full codebase cache | **Trusted R&D** — designed for peer debugging in isolated worktrees |
| **Mode D · Clean Interview** | **0 messages** (Structured RFC collector) | Zero session memory + structured requirement interviewer rubric | **Absolute** — 100% decoupled from workspace & prior chat |

---

## Quickstart

> **Prerequisites**: Node.js `>= 22.5.0` (uses built-in `node:sqlite` — zero `node-gyp` or C++ compiler dependencies on Windows, macOS, and Linux) and `pnpm`.

```bash
# 1. Install dependencies & build all workspace packages
pnpm install
pnpm build

# 2. Check local Coding Agent health & discovered sessions
node packages/cli/dist/bin.js doctor
node packages/cli/dist/bin.js ls

# 3. Launch Sideport Studio & Ephemeral Share Gateway (default http://127.0.0.1:4780)
pnpm start
```

---

## Monorepo Architecture

```text
sideport/
├── packages/
│   ├── protocol/      # @sideport/protocol  — Canonical Zod schemas, Engine catalog & REST/SSE DTOs
│   ├── discovery/     # @sideport/discovery — Native session scanners for Claude/Codex/OpenCode/Dsh/CodeBuddy
│   ├── adapters/      # @sideport/adapters  — Headless runtime drivers, Cordis patches & Fail-Closed Hook generators
│   ├── gateway/       # @sideport/gateway   — Hono BFF, Context Slicer, Permission Broker & SHA-256 SQLite Audit Ledger
│   └── cli/           # @sideport/cli       — CLI entrypoint (`sideport start | ls | doctor`)
├── apps/
│   └── web/           # @sideport/web       — React 19 + Tailwind v4 Owner Studio, Watchtower & Guest Portal
└── docs/              # Deep-dive engineering research, agent survey & roadmap specifications
```

### Deep-Dive Documentation (`docs/`)
- **[docs/REPORT.md](./docs/REPORT.md)** — Executive Feasibility Report, Mechanism Comparison, 13+ Coding Agent Survey & Phased Plan (中文总报告)
- **[docs/05-opensource-blueprint.md](./docs/05-opensource-blueprint.md)** — Open-Source Flagship Blueprint: 5-Engine Native Discovery, Stack Selection & Anti-Slop Design System
- **[docs/01-mechanism-analysis.md](./docs/01-mechanism-analysis.md)** — Deep Analysis: PTY vs ACP vs Headless SDK vs Agent Hooks vs MCP
- **[docs/02-coding-agents-survey.md](./docs/02-coding-agents-survey.md)** — Global & Domestic Mainstream Coding Agents Collaboration Survey
- **[docs/03-architecture-and-roadmap.md](./docs/03-architecture-and-roadmap.md)** — Security Threat Model, State Machine & MVP/V1/V2 Roadmap
- **[docs/04-reference-gateway-spec.md](./docs/04-reference-gateway-spec.md)** — Reference Protocol & Guardrail Specification

---

## Verification

```bash
pnpm typecheck   # Strict TypeScript check across all 6 packages/apps
pnpm test        # Vitest unit & integration suites (5-engine discovery fixtures + zero-trust gateway + hash chain)
pnpm build       # Full production build (packages + Vite web bundle)
```

## License

[MIT](./LICENSE)
