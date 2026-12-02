import * as os from "node:os";
import * as path from "node:path";
import type {
  DiscoveredMessage,
  DiscoveredSession,
  DiscoveredSessionDetail,
  DiscoveredToolCallSummary,
} from "@cyfsh/protocol";
import {
  asNonEmptyString,
  discoverWslDistroHomes,
  type EnginePreparedScan,
  type EngineScanResult,
  type FileSummaryCache,
  finalizeDiscoveredSession,
  finalizeSessionSummary,
  isDirectory,
  isJsonRecord,
  type JsonRecord,
  parseTimestampToIso,
  readJsonlDetailBounded,
  runWithConcurrency,
  sampleJsonlFileSummary,
  summarizeThinking,
  summarizeToolCall,
  walkFiles,
} from "./common.js";

function effectiveHomeDir(): string {
  return process.env.CYF_HOME_OVERRIDE?.trim() || os.homedir();
}

export function resolveCodexStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const codexHome = asNonEmptyString(process.env.CODEX_HOME);
  if (codexHome) {
    return path.join(codexHome, "sessions");
  }
  return path.join(effectiveHomeDir(), ".codex", "sessions");
}

export function resolveCodexStorageRoots(customRoot?: string): string[] {
  if (customRoot && customRoot.trim().length > 0) {
    return [path.resolve(customRoot)];
  }
  const home = effectiveHomeDir();
  const candidates: string[] = [];
  const codexHome = asNonEmptyString(process.env.CODEX_HOME);
  if (codexHome) {
    candidates.push(path.join(codexHome, "sessions"));
  }
  candidates.push(path.join(home, ".codex", "sessions"));
  const xdgConfig = asNonEmptyString(process.env.XDG_CONFIG_HOME);
  if (xdgConfig) {
    candidates.push(path.join(xdgConfig, "codex", "sessions"));
  }
  candidates.push(path.join(home, ".config", "codex", "sessions"));

  for (const wslHome of discoverWslDistroHomes()) {
    candidates.push(
      path.join(wslHome.uncHome, ".codex", "sessions"),
      path.join(wslHome.uncHome, ".config", "codex", "sessions"),
    );
  }

  return Array.from(new Set(candidates));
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

function extractCodexSessionCore(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
  includeDetails: boolean,
) {
  let rawSessionId = path.basename(filePath, ".jsonl");
  let workspacePath = "";
  let gitBranch: string | undefined;
  let model: string | undefined;
  let isSubagentRollout = false;

  const isCodexSubagentMeta = (meta: JsonRecord): boolean => {
    if (asNonEmptyString(meta.parent_thread_id) ?? asNonEmptyString(meta.parentThreadId)) {
      return true;
    }
    const threadSource =
      asNonEmptyString(meta.thread_source) ?? asNonEmptyString(meta.threadSource);
    if (threadSource === "subagent" || threadSource === "sub_agent") {
      return true;
    }
    if (meta.source === "subagent" || meta.source === "sub_agent") {
      return true;
    }
    if (isJsonRecord(meta.source)) {
      if (meta.source.subagent || meta.source.sub_agent || meta.source.subAgent) {
        return true;
      }
    }
    return false;
  };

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
    if (
      role === "user" &&
      trimmed.startsWith("<environment_context>") &&
      trimmed.endsWith("</environment_context>")
    ) {
      return;
    }

    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.role === role && lastMsg.content === trimmed) {
      if (includeDetails && role === "assistant") {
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
      includeDetails && role === "assistant" && pendingThinking.length > 0
        ? summarizeThinking(pendingThinking.join("\n"))
        : undefined;
    const attachedTools =
      includeDetails && role === "assistant" && pendingToolCalls.length > 0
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
      if (isCodexSubagentMeta(payload)) {
        isSubagentRollout = true;
      }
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
      } else if (includeDetails && itemType === "reasoning") {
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
        if (includeDetails) {
          const fnArgs =
            payload.arguments ??
            payload.input ??
            (isJsonRecord(payload.action) ? payload.action : undefined);
          pendingToolCalls.push(summarizeToolCall(fnName, fnArgs));
        } else {
          pendingToolCalls.push({ name: fnName, summary: fnName });
        }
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
      } else if (
        includeDetails &&
        (evType === "agent_reasoning" || evType === "agent_reasoning_raw_content")
      ) {
        const thought = extractCodexReasoningText(payload);
        if (thought) {
          pendingThinking.push(thought);
        }
      }
      continue;
    }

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
      pendingToolCalls.push(
        includeDetails
          ? summarizeToolCall(fnName, rec.arguments)
          : { name: fnName, summary: fnName },
      );
    } else if (includeDetails && topType === "reasoning") {
      const thought = extractCodexReasoningText(rec);
      if (thought) {
        pendingThinking.push(thought);
      }
    }
  }

  if (pendingToolCalls.length > 0) {
    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.role === "assistant") {
      if (includeDetails) {
        lastMsg.toolCalls = [...(lastMsg.toolCalls ?? []), ...pendingToolCalls];
      }
    } else {
      const thinkingSummary = includeDetails
        ? summarizeThinking(pendingThinking.join("\n"))
        : undefined;
      messages.push({
        id: `${rawSessionId}-trailing-tools`,
        role: "assistant",
        content: "",
        timestamp: fallbackUpdatedAt,
        ...(thinkingSummary ? { thinkingSummary } : {}),
        ...(includeDetails ? { toolCalls: pendingToolCalls } : {}),
      });
    }
  }

  return {
    engine: "codex" as const,
    rawSessionId,
    explicitTitle,
    workspacePath: workspacePath || "/unknown-workspace",
    sourcePath: filePath,
    messages: isSubagentRollout ? [] : messages,
    ...(isSubagentRollout ? { estimatedMessageCount: 0 } : {}),
    fallbackCreatedAt,
    fallbackUpdatedAt,
    gitBranch,
    model,
  };
}

export async function readCodexSessionDetail(
  filePath: string,
): Promise<DiscoveredSessionDetail | null> {
  const bounded = await readJsonlDetailBounded(filePath);
  if (!bounded || bounded.records.length === 0) {
    return null;
  }
  return finalizeDiscoveredSession(
    extractCodexSessionCore(
      bounded.records,
      filePath,
      bounded.createdAt,
      bounded.updatedAt,
      true,
    ),
  );
}

export async function prepareCodexScan(
  customRoot: string | undefined,
  cache: FileSummaryCache,
): Promise<EnginePreparedScan> {
  const primaryRoot = resolveCodexStorageRoot(customRoot);
  const candidateRoots = resolveCodexStorageRoots(customRoot);

  const activeDirs: string[] = [];
  const seenDirs = new Set<string>();
  for (const root of candidateRoots) {
    const nestedSessionsDir = path.join(root, "sessions");
    const effectiveDir = (await isDirectory(nestedSessionsDir))
      ? nestedSessionsDir
      : root;
    const key = process.platform === "win32" ? effectiveDir.toLowerCase() : effectiveDir;
    if (!seenDirs.has(key) && (await isDirectory(effectiveDir))) {
      seenDirs.add(key);
      activeDirs.push(effectiveDir);
    }
  }

  const detectedRoot = activeDirs[0] ?? primaryRoot;
  if (activeDirs.length === 0) {
    return {
      engine: "codex",
      storageRoot: detectedRoot,
      storageDetected: false,
      totalItems: 0,
      runScan: async () => ({ summaries: [], cacheHits: 0 }),
    };
  }

  const perDirLists = await Promise.all(
    activeDirs.map((dir) => walkFiles(dir, (_full, name) => name.endsWith(".jsonl"), 6)),
  );
  const jsonlFiles = Array.from(new Set(perDirLists.flat()));

  return {
    engine: "codex",
    storageRoot: detectedRoot,
    storageDetected: true,
    totalItems: jsonlFiles.length,
    runScan: async (onItemDone) => {
      const byId = new Map<string, DiscoveredSession>();
      let cacheHits = 0;

      await runWithConcurrency(jsonlFiles, 16, async (filePath) => {
        const { summary, fromCache } = await sampleJsonlFileSummary({
          filePath,
          cache,
          parseSummaryFromRecords: (records, fp, createdAt, updatedAt) =>
            finalizeSessionSummary(
              extractCodexSessionCore(records, fp, createdAt, updatedAt, false),
            ),
        });
        if (fromCache) {
          cacheHits += 1;
        }
        if (summary) {
          const existing = byId.get(summary.id);
          if (!existing || Date.parse(summary.updatedAt) > Date.parse(existing.updatedAt)) {
            byId.set(summary.id, summary);
          }
          onItemDone(1);
        } else {
          onItemDone(0);
        }
      });

      return { summaries: Array.from(byId.values()), cacheHits };
    },
  };
}

export async function scanCodexSessions(customRoot?: string): Promise<EngineScanResult> {
  const prepared = await prepareCodexScan(customRoot, new Map());
  if (!prepared.storageDetected) {
    return {
      engine: "codex",
      storageRoot: prepared.storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }
  const { summaries } = await prepared.runScan(() => undefined);
  const details: DiscoveredSessionDetail[] = [];
  for (const s of summaries) {
    const detail = await readCodexSessionDetail(s.sourcePath);
    if (detail) {
      details.push(detail);
    }
  }
  return {
    engine: "codex",
    storageRoot: prepared.storageRoot,
    storageDetected: true,
    sessions: details,
  };
}
