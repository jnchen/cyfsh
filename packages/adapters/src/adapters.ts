import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildPosixCandidateBinDirsForHome,
  detectCliBinary,
  detectWslCliBinary,
  parseWslUncRoot,
} from "@cyfsh/discovery";
import { AGENT_ENGINE_CATALOG, type AgentEngineId } from "@cyfsh/protocol";
import {
  buildGuardArtifactBundle,
  type GuardGeneratorOptions,
} from "./guard-generator.js";
import {
  buildRuntimeSystemEnvelope,
  runSandboxResponder,
} from "./sandbox-responder.js";
import type {
  AgentRuntimeAdapter,
  EngineLaunchSpec,
  ResolvedSpawnTarget,
  RuntimeInjectedContext,
  RuntimeStreamEvent,
  RuntimeTurnRequest,
  RuntimeTurnResult,
} from "./types.js";

export interface RuntimeAdapterOptions {
  /**
   * Execution mode:
   * - `"auto"` (default): invokes real local CLI binary in normal runtime; uses deterministic sandbox in unit tests (`VITEST=true` / `NODE_ENV=test`)
   * - `"live"`: always invokes real local CLI binary with Fail-Closed hooks & strict MCP isolation
   * - `"sandbox"`: deterministic local zero-API-key responder for offline/unit tests
   */
  executionMode?: "auto" | "sandbox" | "live";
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
  /**
   * Per-turn live CLI timeout in milliseconds (default: 120_000).
   */
  turnTimeoutMs?: number;
}

/**
 * Resolves a CLI binary across PATH, unwrapping Windows `.cmd` npm shims into direct
 * `.exe` or `node <entrypoint>` invocations (`shell: false`) to prevent Node 22 `EINVAL`
 * and `cmd.exe` argument mangling.
 */
const ADAPTER_BIN_ENV_OVERRIDES: Readonly<Record<string, readonly string[]>> = {
  claude: ["CE_CLAUDE_CLI_PATH", "CE_CLAUDE_BIN", "CLAUDE_BIN"],
  codex: ["CE_CODEX_BIN", "CODEX_BIN"],
  opencode: ["CE_OPENCODE_BIN", "OPENCODE_BIN"],
  dsh: ["CE_DSH_BIN", "DSH_BIN"],
  codebuddy: ["CE_CODEBUDDY_BIN", "CODEBUDDY_BIN"],
};

function listSortedSubdirsDesc(parentDir: string): string[] {
  if (!parentDir) return [];
  try {
    return fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
  } catch {
    return [];
  }
}

function extraKnownSpawnDirs(binaryName: string): string[] {
  const home = process.env["CYF_HOME_OVERRIDE"]?.trim() || os.homedir();
  if (process.platform !== "win32") {
    return buildPosixCandidateBinDirsForHome(home, binaryName, {
      ...(process.env["NVM_DIR"] ? { nvmDir: process.env["NVM_DIR"] } : {}),
      ...(process.env["FNM_DIR"] ? { fnmDir: process.env["FNM_DIR"] } : {}),
      ...(process.env["PNPM_HOME"] ? { pnpmHome: process.env["PNPM_HOME"] } : {}),
    });
  }

  const dirs: string[] = [path.join(home, ".local", "bin")];
  const localAppData = process.env["LOCALAPPDATA"] ?? path.join(home, "AppData", "Local");
  const appData = process.env["APPDATA"] ?? path.join(home, "AppData", "Roaming");
  const progFiles = process.env["ProgramFiles"];
  const programData = process.env["ProgramData"];

  if (process.env["PNPM_HOME"]) {
    dirs.push(process.env["PNPM_HOME"]);
  }
  dirs.push(
    path.join(appData, "npm"),
    path.join(appData, "pnpm"),
    path.join(localAppData, "pnpm"),
    path.join(localAppData, "Volta", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, "scoop", "shims"),
    path.join(home, ".cargo", "bin"),
  );

  if (process.env["NVM_SYMLINK"]) {
    dirs.push(process.env["NVM_SYMLINK"]);
  }
  const sysDrive = process.env["SystemDrive"] ?? "C:";
  dirs.push(path.join(`${sysDrive}\\`, "nvm4w", "nodejs"));
  if (progFiles) {
    dirs.push(path.join(progFiles, "nodejs"));
  }

  const winNvmRoots = Array.from(
    new Set(
      [
        process.env["NVM_HOME"] ?? "",
        path.join(appData, "nvm"),
        path.join(localAppData, "nvm"),
        programData ? path.join(programData, "nvm") : "",
      ].filter(Boolean),
    ),
  );
  for (const nvmRoot of winNvmRoots) {
    for (const ver of listSortedSubdirsDesc(nvmRoot)) {
      dirs.push(path.join(nvmRoot, ver));
    }
  }
  const winFnmRoots = Array.from(
    new Set(
      [
        process.env["FNM_DIR"] ? path.join(process.env["FNM_DIR"], "node-versions") : "",
        path.join(appData, "fnm", "node-versions"),
        path.join(localAppData, "fnm", "node-versions"),
        path.join(home, ".fnm", "node-versions"),
      ].filter(Boolean),
    ),
  );
  for (const fnmRoot of winFnmRoots) {
    for (const ver of listSortedSubdirsDesc(fnmRoot)) {
      dirs.push(path.join(fnmRoot, ver, "installation"));
    }
  }

  if (binaryName === "claude") {
    dirs.push(path.join(home, ".claude", "local"), path.join(home, ".claude", "bin"));
  } else if (binaryName === "dsh") {
    dirs.push(
      path.join(localAppData, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin"),
      path.join(localAppData, "Programs", "DeepSeek Harness", "resources", "runtime", "bin"),
      ...(progFiles
        ? [
            path.join(progFiles, "DeepSeek Harness", "resources", "runtime", "cli", "bin"),
            path.join(progFiles, "DeepSeek Harness", "resources", "runtime", "bin"),
          ]
        : []),
      path.join(home, ".dsh", "bin"),
    );
  } else if (binaryName === "codex") {
    dirs.push(
      path.join(localAppData, "Programs", "OpenAI", "Codex", "bin"),
      path.join(home, ".codex", "bin"),
    );
  } else if (binaryName === "opencode") {
    dirs.push(path.join(home, ".opencode", "bin"));
  } else if (binaryName === "codebuddy") {
    dirs.push(
      path.join(localAppData, "codebuddy", "bin"),
      path.join(localAppData, "Programs", "CodeBuddy", "resources", "app.asar.unpacked", "cli", "bin"),
      path.join(localAppData, "Programs", "WorkBuddy", "resources", "app.asar.unpacked", "cli", "bin"),
      path.join(home, ".codebuddy", "bin"),
      path.join(home, ".workbuddy", "bin"),
    );
  }
  return dirs;
}

function buildWslSpawnTarget(distro: string, posixBinaryPath: string): ResolvedSpawnTarget {
  return {
    command: "wsl.exe",
    prefixArgs: ["-d", distro],
    useShell: false,
    wslDistro: distro,
    wslBinaryPath: posixBinaryPath,
  };
}

function parseExplicitWslBinarySpec(spec: string): ResolvedSpawnTarget | null {
  const match = /^wsl:([^:]+):(\/.+)$/i.exec(spec.trim());
  if (match && match[1] && match[2]) {
    return buildWslSpawnTarget(match[1].trim(), match[2].trim());
  }
  const uncInfo = parseWslUncRoot(spec.trim());
  if (uncInfo && uncInfo.posixSubpath !== "/") {
    return buildWslSpawnTarget(uncInfo.distro, uncInfo.posixSubpath);
  }
  return null;
}

/**
 * Converts a host Windows drive or `\\wsl.localhost\<Distro>\...` path into a POSIX path
 * inside the target WSL distribution (`/mnt/<drive>/...` or `/home/...`).
 */
export function windowsPathToWslPath(hostPath: string, targetDistro?: string): string {
  const clean = hostPath
    .trim()
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "");
  if (!clean) {
    return "/";
  }

  const wslUnc = parseWslUncRoot(clean);
  if (
    wslUnc &&
    (!targetDistro || wslUnc.distro.toLowerCase() === targetDistro.toLowerCase())
  ) {
    return wslUnc.posixSubpath || "/";
  }

  const driveMatch = /^([a-zA-Z]):(?:[\\/](.*))?$/.exec(clean);
  if (driveMatch && driveMatch[1]) {
    const drive = driveMatch[1].toLowerCase();
    const rest = (driveMatch[2] ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
    return rest ? `/mnt/${drive}/${rest}` : `/mnt/${drive}`;
  }

  if (clean.startsWith("/")) {
    return clean;
  }
  return clean.replace(/\\/g, "/");
}

function toTargetFsPath(hostPath: string, target: ResolvedSpawnTarget): string {
  return target.wslDistro ? windowsPathToWslPath(hostPath, target.wslDistro) : hostPath;
}

function buildTargetGuardOptions(
  artifactsDir: string,
  baseOptions: GuardGeneratorOptions,
  target: ResolvedSpawnTarget,
): GuardGeneratorOptions {
  if (!target.wslDistro) {
    return baseOptions;
  }
  const wslNode = detectWslCliBinary("node", target.wslDistro);
  const resolvedGuardScript = path.join(
    path.resolve(artifactsDir),
    "cyf-fail-closed-guard.mjs",
  );
  if (wslNode && wslNode.distro.toLowerCase() === target.wslDistro.toLowerCase()) {
    return {
      ...baseOptions,
      workspacePath: windowsPathToWslPath(baseOptions.workspacePath, target.wslDistro),
      hookNodeCommand: wslNode.posixPath,
      hookScriptPathForSettings: windowsPathToWslPath(resolvedGuardScript, target.wslDistro),
    };
  }
  // Fallback when WSL distro has standalone CLI binary without Linux Node.js: invoke host Windows node.exe via WSL binfmt interop
  return {
    ...baseOptions,
    hookNodeCommand: windowsPathToWslPath(process.execPath, target.wslDistro),
    hookScriptPathForSettings: resolvedGuardScript,
  };
}

export function resolveCliSpawnTarget(
  binaryName: string,
  customPathEnv?: string,
  preferredWslDistro?: string,
): ResolvedSpawnTarget | null {
  const explicitWsl = parseExplicitWslBinarySpec(binaryName);
  if (explicitWsl) {
    return explicitWsl;
  }

  if (path.isAbsolute(binaryName) && fs.existsSync(binaryName)) {
    return unwrapCmdShimIfNeeded(binaryName);
  }

  if (customPathEnv === undefined) {
    for (const envKey of ADAPTER_BIN_ENV_OVERRIDES[binaryName] ?? []) {
      const explicit = process.env[envKey]?.trim();
      if (!explicit) continue;
      const wslOverride = parseExplicitWslBinarySpec(explicit);
      if (wslOverride) {
        return wslOverride;
      }
      if (fs.existsSync(explicit)) {
        try {
          if (fs.statSync(explicit).isFile()) {
            return unwrapCmdShimIfNeeded(explicit);
          }
        } catch {
          // Fall through
        }
      }
    }

    // When a session originates from a specific WSL distro, prefer the matching WSL-installed CLI
    // so Mode C native `--resume`/`fork` and Linux toolchains match the session's native home.
    if (preferredWslDistro) {
      const preferredHit = detectWslCliBinary(binaryName, preferredWslDistro);
      if (
        preferredHit &&
        preferredHit.distro.toLowerCase() === preferredWslDistro.toLowerCase()
      ) {
        return buildWslSpawnTarget(preferredHit.distro, preferredHit.posixPath);
      }
    }
  }

  const rawPath = customPathEnv ?? process.env["PATH"] ?? process.env["Path"] ?? "";
  const pathDirs = [
    ...rawPath.split(path.delimiter).filter(Boolean),
    ...(customPathEnv === undefined ? extraKnownSpawnDirs(binaryName) : []),
  ];

  const extensions =
    process.platform === "win32"
      ? [".exe", ".cmd", ".bat", ".ps1"]
      : [""];

  for (const dir of pathDirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          return unwrapCmdShimIfNeeded(candidate);
        }
      } catch {
        // Ignore inaccessible PATH directory
      }
    }
  }

  if (customPathEnv === undefined) {
    if (process.platform !== "win32") {
      // Fallback to cached POSIX login-shell (`zsh`/`bash` -lc `command -v`) when custom profile PATH is used
      const detected = detectCliBinary(binaryName);
      if (detected.binaryInstalled && detected.binaryPath) {
        return unwrapCmdShimIfNeeded(detected.binaryPath);
      }
      return null;
    }

    const wslFallback = detectWslCliBinary(binaryName, preferredWslDistro);
    if (wslFallback) {
      return buildWslSpawnTarget(wslFallback.distro, wslFallback.posixPath);
    }
  }

  return null;
}

function unwrapCmdShimIfNeeded(resolvedBinaryPath: string): ResolvedSpawnTarget {
  const lower = resolvedBinaryPath.toLowerCase();
  if (process.platform !== "win32" || (!lower.endsWith(".cmd") && !lower.endsWith(".bat"))) {
    return { command: resolvedBinaryPath, prefixArgs: [], useShell: false };
  }

  try {
    const dp0 = path.dirname(resolvedBinaryPath);
    // DeepSeek Harness Desktop Windows bundle (`DeepSeek Harness.exe --expose-internals .../cli.js`)
    if (path.basename(lower, path.extname(lower)) === "dsh") {
      const desktopExe = path.resolve(dp0, "..", "..", "..", "..", "DeepSeek Harness.exe");
      const appAsar = path.resolve(dp0, "..", "..", "..", "app.asar");
      const cliJs = path.join(
        appAsar,
        "dsh",
        "node_modules",
        "@deepseek-ai",
        "dsh-desktop-host",
        "lib",
        "cli.js",
      );
      if (fs.existsSync(desktopExe) && fs.existsSync(appAsar)) {
        return {
          command: desktopExe,
          prefixArgs: ["--expose-internals", cliJs],
          useShell: false,
        };
      }
    }

    const cmdText = fs.readFileSync(resolvedBinaryPath, "utf8");
    const matches = cmdText.matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"\r\n]+)"/gi);
    for (const match of matches) {
      const rel = match[1]?.trim();
      if (!rel) continue;
      // Skip node.exe itself in `"%dp0%\node.exe" "%dp0%\node_modules\..."` so we pick the real CLI target
      if (/^(?:node|iojs)(?:\.exe)?$/i.test(path.basename(rel))) {
        continue;
      }
      const innerPath = path.resolve(dp0, rel);
      if (fs.existsSync(innerPath) && fs.statSync(innerPath).isFile()) {
        if (innerPath.toLowerCase().endsWith(".exe")) {
          return { command: innerPath, prefixArgs: [], useShell: false };
        }
        return {
          command: process.execPath,
          prefixArgs: [innerPath],
          useShell: false,
        };
      }
    }
  } catch {
    // Fall back to shell execution if .cmd wrapper cannot be inspected
  }

  return { command: resolvedBinaryPath, prefixArgs: [], useShell: true };
}

function resolveEffectiveMode(options: RuntimeAdapterOptions): "live" | "sandbox" {
  const envMode = process.env["CYF_RUNTIME_MODE"]?.trim().toLowerCase();
  if (envMode === "sandbox") return "sandbox";
  if (envMode === "live") return "live";

  if (options.executionMode === "sandbox") return "sandbox";
  if (options.executionMode === "live") return "live";

  // In automated Vitest / test runs without explicit `executionMode: "live"`, keep tests deterministic
  if (process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test") {
    return "sandbox";
  }
  return "live";
}

function resolveSafeWorkingDir(
  workspacePath: string,
  artifactsDir: string,
): { cwd: string; workspaceExists: boolean } {
  try {
    if (
      workspacePath &&
      fs.existsSync(workspacePath) &&
      fs.statSync(workspacePath).isDirectory()
    ) {
      return { cwd: fs.realpathSync(workspacePath), workspaceExists: true };
    }
  } catch {
    // Fall through to isolated empty directory
  }
  const isolatedDir = path.join(artifactsDir, "isolated-cwd");
  fs.mkdirSync(isolatedDir, { recursive: true });
  return {
    cwd: fs.existsSync(isolatedDir) ? fs.realpathSync(isolatedDir) : isolatedDir,
    workspaceExists: false,
  };
}

function buildConversationTurnPayload(request: RuntimeTurnRequest): string {
  const lines: string[] = [];

  if (request.priorGuestTurns.length > 0) {
    lines.push("<prior_guest_discussion>");
    for (const turn of request.priorGuestTurns.slice(-16)) {
      if (turn.blockedByGuard) continue;
      const speaker =
        turn.role === "guest"
          ? `Colleague (${turn.guestName ?? request.guestName})`
          : "AI Assistant";
      lines.push(`[${speaker}]:\n${turn.content}`);
    }
    lines.push("</prior_guest_discussion>", "");
  }

  lines.push(
    `[Colleague (${request.guestName})]:`,
    request.prompt,
  );
  return lines.join("\n");
}

interface ParsedCliStreamOutput {
  reply: string;
  thinking: string;
  observations: string[];
  hitMaxTurns: boolean;
  resultError: string;
}

function extractToolResultSnippet(rawContent: unknown): string {
  if (typeof rawContent === "string") {
    return rawContent.trim();
  }
  if (Array.isArray(rawContent)) {
    const parts: string[] = [];
    for (const item of rawContent) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        if (typeof rec["text"] === "string") {
          parts.push(rec["text"]);
        }
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

function parseStructuredJsonRecords(records: Record<string, unknown>[]): ParsedCliStreamOutput {
  const replyParts: string[] = [];
  const thinkingParts: string[] = [];
  const observations: string[] = [];
  let finalResult: string | null = null;
  let hitMaxTurns = false;
  let resultError = "";

  for (const obj of records) {
    const recType = typeof obj["type"] === "string" ? obj["type"] : "";
    if (recType === "result") {
      const subtype = typeof obj["subtype"] === "string" ? obj["subtype"] : "";
      const isError = obj["is_error"] === true || subtype.startsWith("error_");
      if (subtype === "error_max_turns") {
        hitMaxTurns = true;
      }
      const resStr = typeof obj["result"] === "string" ? obj["result"].trim() : "";
      if (isError) {
        resultError = resStr || subtype;
      } else if (resStr.length > 0) {
        finalResult = resStr;
      }
    } else if (recType === "reasoning") {
      for (const key of ["rawContent", "summary", "content"]) {
        const arr = obj[key];
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (typeof item === "object" && item !== null) {
              const b = item as Record<string, unknown>;
              const t =
                typeof b["text"] === "string"
                  ? b["text"]
                  : typeof b["thinking"] === "string"
                    ? b["thinking"]
                    : "";
              if (t) thinkingParts.push(t);
            }
          }
        }
      }
    } else if (
      (recType === "assistant" && typeof obj["message"] === "object" && obj["message"] !== null) ||
      (recType === "message" && obj["role"] === "assistant")
    ) {
      const msg =
        recType === "assistant"
          ? (obj["message"] as Record<string, unknown>)
          : obj;
      if (Array.isArray(msg["content"])) {
        for (const block of msg["content"]) {
          if (typeof block === "object" && block !== null) {
            const b = block as Record<string, unknown>;
            const bType = typeof b["type"] === "string" ? b["type"] : "";
            if (
              (bType === "text" || bType === "output_text") &&
              typeof b["text"] === "string"
            ) {
              const textVal = b["text"].trim();
              if (textVal) replyParts.push(textVal);
            } else if (
              (bType === "thinking" || bType === "reasoning" || bType === "reasoning_text") &&
              (typeof b["thinking"] === "string" || typeof b["text"] === "string")
            ) {
              thinkingParts.push(
                typeof b["thinking"] === "string" ? b["thinking"] : (b["text"] as string),
              );
            } else if (bType === "tool_use" && typeof b["name"] === "string") {
              if (observations.length < 16) {
                const inputPreview = JSON.stringify(b["input"] ?? {}).slice(0, 240);
                observations.push(`[Tool Call: ${b["name"]}] ${inputPreview}`);
              }
            }
          }
        }
      } else if (typeof msg["content"] === "string" && msg["content"].trim()) {
        replyParts.push(msg["content"].trim());
      }
    } else if (
      recType === "user" &&
      typeof obj["message"] === "object" &&
      obj["message"] !== null
    ) {
      const msg = obj["message"] as Record<string, unknown>;
      if (Array.isArray(msg["content"]) && observations.length < 16) {
        for (const block of msg["content"]) {
          if (typeof block === "object" && block !== null) {
            const b = block as Record<string, unknown>;
            if (b["type"] === "tool_result") {
              const snippet = extractToolResultSnippet(b["content"]);
              if (snippet && !snippet.includes("[CYFGuard]")) {
                observations.push(
                  `[Tool Result]: ${snippet.length > 1200 ? `${snippet.slice(0, 1200)}...` : snippet}`,
                );
              }
            }
          }
        }
      }
    } else if (!recType && typeof obj["result"] === "string" && obj["result"].trim()) {
      finalResult = obj["result"].trim();
    } else if (!recType && typeof obj["content"] === "string" && obj["content"].trim()) {
      replyParts.push(obj["content"].trim());
    }
  }

  const joinedReply = replyParts.join("\n\n").trim();
  return {
    reply: (finalResult && finalResult.length > 0 ? finalResult : joinedReply).trim(),
    thinking: thinkingParts.join("\n").trim(),
    observations,
    hitMaxTurns,
    resultError,
  };
}

function sanitizeRelativeToolSummary(rawValue: string, workspaceRoot: string): string {
  const normVal = rawValue.replace(/\\/g, "/").trim();
  const normWs = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "").trim();
  if (!normVal) return "";
  if (normWs) {
    const lowerVal = normVal.toLowerCase();
    const lowerWs = normWs.toLowerCase();
    if (lowerVal === lowerWs) return ".";
    if (lowerVal.startsWith(`${lowerWs}/`)) {
      return normVal.slice(normWs.length + 1);
    }
  }
  // Never expose absolute host home/system paths in live UI summaries
  if (/^(?:[a-zA-Z]:\/|\/Users\/|\/home\/)/.test(normVal)) {
    const parts = normVal.split("/").filter(Boolean);
    return parts.slice(-2).join("/");
  }
  return normVal;
}

function summarizeStreamToolInput(input: unknown, workspaceRoot: string): string {
  if (typeof input !== "object" || input === null) return "";
  const rec = input as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["pattern", "query", "glob"] as const) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      parts.push(rec[key].trim().slice(0, 60));
      break;
    }
  }
  for (const key of ["file_path", "path", "target_file"] as const) {
    if (typeof rec[key] === "string" && rec[key].trim()) {
      const rel = sanitizeRelativeToolSummary(rec[key], workspaceRoot);
      if (rel && rel !== ".") parts.push(rel.slice(0, 80));
      break;
    }
  }
  if (parts.length === 0 && typeof rec["command"] === "string" && rec["command"].trim()) {
    parts.push(rec["command"].trim().slice(0, 60));
  }
  return parts.join(" in ");
}

function createClaudeStreamLineInspector(
  workspaceRoot: string,
  onStreamEvent?: (event: RuntimeStreamEvent) => void,
): {
  executedTools: string[];
  onLine: (line: string) => boolean;
} {
  const executedTools: string[] = [];

  const onLine = (line: string): boolean => {
    if (!line.startsWith("{")) return false;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const recType = typeof obj["type"] === "string" ? obj["type"] : "";

      if (recType === "system" && obj["subtype"] === "init") {
        const tools = Array.isArray(obj["tools"])
          ? obj["tools"].filter((t): t is string => typeof t === "string")
          : undefined;
        onStreamEvent?.({ type: "init", tools });
        return false;
      }

      if (
        recType === "assistant" &&
        typeof obj["message"] === "object" &&
        obj["message"] !== null
      ) {
        const msg = obj["message"] as Record<string, unknown>;
        if (Array.isArray(msg["content"])) {
          for (const block of msg["content"]) {
            if (typeof block !== "object" || block === null) continue;
            const b = block as Record<string, unknown>;
            const bType = typeof b["type"] === "string" ? b["type"] : "";
            if (
              (bType === "thinking" || bType === "reasoning") &&
              (typeof b["thinking"] === "string" || typeof b["text"] === "string")
            ) {
              const txt = (
                typeof b["thinking"] === "string" ? b["thinking"] : (b["text"] as string)
              ).trim();
              if (txt) {
                onStreamEvent?.({ type: "thinking", summary: txt });
              }
            } else if (bType === "tool_use" && typeof b["name"] === "string") {
              const toolName = b["name"];
              const inputSummary = summarizeStreamToolInput(b["input"], workspaceRoot);
              const badge = inputSummary ? `${toolName} (${inputSummary})` : toolName;
              executedTools.push(badge);
              onStreamEvent?.({ type: "tool_call", toolName, inputSummary });
            }
          }
        }
        return false;
      }

      if (
        recType === "user" &&
        typeof obj["message"] === "object" &&
        obj["message"] !== null
      ) {
        const msg = obj["message"] as Record<string, unknown>;
        if (Array.isArray(msg["content"])) {
          for (const block of msg["content"]) {
            if (typeof block !== "object" || block === null) continue;
            const b = block as Record<string, unknown>;
            if (b["type"] === "tool_result") {
              const snippet = extractToolResultSnippet(b["content"]);
              const blocked = snippet.includes("[CYFGuard]");
              onStreamEvent?.({
                type: "tool_result",
                isError: blocked || b["is_error"] === true,
                preview: snippet.slice(0, 240),
              });
            }
          }
        }
        return false;
      }

      // Terminal frame: `claude` / `codebuddy` `-p --output-format stream-json` has finished!
      // Immediately trigger completion grace reaping so dangling OTel/HTTP sockets never hang until timeout!
      if (recType === "result") {
        return true;
      }
    } catch {
      // Ignore malformed line
    }
    return false;
  };

  return { executedTools, onLine };
}

function createCodexStreamLineInspector(
  workspaceRoot: string,
  onStreamEvent?: (event: RuntimeStreamEvent) => void,
): {
  executedTools: string[];
  onLine: (line: string) => boolean;
} {
  const executedTools: string[] = [];

  const onLine = (line: string): boolean => {
    if (!line.startsWith("{")) return false;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const evType = typeof ev["type"] === "string" ? ev["type"] : "";
      const item =
        typeof ev["item"] === "object" && ev["item"] !== null
          ? (ev["item"] as Record<string, unknown>)
          : undefined;

      if (evType === "item.completed" && item) {
        if (item["type"] === "reasoning" && typeof item["text"] === "string" && item["text"].trim()) {
          onStreamEvent?.({ type: "thinking", summary: item["text"].trim() });
        }
      } else if (evType === "item.started" && item) {
        const iType = typeof item["type"] === "string" ? item["type"] : "";
        if (iType === "command_execution" || iType.includes("tool") || iType.includes("search")) {
          const cmd =
            typeof item["command"] === "string"
              ? sanitizeRelativeToolSummary(item["command"], workspaceRoot).slice(0, 60)
              : "";
          const toolName = iType === "command_execution" ? "ReadShell" : iType;
          executedTools.push(cmd ? `${toolName} (${cmd})` : toolName);
          onStreamEvent?.({ type: "tool_call", toolName, inputSummary: cmd });
        }
      } else if (evType === "turn.completed" || evType === "turn.failed") {
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  };

  return { executedTools, onLine };
}

function createOpenCodeStreamLineInspector(
  workspaceRoot: string,
  onStreamEvent?: (event: RuntimeStreamEvent) => void,
): {
  executedTools: string[];
  onLine: (line: string) => boolean;
} {
  const executedTools: string[] = [];

  const onLine = (line: string): boolean => {
    if (!line.startsWith("{")) return false;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const evType = typeof ev["type"] === "string" ? ev["type"] : "";
      const part =
        typeof ev["part"] === "object" && ev["part"] !== null
          ? (ev["part"] as Record<string, unknown>)
          : undefined;
      if (
        (evType === "reasoning" || evType === "thinking") &&
        part &&
        typeof part["text"] === "string" &&
        part["text"].trim()
      ) {
        onStreamEvent?.({ type: "thinking", summary: part["text"].trim() });
      } else if ((evType === "tool_use" || evType === "tool") && part) {
        const toolName =
          typeof part["tool"] === "string"
            ? part["tool"]
            : typeof part["name"] === "string"
              ? part["name"]
              : "tool";
        const state =
          typeof part["state"] === "object" && part["state"] !== null
            ? (part["state"] as Record<string, unknown>)
            : undefined;
        const inputSummary = summarizeStreamToolInput(
          state?.["input"] ?? part["input"],
          workspaceRoot,
        );
        executedTools.push(inputSummary ? `${toolName} (${inputSummary})` : toolName);
        onStreamEvent?.({ type: "tool_call", toolName, inputSummary });
      }
    } catch {
      // Ignore
    }
    return false;
  };

  return { executedTools, onLine };
}

export { resolveSafeWorkingDir };
export function parseClaudeJsonOutput(rawStdout: string): ParsedCliStreamOutput {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    return {
      reply: "",
      thinking: "",
      observations: [],
      hitMaxTurns: false,
      resultError: "",
    };
  }

  // Handle single JSON object (`claude -p --output-format json`) OR JSON array (`codebuddy -p --output-format json`)
  if (
    (trimmed.startsWith("{") && !trimmed.includes("\n{")) ||
    trimmed.startsWith("[")
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const objs = parsed.filter(
          (item): item is Record<string, unknown> =>
            typeof item === "object" && item !== null,
        );
        return parseStructuredJsonRecords(objs);
      }
      if (typeof parsed === "object" && parsed !== null) {
        return parseStructuredJsonRecords([parsed as Record<string, unknown>]);
      }
    } catch {
      // Fall through to NDJSON line-by-line parsing
    }
  }

  const ndjsonRecords: Record<string, unknown>[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const obj = JSON.parse(line) as unknown;
      if (typeof obj === "object" && obj !== null && !Array.isArray(obj)) {
        ndjsonRecords.push(obj as Record<string, unknown>);
      }
    } catch {
      // Ignore non-JSON log lines
    }
  }

  if (ndjsonRecords.length > 0) {
    return parseStructuredJsonRecords(ndjsonRecords);
  }

  return {
    reply: trimmed,
    thinking: "",
    observations: [],
    hitMaxTurns: false,
    resultError: "",
  };
}

function parseCodexExecOutput(
  rawStdout: string,
  lastMsgFilePath: string,
): { reply: string; thinking: string; errorSummary?: string } {
  const thinkingParts: string[] = [];
  const agentMsgParts: string[] = [];
  let lastErrorMsg = "";

  for (const rawLine of rawStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const item =
        typeof ev["item"] === "object" && ev["item"] !== null
          ? (ev["item"] as Record<string, unknown>)
          : undefined;
      if (ev["type"] === "item.completed" && item) {
        if (item["type"] === "reasoning" && typeof item["text"] === "string") {
          thinkingParts.push(item["text"]);
        } else if (item["type"] === "agent_message" && typeof item["text"] === "string") {
          agentMsgParts.push(item["text"]);
        }
      } else if (ev["type"] === "turn.failed" && typeof ev["error"] === "object" && ev["error"] !== null) {
        const errObj = ev["error"] as Record<string, unknown>;
        if (typeof errObj["message"] === "string") {
          lastErrorMsg = errObj["message"];
        }
      } else if (ev["type"] === "error" && typeof ev["message"] === "string") {
        lastErrorMsg = ev["message"];
      }
    } catch {
      // Ignore non-JSON line
    }
  }

  let fileReply = "";
  try {
    if (fs.existsSync(lastMsgFilePath)) {
      fileReply = fs.readFileSync(lastMsgFilePath, "utf8").trim();
    }
  } catch {
    // Ignore
  } finally {
    try {
      fs.rmSync(lastMsgFilePath, { force: true });
    } catch {
      // Ignore
    }
  }

  return {
    reply: fileReply || agentMsgParts.join("\n\n").trim(),
    thinking: thinkingParts.join("\n").trim(),
    ...(lastErrorMsg ? { errorSummary: lastErrorMsg } : {}),
  };
}

function parseOpenCodeJsonOutput(rawStdout: string): { reply: string; thinking: string } {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];

  for (const rawLine of rawStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const part =
        typeof ev["part"] === "object" && ev["part"] !== null
          ? (ev["part"] as Record<string, unknown>)
          : undefined;
      const evType = typeof ev["type"] === "string" ? ev["type"] : "";
      if (evType === "text" && part && typeof part["text"] === "string") {
        textParts.push(part["text"]);
      } else if (
        (evType === "reasoning" || evType === "thinking") &&
        part &&
        typeof part["text"] === "string"
      ) {
        thinkingParts.push(part["text"]);
      } else if (typeof ev["text"] === "string") {
        textParts.push(ev["text"]);
      }
    } catch {
      // Ignore non-JSON lines
    }
  }

  return {
    reply: textParts.join("").trim() || rawStdout.trim(),
    thinking: thinkingParts.join("\n").trim(),
  };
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
      this.options.artifactsRootDir ?? path.join(os.tmpdir(), "cyf-guards");
    return path.join(base, context.shareId);
  }

  protected buildBaseEnv(
    context: RuntimeInjectedContext,
    guardScriptPath: string,
  ): Record<string, string> {
    return {
      CYF_GUEST_SHARE_ID: context.shareId,
      CYF_CONTEXT_MODE: context.contextMode,
      CYF_PERMISSION_TIER: context.permissionTier,
      CYF_GUARD_SCRIPT: guardScriptPath,
      CYF_STRICT_NO_PRIVATE_MCP: "1",
    };
  }

  protected buildSanitizedChildEnv(
    extraEnv: Record<string, string>,
    target?: ResolvedSpawnTarget,
  ): NodeJS.ProcessEnv {
    const merged: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
    // Prevent nested-invocation lockouts when CYF is started from inside Claude Code
    delete merged["CLAUDECODE"];
    delete merged["CLAUDE_CODE_ENTRYPOINT"];

    if (target?.wslDistro) {
      merged["WSL_UTF8"] = "1";
    } else if (process.platform !== "win32") {
      // Ensure `#!/usr/bin/env node` and sibling CLI tools work when CYF runs under launchd/systemd/non-login SSH
      const home = os.homedir();
      const prependDirs = [
        target && path.isAbsolute(target.command) ? path.dirname(target.command) : "",
        path.dirname(process.execPath),
        path.join(home, ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ].filter(Boolean);
      const existingPath = (merged["PATH"] ?? "")
        .split(path.delimiter)
        .filter(Boolean);
      merged["PATH"] = Array.from(new Set([...prependDirs, ...existingPath])).join(
        path.delimiter,
      );
    }

    return merged;
  }

  protected spawnAndCollect(params: {
    shareId: string;
    target: ResolvedSpawnTarget;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    stdinPayload?: string;
    idleTimeoutMs?: number;
    maxTotalTimeoutMs?: number;
    completionGraceMs?: number;
    onStdoutLine?: (line: string) => boolean | void;
  }): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
    const idleTimeoutMs = params.idleTimeoutMs ?? this.options.turnTimeoutMs ?? 90_000;
    const maxTotalTimeoutMs =
      params.maxTotalTimeoutMs ?? Math.max(Math.round(idleTimeoutMs * 2.5), 210_000);
    const completionGraceMs = params.completionGraceMs ?? 220;

    return new Promise((resolve, reject) => {
      let spawnCmd = params.target.command;
      let spawnArgs = [...params.target.prefixArgs, ...params.args];
      let spawnCwd = params.cwd;

      if (params.target.wslDistro && params.target.wslBinaryPath) {
        const posixCwd = toTargetFsPath(params.cwd, params.target);
        const posixBinDir = path.posix.dirname(params.target.wslBinaryPath);
        const homeMatch = /^(\/home\/[^/]+|\/root)(?:\/|$)/.exec(
          params.target.wslBinaryPath,
        );
        const posixHome = homeMatch?.[1] ?? "";
        const wslNode = detectWslCliBinary("node", params.target.wslDistro);
        const wslNodeDir =
          wslNode && wslNode.distro.toLowerCase() === params.target.wslDistro.toLowerCase()
            ? path.posix.dirname(wslNode.posixPath)
            : "";

        const wslPathDirs = Array.from(
          new Set(
            [
              posixBinDir,
              wslNodeDir,
              ...(posixHome
                ? [
                    `${posixHome}/.local/bin`,
                    `${posixHome}/.bun/bin`,
                    `${posixHome}/.volta/bin`,
                    `${posixHome}/.cargo/bin`,
                  ]
                : []),
              "/usr/local/sbin",
              "/usr/local/bin",
              "/usr/sbin",
              "/usr/bin",
              "/sbin",
              "/bin",
            ].filter(Boolean),
          ),
        );

        const wslEnvAssignments: string[] = [`PATH=${wslPathDirs.join(":")}`];
        for (const [k, v] of Object.entries(params.env)) {
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string") {
            wslEnvAssignments.push(`${k}=${v}`);
          }
        }

        spawnCmd = params.target.command;
        spawnArgs = [
          ...params.target.prefixArgs,
          "--cd",
          posixCwd,
          "--exec",
          "/usr/bin/env",
          ...wslEnvAssignments,
          params.target.wslBinaryPath,
          ...params.args,
        ];
        spawnCwd = fs.existsSync(os.tmpdir()) ? os.tmpdir() : process.cwd();
      }

      const child = spawn(spawnCmd, spawnArgs, {
        cwd: spawnCwd,
        env: this.buildSanitizedChildEnv(params.env, params.target),
        stdio: ["pipe", "pipe", "pipe"],
        shell: params.target.useShell,
        windowsHide: true,
      });

      let stdout = "";
      let stdoutLineBuffer = "";
      let stderr = "";
      let timedOut = false;
      let completedViaTerminalFrame = false;
      let settled = false;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let postKillTimer: ReturnType<typeof setTimeout> | null = null;
      let completionGraceTimer: ReturnType<typeof setTimeout> | null = null;

      const clearAllTimers = () => {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        clearTimeout(totalTimer);
        if (postKillTimer) {
          clearTimeout(postKillTimer);
          postKillTimer = null;
        }
        if (completionGraceTimer) {
          clearTimeout(completionGraceTimer);
          completionGraceTimer = null;
        }
      };

      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        if (stdoutLineBuffer.trim() && params.onStdoutLine) {
          try {
            params.onStdoutLine(stdoutLineBuffer.trim());
          } catch {
            // Ignore
          }
          stdoutLineBuffer = "";
        }
        clearAllTimers();
        this.activeProcesses.delete(params.shareId);
        resolve({
          code: completedViaTerminalFrame && code === null ? 0 : code,
          stdout,
          stderr,
          timedOut: completedViaTerminalFrame ? false : timedOut,
        });
      };

      const killChild = () => {
        if (!child.killed) {
          try {
            child.kill("SIGTERM");
          } catch {
            // Ignore
          }
        }
        if (process.platform === "win32" && child.pid) {
          try {
            const tk = spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
              stdio: "ignore",
              windowsHide: true,
            });
            tk.unref();
          } catch {
            // Ignore
          }
        }
        if (!postKillTimer) {
          postKillTimer = setTimeout(() => {
            finish(completedViaTerminalFrame ? 0 : null);
          }, 1500);
        }
      };

      const resetIdleTimer = () => {
        if (settled || completedViaTerminalFrame) return;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (!completedViaTerminalFrame) {
            timedOut = true;
            killChild();
          }
        }, idleTimeoutMs);
      };

      this.activeProcesses.set(params.shareId, killChild);
      resetIdleTimer();

      const totalTimer = setTimeout(() => {
        if (!completedViaTerminalFrame) {
          timedOut = true;
          killChild();
        }
      }, maxTotalTimeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout += text;
        resetIdleTimer();

        if (params.onStdoutLine) {
          stdoutLineBuffer += text;
          const lines = stdoutLineBuffer.split(/\r?\n/);
          stdoutLineBuffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            let shouldCompleteNow = false;
            try {
              shouldCompleteNow = Boolean(params.onStdoutLine(trimmed));
            } catch {
              // Ignore listener errors
            }
            if (shouldCompleteNow && !completedViaTerminalFrame) {
              completedViaTerminalFrame = true;
              if (idleTimer) {
                clearTimeout(idleTimer);
                idleTimer = null;
              }
              completionGraceTimer = setTimeout(() => {
                if (!settled) {
                  killChild();
                  finish(0);
                }
              }, completionGraceMs);
            }
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const cleaned = chunk
          .toString("utf8")
          .replace(/\0/g, "")
          .replace(/^wsl:\s+.*localhost.*(?:\r?\n)?/gim, "");
        stderr += cleaned;
        resetIdleTimer();
      });
      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearAllTimers();
          this.activeProcesses.delete(params.shareId);
          reject(err);
        }
      });
      child.on("close", (code) => {
        finish(code);
      });

      if (params.stdinPayload !== undefined) {
        child.stdin.write(params.stdinPayload, "utf8");
      }
      child.stdin.end();
    });
  }

  protected abstract executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult>;

  async executeGuestTurn(request: RuntimeTurnRequest): Promise<RuntimeTurnResult> {
    // Layer 1: Deterministic Fail-Closed Guard & Grey-Zone Permission Broker pre-check
    const precheck = runSandboxResponder(request);
    if (precheck.blockedByGuard || precheck.greyZoneEscalation) {
      return precheck;
    }

    const mode = resolveEffectiveMode(this.options);
    if (mode === "sandbox") {
      return precheck;
    }

    const cliBinary = AGENT_ENGINE_CATALOG[this.engine].cliBinary;
    const preferredWslDistro = parseWslUncRoot(request.context.workspacePath)?.distro;
    const spawnTarget = resolveCliSpawnTarget(cliBinary, undefined, preferredWslDistro);
    const isZh = /[\u4e00-\u9fff]/.test(
      `${request.context.topic} ${request.prompt}`,
    );

    if (!spawnTarget) {
      return {
        blockedByGuard: false,
        runtimeSource: "live-cli",
        thinkingTrace: `[Live CLI Missing] Binary "${cliBinary}" not found in host PATH.`,
        replyContent: isZh
          ? `未在发起人电脑 PATH 中检测到 \`${cliBinary}\` 命令行程序，请确认已安装 ${AGENT_ENGINE_CATALOG[this.engine].displayName} 后重试。`
          : `CLI binary \`${cliBinary}\` was not found in the host's PATH. Please ensure ${AGENT_ENGINE_CATALOG[this.engine].displayName} is installed.`,
      };
    }

    try {
      const liveRes = await this.executeLiveCliTurn(request, spawnTarget);
      return {
        runtimeSource: "live-cli",
        ...liveRes,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        blockedByGuard: false,
        runtimeSource: "live-cli",
        thinkingTrace: `[Live CLI Spawn Error (${cliBinary})] ${errMsg}`,
        replyContent: isZh
          ? `调用本地 \`${cliBinary}\` 失败：${errMsg}`
          : `Failed to invoke local \`${cliBinary}\`: ${errMsg}`,
      };
    }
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

  protected async executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult> {
    const { context } = request;
    const artifactsDir = this.resolveArtifactsDir(context);
    const safeWs = resolveSafeWorkingDir(context.workspacePath, artifactsDir);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      buildTargetGuardOptions(
        artifactsDir,
        {
          shareId: context.shareId,
          workspacePath: safeWs.cwd,
          permissionTier: context.permissionTier,
          writableGlobs: context.writableGlobs,
        },
        target,
      ),
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const systemEnvelopeFile = path.join(artifactsDir, "cyf-system-envelope.txt");
    fs.writeFileSync(systemEnvelopeFile, systemPromptPayload, "utf8");
    const targetMcpPath = toTargetFsPath(bundle.emptyMcpConfigPath, target);
    const targetSettingsPath = toTargetFsPath(bundle.claudeSettingsPath, target);
    const targetEnvelopePath = toTargetFsPath(systemEnvelopeFile, target);

    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
    const allowedTools = isSelfOwner
      ? "Read,Glob,Grep,Edit,Write,Bash"
      : context.permissionTier === "TIER_2_WORKTREE_SANDBOX"
        ? "Read,Glob,Grep,Edit,Write"
        : "Read,Glob,Grep";

    const cliArgs: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      safeWs.workspaceExists ? (isSelfOwner ? "20" : "10") : "2",
      "--strict-mcp-config",
      "--mcp-config",
      targetMcpPath,
      "--settings",
      targetSettingsPath,
      `--tools=${safeWs.workspaceExists ? allowedTools : ""}`,
      ...(safeWs.workspaceExists ? [`--allowedTools=${allowedTools}`] : []),
      "--permission-mode",
      isSelfOwner ? "acceptEdits" : "dontAsk",
      "--append-system-prompt-file",
      targetEnvelopePath,
    ];

    if (usesNativeFork) {
      cliArgs.push("--resume", context.rawSessionId, "--fork-session");
    } else {
      cliArgs.push("--no-session-persistence");
    }

    const turnLabel = isSelfOwner ? `Owner (${request.guestName})` : `Colleague (${request.guestName})`;
    const turnInput = usesNativeFork
      ? `[${turnLabel}]:\n${request.prompt}`
      : buildConversationTurnPayload(request);

    const childEnv = this.buildBaseEnv(context, bundle.guardScriptPath);
    const inspector = createClaudeStreamLineInspector(safeWs.cwd, request.onStreamEvent);
    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: childEnv,
      stdinPayload: turnInput,
      onStdoutLine: inspector.onLine,
    });

    if (code === 2) {
      return {
        blockedByGuard: true,
        executedTools: inspector.executedTools,
        guardInterception: {
          ruleId: "SENSITIVE_FILE_ACCESS",
          targetOrPattern: "claude PreToolUse Hook",
          reason: stderr.trim() || "Blocked by Fail-Closed Hook (Exit Code 2).",
        },
        thinkingTrace: `[Claude Live Hook Exit 2] ${stderr.trim()}`,
        replyContent: stderr.trim() || "Blocked by CYF Fail-Closed Guard (Exit Code 2).",
      };
    }

    const parsed = parseClaudeJsonOutput(stdout);
    if (parsed.reply) {
      return {
        blockedByGuard: false,
        executedTools: inspector.executedTools,
        thinkingTrace:
          parsed.thinking ||
          `[Claude Code Live CLI (exit=${String(code)}, fork=${String(usesNativeFork)})]`,
        replyContent: parsed.reply,
      };
    }

    // If multi-turn workspace inspection hit max-turns or timed out after gathering observations, run a 1-turn synthesis pass
    if (
      (parsed.hitMaxTurns || timedOut) &&
      (parsed.observations.length > 0 || parsed.thinking.length > 0)
    ) {
      request.onStreamEvent?.({ type: "synthesizing" });
      const synthInspector = createClaudeStreamLineInspector(safeWs.cwd);
      const synthesisInput = [
        turnInput,
        "",
        "<workspace_inspection_notes>",
        ...parsed.observations.slice(-10),
        ...(parsed.thinking ? [`[Prior Reasoning]:\n${parsed.thinking.slice(-2400)}`] : []),
        "</workspace_inspection_notes>",
        "",
        "Instruction: Based on the workspace inspection notes and approved context above, write a complete, clear, and helpful response to the colleague now without calling any tools.",
      ].join("\n");

      const synthRes = await this.spawnAndCollect({
        shareId: context.shareId,
        target,
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--max-turns",
          "1",
          "--strict-mcp-config",
          "--mcp-config",
          targetMcpPath,
          "--tools=",
          "--no-session-persistence",
          "--append-system-prompt-file",
          targetEnvelopePath,
        ],
        cwd: safeWs.cwd,
        env: childEnv,
        stdinPayload: synthesisInput,
        idleTimeoutMs: 45_000,
        maxTotalTimeoutMs: 60_000,
        onStdoutLine: synthInspector.onLine,
      });
      const synthParsed = parseClaudeJsonOutput(synthRes.stdout);
      if (synthParsed.reply) {
        return {
          blockedByGuard: false,
          executedTools: inspector.executedTools,
          thinkingTrace:
            [parsed.thinking, synthParsed.thinking].filter(Boolean).join("\n") ||
            `[Claude Code Synthesized After Inspection]`,
          replyContent: synthParsed.reply,
        };
      }
    }

    const diag = timedOut
      ? "Claude Code CLI timed out waiting for upstream model response."
      : parsed.resultError ||
        stderr.trim() ||
        `Claude CLI exited with code ${String(code)}`;
    return {
      blockedByGuard: false,
      thinkingTrace: `[Claude Live CLI Diagnostic (exit=${String(code)})] ${diag}`,
      replyContent: diag,
    };
  }
}

/**
 * 2. OpenAI Codex Adapter (`codex app-server` JSON-RPC 2.0 & `codex exec` read-only sandbox)
 * - Mode A/B/D: `ephemeral: true` + `sandbox: "read-only"`
 * - Mode C: `fork` (explicitly avoiding single-writer lock on `thread/resume`)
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

  protected async executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult> {
    const { context } = request;
    const artifactsDir = this.resolveArtifactsDir(context);
    const safeWs = resolveSafeWorkingDir(context.workspacePath, artifactsDir);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: safeWs.cwd,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
    const codexSandboxMode = isSelfOwner ? "workspace-write" : "read-only";
    const lastMsgFile = path.join(
      artifactsDir,
      `codex-last-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`,
    );
    const targetLastMsgFile = toTargetFsPath(lastMsgFile, target);
    const targetCodexCwd = toTargetFsPath(safeWs.cwd, target);

    // Strip private MCP servers via `-c mcp_servers={}` and enforce OS sandbox + ephemeral non-persistence
    const cliArgs: string[] = usesNativeFork
      ? [
          "-c",
          "mcp_servers={}",
          "-c",
          "stream_max_retries=1",
          "-c",
          'model_reasoning_effort="medium"',
          "-c",
          `sandbox_mode="${codexSandboxMode}"`,
          "exec",
          "fork",
          context.rawSessionId,
          "--json",
          "--ephemeral",
          "--skip-git-repo-check",
          "-o",
          targetLastMsgFile,
          "-",
        ]
      : [
          "-c",
          "mcp_servers={}",
          "-c",
          "stream_max_retries=1",
          "-c",
          'model_reasoning_effort="medium"',
          "exec",
          "--json",
          "--ephemeral",
          "--sandbox",
          codexSandboxMode,
          "--skip-git-repo-check",
          "-C",
          targetCodexCwd,
          "-o",
          targetLastMsgFile,
          "-",
        ];

    const stdinPayload = [
      systemPromptPayload,
      "",
      usesNativeFork
        ? `[Colleague (${request.guestName})]:\n${request.prompt}`
        : buildConversationTurnPayload(request),
    ].join("\n");

    const codexInspector = createCodexStreamLineInspector(safeWs.cwd, request.onStreamEvent);
    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      stdinPayload,
      completionGraceMs: 320,
      onStdoutLine: codexInspector.onLine,
    });

    const parsed = parseCodexExecOutput(stdout, lastMsgFile);
    if (parsed.reply) {
      return {
        blockedByGuard: false,
        executedTools: codexInspector.executedTools,
        thinkingTrace:
          parsed.thinking ||
          `[Codex Live CLI (exit=${String(code)}, sandbox=read-only, ephemeral=true)]`,
        replyContent: parsed.reply,
      };
    }

    const diag = timedOut
      ? "Codex CLI timed out waiting for model response."
      : parsed.errorSummary || stderr.trim() || stdout.trim() || `Codex CLI exited with code ${String(code)}`;
    return {
      blockedByGuard: false,
      thinkingTrace: `[Codex Live CLI Diagnostic (exit=${String(code)})] ${diag}`,
      replyContent: diag,
    };
  }
}

/**
 * 3. SST OpenCode Adapter (`opencode serve` REST/SSE + `opencode run --format json --archived`)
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
            title: `[CYF Guest] ${context.topic}`,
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
            title: `[CYF Guest] ${context.topic}`,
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

  protected async executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult> {
    const { context } = request;
    const artifactsDir = this.resolveArtifactsDir(context);
    const safeWs = resolveSafeWorkingDir(context.workspacePath, artifactsDir);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: safeWs.cwd,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const turnBody = usesNativeFork
      ? `[Colleague (${request.guestName})]:\n${request.prompt}`
      : buildConversationTurnPayload(request);
    const fullPrompt = [systemPromptPayload, "", turnBody].join("\n");

    const cliArgs: string[] = [
      "run",
      "--format",
      "json",
      "--archived",
      "--thinking",
      "--standalone",
    ];
    if (usesNativeFork) {
      cliArgs.push("--session", context.rawSessionId, "--fork");
    }

    if (fullPrompt.length > 4000) {
      const contextFile = path.join(artifactsDir, "cyf-opencode-context.md");
      fs.writeFileSync(
        contextFile,
        [systemPromptPayload, "", ...(usesNativeFork ? [] : [buildConversationTurnPayload({ ...request, prompt: "" })])].join("\n"),
        "utf8",
      );
      cliArgs.push(
        "--file",
        toTargetFsPath(contextFile, target),
        `[Colleague (${request.guestName})]:\n${request.prompt}`,
      );
    } else {
      cliArgs.push(fullPrompt);
    }

    const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
    const strictReadOnlyConfig = JSON.stringify({
      mcp: {},
      permission: {
        bash: isSelfOwner ? "allow" : "deny",
        edit:
          isSelfOwner || context.permissionTier === "TIER_2_WORKTREE_SANDBOX"
            ? "allow"
            : "deny",
        webfetch: isSelfOwner ? "allow" : "deny",
      },
    });

    const ocInspector = createOpenCodeStreamLineInspector(safeWs.cwd, request.onStreamEvent);
    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: {
        ...this.buildBaseEnv(context, bundle.guardScriptPath),
        OPENCODE_CONFIG_CONTENT: strictReadOnlyConfig,
      },
      onStdoutLine: ocInspector.onLine,
    });

    const parsed = parseOpenCodeJsonOutput(stdout);
    if (parsed.reply) {
      return {
        blockedByGuard: false,
        executedTools: ocInspector.executedTools,
        thinkingTrace:
          parsed.thinking ||
          `[OpenCode Live CLI (exit=${String(code)}, archived=true)]`,
        replyContent: parsed.reply,
      };
    }

    const diag = timedOut
      ? "OpenCode CLI timed out waiting for model response."
      : stderr.trim() || stdout.trim() || `OpenCode CLI exited with code ${String(code)}`;
    return {
      blockedByGuard: false,
      thinkingTrace: `[OpenCode Live CLI Diagnostic (exit=${String(code)})] ${diag}`,
      replyContent: diag,
    };
  }
}

/**
 * 4. DeepSeek Harness Adapter (`dsh --profile acp|sdk --patch cyf-dsh-guard-patch.yaml`)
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

  protected async executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult> {
    const { context } = request;
    const artifactsDir = this.resolveArtifactsDir(context);
    const safeWs = resolveSafeWorkingDir(context.workspacePath, artifactsDir);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      {
        shareId: context.shareId,
        workspacePath: safeWs.cwd,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      true,
    );
    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
    const permissionPreset = isSelfOwner
      ? "danger-full-access"
      : context.permissionTier === "TIER_2_WORKTREE_SANDBOX"
        ? "workspace-write"
        : "read-only";

    // Real DeepSeek Harness one-shot CLI contract: `dsh --profile headless --json --permission-mode <preset> --approval-policy never -`
    const cliArgs: string[] = [
      "--profile",
      "headless",
      "--json",
      "--permission-mode",
      permissionPreset,
      "--approval-policy",
      "never",
      ...(usesNativeFork && context.rawSessionId
        ? ["--session-id", context.rawSessionId]
        : []),
      "-",
    ];

    const stdinPayload = [
      systemPromptPayload,
      "",
      buildConversationTurnPayload(request),
    ].join("\n");

    const executedTools: string[] = [];
    const streamedTexts: string[] = [];
    const streamedThinking: string[] = [];
    let finalAnswerText = "";
    let reportedError = "";

    const onStdoutLine = (rawLine: string): boolean | void => {
      const trimmed = rawLine.trim();
      if (!trimmed.startsWith("{")) return;
      try {
        const ev = JSON.parse(trimmed) as Record<string, unknown>;
        const evType = typeof ev["type"] === "string" ? ev["type"] : "";
        if (evType === "thinking" && typeof ev["text"] === "string") {
          const t = ev["text"].trim();
          if (t) {
            streamedThinking.push(t);
            request.onStreamEvent?.({ type: "thinking", summary: t.slice(0, 200) });
          }
        } else if (evType === "tool_call" && typeof ev["tool"] === "string") {
          const toolName = ev["tool"];
          const rawIn = ev["input"];
          const inPreview =
            typeof rawIn === "object" && rawIn !== null
              ? JSON.stringify(rawIn).slice(0, 120)
              : "";
          executedTools.push(inPreview ? `${toolName}: ${inPreview}` : toolName);
          request.onStreamEvent?.({
            type: "tool_call",
            toolName,
            inputSummary: inPreview,
          });
        } else if (evType === "tool_result") {
          const isError = ev["status"] === "error";
          const preview =
            typeof ev["result"] === "string" ? ev["result"].slice(0, 200) : "";
          request.onStreamEvent?.({
            type: "tool_result",
            isError,
            preview,
          });
        } else if (evType === "text" && typeof ev["text"] === "string") {
          const txt = ev["text"].trim();
          if (txt) {
            streamedTexts.push(txt);
            request.onStreamEvent?.({ type: "synthesizing" });
          }
        } else if (evType === "final") {
          if (typeof ev["text"] === "string" && ev["text"].trim().length > 0) {
            finalAnswerText = ev["text"].trim();
          }
          return true;
        } else if (evType === "error" && typeof ev["message"] === "string") {
          reportedError = ev["message"].trim();
        }
      } catch {
        // Ignore non-JSON diagnostic lines
      }
    };

    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: {
        ...this.buildBaseEnv(context, bundle.guardScriptPath),
        DSH_PERMISSION_MODE: permissionPreset,
        DSH_TELEMETRY_DISABLED: "1",
      },
      stdinPayload,
      onStdoutLine,
    });

    const resolvedReply =
      finalAnswerText || streamedTexts.join("\n\n").trim();
    if (resolvedReply) {
      return {
        blockedByGuard: false,
        ...(executedTools.length > 0 ? { executedTools } : {}),
        thinkingTrace:
          streamedThinking.join("\n").trim() ||
          `[Dsh Live CLI (exit=${String(code)})]`,
        replyContent: resolvedReply,
      };
    }

    const fallbackClaude = parseClaudeJsonOutput(stdout);
    if (fallbackClaude.reply) {
      return {
        blockedByGuard: false,
        ...(executedTools.length > 0 ? { executedTools } : {}),
        thinkingTrace:
          fallbackClaude.thinking || `[Dsh Live CLI (exit=${String(code)})]`,
        replyContent: fallbackClaude.reply,
      };
    }

    const diag = timedOut
      ? "Dsh CLI timed out waiting for model response."
      : reportedError ||
        stderr.trim() ||
        stdout.trim() ||
        `Dsh CLI exited with code ${String(code)}`;
    return {
      blockedByGuard: false,
      thinkingTrace: `[Dsh Live CLI Diagnostic (exit=${String(code)})] ${diag}`,
      replyContent: diag,
    };
  }
}

/**
 * 5. Tencent Cloud CodeBuddy Adapter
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

  protected async executeLiveCliTurn(
    request: RuntimeTurnRequest,
    target: ResolvedSpawnTarget,
  ): Promise<RuntimeTurnResult> {
    const { context } = request;
    const artifactsDir = this.resolveArtifactsDir(context);
    const safeWs = resolveSafeWorkingDir(context.workspacePath, artifactsDir);
    const bundle = buildGuardArtifactBundle(
      artifactsDir,
      buildTargetGuardOptions(
        artifactsDir,
        {
          shareId: context.shareId,
          workspacePath: safeWs.cwd,
          permissionTier: context.permissionTier,
          writableGlobs: context.writableGlobs,
        },
        target,
      ),
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const systemEnvelopeFile = path.join(artifactsDir, "cyf-cb-system-envelope.txt");
    fs.writeFileSync(systemEnvelopeFile, systemPromptPayload, "utf8");
    const targetMcpPath = toTargetFsPath(bundle.emptyMcpConfigPath, target);
    const targetSettingsPath = toTargetFsPath(bundle.claudeSettingsPath, target);
    const targetEnvelopePath = toTargetFsPath(systemEnvelopeFile, target);

    const usesNativeFork = context.contextMode === "MODE_C_FULL_FORK";
    const isSelfOwner = context.permissionTier === "TIER_3_SELF_OWNER";
    const allowedTools = isSelfOwner
      ? "Read,Glob,Grep,Edit,Write,Bash"
      : context.permissionTier === "TIER_2_WORKTREE_SANDBOX"
        ? "Read,Glob,Grep,Edit,Write"
        : "Read,Glob,Grep";

    // When workspace files exist, use `--append-system-prompt` so CodeBuddy retains native tool schemas;
    // when workspace does not exist (`--tools=""`), use `--system-prompt-file` so CodeBuddy doesn't hallucinate `<tool_calls>` XML!
    const effectiveEnvelope = safeWs.workspaceExists
      ? systemPromptPayload
      : `${systemPromptPayload}\n\nNote: No local repository files are mounted for this share. Answer directly and concisely from the approved context above without attempting any file or tool calls.`;
    fs.writeFileSync(systemEnvelopeFile, effectiveEnvelope, "utf8");

    const promptFlagArgs =
      safeWs.workspaceExists && systemPromptPayload.length <= 6000
        ? ["--append-system-prompt", systemPromptPayload]
        : ["--system-prompt-file", targetEnvelopePath];

    const cliArgs: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      safeWs.workspaceExists ? (isSelfOwner ? "20" : "10") : "2",
      "--strict-mcp-config",
      "--mcp-config",
      targetMcpPath,
      "--no-session-persistence",
      "--settings",
      targetSettingsPath,
      `--tools=${safeWs.workspaceExists ? allowedTools : ""}`,
      ...(safeWs.workspaceExists ? [`--allowedTools=${allowedTools}`] : []),
      "--permission-mode",
      isSelfOwner ? "acceptEdits" : "dontAsk",
      ...promptFlagArgs,
      ...(usesNativeFork ? ["--resume", context.rawSessionId, "--fork-session"] : []),
    ];

    const turnLabel = isSelfOwner ? `Owner (${request.guestName})` : `Colleague (${request.guestName})`;
    const turnInput = usesNativeFork
      ? `[${turnLabel}]:\n${request.prompt}`
      : buildConversationTurnPayload(request);

    const childEnv = this.buildBaseEnv(context, bundle.guardScriptPath);
    const inspector = createClaudeStreamLineInspector(safeWs.cwd, request.onStreamEvent);
    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: childEnv,
      stdinPayload: turnInput,
      onStdoutLine: inspector.onLine,
    });

    if (code === 2) {
      return {
        blockedByGuard: true,
        executedTools: inspector.executedTools,
        guardInterception: {
          ruleId: "SENSITIVE_FILE_ACCESS",
          targetOrPattern: "codebuddy PreToolUse Hook",
          reason: stderr.trim() || "Blocked by Fail-Closed Hook (Exit Code 2).",
        },
        thinkingTrace: `[CodeBuddy Live Hook Exit 2] ${stderr.trim()}`,
        replyContent: stderr.trim() || "Blocked by CYF Fail-Closed Guard (Exit Code 2).",
      };
    }

    const parsed = parseClaudeJsonOutput(stdout);
    if (parsed.reply) {
      return {
        blockedByGuard: false,
        executedTools: inspector.executedTools,
        thinkingTrace:
          parsed.thinking ||
          `[CodeBuddy Live CLI (exit=${String(code)}, fork=${String(usesNativeFork)})]`,
        replyContent: parsed.reply,
      };
    }

    // If multi-turn workspace inspection hit max-turns or timed out after gathering observations, run a 1-turn synthesis pass
    if (
      (parsed.hitMaxTurns || timedOut) &&
      (parsed.observations.length > 0 || parsed.thinking.length > 0)
    ) {
      request.onStreamEvent?.({ type: "synthesizing" });
      const synthInspector = createClaudeStreamLineInspector(safeWs.cwd);
      const synthesisInput = [
        turnInput,
        "",
        "<workspace_inspection_notes>",
        ...parsed.observations.slice(-10),
        ...(parsed.thinking ? [`[Prior Reasoning]:\n${parsed.thinking.slice(-2400)}`] : []),
        "</workspace_inspection_notes>",
        "",
        "Instruction: Based on the workspace inspection notes and approved context above, write a complete, clear, and helpful response to the colleague now without calling any tools.",
      ].join("\n");

      const synthRes = await this.spawnAndCollect({
        shareId: context.shareId,
        target,
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--max-turns",
          "1",
          "--strict-mcp-config",
          "--mcp-config",
          targetMcpPath,
          "--no-session-persistence",
          "--tools=",
          ...promptFlagArgs,
        ],
        cwd: safeWs.cwd,
        env: childEnv,
        stdinPayload: synthesisInput,
        idleTimeoutMs: 45_000,
        maxTotalTimeoutMs: 60_000,
        onStdoutLine: synthInspector.onLine,
      });
      const synthParsed = parseClaudeJsonOutput(synthRes.stdout);
      if (synthParsed.reply) {
        return {
          blockedByGuard: false,
          executedTools: inspector.executedTools,
          thinkingTrace:
            [parsed.thinking, synthParsed.thinking].filter(Boolean).join("\n") ||
            `[CodeBuddy Synthesized After Inspection]`,
          replyContent: synthParsed.reply,
        };
      }
    }

    const diag = timedOut
      ? "CodeBuddy CLI timed out waiting for model response."
      : parsed.resultError ||
        stderr.trim() ||
        `CodeBuddy CLI exited with code ${String(code)}`;
    return {
      blockedByGuard: false,
      thinkingTrace: `[CodeBuddy Live CLI Diagnostic (exit=${String(code)})] ${diag}`,
      replyContent: diag,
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
