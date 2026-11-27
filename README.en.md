<div align="center">

# CYF · Chat Yourself

**Chat Yourself — stop playing human middleman with your AI.**

*Open an ephemeral, zero-trust collaboration link into your local Coding Agent sessions — selective history, zero terminal exposure, cryptographic owner audit, and one-click summary merge-back.*

[![npm package](https://img.shields.io/badge/npm-cyfsh-10b981.svg)](#1-installation--quick-start)
[![Website](https://img.shields.io/badge/web-cyf.sh-059669.svg)](https://cyf.sh)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#1-installation--quick-start)
[![i18n](https://img.shields.io/badge/i18n-English%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-059669.svg)](#2-usage-guide-3-minute-walkthrough)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Engines](https://img.shields.io/badge/Native%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#4-native-local-session-discovery-matrix)

[中文文档 (README.md)](./README.md) · [Architecture Blueprint](./docs/05-opensource-blueprint.md) · [Contributing](./CONTRIBUTING.md)

<br />

![CYF Live Workflow Demo](./docs/assets/en/cyf-workflow-demo.gif)

</div>

---

## Why CYF (Chat Yourself)?

Specs, PRDs, and edge-case rules are increasingly drafted and iterated inside local Coding Agents (**Claude Code**, **Codex**, **OpenCode**, **Dsh**, **CodeBuddy**). Yet whenever a PM, designer, or frontend/backend colleague needs to align on details, **you end up relaying messages back and forth between chat apps and your terminal**.

**CYF (`cyf.sh` · Chat Yourself)** lets you mint a temporary, revocable browser link from any existing local session:
- **Zero-Wrapper Native Session Discovery**: Scans your existing local disk sessions across all 5 Coding Agents in `<100ms` — keep using your favorite CLI directly without wrappers.
- **Dual-Layer Context Slicing ($H_{\text{view}}$ vs $C_{\text{runtime}}$)**: Hide raw history (**Mode A**) or cherry-pick specific messages (**Mode B**) while seeding a clean shadow session with an owner-approved **Sanitized Spec Capsule** — physically immune to prompt-extraction of unshared history.
- **Zero-Install Bilingual Portal & 3 Defense Lines**: Colleagues open `/s/:shareId#<secret>` in any desktop or mobile browser (with built-in **`中文 / EN`** language switching), backed by `--strict-mcp-config` credential stripping and Fail-Closed `PreToolUse` (`Exit Code 2`) guardrails.
- **Live Watchtower & One-Click Merge-Back**: Real-time **Owner-in-the-Loop** approval cards, owner-only hidden Agent reasoning, SHA-256 hash-chained SQLite audit logs, `<500ms` **Kill Switch**, and structured `<cyf-handoff>` summary merge-back.

---

## 1. Installation & Quick Start

### Prerequisites
- **Node.js `>= 22.5.0`** (uses Node's built-in `node:sqlite` — zero `node-gyp`, Python, or C++ compiler setup across Windows, macOS, and Linux)

### Option A: Zero-Install Launch via `npx` (Fastest)

```bash
npx cyfsh
```

### Option B: Global CLI Installation (Recommended — installs both `cyf` and `cyfsh` commands)

```bash
# Install globally with npm (or: pnpm add -g cyfsh)
npm install -g cyfsh

# Launch CYF Studio & local zero-trust gateway from anywhere
cyf start
```

### CLI Reference

```bash
npx cyfsh                                      # Zero-install background launch (releases terminal immediately)
cyf start                                      # Start CYF Web Studio & Gateway in background (http://127.0.0.1:4780)
cyf status                                     # Show daemon status, PID, uptime, URL & active shares
cyf logs -f                                    # View or live-tail background daemon logs (~/.cyf/cyf.log)
cyf restart                                    # Gracefully restart the background daemon
cyf stop                                       # Gracefully stop the background daemon
cyf start --host 0.0.0.0 --port 4780           # Bind background daemon to LAN/Tailscale interface
cyf start --public-url https://agent.mydomain  # Pre-configure tunnel/public URL for remote links
cyf start --foreground                         # Run in foreground mode (for containers or debugging)
cyf doctor                                     # Inspect local installation & session storage across all 5 engines
cyf ls --engine claude-code --query webhook    # Filter discovered local sessions by engine and keyword
```

---

## 2. Usage Guide (3-Minute Walkthrough)

### Step 1: Open CYF Studio
After running `npx cyfsh` (or `cyf start`), open **`http://127.0.0.1:4780`** in your browser.
> Defaults to a clean, light conversational layout with one-click Light/Dark appearance and **`中文 / EN`** switching in the top bar.

### Step 2: Select a Session & Create a Share Link
1. Pick any auto-discovered session in the left sidebar (**Claude Code**, **Codex**, **OpenCode**, **Dsh**, or **CodeBuddy**).
2. Choose **Share with Teammate** (zero-trust colleague alignment with **Hide History**, **Selected Messages Only**, or **Full Conversation**) OR click **Remote Self** to wrap your local Coding Agent in a full-featured mobile/remote Web UI (**Owner Full Control** with read/edit/test access, instant auto-join, public/tunnel URL rewriting, and automatic localhost isolation on Owner Studio).
3. Click **Create Share Link** and open `/s/<shareId>#<secret>` on your colleague's browser or your own phone.
   > **Sharing across machines**: On the same LAN, start with `cyf start --host 0.0.0.0 --port 4780` and share your LAN IP URL. For remote teammates without VPN, run `cloudflared tunnel --url http://127.0.0.1:4780` (or `tailscale funnel 4780`) — the `#secret` fragment stays client-side and never hits proxy access logs.

### Step 3: Colleague Chats Directly ("Chat Yourself")
Your colleague opens the link in any desktop or mobile browser (zero install, instant **`中文 / EN`** toggle), enters their name/role, and aligns on edge cases directly with the sandboxed shadow Agent.

### Step 4: Audit, Approve, Close & Merge Back
1. Open **Live Watchtower** to monitor live prompts, **owner-only Agent internal reasoning**, and SHA-256 hash-chained audit records; approve or reject grey-zone requests (`Allow Once` / `Reject`) or send private **Owner Whispers**.
2. Once aligned, click **Kill Switch · Close Share** (`<500ms` revocation) and copy the structured `<cyf-handoff>` XML summary back into your host Coding Agent session.

---

## 3. Product Gallery

| 1. Clean Light Studio & 2-Step Share Modal | 2. Interactive Message Picking in Chat |
| :---: | :---: |
| ![Owner Studio](./docs/assets/en/01-owner-studio.png) | ![Cherry-Pick Mode](./docs/assets/en/02-cherry-pick.png) |
| **3. Colleague Zero-Install Chat Portal** | **4. Slide-Over Live Audit & One-Click Approval** |
| ![Guest Portal](./docs/assets/en/03-guest-portal.png) | ![Live Watchtower](./docs/assets/en/04-live-watchtower.png) |

<div align="center">

**5. Instant End Share & Discussion Summary (`<cyf-handoff>`)**

![Merge-Back Review](./docs/assets/en/05-merge-handoff.png)

</div>

---

## 4. Native Local Session Discovery Matrix

| Engine | Ecosystem | Default Local Session Storage | Shadow Isolation & Guardrail Mechanism |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic | `~/.claude/projects/<encoded-cwd>/<id>.jsonl` | `stream-json` · `--fork-session` (Mode C) · `--strict-mcp-config` + `PreToolUse` (`Exit 2`) |
| **Codex CLI** | OpenAI | `$CODEX_HOME/sessions/YYYY/MM/DD/*.jsonl` | `codex app-server` JSON-RPC · `thread/start(ephemeral)` / `thread/fork` · `read-only` sandbox |
| **OpenCode** | SST / OpenCode | `opencode.db` SQLite (`project`/`session`/`message`/`part`) | `opencode serve` REST+SSE (`POST /session/:id/fork`) & `opencode acp` permission broker |
| **Dsh** | DeepSeek Harness | `$DSH_HOME/sessions/` (JSONL / Zstd frames & Cordis SQLite) | `dsh --profile acp\|sdk` + dynamic `dsh --patch <guard.yaml>` Cordis read-only overlay |
| **CodeBuddy** | Tencent Cloud | `$CODEBUDDY_CONFIG_DIR/projects/<mangled-cwd>/<id>.jsonl` | `codebuddy --serve --strict-mcp-config --no-session-persistence` in-memory branch |

---

## 5. Architecture Docs & Automated npm Release (CI/CD)

- **CI ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml))**: Runs cross-OS (`ubuntu` / `macos` / `windows`) build, strict typecheck, test suite, and `release:dry-run` tarball verification on every push and PR.
- **Automated npm Publish ([`.github/workflows/release-npm.yml`](./.github/workflows/release-npm.yml))**: Configure `NPM_TOKEN` in **GitHub Settings → Secrets → Actions** (or npm OIDC Trusted Publishing), then push a version tag (`git tag v0.1.0 && git push origin v0.1.0`) or run the **Release to npm** workflow manually to embed the compiled Web Studio into `cyfsh` and publish `@cyfsh/*` + `cyfsh` in topological order.

---

## 6. Local Development from Source (`pnpm start`)

To clone the repository, customize CYF locally, or contribute to the codebase, install **Node.js `>= 22.5.0`** and **pnpm `>= 9.0.0`** (`corepack enable pnpm`):

```bash
# 1. Clone the repository
git clone https://github.com/jnchen/cyfsh.git
cd cyfsh

# 2. Install workspace dependencies
pnpm install

# 3. Build (automatic on first run) & launch CYF Studio at http://127.0.0.1:4780
pnpm start
```

### Developer Scripts

```bash
pnpm start              # Auto-build (if needed) and start CYF Studio + Gateway
pnpm dev                # Start local development server
pnpm doctor             # Run 5-engine health check directly from source
pnpm sessions           # List discovered local sessions directly from source
pnpm build              # Production build for all packages + Vite Web Studio
pnpm typecheck          # Strict TypeScript 5.8 check across all packages (zero `any`)
pnpm test               # Run Vitest unit & security integration test suites
pnpm release:dry-run    # Verify topological @cyfsh/* + cyfsh npm tarballs & embedded Web Studio bundle
pnpm release:publish    # Publish @cyfsh/* + root `cyfsh` packages to npmjs.org in topological order
```

## License

[MIT](./LICENSE)
