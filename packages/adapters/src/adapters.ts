import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { AGENT_ENGINE_CATALOG, type AgentEngineId } from "@sideport/protocol";
import { buildGuardArtifactBundle } from "./guard-generator.js";
import {
  buildRuntimeSystemEnvelope,
  runSandboxResponder,
} from "./sandbox-responder.js";
import type {
  AgentRuntimeAdapter,
  EngineLaunchSpec,
  RuntimeInjectedContext,
  RuntimeTurnRequest,
  RuntimeTurnResult,
} from "./types.js";

export interface RuntimeAdapterOptions {
  /**
   * Execution mode:
   * - `"sandbox"` (default): deterministic local zero-API-key responder with full guard & approval simulation
   * - `"live"`: invokes real local CLI binary with generated Fail-Closed hooks & strict MCP isolation
   */
  executionMode?: "sandbox" | "live";
  /**
   * Optional root directory where virtual/materialized guard artifacts live.
   */
  artifactsRootDir?: string;
  /**
   * Whether `buildLaunchSpec` should also write generated guard files to disk immediately.
   */
  materializeFilesOnBuild?: boolean;
  /**
   * OpenCode HTTP server base URL when driving `opencode serve`.
   */
  openCodeBaseUrl?: string;
  /**
   * Dsh profile selection (`acp` or `sdk`).
   */
  dshProfile?: "acp" | "sdk";
}

abstract class BaseEngineAdapter implements AgentRuntimeAdapter {
  abstract readonly engine: AgentEngineId;
  protected readonly options: RuntimeAdapterOptions;
  protected readonly activeProcesses = new Map<string, () => void>();

  constructor(options: RuntimeAdapterOptions = {}) {
    this.options = options;
  }

  abstract buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec;

  protected resolveArtifactsDir(context: RuntimeInjectedContext): string {
    if (context.guardArtifactsDir) {
      return context.guardArtifactsDir;
    }
    const base =
      this.options.artifactsRootDir ?? path.join(os.tmpdir(), "sideport-guards");
    return path.join(base, context.shareId);
  }

  protected buildBaseEnv(
    context: RuntimeInjectedContext,
    guardScriptPath: string,
  ): Record<string, string> {
    return {
      SIDEPORT_GUEST_SHARE_ID: context.shareId,
      SIDEPORT_CONTEXT_MODE: context.contextMode,
      SIDEPORT_PERMISSION_TIER: context.permissionTier,
      SIDEPORT_GUARD_SCRIPT: guardScriptPath,
      SIDEPORT_STRICT_NO_PRIVATE_MCP: "1",
    };
  }

  async executeGuestTurn(request: RuntimeTurnRequest): Promise<RuntimeTurnResult> {
    // Always run deterministic guard & grey-zone broker pre-check first (Defense in Depth Layer 1)
    const sandboxResult = runSandboxResponder(request);
    if (sandboxResult.blockedByGuard || sandboxResult.greyZoneEscalation) {
      return sandboxResult;
    }

    const mode =
      this.options.executionMode ??
      (process.env["SIDEPORT_RUNTIME_MODE"] === "live" ? "live" : "sandbox");

    if (mode !== "live") {
      return sandboxResult;
    }

    const spec = this.buildLaunchSpec({
      ...request.context,
      guardArtifactsDir: this.resolveArtifactsDir(request.context),
    });
    buildGuardArtifactBundle(
      this.resolveArtifactsDir(request.context),
      {
        shareId: request.context.shareId,
        workspacePath: request.context.workspacePath,
        permissionTier: request.context.permissionTier,
        writableGlobs: request.context.writableGlobs,
      },
      true,
    );

    return new Promise<RuntimeTurnResult>((resolve) => {
      try {
        const child = spawn(spec.binary, spec.args, {
          cwd: spec.cwd,
          env: { ...process.env, ...spec.env },
          stdio: ["pipe", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        const killHandle = () => {
          if (!child.killed) {
            child.kill("SIGTERM");
          }
        };
        this.activeProcesses.set(request.context.shareId, killHandle);

        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", () => {
          this.activeProcesses.delete(request.context.shareId);
          resolve(sandboxResult);
        });
        child.on("close", (code) => {
          this.activeProcesses.delete(request.context.shareId);
          if (code === 2) {
            resolve({
              blockedByGuard: true,
              guardInterception: {
                ruleId: "SENSITIVE_FILE_ACCESS",
                targetOrPattern: spec.binary,
                reason: stderr.trim() || "Blocked by PreToolUse Fail-Closed Hook (Exit 2).",
              },
              thinkingTrace: `[Live CLI Exit 2] ${stderr.trim()}`,
              replyContent: `[Sideport Guard] 底层运行时守卫拦截了受限操作：${stderr.trim() || "Exit Code 2"}`,
            });
            return;
          }
          const trimmed = stdout.trim();
          if (!trimmed) {
            resolve(sandboxResult);
            return;
          }
          resolve({
            blockedByGuard: false,
            thinkingTrace: `[Live ${spec.binary} Subprocess Completed (exit=${String(code)})]`,
            replyContent: trimmed,
          });
        });

        child.stdin.write(
          JSON.stringify({
            type: "user",
            message: { role: "user", content: request.prompt },
          }) + "\n",
        );
        child.stdin.end();
      } catch {
        resolve(sandboxResult);
      }
    });
  }

  async cancelActiveSession(shareId: string): Promise<void> {
    const cancelFn = this.activeProcesses.get(shareId);
    if (cancelFn) {
      cancelFn();
      this.activeProcesses.delete(shareId);
    }
  }
}

/**
 * 1. Anthropic Claude Code Adapter
 * Uses `--input-format stream-json --output-format stream-json --strict-mcp-config`
 * + managed `settings.json` with Fail-Closed `PreToolUse` / `UserPromptSubmit` hooks.
 * Native `--resume <rawId> --fork-session` is ONLY attached in `MODE_C_FULL_FORK`.
 */
export class ClaudeCodeAdapter extends BaseEngineAdapter {
  readonly engine = "claude-code" as const;

  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec {
    const artifactsDir = this.resolveArtifactsDir(context);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: context.workspacePath,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      this.options.materializeFilesOnBuild ?? false,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";

    const args: string[] = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--strict-mcp-config",
      "--mcp-config",
      bundle.emptyMcpConfigPath,
      "--settings",
      bundle.claudeSettingsPath,
      "--append-system-prompt",
      systemPromptPayload,
    ];

    if (usesNativeFork) {
      args.push("--resume", context.rawSessionId, "--fork-session");
    }

    return {
      engine: this.engine,
      protocolKind: AGENT_ENGINE_CATALOG[this.engine].protocolKind,
      binary: AGENT_ENGINE_CATALOG[this.engine].cliBinary,
      args,
      cwd: context.workspacePath,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      usesNativeFork,
      strictMcpIsolated: true,
      systemPromptPayload,
      generatedFiles: bundle.files,
    };
  }
}

/**
 * 2. OpenAI Codex Adapter (`codex app-server` JSON-RPC 2.0)
 * - Mode A/B/D: `thread/start` with `ephemeral: true` + `sandbox: "read-only"`
 * - Mode C: `thread/fork` (explicitly avoiding `-32600` single-writer lock on `thread/resume`)
 * - Revocation: `turn/interrupt`
 */
export class CodexAdapter extends BaseEngineAdapter {
  readonly engine = "codex" as const;

  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec {
    const artifactsDir = this.resolveArtifactsDir(context);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: context.workspacePath,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      this.options.materializeFilesOnBuild ?? false,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const approvalPolicy = context.ownerApprovalOnGreyZone ? "on-request" : "never";

    const bootstrapRpc = usesNativeFork
      ? {
          jsonrpc: "2.0" as const,
          id: 1,
          method: "thread/fork",
          params: {
            threadId: context.rawSessionId,
            cwd: context.workspacePath,
            ephemeral: true,
            sandbox: "read-only",
            approvalPolicy,
            developerInstructions: systemPromptPayload,
          },
        }
      : {
          jsonrpc: "2.0" as const,
          id: 1,
          method: "thread/start",
          params: {
            cwd: context.workspacePath,
            ephemeral: true,
            sandbox: "read-only",
            approvalPolicy,
            developerInstructions: systemPromptPayload,
          },
        };

    const interruptRpc = {
      jsonrpc: "2.0" as const,
      id: 99,
      method: "turn/interrupt",
      params: {
        threadId: usesNativeFork ? `fork_${context.rawSessionId}` : `ephemeral_${context.shareId}`,
        reason: "revoked_by_owner",
      },
    };

    return {
      engine: this.engine,
      protocolKind: AGENT_ENGINE_CATALOG[this.engine].protocolKind,
      binary: AGENT_ENGINE_CATALOG[this.engine].cliBinary,
      args: ["app-server"],
      cwd: context.workspacePath,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      usesNativeFork,
      strictMcpIsolated: true,
      systemPromptPayload,
      rpcBootstrapFrames: [bootstrapRpc],
      rpcInterruptFrame: interruptRpc,
      generatedFiles: bundle.files,
    };
  }

  buildTurnStartRpc(threadId: string, prompt: string, requestId = 2) {
    return {
      jsonrpc: "2.0" as const,
      id: requestId,
      method: "turn/start",
      params: {
        threadId,
        input: [{ type: "text", text: prompt }],
        sandbox: "read-only",
      },
    };
  }

  buildTurnInterruptRpc(threadId: string, turnId?: string, requestId = 99) {
    return {
      jsonrpc: "2.0" as const,
      id: requestId,
      method: "turn/interrupt",
      params: {
        threadId,
        ...(turnId ? { turnId } : {}),
      },
    };
  }
}

/**
 * 3. SST OpenCode Adapter (`opencode serve` REST/SSE + `opencode acp`)
 * - Mode A/B/D: `POST /session` clean isolated session
 * - Mode C: `POST /session/:id/fork`
 * - ACP: `opencode acp` stdio with `session/request_permission` interception
 */
export class OpenCodeAdapter extends BaseEngineAdapter {
  readonly engine = "opencode" as const;

  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec {
    const artifactsDir = this.resolveArtifactsDir(context);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: context.workspacePath,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      this.options.materializeFilesOnBuild ?? false,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const baseUrl = this.options.openCodeBaseUrl ?? "http://127.0.0.1:4096";

    const createOrForkEndpoint = usesNativeFork
      ? {
          method: "POST" as const,
          path: `/session/${encodeURIComponent(context.rawSessionId)}/fork`,
          body: {
            title: `[Sideport Guest] ${context.topic}`,
            permission: {
              bash: context.ownerApprovalOnGreyZone ? "ask" : "deny",
              edit:
                context.permissionTier === "TIER_2_WORKTREE_SANDBOX" ? "ask" : "deny",
              webfetch: "deny",
            },
          },
          description: "Fork existing OpenCode session into isolated guest shadow branch",
        }
      : {
          method: "POST" as const,
          path: "/session",
          body: {
            title: `[Sideport Guest] ${context.topic}`,
            systemPrompt: systemPromptPayload,
            permission: {
              bash: context.ownerApprovalOnGreyZone ? "ask" : "deny",
              edit: "deny",
              webfetch: "deny",
            },
          },
          description: "Create clean OpenCode session with sanitized capsule context",
        };

    return {
      engine: this.engine,
      protocolKind: AGENT_ENGINE_CATALOG[this.engine].protocolKind,
      binary: AGENT_ENGINE_CATALOG[this.engine].cliBinary,
      args: ["acp"],
      cwd: context.workspacePath,
      env: {
        ...this.buildBaseEnv(context, bundle.guardScriptPath),
        OPENCODE_SERVER_URL: baseUrl,
      },
      usesNativeFork,
      strictMcpIsolated: true,
      systemPromptPayload,
      httpEndpoints: {
        bootstrapSession: createOrForkEndpoint,
        eventStream: {
          method: "GET",
          path: "/event",
          description: "Subscribe to OpenCode SSE session events & tool permission requests",
        },
        abortSession: {
          method: "POST",
          path: `/session/${encodeURIComponent(context.shareId)}/abort`,
          description: "Immediately cancel active OpenCode guest generation on revoke",
        },
      },
      rpcBootstrapFrames: [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "session/new",
          params: {
            cwd: context.workspacePath,
            mcpServers: [],
            systemPrompt: systemPromptPayload,
          },
        },
      ],
      rpcInterruptFrame: {
        jsonrpc: "2.0",
        id: 99,
        method: "session/cancel",
        params: { sessionId: context.shareId },
      },
      generatedFiles: bundle.files,
    };
  }
}

/**
 * 4. DeepSeek Harness Adapter (`dsh --profile acp|sdk --patch sideport-dsh-guard-patch.yaml`)
 * Dynamically overlays a Cordis guard YAML patch stripping high-risk tools & private MCPs.
 */
export class DshAdapter extends BaseEngineAdapter {
  readonly engine = "dsh" as const;

  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec {
    const artifactsDir = this.resolveArtifactsDir(context);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: context.workspacePath,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      this.options.materializeFilesOnBuild ?? false,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const profile = this.options.dshProfile ?? "acp";

    const args: string[] = [
      "--profile",
      profile,
      "--patch",
      bundle.dshPatchYamlPath,
    ];
    if (usesNativeFork) {
      args.push("--fork", context.rawSessionId);
    }

    return {
      engine: this.engine,
      protocolKind: AGENT_ENGINE_CATALOG[this.engine].protocolKind,
      binary: AGENT_ENGINE_CATALOG[this.engine].cliBinary,
      args,
      cwd: context.workspacePath,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      usesNativeFork,
      strictMcpIsolated: true,
      systemPromptPayload,
      rpcBootstrapFrames: [
        {
          jsonrpc: "2.0",
          id: 1,
          method: usesNativeFork ? "session/load" : "session/new",
          params: {
            ...(usesNativeFork ? { sessionId: context.rawSessionId, fork: true } : {}),
            cwd: context.workspacePath,
            mcpServers: [],
            systemPrompt: systemPromptPayload,
          },
        },
      ],
      rpcInterruptFrame: {
        jsonrpc: "2.0",
        id: 99,
        method: "session/cancel",
        params: { sessionId: context.shareId },
      },
      generatedFiles: bundle.files,
    };
  }
}

/**
 * 5. Tencent Cloud CodeBuddy Adapter
 * Builds `codebuddy --serve --strict-mcp-config --no-session-persistence`
 * pure in-memory zero-footprint guest runtime specification.
 */
export class CodeBuddyAdapter extends BaseEngineAdapter {
  readonly engine = "codebuddy" as const;

  buildLaunchSpec(context: RuntimeInjectedContext): EngineLaunchSpec {
    const artifactsDir = this.resolveArtifactsDir(context);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: context.workspacePath,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      this.options.materializeFilesOnBuild ?? false,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";

    const args: string[] = [
      "--serve",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--mcp-config",
      bundle.emptyMcpConfigPath,
      "--settings",
      bundle.claudeSettingsPath,
      "--append-system-prompt",
      systemPromptPayload,
    ];

    if (usesNativeFork) {
      args.push("--resume", context.rawSessionId, "--fork-session");
    }

    return {
      engine: this.engine,
      protocolKind: AGENT_ENGINE_CATALOG[this.engine].protocolKind,
      binary: AGENT_ENGINE_CATALOG[this.engine].cliBinary,
      args,
      cwd: context.workspacePath,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      usesNativeFork,
      strictMcpIsolated: true,
      systemPromptPayload,
      generatedFiles: bundle.files,
    };
  }
}

/**
 * Registry holding all 5 first-wave runtime adapters.
 */
export class RuntimeAdapterRegistry {
  private readonly adapters: Record<AgentEngineId, AgentRuntimeAdapter>;

  constructor(options: RuntimeAdapterOptions = {}) {
    this.adapters = {
      "claude-code": new ClaudeCodeAdapter(options),
      codex: new CodexAdapter(options),
      opencode: new OpenCodeAdapter(options),
      dsh: new DshAdapter(options),
      codebuddy: new CodeBuddyAdapter(options),
    };
  }

  getAdapter(engine: AgentEngineId): AgentRuntimeAdapter {
    return this.adapters[engine];
  }

  listAdapters(): AgentRuntimeAdapter[] {
    return Object.values(this.adapters);
  }

  async cancelShareAcrossEngines(shareId: string): Promise<void> {
    await Promise.all(
      Object.values(this.adapters).map(async (adapter) => {
        if (adapter.cancelActiveSession) {
          await adapter.cancelActiveSession(shareId);
        }
      }),
    );
  }
}

export function createRuntimeAdapterRegistry(
  options: RuntimeAdapterOptions = {},
): RuntimeAdapterRegistry {
  return new RuntimeAdapterRegistry(options);
}
