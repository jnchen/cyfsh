<div align="center">

# CYF · Chat Yourself

**Stop being a human copy-paste router. Give teammates an ephemeral, zero-trust link to align directly with your Coding Agent.**

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(native%20sqlite)-18181b.svg)](#1-installation-guide)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-5.8%20Strict-059669.svg)](#architecture)
[![Engines](https://img.shields.io/badge/Native%20Engines-Claude%20Code%20%7C%20Codex%20%7C%20OpenCode%20%7C%20Dsh%20%7C%20CodeBuddy-10b981.svg)](#native-local-session-discovery)

[中文文档 (README.md)](./README.md) · [Architecture Blueprint](./docs/05-opensource-blueprint.md) · [Full Research Report](./docs/REPORT.md) · [Contributing](./CONTRIBUTING.md)

![CYF Live Workflow Demo](./docs/assets/cyf-workflow-demo.gif)

</div>

---

## Why CYF (Chat Yourself)?

Specs, PRDs, and edge-case rules are increasingly drafted and iterated inside local Coding Agents (**Claude Code**, **Codex**, **OpenCode**, **Dsh**, **CodeBuddy**). Yet whenever a PM, designer, or frontend/backend peer needs to align on details, **you end up relaying messages back and forth between chat apps and your terminal**.

**CYF (Chat Yourself)** lets you mint a temporary, revocable browser link from any existing local session:
- **Zero-Wrapper Native Session Discovery**: Scans your existing local disk sessions across all 5 Coding Agents in `<100ms` — no wrapper CLI required while you code.
- **Dual-Layer Context Slicing ($H_{\text{view}}$ vs $C_{\text{runtime}}$)**: Hide raw history (Mode A) or cherry-pick specific messages (Mode B) while seeding a clean shadow session with an owner-approved **Sanitized Context Capsule** — physically immune to prompt-extraction of unshared history.
- **Zero-Trust Sandbox & Live Watchtower**: Fragment Capability URLs (`/s/:shareId#<secret>`), `--strict-mcp-config` credential stripping, Fail-Closed `PreToolUse` (`Exit Code 2`) hooks, real-time **Owner-in-the-Loop** approval cards, SHA-256 hash-chained SQLite audit logs, `<500ms` **Kill Switch**, and one-click `<cyf-handoff>` summary merge-back.

---

## 1. Installation Guide

### Prerequisites
- **Node.js `>= 22.5.0`** (uses Node's built-in `node:sqlite` — zero `node-gyp` or C++ compiler setup on Windows, macOS, and Linux)
- **pnpm `>= 9.0.0`** (`corepack enable pnpm` or `npm install -g pnpm`)

### Install & Build

```bash
git clone <your-repo-url> cyf
cd cyf

# Install workspace dependencies & build all packages + Web Studio
pnpm install
pnpm build
```

---

## 2. Quick Usage Guide (3 Minutes)

### Step 1: Start CYF Studio & Gateway
```bash
pnpm start
```
Open **`http://127.0.0.1:4780`** in your browser. (`pnpm start` automatically builds on first run if needed. You can also run `pnpm doctor` or `pnpm sessions` in the terminal to inspect discovered local sessions.)

### Step 2: Pick a Session & Mint a CYF Link
1. Select any auto-discovered session from **Claude Code**, **Codex**, **OpenCode**, **Dsh**, or **CodeBuddy** in the left pane.
2. Choose a **Context Slicing Mode** on the right:
   - **Mode A (Default · Blind Spec Capsule)**: Colleague sees zero prior chat history; Agent receives your reviewed spec summary.
   - **Mode B (Cherry-Pick Slice)**: Check specific messages in the middle timeline to reveal as read-only starter context.
3. Click **Mint CYF Link** and copy the generated `/s/<shareId>#<secret>` URL.
   > **Sharing across networks**: For LAN colleagues, bind with `pnpm start -- --host 0.0.0.0`. For remote colleagues without VPN, expose port `4780` with a temporary tunnel such as `cloudflared tunnel --url http://127.0.0.1:4780`.

### Step 3: Colleague Chats Directly ("Chat Yourself")
Your colleague opens the link in any desktop or mobile browser (zero install), enters their name, and discusses edge cases directly with the sandboxed shadow Agent.

### Step 4: Audit, Approve, Close & Merge Back
1. Switch to **Live Watchtower** to inspect live prompts, **owner-only hidden Agent reasoning**, and SHA-256 hash-chained audit events, or approve grey-zone requests (`Allow Once` / `Reject`).
2. When alignment is done, click **Kill Switch · Close Share** (`<500ms` revocation) and copy or inject the structured `<cyf-handoff>` summary back into your primary Coding Agent session.

---

## Product Gallery

| 1. Auto-Discovery & Blind Spec Capsule | 2. Mode B Cherry-Pick History Slice |
| :---: | :---: |
| ![Owner Studio](./docs/assets/01-owner-studio.png) | ![Cherry-Pick Mode](./docs/assets/02-cherry-pick.png) |
| **3. Colleague Zero-Install Portal** | **4. Live Watchtower & Real-Time Approval** |
| ![Guest Portal](./docs/assets/03-guest-portal.png) | ![Live Watchtower](./docs/assets/04-live-watchtower.png) |

<div align="center">

**5. Instant Kill Switch & `<cyf-handoff>` Merge-Back Card**

![Merge-Back Review](./docs/assets/05-merge-handoff.png)

</div>

---

## Verification & Automated npm Release (CI/CD)

```bash
pnpm typecheck         # Strict TypeScript check across all 6 packages/apps (zero `any`)
pnpm test              # 19/19 Vitest unit & integration tests
pnpm build             # Production build for all packages + Vite Web Studio
pnpm release:dry-run   # Verify topological @cyf/* npm tarballs & embedded Web Studio bundle
```

- **CI ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml))**: Runs cross-OS (`ubuntu` / `macos` / `windows`) build, strict typecheck, test suite, and `release:dry-run` tarball verification on every push and PR.
- **Automated npm Publish ([`.github/workflows/release-npm.yml`](./.github/workflows/release-npm.yml))**: Add `NPM_TOKEN` in **GitHub Settings → Secrets → Actions** (or configure npm OIDC Trusted Publishing), then push a version tag (`git tag v0.1.0 && git push origin v0.1.0`) or trigger **Release to npm** via `workflow_dispatch` to automatically embed the compiled Web Studio into `@cyf/cli`, rewrite `workspace:*` dependencies, publish `@cyf/*` with provenance, and create a GitHub Release.

## License

[MIT](./LICENSE)
