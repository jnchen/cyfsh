import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_ENGINE_CATALOG, type AgentEngineId } from "@cyfsh/protocol";
import { buildGuardArtifactBundle } from "./guard-generator.js";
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
export function resolveCliSpawnTarget(
  binaryName: string,
  customPathEnv?: string,
): ResolvedSpawnTarget | null {
  if (path.isAbsolute(binaryName) && fs.existsSync(binaryName)) {
    return unwrapCmdShimIfNeeded(binaryName);
  }

  const rawPath = customPathEnv ?? process.env["PATH"] ?? process.env["Path"] ?? "";
  if (!rawPath) {
    return null;
  }

  const pathDirs = rawPath.split(path.delimiter).filter(Boolean);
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

  return null;
}

function unwrapCmdShimIfNeeded(resolvedBinaryPath: string): ResolvedSpawnTarget {
  const lower = resolvedBinaryPath.toLowerCase();
  if (process.platform !== "win32" || (!lower.endsWith(".cmd") && !lower.endsWith(".bat"))) {
    return { command: resolvedBinaryPath, prefixArgs: [], useShell: false };
  }

  try {
    const cmdText = fs.readFileSync(resolvedBinaryPath, "utf8");
    const dp0 = path.dirname(resolvedBinaryPath);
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

  protected buildSanitizedChildEnv(extraEnv: Record<string, string>): NodeJS.ProcessEnv {
    const merged: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
    // Prevent nested-invocation lockouts when CYF is started from inside Claude Code
    delete merged["CLAUDECODE"];
    delete merged["CLAUDE_CODE_ENTRYPOINT"];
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
      const child = spawn(
        params.target.command,
        [...params.target.prefixArgs, ...params.args],
        {
          cwd: params.cwd,
          env: this.buildSanitizedChildEnv(params.env),
          stdio: ["pipe", "pipe", "pipe"],
          shell: params.target.useShell,
          windowsHide: true,
        },
      );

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
        stderr += chunk.toString("utf8");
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
    const spawnTarget = resolveCliSpawnTarget(cliBinary);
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
      {
        shareId: context.shareId,
        workspacePath: safeWs.cwd,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const systemEnvelopeFile = path.join(artifactsDir, "cyf-system-envelope.txt");
    fs.writeFileSync(systemEnvelopeFile, systemPromptPayload, "utf8");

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
      bundle.emptyMcpConfigPath,
      "--settings",
      bundle.claudeSettingsPath,
      `--tools=${safeWs.workspaceExists ? allowedTools : ""}`,
      ...(safeWs.workspaceExists ? [`--allowedTools=${allowedTools}`] : []),
      "--permission-mode",
      isSelfOwner ? "acceptEdits" : "dontAsk",
      "--append-system-prompt-file",
      systemEnvelopeFile,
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
          bundle.emptyMcpConfigPath,
          "--tools=",
          "--no-session-persistence",
          "--append-system-prompt-file",
          systemEnvelopeFile,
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
          lastMsgFile,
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
          safeWs.cwd,
          "-o",
          lastMsgFile,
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
        contextFile,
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

    const cliArgs: string[] = [
      "--profile",
      "sdk",
      "--patch",
      bundle.dshPatchYamlPath,
      ...(usesNativeFork ? ["--fork", context.rawSessionId] : []),
    ];

    const stdinPayload = [
      systemPromptPayload,
      "",
      buildConversationTurnPayload(request),
    ].join("\n");

    const { code, stdout, stderr, timedOut } = await this.spawnAndCollect({
      shareId: context.shareId,
      target,
      args: cliArgs,
      cwd: safeWs.cwd,
      env: this.buildBaseEnv(context, bundle.guardScriptPath),
      stdinPayload,
    });

    const parsed = parseClaudeJsonOutput(stdout);
    if (parsed.reply) {
      return {
        blockedByGuard: false,
        thinkingTrace: parsed.thinking || `[Dsh Live CLI (exit=${String(code)})]`,
        replyContent: parsed.reply,
      };
    }

    const diag = timedOut
      ? "Dsh CLI timed out waiting for model response."
      : stderr.trim() || stdout.trim() || `Dsh CLI exited with code ${String(code)}`;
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
      {
        shareId: context.shareId,
        workspacePath: safeWs.cwd,
        permissionTier: context.permissionTier,
        writableGlobs: context.writableGlobs,
      },
      true,
    );

    const systemPromptPayload = buildRuntimeSystemEnvelope(context);
    const systemEnvelopeFile = path.join(artifactsDir, "cyf-cb-system-envelope.txt");
    fs.writeFileSync(systemEnvelopeFile, systemPromptPayload, "utf8");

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
        : ["--system-prompt-file", systemEnvelopeFile];

    const cliArgs: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      safeWs.workspaceExists ? (isSelfOwner ? "20" : "10") : "2",
      "--strict-mcp-config",
      "--mcp-config",
      bundle.emptyMcpConfigPath,
      "--no-session-persistence",
      "--settings",
      bundle.claudeSettingsPath,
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
          bundle.emptyMcpConfigPath,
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
