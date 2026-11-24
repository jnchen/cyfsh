import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type {
  DiscoveredMessage,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@sideport/protocol";
import {
  asNonEmptyString,
  type EngineScanResult,
  finalizeDiscoveredSession,
  isDirectory,
  isJsonRecord,
  type JsonRecord,
  parseJsonlRecords,
  parseTimestampToIso,
  safeStatDates,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

export function resolveCodexStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const codexHome = asNonEmptyString(process.env.CODEX_HOME);
  if (codexHome) {
    return path.join(codexHome, "sessions");
  }
  return path.join(os.homedir(), ".codex", "sessions");
}

function extractCodexTextContent(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (!isJsonRecord(block)) {
      continue;
    }
    const blockType = asNonEmptyString(block.type);
    if (
      blockType === "input_text" ||
      blockType === "output_text" ||
      blockType === "text" ||
      !blockType
    ) {
      const txt = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
      if (txt) {
        parts.push(txt);
      }
    }
  }
  return parts.join("\n").trim();
}

function extractCodexReasoningText(payload: JsonRecord): string {
  const parts: string[] = [];
  if (typeof payload.summary === "string") {
    parts.push(payload.summary);
  } else if (Array.isArray(payload.summary)) {
    for (const item of payload.summary) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (isJsonRecord(item)) {
        const txt = asNonEmptyString(item.text) ?? asNonEmptyString(item.summary);
        if (txt) {
          parts.push(txt);
        }
      }
    }
  }
  const directText = asNonEmptyString(payload.text) ?? asNonEmptyString(payload.message);
  if (directText) {
    parts.push(directText);
  }
  return parts.join("\n").trim();
}

function parseCodexSessionRecords(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
): DiscoveredSessionDetail | null {
  let rawSessionId = path.basename(filePath, ".jsonl");
  let workspacePath = "";
  let gitBranch: string | undefined;
  let model: string | undefined;
  let explicitTitle: string | undefined;

  const messages: DiscoveredMessage[] = [];
  let pendingThinking: string[] = [];
  let pendingToolCalls: DiscoveredToolCallSummary[] = [];

  const appendMessageDeduplicated = (
    role: "user" | "assistant" | "system",
    content: string,
    timestamp: string,
    msgId: string,
  ): void => {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }
    // Skip system/environment boilerplate wrappers injected by Codex CLI
    if (
      role === "user" &&
      trimmed.startsWith("<environment_context>") &&
      trimmed.endsWith("</environment_context>")
    ) {
      return;
    }

    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.role === role && lastMsg.content === trimmed) {
      if (role === "assistant") {
        if (pendingThinking.length > 0 && !lastMsg.thinkingSummary) {
          const ts = summarizeThinking(pendingThinking.join("\n"));
          if (ts) {
            lastMsg.thinkingSummary = ts;
          }
          pendingThinking = [];
        }
        if (pendingToolCalls.length > 0) {
          lastMsg.toolCalls = [...(lastMsg.toolCalls ?? []), ...pendingToolCalls];
          pendingToolCalls = [];
        }
      }
      return;
    }

    const thinkingSummary =
      role === "assistant" && pendingThinking.length > 0
        ? summarizeThinking(pendingThinking.join("\n"))
        : undefined;
    const attachedTools =
      role === "assistant" && pendingToolCalls.length > 0
        ? [...pendingToolCalls]
        : undefined;

    if (role === "assistant") {
      pendingThinking = [];
      pendingToolCalls = [];
    }

    messages.push({
      id: msgId,
      role,
      content: trimmed,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(attachedTools ? { toolCalls: attachedTools } : {}),
    });
  };

  for (let idx = 0; idx < records.length; idx += 1) {
    const rec = records[idx];
    if (!rec) {
      continue;
    }

    const lineTimestamp = parseTimestampToIso(rec.timestamp, fallbackUpdatedAt);
    const topType = asNonEmptyString(rec.type);
    const payload = isJsonRecord(rec.payload) ? rec.payload : undefined;

    if (topType === "session_meta" && payload) {
      const metaId = asNonEmptyString(payload.id);
      if (metaId) {
        rawSessionId = metaId;
      }
      const metaCwd = asNonEmptyString(payload.cwd);
      if (metaCwd) {
        workspacePath = metaCwd;
      }
      const metaModel = asNonEmptyString(payload.model) ?? asNonEmptyString(payload.model_provider);
      if (metaModel) {
        model = metaModel;
      }
      const metaTitle = asNonEmptyString(payload.title);
      if (metaTitle) {
        explicitTitle = metaTitle;
      }
      if (isJsonRecord(payload.git)) {
        const branch = asNonEmptyString(payload.git.branch);
        if (branch) {
          gitBranch = branch;
        }
      }
      continue;
    }

    if (topType === "turn_context" && payload) {
      const turnCwd = asNonEmptyString(payload.cwd);
      if (turnCwd && !workspacePath) {
        workspacePath = turnCwd;
      }
      const turnModel = asNonEmptyString(payload.model);
      if (turnModel) {
        model = turnModel;
      }
      continue;
    }

    if (topType === "response_item" && payload) {
      const itemType = asNonEmptyString(payload.type);
      if (itemType === "message") {
        const rawRole = asNonEmptyString(payload.role);
        if (rawRole === "user" || rawRole === "assistant") {
          const content = extractCodexTextContent(payload.content);
          const msgId = asNonEmptyString(payload.id) ?? `${rawSessionId}-item-${idx + 1}`;
          appendMessageDeduplicated(rawRole, content, lineTimestamp, msgId);
        }
      } else if (itemType === "reasoning") {
        const thought = extractCodexReasoningText(payload);
        if (thought) {
          pendingThinking.push(thought);
        }
      } else if (
        itemType === "function_call" ||
        itemType === "custom_tool_call" ||
        itemType === "local_shell_call"
      ) {
        const fnName =
          asNonEmptyString(payload.name) ??
          (itemType === "local_shell_call" ? "local_shell" : "function_call");
        const fnArgs =
          payload.arguments ??
          payload.input ??
          (isJsonRecord(payload.action) ? payload.action : undefined);
        pendingToolCalls.push(summarizeToolCall(fnName, fnArgs));
      }
      continue;
    }

    if (topType === "event_msg" && payload) {
      const evType = asNonEmptyString(payload.type);
      if (evType === "user_message") {
        const text = asNonEmptyString(payload.message) ?? asNonEmptyString(payload.text) ?? "";
        appendMessageDeduplicated("user", text, lineTimestamp, `${rawSessionId}-ev-${idx + 1}`);
      } else if (evType === "agent_message") {
        const text = asNonEmptyString(payload.message) ?? asNonEmptyString(payload.text) ?? "";
        appendMessageDeduplicated(
          "assistant",
          text,
          lineTimestamp,
          `${rawSessionId}-ev-${idx + 1}`,
        );
      } else if (evType === "agent_reasoning" || evType === "agent_reasoning_raw_content") {
        const thought = extractCodexReasoningText(payload);
        if (thought) {
          pendingThinking.push(thought);
        }
      }
      continue;
    }

    // Direct / flat Codex CLI format fallback (early versions)
    if (!topType && idx === 0 && asNonEmptyString(rec.id)) {
      rawSessionId = asNonEmptyString(rec.id) ?? rawSessionId;
      const rootCwd = asNonEmptyString(rec.cwd);
      if (rootCwd) {
        workspacePath = rootCwd;
      }
      if (isJsonRecord(rec.git)) {
        const branch = asNonEmptyString(rec.git.branch);
        if (branch) {
          gitBranch = branch;
        }
      }
      continue;
    }

    if (topType === "message" || (!topType && asNonEmptyString(rec.role))) {
      const role = asNonEmptyString(rec.role);
      if (role === "user" || role === "assistant") {
        const content = extractCodexTextContent(rec.content);
        appendMessageDeduplicated(
          role,
          content,
          lineTimestamp,
          asNonEmptyString(rec.id) ?? `${rawSessionId}-flat-${idx + 1}`,
        );
      }
    } else if (topType === "function_call") {
      const fnName = asNonEmptyString(rec.name) ?? "function_call";
      pendingToolCalls.push(summarizeToolCall(fnName, rec.arguments));
    } else if (topType === "reasoning") {
      const thought = extractCodexReasoningText(rec);
      if (thought) {
        pendingThinking.push(thought);
      }
    }
  }

  // Flush trailing tool calls if session ended mid-tool-turn
  if (pendingToolCalls.length > 0) {
    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.role === "assistant") {
      lastMsg.toolCalls = [...(lastMsg.toolCalls ?? []), ...pendingToolCalls];
    } else {
      const thinkingSummary = summarizeThinking(pendingThinking.join("\n"));
      messages.push({
        id: `${rawSessionId}-trailing-tools`,
        role: "assistant",
        content: `[调用工具: ${pendingToolCalls.map((t) => t.name).join(", ")}]`,
        timestamp: fallbackUpdatedAt,
        ...(thinkingSummary ? { thinkingSummary } : {}),
        toolCalls: pendingToolCalls,
      });
    }
  }

  return finalizeDiscoveredSession({
    engine: "codex",
    rawSessionId,
    explicitTitle,
    workspacePath: workspacePath || "/unknown-workspace",
    sourcePath: filePath,
    messages,
    fallbackCreatedAt,
    fallbackUpdatedAt,
    gitBranch,
    model,
  });
}

export async function scanCodexSessions(customRoot?: string): Promise<EngineScanResult> {
  const storageRoot = resolveCodexStorageRoot(customRoot);
  const nestedSessionsDir = path.join(storageRoot, "sessions");
  const effectiveDir = (await isDirectory(nestedSessionsDir))
    ? nestedSessionsDir
    : storageRoot;
  const storageDetected = await isDirectory(effectiveDir);

  if (!storageDetected) {
    return {
      engine: "codex",
      storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }

  const jsonlFiles = await walkFiles(
    effectiveDir,
    (_full, name) => name.endsWith(".jsonl"),
    6,
  );

  const sessions: DiscoveredSessionDetail[] = [];
  for (const filePath of jsonlFiles) {
    try {
      const raw = await fsp.readFile(filePath, "utf8");
      const records = parseJsonlRecords(raw);
      if (records.length === 0) {
        continue;
      }
      const { createdAt, updatedAt } = await safeStatDates(filePath);
      const parsed = parseCodexSessionRecords(records, filePath, createdAt, updatedAt);
      if (parsed) {
        sessions.push(parsed);
      }
    } catch {
      // Skip unreadable rollout files gracefully
    }
  }

  return {
    engine: "codex",
    storageRoot,
    storageDetected: true,
    sessions,
  };
}
