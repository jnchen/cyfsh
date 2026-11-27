# Contributing to CYF (`cyf.sh`)

Thank you for your interest in contributing to **CYF (Chat Yourself)**! Our goal is to build a high-craftsmanship, zero-trust collaboration gateway for local Coding Agents.

## Architecture Overview

CYF is organized as a strict TypeScript `pnpm` monorepo requiring **Node.js >= 22.5** (leveraging built-in `node:sqlite` for zero C++ compilation friction across Windows, macOS, and Linux):

- `packages/protocol` (`@cyfsh/protocol`): Canonical Zod schemas, TypeScript contracts, and REST/SSE DTOs. Zero runtime side effects.
- `packages/discovery` (`@cyfsh/discovery`): Local native session discovery scanners (`Claude Code`, `Codex`, `OpenCode`, `Dsh`, `CodeBuddy`), workspace path demanglers, and secret-redacted capsule extractors.
- `packages/adapters` (`@cyfsh/adapters`): Pluggable headless runtime drivers, ACP permission interceptors, Cordis patch overlays, and Fail-Closed `PreToolUse` hook generators.
- `packages/gateway` (`@cyfsh/gateway`): Hono HTTP/SSE server, dual-layer context slicer (`H_view` vs `C_runtime`), capability token broker, and append-only SHA-256 hash-chained SQLite audit ledger.
- `packages/cli` (`cyfsh`): Zero-config command-line launcher (`npx cyfsh` / `cyf start`, `cyf ls`, `cyf doctor`).
- `apps/web` (`@cyfsh/web`): React 19 + Tailwind CSS v4 Owner Studio, Live Watchtower, and Colleague Ephemeral Portal.

## Adding a New Coding Agent Engine

To add native support for another Coding Agent (e.g., `Qwen Code`, `Gemini CLI`, `Kimi CLI`, or `Goose`):

1. Register the engine identifier and metadata in `packages/protocol/src/index.ts` (`AGENT_ENGINE_CATALOG`).
2. Implement `SessionScanner` in `packages/discovery/src/scanners/<engine>.ts` with isolated synthetic fixtures in `packages/discovery/test/` (never read real host user home directories in tests).
3. Implement `RuntimeAdapter` in `packages/adapters/src/<engine>.ts`, ensuring:
   - Private host MCP credentials are stripped (`--strict-mcp-config` or isolated profile);
   - Any generated hook scripts enforce **Fail-Closed** semantics (`Exit Code 2` on unexpected exceptions).
4. Run full verification before opening a Pull Request:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm release:dry-run
```

## Engineering & UI Standards

- **Zero `any`**: Validate external JSONL, SQLite rows, and network payloads with `Zod` or explicit type guards.
- **Security First**: Never expose raw unapproved transcripts into Guest `MODE_A_BLIND_CAPSULE` or `MODE_B_CHERRY_PICK` runtime prompts.
- **UI Craftsmanship**: Use `@phosphor-icons/react` exclusively (no emojis or hand-rolled SVGs), maintain WCAG AA contrast, and preserve theme/radius consistency across Studio and Guest Portal views.
