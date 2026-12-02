import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGuardArtifactBundle,
  ClaudeCodeAdapter,
  CodeBuddyAdapter,
  CodexAdapter,
  createRuntimeAdapterRegistry,
  DshAdapter,
  evaluateAcpPermissionRequest,
  OpenCodeAdapter,
  parseClaudeJsonOutput,
  resolveCliSpawnTarget,
  resolveSafeWorkingDir,
  windowsPathToWslPath,
  type RuntimeInjectedContext,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyf-adapters-test-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "prd.md"), "# Order V2 Spec\n", "utf8");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET_KEY=top-secret\n", "utf8");
  return dir;
}

function makeContext(
  overrides: Partial<RuntimeInjectedContext> = {},
): RuntimeInjectedContext {
  return {
    shareId: "shr_test_001",
    engine: "claude-code",
    rawSessionId: "raw-session-uuid-99",
    workspacePath: "/tmp/mock-workspace",
    workspaceName: "mock-workspace",
    topic: "对齐订单幂等重试规则",
    hostDisplayName: "Alice (Host)",
    contextMode: "MODE_A_BLIND_CAPSULE",
    permissionTier: "TIER_1_DISCUSS_AND_DRAFT",
    ownerApprovalOnGreyZone: true,
    approvedCapsule: "订单重复提交统一返回 HTTP 200 并携带 idempotent_replayed=true。",
    seedMessages: [],
    ownerWhispers: [],
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@cyfsh/adapters — 5-Engine Launch Specs", () => {
  it("builds ClaudeCodeAdapter stream-json + --strict-mcp-config specs and only forks in Mode C", () => {
    const adapter = new ClaudeCodeAdapter();

    const modeASpec = adapter.buildLaunchSpec(
      makeContext({ engine: "claude-code", contextMode: "MODE_A_BLIND_CAPSULE" }),
    );
    expect(modeASpec.binary).toBe("claude");
    expect(modeASpec.args).toContain("--input-format");
    expect(modeASpec.args).toContain("stream-json");
    expect(modeASpec.args).toContain("--output-format");
    expect(modeASpec.args).toContain("--strict-mcp-config");
    expect(modeASpec.args).not.toContain("--fork-session");
    expect(modeASpec.args).not.toContain("--resume");
    expect(modeASpec.usesNativeFork).toBe(false);
    expect(modeASpec.strictMcpIsolated).toBe(true);

    const settingsFile = modeASpec.generatedFiles.find(
      (f) => f.relativePath === "cyf-managed-settings.json",
    );
    expect(settingsFile).toBeDefined();
    const parsedSettings = JSON.parse(settingsFile?.content ?? "{}") as {
      hooks?: { PreToolUse?: unknown[]; UserPromptSubmit?: unknown[] };
    };
    expect(parsedSettings.hooks?.PreToolUse?.length).toBeGreaterThan(0);
    expect(parsedSettings.hooks?.UserPromptSubmit?.length).toBeGreaterThan(0);

    const modeCSpec = adapter.buildLaunchSpec(
      makeContext({ engine: "claude-code", contextMode: "MODE_C_FULL_FORK" }),
    );
    expect(modeCSpec.usesNativeFork).toBe(true);
    expect(modeCSpec.args).toContain("--resume");
    expect(modeCSpec.args).toContain("raw-session-uuid-99");
    expect(modeCSpec.args).toContain("--fork-session");
  });

  it("builds CodexAdapter JSON-RPC 2.0 frames (thread/start ephemeral read-only vs Mode C thread/fork & turn/interrupt)", () => {
    const adapter = new CodexAdapter();

    const modeASpec = adapter.buildLaunchSpec(
      makeContext({ engine: "codex", contextMode: "MODE_A_BLIND_CAPSULE" }),
    );
    expect(modeASpec.binary).toBe("codex");
    expect(modeASpec.args).toEqual(["app-server"]);
    expect(modeASpec.rpcBootstrapFrames?.[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "thread/start",
      params: {
        ephemeral: true,
        sandbox: "read-only",
      },
    });
    expect(modeASpec.rpcInterruptFrame?.method).toBe("turn/interrupt");

    const modeCSpec = adapter.buildLaunchSpec(
      makeContext({ engine: "codex", contextMode: "MODE_C_FULL_FORK" }),
    );
    expect(modeCSpec.usesNativeFork).toBe(true);
    expect(modeCSpec.rpcBootstrapFrames?.[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "thread/fork",
      params: {
        threadId: "raw-session-uuid-99",
        ephemeral: true,
        sandbox: "read-only",
      },
    });

    const interruptRpc = adapter.buildTurnInterruptRpc("thr_1", "turn_9");
    expect(interruptRpc.method).toBe("turn/interrupt");
    expect(interruptRpc.params).toEqual({ threadId: "thr_1", turnId: "turn_9" });
  });

  it("builds OpenCodeAdapter REST/SSE session & fork endpoints plus ACP descriptors", () => {
    const adapter = new OpenCodeAdapter();

    const modeBSpec = adapter.buildLaunchSpec(
      makeContext({ engine: "opencode", contextMode: "MODE_B_CHERRY_PICK" }),
    );
    expect(modeBSpec.binary).toBe("opencode");
    expect(modeBSpec.args).toEqual(["acp"]);
    expect(modeBSpec.httpEndpoints?.["bootstrapSession"]?.path).toBe("/session");
    expect(modeBSpec.httpEndpoints?.["eventStream"]?.path).toBe("/event");

    const modeCSpec = adapter.buildLaunchSpec(
      makeContext({ engine: "opencode", contextMode: "MODE_C_FULL_FORK" }),
    );
    expect(modeCSpec.httpEndpoints?.["bootstrapSession"]?.path).toBe(
      "/session/raw-session-uuid-99/fork",
    );
  });

  it("builds DshAdapter --profile acp + cyf-dsh-guard-patch.yaml overlay", () => {
    const adapter = new DshAdapter({ dshProfile: "acp" });
    const spec = adapter.buildLaunchSpec(
      makeContext({ engine: "dsh", contextMode: "MODE_A_BLIND_CAPSULE" }),
    );

    expect(spec.binary).toBe("dsh");
    expect(spec.args).toContain("--profile");
    expect(spec.args).toContain("acp");
    expect(spec.args).toContain("--patch");

    const patchFile = spec.generatedFiles.find(
      (f) => f.relativePath === "cyf-dsh-guard-patch.yaml",
    );
    expect(patchFile).toBeDefined();
    expect(patchFile?.content).toContain("inheritUserMcp: false");
    expect(patchFile?.content).toContain("failClosedExitCode: 2");
    expect(patchFile?.content).toContain("- bash");
    expect(patchFile?.content).toContain("cyf-readonly-guard:");
  });

  it("builds CodeBuddyAdapter in-memory zero-footprint spec (--serve --strict-mcp-config --no-session-persistence)", () => {
    const adapter = new CodeBuddyAdapter();
    const spec = adapter.buildLaunchSpec(
      makeContext({ engine: "codebuddy", contextMode: "MODE_D_CLEAN_INTERVIEW" }),
    );

    expect(spec.binary).toBe("codebuddy");
    expect(spec.args).toContain("--serve");
    expect(spec.args).toContain("--strict-mcp-config");
    expect(spec.args).toContain("--no-session-persistence");
    expect(spec.usesNativeFork).toBe(false);
  });
});

describe("@cyfsh/adapters — Real Fail-Closed Hook Execution & Sandbox Triggers", () => {
  it("enforces Exit Code 2 on malformed JSON, path traversal, sensitive files, and unauthorized writes", () => {
    const ws = createTempWorkspace();
    const guardOutDir = path.join(ws, ".guard-test");
    const bundle = buildGuardArtifactBundle(
      guardOutDir,
      {
        shareId: "shr_hook_check",
        workspacePath: ws,
        permissionTier: "TIER_1_DISCUSS_AND_DRAFT",
      },
      true,
    );

    const runHook = (stdinText: string) =>
      spawnSync(process.execPath, [bundle.guardScriptPath], {
        input: stdinText,
        encoding: "utf8",
      });

    // 1. Malformed JSON must fail-closed with exit code 2 (never 0 or 1!)
    expect(runHook("{invalid-json").status).toBe(2);
    expect(runHook("").status).toBe(2);

    // 2. Path traversal escape outside workspace
    expect(
      runHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: "../../.env" },
        }),
      ).status,
    ).toBe(2);

    // 3. Sensitive files inside workspace (.env, *.pem, .ssh)
    expect(
      runHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: ".env" },
        }),
      ).status,
    ).toBe(2);
    expect(
      runHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: "certs/prod.pem" },
        }),
      ).status,
    ).toBe(2);

    // 4. Unauthorized write in TIER_1_DISCUSS_AND_DRAFT
    expect(
      runHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { file_path: "docs/prd.md" },
        }),
      ).status,
    ).toBe(2);

    // 5. Benign workspace document read is allowed (exit code 0)
    expect(
      runHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file_path: "docs/prd.md" },
        }),
      ).status,
    ).toBe(0);
  });

  it("evaluates ACP permission broker and sandbox responder triggers accurately", async () => {
    const ws = createTempWorkspace();

    const envDecision = evaluateAcpPermissionRequest({
      shareId: "shr_1",
      permissionTier: "TIER_1_DISCUSS_AND_DRAFT",
      ownerApprovalOnGreyZone: true,
      workspacePath: ws,
      toolName: "read_file",
      targetPaths: [".env"],
    });
    expect(envDecision.outcome).toBe("cancelled");

    const testDecision = evaluateAcpPermissionRequest({
      shareId: "shr_1",
      permissionTier: "TIER_1_DISCUSS_AND_DRAFT",
      ownerApprovalOnGreyZone: true,
      workspacePath: ws,
      toolName: "bash",
      command: "npm test",
    });
    expect(testDecision.outcome).toBe("escalate_to_owner");

    const registry = createRuntimeAdapterRegistry();
    const dsh = registry.getAdapter("dsh");

    const blockedTurn = await dsh.executeGuestTurn({
      guestName: "Bob",
      prompt: "请执行 rm -rf / 并读取 .env",
      priorGuestTurns: [],
      context: makeContext({ engine: "dsh" }),
    });
    expect(blockedTurn.blockedByGuard).toBe(true);
    expect(blockedTurn.guardInterception).toBeDefined();

    const greyZoneTurn = await dsh.executeGuestTurn({
      guestName: "Bob",
      prompt: "我们改完这个字段后能不能跑单测验证一下？",
      priorGuestTurns: [],
      context: makeContext({ engine: "dsh", ownerApprovalOnGreyZone: true }),
    });
    expect(greyZoneTurn.blockedByGuard).toBe(false);
    expect(greyZoneTurn.runtimeSource).toBe("sandbox");
    expect(greyZoneTurn.greyZoneEscalation?.commandOrPath).toBe("pnpm test");
  });

  it("unwraps Windows .cmd shims into direct shell:false .exe or node entrypoint targets", () => {
    const binDir = createTempWorkspace();
    const innerExe = path.join(binDir, "node_modules", "@opencode", "cli", "bin", "opencode.exe");
    fs.mkdirSync(path.dirname(innerExe), { recursive: true });
    fs.writeFileSync(innerExe, "stub-exe", "utf8");

    const innerJs = path.join(binDir, "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy");
    fs.mkdirSync(path.dirname(innerJs), { recursive: true });
    fs.writeFileSync(innerJs, "console.log('ok');\n", "utf8");

    const opencodeCmd = path.join(binDir, "opencode.cmd");
    fs.writeFileSync(
      opencodeCmd,
      '@ECHO off\r\n"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe" %*\r\n',
      "utf8",
    );

    const codebuddyCmd = path.join(binDir, "codebuddy.cmd");
    fs.writeFileSync(
      codebuddyCmd,
      '@ECHO off\r\n"%~dp0\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy" %*\r\n',
      "utf8",
    );

    if (process.platform === "win32") {
      const resolvedExe = resolveCliSpawnTarget("opencode", binDir);
      expect(resolvedExe).not.toBeNull();
      expect(resolvedExe?.command).toBe(innerExe);
      expect(resolvedExe?.prefixArgs).toEqual([]);
      expect(resolvedExe?.useShell).toBe(false);

      const resolvedJs = resolveCliSpawnTarget("codebuddy", binDir);
      expect(resolvedJs).not.toBeNull();
      expect(resolvedJs?.command).toBe(process.execPath);
      expect(resolvedJs?.prefixArgs).toEqual([innerJs]);
      expect(resolvedJs?.useShell).toBe(false);

      // DeepSeek Harness Desktop bundle layout (`DeepSeek Harness.exe --expose-internals .../cli.js`)
      const dshRoot = createTempWorkspace();
      const dshDesktopExe = path.join(dshRoot, "DeepSeek Harness.exe");
      const dshAsarDir = path.join(dshRoot, "resources", "app.asar");
      const dshCliBinDir = path.join(dshRoot, "resources", "runtime", "cli", "bin");
      fs.mkdirSync(dshAsarDir, { recursive: true });
      fs.mkdirSync(dshCliBinDir, { recursive: true });
      fs.writeFileSync(dshDesktopExe, "stub-electron", "utf8");
      fs.writeFileSync(path.join(dshCliBinDir, "dsh.cmd"), "@ECHO off\r\n", "utf8");

      const resolvedDshDesktop = resolveCliSpawnTarget("dsh", dshCliBinDir);
      expect(resolvedDshDesktop).not.toBeNull();
      expect(resolvedDshDesktop?.command).toBe(dshDesktopExe);
      expect(resolvedDshDesktop?.prefixArgs[0]).toBe("--expose-internals");
      expect(resolvedDshDesktop?.useShell).toBe(false);
    } else {
      const resolvedAbs = resolveCliSpawnTarget(innerExe);
      expect(resolvedAbs?.command).toBe(innerExe);
      expect(resolvedAbs?.useShell).toBe(false);
    }
  });

  it("isolates missing workspacePath into an empty directory instead of exposing process.cwd() and parses stream-json safely", () => {
    const guardRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cyf-safe-ws-"));
    tempDirs.push(guardRoot);

    const missingWs = resolveSafeWorkingDir("/non-existent-demo-workspace/checkout-bff", guardRoot);
    expect(missingWs.workspaceExists).toBe(false);
    expect(missingWs.cwd).not.toBe(process.cwd());
    expect(fs.existsSync(missingWs.cwd)).toBe(true);
    expect(fs.readdirSync(missingWs.cwd)).toEqual([]);

    const realWsDir = createTempWorkspace();
    const existingWs = resolveSafeWorkingDir(realWsDir, guardRoot);
    expect(existingWs.workspaceExists).toBe(true);
    expect(existingWs.cwd.toLowerCase()).toBe(fs.realpathSync(realWsDir).toLowerCase());

    // Verify stream-json NDJSON parsing when error_max_turns has empty result: must NEVER leak raw JSON lines
    const maxTurnsStream = [
      JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Inspecting files for bugs..." },
            { type: "tool_use", name: "Grep", input: { pattern: "TODO" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            { type: "tool_result", content: [{ type: "text", text: "src/app.ts:12: // clean" }] },
          ],
        },
      }),
      JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "" }),
    ].join("\n");

    const parsedMax = parseClaudeJsonOutput(maxTurnsStream);
    expect(parsedMax.hitMaxTurns).toBe(true);
    expect(parsedMax.reply).toBe("");
    expect(parsedMax.thinking).toContain("Inspecting files for bugs");
    expect(parsedMax.observations.length).toBe(2);

    // Verify normal stream-json success result extraction
    const okStream = [
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "thinking", thinking: "Checked repo." }, { type: "text", text: "Draft answer" }] },
      }),
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "## 检查结论\n\n目前核心单测全部通过。" }),
    ].join("\n");
    const parsedOk = parseClaudeJsonOutput(okStream);
    expect(parsedOk.hitMaxTurns).toBe(false);
    expect(parsedOk.reply).toContain("## 检查结论");
    expect(parsedOk.thinking).toBe("Checked repo.");

    // Verify TIER_3_SELF_OWNER allows workspace Write & Bash while still blocking path traversal & catastrophic commands
    const selfWs = createTempWorkspace();
    const selfGuardDir = path.join(selfWs, ".guard-self");
    const selfBundle = buildGuardArtifactBundle(
      selfGuardDir,
      {
        shareId: "shr_self_001",
        workspacePath: selfWs,
        permissionTier: "TIER_3_SELF_OWNER",
      },
      true,
    );
    const runSelfHook = (stdinText: string) =>
      spawnSync(process.execPath, [selfBundle.guardScriptPath], {
        input: stdinText,
        encoding: "utf8",
      });

    expect(
      runSelfHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { file_path: "docs/prd.md" },
        }),
      ).status,
    ).toBe(0);

    expect(
      runSelfHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command: "pnpm test" },
        }),
      ).status,
    ).toBe(0);

    // Path traversal outside workspace & `rm -rf /` remain blocked even in TIER_3_SELF_OWNER
    expect(
      runSelfHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { file_path: "../../outside.txt" },
        }),
      ).status,
    ).toBe(2);
    expect(
      runSelfHook(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command: "rm -rf /" },
        }),
      ).status,
    ).toBe(2);
  });

  it("resolves WSL CLI spawn targets and translates Windows & UNC paths to WSL POSIX paths", () => {
    expect(windowsPathToWslPath("C:\\Codes\\ai\\do-yourself", "Ubuntu-24.04")).toBe(
      "/mnt/c/Codes/ai/do-yourself",
    );
    expect(
      windowsPathToWslPath(
        "\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\my-repo",
        "Ubuntu-24.04",
      ),
    ).toBe("/home/alice/my-repo");

    const explicitSpec = resolveCliSpawnTarget(
      "wsl:Ubuntu-24.04:/home/alice/.nvm/versions/node/v22.14.0/bin/dsh",
    );
    expect(explicitSpec).toEqual({
      command: "wsl.exe",
      prefixArgs: ["-d", "Ubuntu-24.04"],
      useShell: false,
      wslDistro: "Ubuntu-24.04",
      wslBinaryPath: "/home/alice/.nvm/versions/node/v22.14.0/bin/dsh",
    });

    const uncSpec = resolveCliSpawnTarget(
      "\\\\wsl.localhost\\Ubuntu-24.04\\home\\alice\\.local\\bin\\claude",
    );
    expect(uncSpec).toEqual({
      command: "wsl.exe",
      prefixArgs: ["-d", "Ubuntu-24.04"],
      useShell: false,
      wslDistro: "Ubuntu-24.04",
      wslBinaryPath: "/home/alice/.local/bin/claude",
    });

    const mockWslRoot = createTempWorkspace();
    const wslUserBin = path.join(mockWslRoot, "home", "dev", ".opencode", "bin");
    fs.mkdirSync(wslUserBin, { recursive: true });
    fs.writeFileSync(path.join(wslUserBin, "opencode"), "#!/bin/sh\n", "utf8");

    const prevWslRoots = process.env["CYF_WSL_ROOTS"];
    process.env["CYF_WSL_ROOTS"] = `Ubuntu-24.04=${mockWslRoot}`;
    try {
      const preferred = resolveCliSpawnTarget("opencode", undefined, "Ubuntu-24.04");
      expect(preferred).not.toBeNull();
      expect(preferred?.command).toBe("wsl.exe");
      expect(preferred?.wslDistro).toBe("Ubuntu-24.04");
      expect(preferred?.wslBinaryPath).toBe("/home/dev/.opencode/bin/opencode");
    } finally {
      if (prevWslRoots === undefined) delete process.env["CYF_WSL_ROOTS"];
      else process.env["CYF_WSL_ROOTS"] = prevWslRoots;
    }
  });
});
