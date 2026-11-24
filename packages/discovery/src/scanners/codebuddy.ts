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
  decodeEncodedCwd,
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

export function resolveCodeBuddyStorageRoot(customRoot?: string): string {
  if (customRoot && customRoot.trim().length > 0) {
    return path.resolve(customRoot);
  }
  const configDir = asNonEmptyString(process.env.CODEBUDDY_CONFIG_DIR);
  if (configDir) {
    return path.join(configDir, "projects");
  }
  return path.join(os.homedir(), ".codebuddy", "projects");
}

function extractCodeBuddyContent(
  rawContent: unknown,
  container: JsonRecord,
): {
  text: string;
  thinking: string;
  toolCalls: DiscoveredToolCallSummary[];
  isOnlyToolResult: boolean;
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: DiscoveredToolCallSummary[] = [];

  const directThinking =
    asNonEmptyString(container.reasoning_content) ??
    asNonEmptyString(container.thinking);
  if (directThinking) {
    thinkingParts.push(directThinking);
  }

  let toolResultCount = 0;

  if (typeof rawContent === "string") {
    if (rawContent.trim().length > 0) {
      textParts.push(rawContent.trim());
    }
  } else if (Array.isArray(rawContent)) {
    for (const block of rawContent) {
      if (!isJsonRecord(block)) {
        continue;
      }
      const bType = asNonEmptyString(block.type);
      if (bType === "text" || !bType) {
        const txt = asNonEmptyString(block.text) ?? asNonEmptyString(block.content);
        if (txt) {
          textParts.push(txt);
        }
      } else if (bType === "thinking" || bType === "reasoning") {
        const th = asNonEmptyString(block.thinking) ?? asNonEmptyString(block.text);
        if (th) {
          thinkingParts.push(th);
        }
      } else if (bType === "tool_use" || bType === "tool_call") {
        const name = asNonEmptyString(block.name) ?? "tool";
        toolCalls.push(summarizeToolCall(name, block.input ?? block.arguments));
      } else if (bType === "tool_result") {
        toolResultCount += 1;
      }
    }
  }

  const rawToolList =
    (Array.isArray(container.toolCalls) ? container.toolCalls : undefined) ??
    (Array.isArray(container.tool_calls) ? container.tool_calls : undefined);
  if (rawToolList) {
    for (const item of rawToolList) {
      if (!isJsonRecord(item)) {
        continue;
      }
      if (isJsonRecord(item.function)) {
        const fnName = asNonEmptyString(item.function.name) ?? "tool";
        toolCalls.push(summarizeToolCall(fnName, item.function.arguments));
      } else {
        const name = asNonEmptyString(item.name) ?? "tool";
        toolCalls.push(summarizeToolCall(name, item.input ?? item.arguments ?? item.args));
      }
    }
  }

  const isOnlyToolResult =
    toolResultCount > 0 && textParts.length === 0 && toolCalls.length === 0;

  return {
    text: textParts.join("\n").trim(),
    thinking: thinkingParts.join("\n").trim(),
    toolCalls,
    isOnlyToolResult,
  };
}

function parseCodeBuddySessionRecords(
  records: JsonRecord[],
  filePath: string,
  fallbackCreatedAt: string,
  fallbackUpdatedAt: string,
): DiscoveredSessionDetail | null {
  const fileSessionId = path.basename(filePath, ".jsonl");
  const parentDirName = path.basename(path.dirname(filePath));

  let rawSessionId = fileSessionId;
  let explicitCwd: string | undefined;
  let gitBranch: string | undefined;
  let model: string | undefined;
  let explicitTitle: string | undefined;

  const messages: DiscoveredMessage[] = [];

  for (let idx = 0; idx < records.length; idx += 1) {
    const rec = records[idx];
    if (!rec) {
      continue;
    }

    const sId =
      asNonEmptyString(rec.sessionId) ??
      asNonEmptyString(rec.session_id);
    if (sId) {
      rawSessionId = sId;
    }

    const lineCwd =
      asNonEmptyString(rec.cwd) ??
      asNonEmptyString(rec.workspacePath) ??
      asNonEmptyString(rec.projectPath) ??
      asNonEmptyString(rec.workdir);
    if (lineCwd && !explicitCwd) {
      explicitCwd = lineCwd;
    }

    const lineBranch =
      asNonEmptyString(rec.gitBranch) ??
      asNonEmptyString(rec.git_branch) ??
      asNonEmptyString(rec.branch);
    if (lineBranch && !gitBranch) {
      gitBranch = lineBranch;
    }

    const recType = asNonEmptyString(rec.type);
    if (recType === "summary" || recType === "session_meta" || recType === "meta") {
      explicitTitle =
        asNonEmptyString(rec.summary) ??
        asNonEmptyString(rec.title) ??
        explicitTitle;
      const metaId = asNonEmptyString(rec.id);
      if (metaId && recType !== "summary") {
        rawSessionId = metaId;
      }
      const metaModel = asNonEmptyString(rec.model);
      if (metaModel) {
        model = metaModel;
      }
      continue;
    }

    const nestedMsg = isJsonRecord(rec.message) ? rec.message : undefined;
    const container = nestedMsg ?? rec;
    const role =
      asNonEmptyString(container.role) ??
      (recType === "user" || recType === "assistant" || recType === "system"
        ? recType
        : undefined);

    if (role !== "user" && role !== "assistant" && role !== "system") {
      continue;
    }

    const msgModel =
      asNonEmptyString(container.model) ?? asNonEmptyString(rec.model);
    if (msgModel) {
      model = msgModel;
    }

    const { text, thinking, toolCalls, isOnlyToolResult } =
      extractCodeBuddyContent(container.content ?? rec.content, container);

    if (isOnlyToolResult) {
      continue;
    }

    let finalContent = text;
    if (!finalContent && toolCalls.length > 0 && role === "assistant") {
      finalContent = `[调用工具: ${toolCalls.map((t) => t.name).join(", ")}]`;
    }
    if (!finalContent) {
      continue;
    }

    const timestamp = parseTimestampToIso(
      rec.timestamp ?? rec.createdAt ?? container.timestamp,
      fallbackUpdatedAt,
    );
    const thinkingSummary = summarizeThinking(thinking);
    const msgId =
      asNonEmptyString(rec.uuid) ??
      asNonEmptyString(container.id) ??
      asNonEmptyString(rec.id) ??
      `${rawSessionId}-cb-${idx + 1}`;

    messages.push({
      id: msgId,
      role,
      content: finalContent,
      timestamp,
      ...(thinkingSummary ? { thinkingSummary } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
  }

  const workspacePath =
    explicitCwd ??
    (parentDirName && parentDirName !== "projects"
      ? decodeEncodedCwd(parentDirName)
      : "/unknown-workspace");

  return finalizeDiscoveredSession({
    engine: "codebuddy",
    rawSessionId,
    explicitTitle,
    workspacePath,
    sourcePath: filePath,
    messages,
    fallbackCreatedAt,
    fallbackUpdatedAt,
    gitBranch,
    model,
  });
}

export async function scanCodeBuddySessions(
  customRoot?: string,
): Promise<EngineScanResult> {
  const storageRoot = resolveCodeBuddyStorageRoot(customRoot);
  const nestedProjectsDir = path.join(storageRoot, "projects");
  const effectiveDir = (await isDirectory(nestedProjectsDir))
    ? nestedProjectsDir
    : storageRoot;
  const storageDetected = await isDirectory(effectiveDir);

  if (!storageDetected) {
    return {
      engine: "codebuddy",
      storageRoot,
      storageDetected: false,
      sessions: [],
    };
  }

  const jsonlFiles = await walkFiles(
    effectiveDir,
    (_full, name) => name.endsWith(".jsonl"),
    4,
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
      const parsed = parseCodeBuddySessionRecords(
        records,
        filePath,
        createdAt,
        updatedAt,
      );
      if (parsed) {
        sessions.push(parsed);
      }
    } catch {
      // Skip unreadable CodeBuddy session files gracefully
    }
  }

  return {
    engine: "codebuddy",
    storageRoot,
    storageDetected: true,
    sessions,
  };
}
